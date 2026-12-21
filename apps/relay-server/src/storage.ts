import fs from 'node:fs';
import path from 'node:path';
import type { SmsChunk, TransportChannel } from '@stellar-mesh/protocol';
import { config } from './config.js';
import type { PendingChunkEntry } from './chunkStore.js';

export interface RelayHistoryRecord {
  id: string;
  timestamp: string;
  channel: TransportChannel;
  from?: string;
  source: string;
  innerHash: string;
  feeBumpHash?: string;
  ledger?: number;
  feeChargedStroops?: string;
  tipXlm: string;
  status: 'submitted' | 'failed';
  error?: string;
  explorerUrl?: string;
}

export interface SerializedPendingChunkEntry {
  key: string;
  txId: string;
  total: number;
  compressed: boolean;
  channel: TransportChannel;
  from?: string;
  chunks: Array<[number, SmsChunk]>;
  createdAt: number;
  updatedAt: number;
}

interface PersistedRelayState {
  pendingChunks: SerializedPendingChunkEntry[];
  history: RelayHistoryRecord[];
  totalTipsEarnedXlm: number;
}

const MAX_HISTORY_RECORDS = 200;

export class RelayStateStore {
  private state: PersistedRelayState = {
    pendingChunks: [],
    history: [],
    totalTipsEarnedXlm: 0,
  };

  constructor(private readonly filePath: string | null) {
    this.load();
  }

  private load(): void {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedRelayState>;
      this.state = {
        pendingChunks: Array.isArray(parsed.pendingChunks) ? parsed.pendingChunks : [],
        history: Array.isArray(parsed.history) ? parsed.history.slice(0, MAX_HISTORY_RECORDS) : [],
        totalTipsEarnedXlm:
          typeof parsed.totalTipsEarnedXlm === 'number' &&
          Number.isFinite(parsed.totalTipsEarnedXlm)
            ? parsed.totalTipsEarnedXlm
            : 0,
      };
    } catch {
      this.state = {
        pendingChunks: [],
        history: [],
        totalTipsEarnedXlm: 0,
      };
    }
  }

  private save(): void {
    if (!this.filePath) return;
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  loadPendingChunks(): Map<string, PendingChunkEntry> {
    const map = new Map<string, PendingChunkEntry>();
    for (const item of this.state.pendingChunks) {
      map.set(item.key, {
        txId: item.txId,
        total: item.total,
        compressed: item.compressed,
        channel: item.channel,
        from: item.from,
        chunks: new Map(item.chunks),
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      });
    }
    return map;
  }

  savePendingChunks(entries: Map<string, PendingChunkEntry>): void {
    this.state.pendingChunks = Array.from(entries.entries()).map(([key, entry]) => ({
      key,
      txId: entry.txId,
      total: entry.total,
      compressed: entry.compressed,
      channel: entry.channel,
      from: entry.from,
      chunks: Array.from(entry.chunks.entries()),
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    }));
    this.save();
  }

  getHistory(limit = 50): RelayHistoryRecord[] {
    return this.state.history.slice(0, limit);
  }

  findSubmittedByInnerHash(innerHash: string): RelayHistoryRecord | undefined {
    return this.state.history.find((r) => r.status === 'submitted' && r.innerHash === innerHash);
  }

  addHistory(record: RelayHistoryRecord): void {
    this.state.history.unshift(record);
    if (this.state.history.length > MAX_HISTORY_RECORDS) {
      this.state.history = this.state.history.slice(0, MAX_HISTORY_RECORDS);
    }
    this.save();
  }

  getTotalTipsEarnedXlm(): number {
    return Math.round(this.state.totalTipsEarnedXlm * 1e7) / 1e7;
  }

  addTip(amountXlm: number): void {
    if (!Number.isFinite(amountXlm) || amountXlm <= 0) return;
    this.state.totalTipsEarnedXlm += amountXlm;
    this.save();
  }
}

export const relayStateStore = new RelayStateStore(process.env.VITEST ? null : config.dataFile);
