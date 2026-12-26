import { describe, expect, it } from 'vitest';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { normalizeRelayerEntry, SorobanRegistryClient } from '../sorobanRegistry.js';

describe('SorobanRegistryClient', () => {
  it('reports disabled when contractId is empty and returns safe defaults', async () => {
    const kp = Keypair.random();
    const client = new SorobanRegistryClient({
      contractId: '',
      rpcUrl: 'https://soroban-testnet.stellar.org',
      networkPassphrase: Networks.TESTNET,
      relayerSecret: kp.secret(),
    });

    expect(client.isEnabled()).toBe(false);
    expect(await client.listRelayers()).toEqual([]);
    expect(await client.getRelayer(kp.publicKey())).toBeNull();
    expect(await client.recordRelay('00'.repeat(32))).toEqual({
      ok: false,
      error: 'Soroban registry not configured',
    });
  });

  it('normalizes Soroban RelayerInfo struct values', () => {
    const normalized = normalizeRelayerEntry({
      address: 'GABC1234',
      sms_gateway: '+15550101',
      min_tip_stroops: 500000n,
      region: 'west-africa',
      relays_completed: 14n,
      verified_relays: 9n,
      last_active_ledger: 123456,
      active: true,
    });

    expect(normalized).toEqual({
      address: 'GABC1234',
      smsGateway: '+15550101',
      minTipStroops: '500000',
      region: 'west-africa',
      relaysCompleted: 14,
      verifiedRelays: 9,
      lastActiveLedger: 123456,
      active: true,
    });
  });
});
