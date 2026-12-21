import {
  Account,
  Asset,
  FeeBumpTransaction,
  Keypair,
  Memo,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import type {
  DecodedTxInspection,
  FeeBumpResult,
  InspectedOperation,
  OfflinePaymentParams,
  SignedOfflineTx,
} from './types.js';

export const STELLAR_NETWORKS = {
  testnet: Networks.TESTNET,
  public: Networks.PUBLIC,
} as const;

/**
 * Builds and signs a Stellar payment transaction completely offline using a cached
 * sequence number. Optionally includes a micro-tip operation to a relayer account.
 */
export function buildAndSignOfflinePayment(params: OfflinePaymentParams): SignedOfflineTx {
  const senderKp = Keypair.fromSecret(params.senderSecret);
  const sourceAccount = new Account(senderKp.publicKey(), params.sequence);
  const timeoutSeconds = params.timeoutSeconds ?? 86400; // 24h default for offline mesh
  const maxTime = Math.floor(Date.now() / 1000) + timeoutSeconds;

  const assetCode = params.assetCode?.trim() || '';
  const assetIssuer = params.assetIssuer?.trim() || '';
  if ((assetCode && !assetIssuer) || (!assetCode && assetIssuer)) {
    throw new Error('Both assetCode and assetIssuer must be provided for a custom Stellar asset');
  }
  const paymentAsset = assetCode ? new Asset(assetCode, assetIssuer) : Asset.native();

  const builder = new TransactionBuilder(sourceAccount, {
    fee: params.innerFeeStroops ?? '100',
    networkPassphrase: params.networkPassphrase,
  }).addOperation(
    Operation.payment({
      destination: params.recipientPublicKey,
      asset: paymentAsset,
      amount: params.amountXlm,
    })
  );

  if (params.relayerPublicKey && params.tipXlm && Number(params.tipXlm) > 0) {
    builder.addOperation(
      Operation.payment({
        destination: params.relayerPublicKey,
        asset: Asset.native(),
        amount: params.tipXlm,
      })
    );
  }

  if (params.memo && params.memo.trim().length > 0) {
    builder.addMemo(Memo.text(params.memo.trim().slice(0, 28)));
  }

  builder.setTimeout(timeoutSeconds);

  const tx = builder.build();
  tx.sign(senderKp);

  return {
    xdr: tx.toEnvelope().toXDR('base64'),
    txHash: tx.hash().toString('hex'),
    sequenceUsed: (BigInt(params.sequence) + 1n).toString(),
    source: senderKp.publicKey(),
    maxTime,
  };
}

/**
 * Parses an inner Stellar Transaction XDR, verifies its Ed25519 signature against
 * the source account's public key, checks expiration, and extracts operations.
 * A relayer MUST call this before paying gas via FeeBumpTransaction.
 */
export function inspectAndVerifyInnerTx(
  base64Xdr: string,
  networkPassphrase: string
): DecodedTxInspection {
  const errors: string[] = [];
  const parsed = TransactionBuilder.fromXDR(base64Xdr, networkPassphrase);

  if (parsed instanceof FeeBumpTransaction) {
    throw new Error('Expected inner Transaction XDR, received FeeBumpTransaction');
  }

  const tx = parsed as Transaction;
  const txHashBuf = tx.hash();
  const txHash = txHashBuf.toString('hex');
  const sourceKp = Keypair.fromPublicKey(tx.source);

  let validSignature = false;
  if (tx.signatures.length === 0) {
    errors.push('Transaction has no signatures');
  } else {
    for (const sig of tx.signatures) {
      try {
        if (sourceKp.verify(txHashBuf, sig.signature())) {
          validSignature = true;
          break;
        }
      } catch {
        // continue checking other signatures
      }
    }
    if (!validSignature) {
      errors.push('Invalid Ed25519 signature for source account');
    }
  }

  const maxTimeRaw = tx.timeBounds?.maxTime ? Number(tx.timeBounds.maxTime) : null;
  const nowSec = Math.floor(Date.now() / 1000);
  const isExpired = maxTimeRaw !== null && maxTimeRaw > 0 && nowSec > maxTimeRaw;
  if (isExpired) {
    errors.push(`Transaction expired at ${maxTimeRaw} (now ${nowSec})`);
  }

  const operations: InspectedOperation[] = tx.operations.map((op) => {
    if (op.type === 'payment') {
      return {
        type: 'payment',
        destination: op.destination,
        amount: op.amount,
        asset: op.asset.isNative() ? 'XLM' : `${op.asset.getCode()}:${op.asset.getIssuer()}`,
      };
    }
    return { type: op.type };
  });

  let memoStr: string | null = null;
  if (tx.memo && tx.memo.type !== 'none' && tx.memo.value) {
    memoStr =
      typeof tx.memo.value === 'string'
        ? tx.memo.value
        : new TextDecoder().decode(tx.memo.value as Uint8Array);
  }

  return {
    validSignature,
    isExpired,
    source: tx.source,
    sequence: tx.sequence,
    innerFeeStroops: tx.fee,
    txHash,
    maxTime: maxTimeRaw,
    memo: memoStr,
    operations,
    errors,
  };
}

/**
 * Wraps a verified offline-signed inner Transaction in a native Stellar FeeBumpTransaction
 * signed by the Relayer so the Relayer pays network fees without ever holding sender keys.
 */
export function wrapInFeeBump(
  innerBase64Xdr: string,
  relayerSecret: string,
  maxFeeStroops: string,
  networkPassphrase: string
): FeeBumpResult {
  const inspection = inspectAndVerifyInnerTx(innerBase64Xdr, networkPassphrase);
  if (!inspection.validSignature) {
    throw new Error(`Refusing FeeBump: ${inspection.errors.join('; ') || 'Invalid signature'}`);
  }
  if (inspection.isExpired) {
    throw new Error('Refusing FeeBump: inner transaction is expired');
  }

  const innerTx = TransactionBuilder.fromXDR(innerBase64Xdr, networkPassphrase) as Transaction;
  const relayerKp = Keypair.fromSecret(relayerSecret);

  const feeBumpTx = TransactionBuilder.buildFeeBumpTransaction(
    relayerKp.publicKey(),
    maxFeeStroops,
    innerTx,
    networkPassphrase
  );
  feeBumpTx.sign(relayerKp);

  return {
    feeBumpXdr: feeBumpTx.toEnvelope().toXDR('base64'),
    feeBumpHash: feeBumpTx.hash().toString('hex'),
    innerHash: inspection.txHash,
  };
}
