import { describe, expect, it } from 'vitest';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { buildAndSignOfflinePayment, encodeSmsChunks } from '@stellar-mesh/protocol';
import { ChunkStore } from '../chunkStore.js';

describe('ChunkStore', () => {
  it('buffers out-of-order SMS chunks and reassembles complete XDR', () => {
    const store = new ChunkStore();
    const sender = Keypair.random();
    const recipient = Keypair.random();

    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '12',
      sequence: '555',
      networkPassphrase: Networks.TESTNET,
    });

    const { chunks, txId } = encodeSmsChunks(signed.xdr, 160);
    expect(chunks.length).toBeGreaterThanOrEqual(2);

    const reversed = [...chunks].reverse();
    for (let i = 0; i < reversed.length - 1; i++) {
      const partial = store.addSmsChunk(reversed[i], 'sms', '+15550001');
      expect(partial.complete).toBe(false);
      expect(partial.receivedCount).toBe(i + 1);
      expect(store.listPending()).toHaveLength(1);
      expect(store.listPending()[0].txId).toBe(txId);
    }

    const done = store.addSmsChunk(reversed[reversed.length - 1], 'sms', '+15550001');
    expect(done.complete).toBe(true);
    expect(done.xdr).toBe(signed.xdr);
    expect(store.listPending()).toHaveLength(0);
  });

  it('rejects corrupted SMS chunks before buffering', () => {
    const store = new ChunkStore();
    const sender = Keypair.random();
    const recipient = Keypair.random();

    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '5',
      sequence: '10',
      networkPassphrase: Networks.TESTNET,
    });

    const { chunks } = encodeSmsChunks(signed.xdr, 160);
    const bad = chunks[0].slice(0, -1) + (chunks[0].endsWith('A') ? 'B' : 'A');

    expect(() => store.addSmsChunk(bad, 'sms', '+15550002')).toThrow(/CRC16 mismatch/i);
    expect(store.listPending()).toHaveLength(0);
  });
});
