import {
  Account,
  Address,
  Contract,
  Keypair,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';
import { config } from './config.js';

export interface OnChainRelayerInfo {
  address: string;
  smsGateway: string;
  minTipStroops: string;
  region: string;
  relaysCompleted: number;
  verifiedRelays: number;
  lastActiveLedger: number;
  active: boolean;
}

export function normalizeRelayerEntry(raw: Record<string, unknown>): OnChainRelayerInfo {
  const minTip = raw.min_tip_stroops ?? raw.minTipStroops ?? 0;
  const relays = raw.relays_completed ?? raw.relaysCompleted ?? 0;
  const verified = raw.verified_relays ?? raw.verifiedRelays ?? 0;
  const lastLedger = raw.last_active_ledger ?? raw.lastActiveLedger ?? 0;
  return {
    address: String(raw.address ?? ''),
    smsGateway: String(raw.sms_gateway ?? raw.smsGateway ?? ''),
    minTipStroops: String(minTip),
    region: String(raw.region ?? ''),
    relaysCompleted: typeof relays === 'bigint' ? Number(relays) : Number(relays),
    verifiedRelays: typeof verified === 'bigint' ? Number(verified) : Number(verified),
    lastActiveLedger: typeof lastLedger === 'bigint' ? Number(lastLedger) : Number(lastLedger),
    active: Boolean(raw.active),
  };
}

export interface SorobanRegistryOptions {
  contractId: string;
  rpcUrl: string;
  networkPassphrase: string;
  relayerSecret: string;
}

export class SorobanRegistryClient {
  private readonly contractId: string;
  private readonly rpcUrl: string;
  private readonly networkPassphrase: string;
  private readonly relayerSecret: string;

  constructor(opts: SorobanRegistryOptions) {
    this.contractId = opts.contractId.trim();
    this.rpcUrl = opts.rpcUrl.trim();
    this.networkPassphrase = opts.networkPassphrase;
    this.relayerSecret = opts.relayerSecret;
  }

  isEnabled(): boolean {
    return this.contractId.length > 0;
  }

  private getRpcServer(): rpc.Server {
    return new rpc.Server(this.rpcUrl);
  }

  async listRelayers(): Promise<OnChainRelayerInfo[]> {
    return this.listRelayersPage(0, 50);
  }

  async listRelayersPage(offset = 0, limit = 50): Promise<OnChainRelayerInfo[]> {
    if (!this.isEnabled()) return [];

    const rpcServer = this.getRpcServer();
    const contract = new Contract(this.contractId);
    const relayerPub = Keypair.fromSecret(this.relayerSecret).publicKey();
    const sourceAccount = new Account(relayerPub, '0');

    const tx = new TransactionBuilder(sourceAccount, {
      fee: '100',
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        contract.call(
          'list_relayers_page',
          nativeToScVal(offset, { type: 'u32' }),
          nativeToScVal(limit, { type: 'u32' })
        )
      )
      .setTimeout(30)
      .build();

    const sim = await rpcServer.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
      throw new Error('Soroban simulation failed for list_relayers_page');
    }

    const decoded = scValToNative(sim.result.retval);
    if (!Array.isArray(decoded)) return [];
    return decoded.map((entry) => normalizeRelayerEntry(entry as Record<string, unknown>));
  }

  async listActiveRelayers(offset = 0, limit = 50): Promise<OnChainRelayerInfo[]> {
    if (!this.isEnabled()) return [];

    const rpcServer = this.getRpcServer();
    const contract = new Contract(this.contractId);
    const relayerPub = Keypair.fromSecret(this.relayerSecret).publicKey();
    const sourceAccount = new Account(relayerPub, '0');

    const tx = new TransactionBuilder(sourceAccount, {
      fee: '100',
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        contract.call(
          'list_active_relayers',
          nativeToScVal(offset, { type: 'u32' }),
          nativeToScVal(limit, { type: 'u32' })
        )
      )
      .setTimeout(30)
      .build();

    const sim = await rpcServer.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
      throw new Error('Soroban simulation failed for list_active_relayers');
    }

    const decoded = scValToNative(sim.result.retval);
    if (!Array.isArray(decoded)) return [];
    return decoded.map((entry) => normalizeRelayerEntry(entry as Record<string, unknown>));
  }

  async registerRelayer(
    smsGateway: string,
    minTipStroops: bigint,
    region: string
  ): Promise<{ ok: boolean; txHash?: string; error?: string }> {
    if (!this.isEnabled()) {
      return { ok: false, error: 'Soroban registry not configured' };
    }
    try {
      const rpcServer = this.getRpcServer();
      const contract = new Contract(this.contractId);
      const relayerKp = Keypair.fromSecret(this.relayerSecret);
      const account = await rpcServer.getAccount(relayerKp.publicKey());

      const built = new TransactionBuilder(account, {
        fee: '10000',
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(
          contract.call(
            'register_relayer',
            new Address(relayerKp.publicKey()).toScVal(),
            nativeToScVal(smsGateway, { type: 'string' }),
            nativeToScVal(minTipStroops, { type: 'i128' }),
            nativeToScVal(region, { type: 'string' })
          )
        )
        .setTimeout(30)
        .build();

      const prepared = await rpcServer.prepareTransaction(built);
      prepared.sign(relayerKp);
      const sent = await rpcServer.sendTransaction(prepared);

      if (sent.status === 'ERROR') {
        return {
          ok: false,
          txHash: sent.hash,
          error: `Soroban sendTransaction status: ${sent.status}`,
        };
      }
      return { ok: true, txHash: sent.hash };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  async getRelayer(address: string): Promise<OnChainRelayerInfo | null> {
    if (!this.isEnabled()) return null;

    const rpcServer = this.getRpcServer();
    const contract = new Contract(this.contractId);
    const relayerPub = Keypair.fromSecret(this.relayerSecret).publicKey();
    const sourceAccount = new Account(relayerPub, '0');

    const tx = new TransactionBuilder(sourceAccount, {
      fee: '100',
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(contract.call('get_relayer', new Address(address).toScVal()))
      .setTimeout(30)
      .build();

    const sim = await rpcServer.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
      throw new Error('Soroban simulation failed for get_relayer');
    }

    const decoded = scValToNative(sim.result.retval);
    if (!decoded || typeof decoded !== 'object') return null;
    return normalizeRelayerEntry(decoded as Record<string, unknown>);
  }

  async recordRelay(
    innerTxHashHex: string
  ): Promise<{ ok: boolean; txHash?: string; error?: string }> {
    if (!this.isEnabled()) {
      return { ok: false, error: 'Soroban registry not configured' };
    }

    try {
      const rpcServer = this.getRpcServer();
      const contract = new Contract(this.contractId);
      const relayerKp = Keypair.fromSecret(this.relayerSecret);
      const account = await rpcServer.getAccount(relayerKp.publicKey());

      const built = new TransactionBuilder(account, {
        fee: '10000',
        networkPassphrase: this.networkPassphrase,
      })
        .addOperation(
          contract.call(
            'record_relay',
            new Address(relayerKp.publicKey()).toScVal(),
            nativeToScVal(Buffer.from(innerTxHashHex, 'hex'), { type: 'bytes' })
          )
        )
        .setTimeout(30)
        .build();

      const prepared = await rpcServer.prepareTransaction(built);
      prepared.sign(relayerKp);
      const sent = await rpcServer.sendTransaction(prepared);

      if (sent.status === 'ERROR') {
        return {
          ok: false,
          txHash: sent.hash,
          error: `Soroban sendTransaction status: ${sent.status}`,
        };
      }

      return { ok: true, txHash: sent.hash };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }
}

export const sorobanRegistry = new SorobanRegistryClient({
  contractId: config.sorobanContractId,
  rpcUrl: config.sorobanRpcUrl,
  networkPassphrase: config.networkPassphrase,
  relayerSecret: config.relayerSecret,
});
