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
  MeshForwardCache,
  buildAndSignOfflineBatch,
  buildAndSignOfflinePayment,
  unwrapMeshForwardPacket,
  wrapMeshForwardPacket,
  crc16,
  decodeBinaryFrames,
  decryptSecretVault,
  encodeBinaryFrames,
  encodeSmsChunks,
  encryptSecretVault,
  formatReceiptSms,
  formatSyncReplySms,
  formatSyncRequestSms,
  inspectAndVerifyInnerTx,
  isGsm7Safe,
  parseBinaryFrame,
  parseReceiptSms,
  parseSmsChunk,
  parseSyncReplySms,
  parseSyncRequestSms,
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

  it('signs, inspects, and fee-bump wraps a custom Stellar asset payment + native XLM tip', () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const issuer = Keypair.random();
    const relayer = Keypair.random();

    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      assetCode: 'USDC',
      assetIssuer: issuer.publicKey(),
      amountXlm: '25.0000000',
      relayerPublicKey: relayer.publicKey(),
      tipXlm: '0.0500000',
      sequence: '777',
      networkPassphrase: Networks.TESTNET,
    });

    const inspection = inspectAndVerifyInnerTx(signed.xdr, Networks.TESTNET);
    expect(inspection.validSignature).toBe(true);
    expect(inspection.operations).toHaveLength(2);
    expect(inspection.operations[0]).toEqual({
      type: 'payment',
      destination: recipient.publicKey(),
      amount: '25.0000000',
      asset: `USDC:${issuer.publicKey()}`,
    });
    expect(inspection.operations[1]).toEqual({
      type: 'payment',
      destination: relayer.publicKey(),
      amount: '0.0500000',
      asset: 'XLM',
    });

    const bump = wrapInFeeBump(signed.xdr, relayer.secret(), '10000', Networks.TESTNET);
    expect(bump.innerHash).toBe(signed.txHash);
  });

  it('rejects partial custom asset configuration', () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const issuer = Keypair.random();

    expect(() =>
      buildAndSignOfflinePayment({
        senderSecret: sender.secret(),
        recipientPublicKey: recipient.publicKey(),
        assetCode: 'USDC',
        amountXlm: '10',
        sequence: '1',
        networkPassphrase: Networks.TESTNET,
      })
    ).toThrow(/Both assetCode and assetIssuer/);

    expect(() =>
      buildAndSignOfflinePayment({
        senderSecret: sender.secret(),
        recipientPublicKey: recipient.publicKey(),
        assetIssuer: issuer.publicKey(),
        amountXlm: '10',
        sequence: '1',
        networkPassphrase: Networks.TESTNET,
      })
    ).toThrow(/Both assetCode and assetIssuer/);
  });

  it('formats and parses SM1:SYNC request and reply SMS messages', () => {
    const kp = Keypair.random();
    const reqSms = formatSyncRequestSms(kp.publicKey());
    expect(reqSms).toBe(`SM1:SYNC:${kp.publicKey()}`);
    expect(parseSyncRequestSms(`  ${reqSms}  `)).toBe(kp.publicKey());
    expect(() => parseSyncRequestSms('SM1:SYNC:not-a-key')).toThrow(/Invalid Stellar public key/);

    const replySms = formatSyncReplySms({
      exists: true,
      sequence: '123456789',
      xlmBalance: '42.5000000',
    });
    expect(replySms).toBe('SM1:SYNC:1:123456789:42.5000000');
    expect(parseSyncReplySms(replySms)).toEqual({
      exists: true,
      sequence: '123456789',
      xlmBalance: '42.5000000',
    });
    expect(() => parseSyncReplySms('SM1:SYNC:2:100:10')).toThrow(/Invalid exists flag/);
  });

  it('rejects binary frames with out-of-range index or total even with valid CRC16', () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '5',
      sequence: '10',
      networkPassphrase: Networks.TESTNET,
    });
    const frames = encodeBinaryFrames(signed.xdr, 500);
    const badFrame = new Uint8Array(frames[0]);
    badFrame[6] = 0; // invalid 0-based index
    const newCrc = crc16(badFrame.subarray(0, badFrame.length - 2));
    badFrame[badFrame.length - 2] = (newCrc >> 8) & 0xff;
    badFrame[badFrame.length - 1] = newCrc & 0xff;

    expect(() => parseBinaryFrame(badFrame)).toThrow(/Out-of-range binary frame index/);
  });

  it('builds and inspects createAccount transactions for unactivated recipients', () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const relayer = Keypair.random();

    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '2.5000000',
      createAccount: true,
      relayerPublicKey: relayer.publicKey(),
      tipXlm: '0.0500000',
      sequence: '50',
      networkPassphrase: Networks.TESTNET,
    });

    const inspection = inspectAndVerifyInnerTx(signed.xdr, Networks.TESTNET);
    expect(inspection.validSignature).toBe(true);
    expect(inspection.operations[0]).toEqual({
      type: 'createAccount',
      destination: recipient.publicKey(),
      amount: '2.5000000',
      asset: 'XLM',
    });

    expect(() =>
      buildAndSignOfflinePayment({
        senderSecret: sender.secret(),
        recipientPublicKey: recipient.publicKey(),
        amountXlm: '2.5',
        createAccount: true,
        assetCode: 'USDC',
        assetIssuer: Keypair.random().publicKey(),
        sequence: '50',
        networkPassphrase: Networks.TESTNET,
      })
    ).toThrow(/createAccount only supports native XLM/);
  });

  it('signs a sequential offline batch with monotonically increasing sequences', () => {
    const sender = Keypair.random();
    const r1 = Keypair.random();
    const r2 = Keypair.random();

    const batch = buildAndSignOfflineBatch(sender.secret(), '100', Networks.TESTNET, [
      { recipientPublicKey: r1.publicKey(), amountXlm: '3' },
      { recipientPublicKey: r2.publicKey(), amountXlm: '4' },
    ]);

    expect(batch).toHaveLength(2);
    expect(batch[0].sequenceUsed).toBe('101');
    expect(batch[1].sequenceUsed).toBe('102');
    expect(inspectAndVerifyInnerTx(batch[0].xdr, Networks.TESTNET).sequence).toBe('101');
    expect(inspectAndVerifyInnerTx(batch[1].xdr, Networks.TESTNET).sequence).toBe('102');
  });

  it('flags not-yet-valid transactions when minTime is in the future', () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const relayer = Keypair.random();
    const futureMin = Math.floor(Date.now() / 1000) + 3600;

    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '1',
      sequence: '10',
      minTime: futureMin,
      timeoutSeconds: 7200,
      networkPassphrase: Networks.TESTNET,
    });

    const inspection = inspectAndVerifyInnerTx(signed.xdr, Networks.TESTNET);
    expect(inspection.validSignature).toBe(true);
    expect(inspection.isNotYetValid).toBe(true);
    expect(inspection.minTime).toBe(futureMin);
    expect(() => wrapInFeeBump(signed.xdr, relayer.secret(), '10000', Networks.TESTNET)).toThrow(
      /not yet valid/i
    );
  });

  it('deduplicates and hop-limits mesh store-and-forward packets', () => {
    const cache = new MeshForwardCache(5_000, 100);
    const wrapped = wrapMeshForwardPacket('SM1:ABCD:1/2:Z:1234:payload', 0, 3);
    const parsed = unwrapMeshForwardPacket(wrapped);
    expect(parsed).toEqual({
      hop: 0,
      maxHops: 3,
      innerPacket: 'SM1:ABCD:1/2:Z:1234:payload',
    });

    const t0 = 1_000_000;
    expect(cache.shouldForward('ABCD:1/2', 0, 3, t0)).toBe(true);
    expect(cache.shouldForward('ABCD:1/2', 1, 3, t0 + 1000)).toBe(false);
    expect(cache.shouldForward('ABCD:1/2', 0, 3, t0 + 6000)).toBe(true);
    expect(cache.shouldForward('EFGH:1/1', 3, 3, t0)).toBe(false);
  });
});
