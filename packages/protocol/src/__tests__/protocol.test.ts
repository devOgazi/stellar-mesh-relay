import { describe, expect, it } from 'vitest';
import {
  Keypair,
  Networks,
  Transaction,
  TransactionBuilder,
  Operation,
  Asset,
} from '@stellar/stellar-sdk';
import {
  buildAndSignOfflinePayment,
  decodeBinaryFrames,
  decryptSecretVault,
  encodeBinaryFrames,
  encodeSmsChunks,
  encryptSecretVault,
  formatReceiptSms,
  inspectAndVerifyInnerTx,
  isGsm7Safe,
  parseReceiptSms,
  parseSmsChunk,
  reassembleSmsChunks,
  wrapInFeeBump,
} from '../index.js';

describe('StellarMesh Protocol', () => {
  it('compresses and chunks a 2-op payment+tip Stellar XDR into <= 3 GSM-7 SMS messages (<= 160 chars)', () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const relayer = Keypair.random();

    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      relayerPublicKey: relayer.publicKey(),
      amountXlm: '12.5000000',
      tipXlm: '0.0500000',
      sequence: '100000000001',
      networkPassphrase: Networks.TESTNET,
    });

    const { chunks, stats } = encodeSmsChunks(signed.xdr, 160);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks.length).toBeLessThanOrEqual(3);
    expect(stats.encodedBytes).toBeLessThanOrEqual(stats.rawXdrBytes);

    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(160);
      expect(isGsm7Safe(chunk)).toBe(true);
    }

    // Reassemble out of order
    const parsed = [...chunks].reverse().map(parseSmsChunk);
    const reassembledXdr = reassembleSmsChunks(parsed);
    expect(reassembledXdr).toBe(signed.xdr);
  });

  it('detects single-character corruption via CRC16 in SMS chunks', () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '5',
      sequence: '42',
      networkPassphrase: Networks.TESTNET,
    });

    const { chunks } = encodeSmsChunks(signed.xdr, 160);
    const original = chunks[0];
    const lastChar = original[original.length - 1];
    const flipped = lastChar === 'A' ? 'B' : 'A';
    const corrupted = original.slice(0, -1) + flipped;

    expect(() => parseSmsChunk(corrupted)).toThrow(/CRC16 mismatch/i);
  });

  it('round-trips compact binary frames for BLE / LoRa', () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '25',
      sequence: '999',
      networkPassphrase: Networks.TESTNET,
      memo: 'mesh-pay',
    });

    const frames = encodeBinaryFrames(signed.xdr, 120);
    expect(frames.length).toBeGreaterThanOrEqual(2);

    // Reverse order to ensure out-of-order reassembly works
    const decoded = decodeBinaryFrames([...frames].reverse());
    expect(decoded).toBe(signed.xdr);
  });

  it('verifies valid Ed25519 signature and wraps in native FeeBumpTransaction', () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const relayer = Keypair.random();

    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      relayerPublicKey: relayer.publicKey(),
      amountXlm: '10',
      tipXlm: '0.1',
      sequence: '500',
      networkPassphrase: Networks.TESTNET,
    });

    const inspection = inspectAndVerifyInnerTx(signed.xdr, Networks.TESTNET);
    expect(inspection.validSignature).toBe(true);
    expect(inspection.isExpired).toBe(false);
    expect(inspection.source).toBe(sender.publicKey());
    expect(inspection.operations).toHaveLength(2);
    expect(inspection.operations[0].destination).toBe(recipient.publicKey());

    const bump = wrapInFeeBump(signed.xdr, relayer.secret(), '10000', Networks.TESTNET);
    expect(bump.innerHash).toBe(signed.txHash);
    expect(bump.feeBumpXdr.length).toBeGreaterThan(0);

    const parsedBump = TransactionBuilder.fromXDR(bump.feeBumpXdr, Networks.TESTNET);
    expect(parsedBump.feeSource).toBe(relayer.publicKey());
  });

  it('rejects tampered XDR when recipient or amount is altered without valid signature', () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const attacker = Keypair.random();
    const relayer = Keypair.random();

    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '10',
      sequence: '500',
      networkPassphrase: Networks.TESTNET,
    });

    // Decode signed tx, swap destination to attacker, keep original signature
    const origTx = TransactionBuilder.fromXDR(signed.xdr, Networks.TESTNET) as Transaction;
    const tamperedTx = new TransactionBuilder(
      {
        accountId: () => origTx.source,
        sequenceNumber: () => (BigInt(origTx.sequence) - 1n).toString(),
        incrementSequenceNumber: () => {},
      },
      { fee: origTx.fee, networkPassphrase: Networks.TESTNET }
    )
      .addOperation(
        Operation.payment({
          destination: attacker.publicKey(),
          asset: Asset.native(),
          amount: '10',
        })
      )
      .setTimeout(86400)
      .build();

    // Attach stolen signature from origTx
    tamperedTx.signatures.push(...origTx.signatures);
    const tamperedXdr = tamperedTx.toEnvelope().toXDR('base64');

    const inspection = inspectAndVerifyInnerTx(tamperedXdr, Networks.TESTNET);
    expect(inspection.validSignature).toBe(false);
    expect(inspection.errors.length).toBeGreaterThan(0);

    expect(() => wrapInFeeBump(tamperedXdr, relayer.secret(), '10000', Networks.TESTNET)).toThrow(
      /Refusing FeeBump/i
    );
  });

  it('formats and parses compact SMS receipts', () => {
    const okSms = formatReceiptSms({
      ok: true,
      txHash: 'abcdef1234567890fedcba',
      ledger: 123456,
      feeChargedStroops: '200',
    });
    expect(okSms).toBe('SM1:OK:abcdef123456:123456:200');
    expect(parseReceiptSms(okSms)).toEqual({
      ok: true,
      txHash: 'abcdef123456',
      ledger: 123456,
      feeChargedStroops: '200',
    });

    const errSms = formatReceiptSms({ ok: false, errorCode: 'tx_bad_seq' });
    expect(errSms).toBe('SM1:ERR:tx_bad_seq');
    expect(parseReceiptSms(errSms)).toEqual({ ok: false, errorCode: 'tx_bad_seq' });
  });

  it('encrypts and decrypts secret keys with AES-GCM + PBKDF2', async () => {
    const kp = Keypair.random();
    const vault = await encryptSecretVault(kp.secret(), 'mesh-passphrase-2026');
    const recovered = await decryptSecretVault(vault, 'mesh-passphrase-2026');
    expect(recovered).toBe(kp.secret());
    await expect(decryptSecretVault(vault, 'wrong-passphrase')).rejects.toThrow();
  });
});
