import { describe, expect, it } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import { buildAndSignOfflinePayment } from '@stellar-mesh/protocol';
import { config } from '../config.js';
import { submitVerifiedInnerXdr } from '../relayer.js';

describe('Relayer preflight griefing protection', () => {
  it('rejects non-existent source accounts before paying FeeBump gas', async () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '5',
      sequence: '100',
      networkPassphrase: config.networkPassphrase,
    });

    const result = await submitVerifiedInnerXdr(signed.xdr, { channel: 'api' }, async () => ({
      exists: false,
      sequence: '0',
      xlmBalance: '0',
    }));

    expect(result.ok).toBe(false);
    expect(result.smsReceipt).toBe('SM1:ERR:NO_ACCOUNT');
  });

  it('rejects stale or mismatched sequence numbers before paying FeeBump gas', async () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '5',
      sequence: '100',
      networkPassphrase: config.networkPassphrase,
    });

    const result = await submitVerifiedInnerXdr(signed.xdr, { channel: 'sms' }, async () => ({
      exists: true,
      sequence: '105',
      xlmBalance: '50',
    }));

    expect(result.ok).toBe(false);
    expect(result.smsReceipt).toBe('SM1:ERR:BAD_SEQ');
  });

  it('rejects underfunded accounts before paying FeeBump gas', async () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '25',
      sequence: '100',
      networkPassphrase: config.networkPassphrase,
    });

    const result = await submitVerifiedInnerXdr(signed.xdr, { channel: 'lora' }, async () => ({
      exists: true,
      sequence: '100',
      xlmBalance: '10.0000000',
    }));

    expect(result.ok).toBe(false);
    expect(result.smsReceipt).toBe('SM1:ERR:LOW_BAL');
  });
});
