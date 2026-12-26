import { Horizon, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  formatReceiptSms,
  inspectAndVerifyInnerTx,
  wrapInFeeBump,
  type DecodedTxInspection,
  type TransportChannel,
} from '@stellar-mesh/protocol';
import { config } from './config.js';
import { sorobanRegistry } from './sorobanRegistry.js';
import { relayStateStore, type RelayHistoryRecord } from './storage.js';
import { eventBus } from './ws.js';

export type { RelayHistoryRecord };

const server = new Horizon.Server(config.horizonUrl);

export async function getAccountState(publicKey: string): Promise<AccountStateSnapshot> {
  try {
    const account = await server.loadAccount(publicKey);
    const nativeBal = account.balances.find((b) => b.asset_type === 'native');
    const balances = account.balances.map((b) => {
      if (b.asset_type === 'native') {
        return { asset: 'XLM', balance: b.balance };
      }
      const issued = b as { asset_code?: string; asset_issuer?: string; balance: string };
      return {
        asset: `${issued.asset_code ?? ''}:${issued.asset_issuer ?? ''}`,
        balance: issued.balance,
      };
    });
    return {
      exists: true,
      sequence: account.sequenceNumber(),
      xlmBalance: nativeBal ? nativeBal.balance : '0',
      balances,
    };
  } catch (err: unknown) {
    const status = (err as { response?: { status?: number } })?.response?.status;
    if (status === 404) {
      return { exists: false, sequence: '0', xlmBalance: '0', balances: [] };
    }
    throw err;
  }
}

export async function fundTestnetAccount(publicKey: string): Promise<{
  funded: boolean;
  sequence: string;
  xlmBalance: string;
}> {
  if (config.network !== 'testnet') {
    throw new Error('Friendbot funding is only available on Stellar Testnet');
  }
  const existing = await getAccountState(publicKey);
  if (!existing.exists) {
    const resp = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`);
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`Friendbot failed (${resp.status}): ${text}`);
    }
  }
  const after = await getAccountState(publicKey);
  return {
    funded: true,
    sequence: after.sequence,
    xlmBalance: after.xlmBalance,
  };
}

export async function ensureRelayerFunded(): Promise<void> {
  if (config.network !== 'testnet') return;
  try {
    const state = await getAccountState(config.relayerPublicKey);
    if (!state.exists) {
      console.log(`[Relayer] Funding Testnet relayer ${config.relayerPublicKey} via Friendbot...`);
      await fundTestnetAccount(config.relayerPublicKey);
      console.log('[Relayer] Testnet relayer funded.');
    }
  } catch (err) {
    console.warn('[Relayer] Could not auto-fund Testnet relayer:', (err as Error).message);
  }
}

export function getRelayHistory(): RelayHistoryRecord[] {
  return relayStateStore.getHistory(50);
}

export function getTotalTipsEarnedXlm(): number {
  return relayStateStore.getTotalTipsEarnedXlm();
}

export interface SubmitRelayResult {
  ok: boolean;
  deduplicated?: boolean;
  inspection: DecodedTxInspection;
  feeBumpHash?: string;
  ledger?: number;
  feeChargedStroops?: string;
  tipXlm: string;
  smsReceipt: string;
  explorerUrl?: string;
  error?: string;
}

export interface AccountStateSnapshot {
  exists: boolean;
  sequence: string;
  xlmBalance: string;
  balances?: Array<{ asset: string; balance: string }>;
}

export interface PreflightResult {
  ok: boolean;
  errorCode?: string;
  reason?: string;
}

/**
 * Validates on-chain account existence, exact sequence number, and XLM spendable balance
 * before the relayer wraps and pays gas for a FeeBumpTransaction (prevents fee-draining griefing).
 */
export async function preflightCheckInnerTx(
  inspection: DecodedTxInspection,
  accountLoader: (publicKey: string) => Promise<AccountStateSnapshot> = getAccountState
): Promise<PreflightResult> {
  let state: AccountStateSnapshot;
  try {
    state = await accountLoader(inspection.source);
  } catch (err) {
    return {
      ok: false,
      errorCode: 'PREFLIGHT_ERR',
      reason: `Horizon preflight check failed: ${(err as Error).message}`,
    };
  }

  if (!state.exists) {
    return {
      ok: false,
      errorCode: 'NO_ACCOUNT',
      reason: `Source account ${inspection.source} does not exist on Stellar`,
    };
  }

  const expectedSequence = (BigInt(state.sequence) + 1n).toString();
  if (inspection.sequence !== expectedSequence) {
    return {
      ok: false,
      errorCode: 'BAD_SEQ',
      reason: `Sequence mismatch: expected ${expectedSequence}, got ${inspection.sequence}`,
    };
  }

  const totalNativeOutflow = inspection.operations
    .filter((op) => (op.type === 'payment' || op.type === 'createAccount') && op.asset === 'XLM')
    .reduce((sum, op) => sum + Number(op.amount ?? 0), 0);

  if (totalNativeOutflow > Number(state.xlmBalance)) {
    return {
      ok: false,
      errorCode: 'LOW_BAL',
      reason: `Insufficient XLM balance (${state.xlmBalance} XLM) for ${totalNativeOutflow} XLM outflow`,
    };
  }

  if (state.balances) {
    const assetOutflows = new Map<string, number>();
    for (const op of inspection.operations) {
      if (op.type === 'payment' && op.asset && op.asset !== 'XLM') {
        assetOutflows.set(op.asset, (assetOutflows.get(op.asset) ?? 0) + Number(op.amount ?? 0));
      }
    }
    for (const [asset, required] of assetOutflows.entries()) {
      const held = state.balances.find((b) => b.asset === asset);
      if (!held) {
        return {
          ok: false,
          errorCode: 'NO_TRUST',
          reason: `Source account has no trustline for ${asset}`,
        };
      }
      if (required > Number(held.balance)) {
        return {
          ok: false,
          errorCode: 'LOW_ASSET',
          reason: `Insufficient ${asset} balance (${held.balance}) for ${required}`,
        };
      }
    }
  }

  return { ok: true };
}

const inFlightRelays = new Map<string, Promise<SubmitRelayResult>>();

export async function submitVerifiedInnerXdr(
  innerXdr: string,
  meta: { channel: TransportChannel; from?: string },
  accountLoader: (publicKey: string) => Promise<AccountStateSnapshot> = getAccountState
): Promise<SubmitRelayResult> {
  const inspection = inspectAndVerifyInnerTx(innerXdr, config.networkPassphrase);

  if (!inspection.validSignature || inspection.isExpired || inspection.isNotYetValid) {
    const reason = inspection.errors.join('; ') || 'Invalid signature or timebounds';
    eventBus.emit('tx_failed', {
      channel: meta.channel,
      source: inspection.source,
      innerHash: inspection.txHash,
      error: reason,
    });
    relayStateStore.addHistory({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      channel: meta.channel,
      from: meta.from,
      source: inspection.source,
      innerHash: inspection.txHash,
      tipXlm: '0',
      status: 'failed',
      error: reason,
    });
    return {
      ok: false,
      inspection,
      tipXlm: '0',
      smsReceipt: formatReceiptSms({ ok: false, errorCode: 'BAD_SIG' }),
      error: reason,
    };
  }

  const existing = relayStateStore.findSubmittedByInnerHash(inspection.txHash);
  if (existing) {
    eventBus.emit('tx_deduplicated', {
      channel: meta.channel,
      source: inspection.source,
      innerHash: inspection.txHash,
      feeBumpHash: existing.feeBumpHash,
    });
    return {
      ok: true,
      deduplicated: true,
      inspection,
      feeBumpHash: existing.feeBumpHash,
      ledger: existing.ledger,
      feeChargedStroops: existing.feeChargedStroops,
      tipXlm: existing.tipXlm,
      smsReceipt: formatReceiptSms({
        ok: true,
        txHash: existing.feeBumpHash,
        ledger: existing.ledger,
        feeChargedStroops: existing.feeChargedStroops,
      }),
      explorerUrl: existing.explorerUrl,
    };
  }

  const inFlight = inFlightRelays.get(inspection.txHash);
  if (inFlight) {
    const shared = await inFlight;
    return shared.ok ? { ...shared, deduplicated: true } : shared;
  }

  // Compute tip paid to this relayer
  const tipAmount = inspection.operations
    .filter(
      (op) =>
        op.type === 'payment' && op.destination === config.relayerPublicKey && op.asset === 'XLM'
    )
    .reduce((sum, op) => sum + Number(op.amount ?? 0), 0);

  if (tipAmount < config.minTipXlm) {
    const reason = `Relayer tip ${tipAmount} XLM is below minimum ${config.minTipXlm} XLM`;
    eventBus.emit('tx_failed', {
      channel: meta.channel,
      source: inspection.source,
      innerHash: inspection.txHash,
      error: reason,
    });
    return {
      ok: false,
      inspection,
      tipXlm: tipAmount.toString(),
      smsReceipt: formatReceiptSms({ ok: false, errorCode: 'LOW_TIP' }),
      error: reason,
    };
  }

  const preflight = await preflightCheckInnerTx(inspection, accountLoader);
  if (!preflight.ok) {
    const reason = preflight.reason || 'Preflight validation failed';
    eventBus.emit('tx_failed', {
      channel: meta.channel,
      source: inspection.source,
      innerHash: inspection.txHash,
      error: reason,
    });
    relayStateStore.addHistory({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      channel: meta.channel,
      from: meta.from,
      source: inspection.source,
      innerHash: inspection.txHash,
      tipXlm: tipAmount.toString(),
      status: 'failed',
      error: reason,
    });
    return {
      ok: false,
      inspection,
      tipXlm: tipAmount.toString(),
      smsReceipt: formatReceiptSms({ ok: false, errorCode: preflight.errorCode ?? 'PREFLIGHT' }),
      error: reason,
    };
  }

  eventBus.emit('tx_verified', {
    channel: meta.channel,
    source: inspection.source,
    innerHash: inspection.txHash,
    operations: inspection.operations.length,
    tipXlm: tipAmount,
  });

  const submitPromise = (async (): Promise<SubmitRelayResult> => {
    try {
      const bump = wrapInFeeBump(
        innerXdr,
        config.relayerSecret,
        config.feeBumpMaxFeeStroops,
        config.networkPassphrase
      );

      const feeBumpTx = TransactionBuilder.fromXDR(bump.feeBumpXdr, config.networkPassphrase);
      const result = await server.submitTransaction(feeBumpTx);
      const feeChargedStroops = String(
        (result as unknown as { fee_charged?: string | number }).fee_charged ?? feeBumpTx.fee
      );

      const explorerBase =
        config.network === 'public'
          ? 'https://stellar.expert/explorer/public/tx'
          : 'https://stellar.expert/explorer/testnet/tx';
      const explorerUrl = `${explorerBase}/${result.hash}`;

      relayStateStore.addTip(tipAmount);

      const record: RelayHistoryRecord = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toISOString(),
        channel: meta.channel,
        from: meta.from,
        source: inspection.source,
        innerHash: inspection.txHash,
        feeBumpHash: result.hash,
        ledger: result.ledger,
        feeChargedStroops,
        tipXlm: tipAmount.toString(),
        status: 'submitted',
        explorerUrl,
      };
      relayStateStore.addHistory(record);

      eventBus.emit('tx_submitted', { ...record });

      if (sorobanRegistry.isEnabled()) {
        void sorobanRegistry.recordRelay(inspection.txHash).then((res) => {
          if (res.ok) {
            eventBus.emit('soroban_recorded', {
              innerHash: inspection.txHash,
              sorobanTxHash: res.txHash,
            });
          } else {
            console.warn('[SorobanRegistry] Failed to record relay on-chain:', res.error);
          }
        });
      }

      return {
        ok: true,
        inspection,
        feeBumpHash: result.hash,
        ledger: result.ledger,
        feeChargedStroops,
        tipXlm: tipAmount.toString(),
        smsReceipt: formatReceiptSms({
          ok: true,
          txHash: result.hash,
          ledger: result.ledger,
          feeChargedStroops,
        }),
        explorerUrl,
      };
    } catch (err: unknown) {
      const horizonResultCodes = (
        err as { response?: { data?: { extras?: { result_codes?: unknown } } } }
      )?.response?.data?.extras?.result_codes;
      const errMsg = horizonResultCodes
        ? `Horizon rejected: ${JSON.stringify(horizonResultCodes)}`
        : (err as Error).message;

      const shortCode =
        (horizonResultCodes as { transaction?: string })?.transaction ?? 'TX_FAILED';

      relayStateStore.addHistory({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toISOString(),
        channel: meta.channel,
        from: meta.from,
        source: inspection.source,
        innerHash: inspection.txHash,
        tipXlm: tipAmount.toString(),
        status: 'failed',
        error: errMsg,
      });

      eventBus.emit('tx_failed', {
        channel: meta.channel,
        source: inspection.source,
        innerHash: inspection.txHash,
        error: errMsg,
      });

      return {
        ok: false,
        inspection,
        tipXlm: tipAmount.toString(),
        smsReceipt: formatReceiptSms({ ok: false, errorCode: shortCode }),
        error: errMsg,
      };
    }
  })().finally(() => {
    inFlightRelays.delete(inspection.txHash);
  });

  inFlightRelays.set(inspection.txHash, submitPromise);
  return submitPromise;
}
