import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { buildAndSignOfflinePayment, encodeSmsChunks } from '@stellar-mesh/protocol';
import { ChunkStore } from '../chunkStore.js';
import { RelayStateStore } from '../storage.js';

const tempDirs: string[] = [];

function createTempStateFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stellarmesh-storage-'));
  tempDirs.push(dir);
  return path.join(dir, 'relay-state.json');
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('RelayStateStore persistence', () => {
  it('persists partial SMS chunks across store reloads and clears after reassembly', () => {
    const filePath = createTempStateFile();
    const sender = Keypair.random();
    const recipient = Keypair.random();

    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '15',
      sequence: '100',
      networkPassphrase: Networks.TESTNET,
    });

    const { chunks, txId } = encodeSmsChunks(signed.xdr, 160);
    expect(chunks.length).toBeGreaterThanOrEqual(2);

    const store1 = new RelayStateStore(filePath);
    const chunkStore1 = new ChunkStore(store1);
    const partial = chunkStore1.addSmsChunk(chunks[0], 'sms', '+15551112222');
    expect(partial.complete).toBe(false);

    // Simulate process restart by creating new instances backed by the same file
    const store2 = new RelayStateStore(filePath);
    const chunkStore2 = new ChunkStore(store2);
    expect(chunkStore2.listPending()).toHaveLength(1);
    expect(chunkStore2.listPending()[0].txId).toBe(txId);

    let lastResult = partial;
    for (let i = 1; i < chunks.length; i++) {
      lastResult = chunkStore2.addSmsChunk(chunks[i], 'sms', '+15551112222');
    }
    expect(lastResult.complete).toBe(true);
    expect(lastResult.xdr).toBe(signed.xdr);
    expect(chunkStore2.listPending()).toHaveLength(0);

    // Verify cleared on disk as well
    const store3 = new RelayStateStore(filePath);
    const chunkStore3 = new ChunkStore(store3);
    expect(chunkStore3.listPending()).toHaveLength(0);
  });

  it('persists relay history and total tips earned across reloads', () => {
    const filePath = createTempStateFile();
    const store1 = new RelayStateStore(filePath);

    store1.addTip(0.05);
    store1.addTip(0.1);
    store1.addHistory({
      id: 'rec-1',
      timestamp: '2026-12-12T00:00:00.000Z',
      channel: 'sms',
      from: '+15550001111',
      source: 'GABC...',
      innerHash: 'deadbeef',
      feeBumpHash: 'cafebabe',
      ledger: 42,
      feeChargedStroops: '200',
      tipXlm: '0.15',
      status: 'submitted',
    });

    const store2 = new RelayStateStore(filePath);
    expect(store2.getTotalTipsEarnedXlm()).toBe(0.15);
    expect(store2.getHistory()).toHaveLength(1);
    expect(store2.getHistory()[0].id).toBe('rec-1');
  });

  it('persists history, deduplication, pending chunks, and tips in SQLite (.db)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stellarmesh-sqlite-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'relay-state.db');

    const sender = Keypair.random();
    const recipient = Keypair.random();
    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '10',
      sequence: '50',
      networkPassphrase: Networks.TESTNET,
    });
    const { chunks } = encodeSmsChunks(signed.xdr, 160);

    const store1 = new RelayStateStore(dbPath);
    const chunkStore1 = new ChunkStore(store1);
    chunkStore1.addSmsChunk(chunks[0], 'lora', 'node-1');
    store1.addTip(0.25);
    store1.addHistory({
      id: 'sql-1',
      timestamp: '2026-12-26T00:00:00.000Z',
      channel: 'lora',
      source: sender.publicKey(),
      innerHash: signed.txHash,
      feeBumpHash: 'feedface',
      ledger: 99,
      feeChargedStroops: '200',
      tipXlm: '0.25',
      status: 'submitted',
    });
    store1.close();

    const store2 = new RelayStateStore(dbPath);
    const chunkStore2 = new ChunkStore(store2);
    expect(chunkStore2.listPending()).toHaveLength(1);
    expect(store2.getTotalTipsEarnedXlm()).toBe(0.25);
    expect(store2.findSubmittedByInnerHash(signed.txHash)?.feeBumpHash).toBe('feedface');
    store2.close();
  });
});
