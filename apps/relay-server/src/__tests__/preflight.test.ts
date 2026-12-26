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

  it('rejects custom-asset payments missing trustline or sufficient asset balance', async () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const issuer = Keypair.random();
    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      assetCode: 'USDC',
      assetIssuer: issuer.publicKey(),
      amountXlm: '50',
      sequence: '100',
      networkPassphrase: config.networkPassphrase,
    });

    const noTrust = await submitVerifiedInnerXdr(signed.xdr, { channel: 'api' }, async () => ({
      exists: true,
      sequence: '100',
      xlmBalance: '10',
      balances: [{ asset: 'XLM', balance: '10' }],
    }));
    expect(noTrust.ok).toBe(false);
    expect(noTrust.smsReceipt).toBe('SM1:ERR:NO_TRUST');

    const lowAsset = await submitVerifiedInnerXdr(signed.xdr, { channel: 'api' }, async () => ({
      exists: true,
      sequence: '100',
      xlmBalance: '10',
      balances: [
        { asset: 'XLM', balance: '10' },
        { asset: `USDC:${issuer.publicKey()}`, balance: '12.5000000' },
      ],
    }));
    expect(lowAsset.ok).toBe(false);
    expect(lowAsset.smsReceipt).toBe('SM1:ERR:LOW_ASSET');
  });
});
