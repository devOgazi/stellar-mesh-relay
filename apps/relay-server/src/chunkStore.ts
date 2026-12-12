import {
  parseSmsChunk,
  reassembleSmsChunks,
  type SmsChunk,
  type TransportChannel,
} from '@stellar-mesh/protocol';
import { relayStateStore, type RelayStateStore } from './storage.js';

export interface PendingChunkEntry {
  txId: string;
  total: number;
  compressed: boolean;
  channel: TransportChannel;
  from?: string;
  chunks: Map<number, SmsChunk>;
  createdAt: number;
  updatedAt: number;
}

const TTL_MS = 30 * 60 * 1000;

export class ChunkStore {
  private entries: Map<string, PendingChunkEntry>;

  constructor(private readonly store?: RelayStateStore) {
    this.entries = store ? store.loadPendingChunks() : new Map<string, PendingChunkEntry>();
  }

  pruneExpired(): void {
    const now = Date.now();
    let changed = false;
    for (const [key, entry] of this.entries.entries()) {
      if (now - entry.updatedAt > TTL_MS) {
        this.entries.delete(key);
        changed = true;
      }
    }
    if (changed) {
      this.store?.savePendingChunks(this.entries);
    }
  }

  addSmsChunk(
    rawChunk: string,
    channel: TransportChannel = 'sms',
    from?: string
  ): {
    chunk: SmsChunk;
    receivedCount: number;
    total: number;
    complete: boolean;
    xdr?: string;
  } {
    this.pruneExpired();
    const chunk = parseSmsChunk(rawChunk);
    const key = `${from ?? 'anon'}:${chunk.txId}`;

    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        txId: chunk.txId,
        total: chunk.total,
        compressed: chunk.compressed,
        channel,
        from,
        chunks: new Map(),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      this.entries.set(key, entry);
    }

    entry.chunks.set(chunk.index, chunk);
    entry.updatedAt = Date.now();

    const receivedCount = entry.chunks.size;
    const complete = receivedCount === entry.total;

    if (!complete) {
      this.store?.savePendingChunks(this.entries);
      return {
        chunk,
        receivedCount,
        total: entry.total,
        complete: false,
      };
    }

    const xdr = reassembleSmsChunks(Array.from(entry.chunks.values()));
    this.entries.delete(key);
    this.store?.savePendingChunks(this.entries);

    return {
      chunk,
      receivedCount,
      total: entry.total,
      complete: true,
      xdr,
    };
  }

  listPending(): Array<{
    txId: string;
    receivedCount: number;
    total: number;
    channel: TransportChannel;
    from?: string;
    updatedAt: number;
  }> {
    this.pruneExpired();
    return Array.from(this.entries.values()).map((e) => ({
      txId: e.txId,
      receivedCount: e.chunks.size,
      total: e.total,
      channel: e.channel,
      from: e.from,
      updatedAt: e.updatedAt,
    }));
  }
}

export const chunkStore = new ChunkStore(relayStateStore);
