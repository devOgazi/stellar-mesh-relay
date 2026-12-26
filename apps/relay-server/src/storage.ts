import fs from 'node:fs';
import { createRequire } from 'node:module';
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

interface SqliteStatement {
  run: (...params: unknown[]) => unknown;
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  all: (...params: unknown[]) => Array<Record<string, unknown>>;
}

interface SqliteDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
  close: () => void;
}

const MAX_HISTORY_RECORDS = 200;
const require = createRequire(import.meta.url);

function isSqlitePath(filePath: string | null): boolean {
  if (!filePath) return false;
  const lower = filePath.toLowerCase();
  return lower.endsWith('.db') || lower.endsWith('.sqlite') || lower.endsWith('.sqlite3');
}

function openSqlite(filePath: string): SqliteDatabase {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const sqliteMod = require('node:sqlite') as {
    DatabaseSync: new (path: string) => SqliteDatabase;
  };
  const db = new sqliteMod.DatabaseSync(filePath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS pending_chunks (
      key TEXT PRIMARY KEY,
      entry_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS relay_history (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL,
      inner_hash TEXT NOT NULL,
      status TEXT NOT NULL,
      record_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_relay_history_inner_hash
      ON relay_history(inner_hash, status);
    CREATE TABLE IF NOT EXISTS relay_metrics (
      key TEXT PRIMARY KEY,
      value REAL NOT NULL
    );
  `);
  return db;
}

export class RelayStateStore {
  private db: SqliteDatabase | null = null;
  private state: PersistedRelayState = {
    pendingChunks: [],
    history: [],
    totalTipsEarnedXlm: 0,
  };

  constructor(private readonly filePath: string | null) {
    if (isSqlitePath(filePath) && filePath) {
      this.db = openSqlite(filePath);
    } else {
      this.load();
    }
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
    if (!this.filePath || this.db) return;
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  loadPendingChunks(): Map<string, PendingChunkEntry> {
    const map = new Map<string, PendingChunkEntry>();
    if (this.db) {
      const rows = this.db.prepare('SELECT key, entry_json FROM pending_chunks').all();
      for (const row of rows) {
        const item = JSON.parse(String(row.entry_json)) as SerializedPendingChunkEntry;
        map.set(String(row.key), {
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
    const serialized: SerializedPendingChunkEntry[] = Array.from(entries.entries()).map(
      ([key, entry]) => ({
        key,
        txId: entry.txId,
        total: entry.total,
        compressed: entry.compressed,
        channel: entry.channel,
        from: entry.from,
        chunks: Array.from(entry.chunks.entries()),
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      })
    );

    if (this.db) {
      this.db.exec('DELETE FROM pending_chunks');
      const insert = this.db.prepare('INSERT INTO pending_chunks (key, entry_json) VALUES (?, ?)');
      for (const item of serialized) {
        insert.run(item.key, JSON.stringify(item));
      }
      return;
    }

    this.state.pendingChunks = serialized;
    this.save();
  }

  getHistory(limit = 50): RelayHistoryRecord[] {
    if (this.db) {
      const rows = this.db
        .prepare('SELECT record_json FROM relay_history ORDER BY seq DESC LIMIT ?')
        .all(limit);
      return rows.map((row) => JSON.parse(String(row.record_json)) as RelayHistoryRecord);
    }
    return this.state.history.slice(0, limit);
  }

  findSubmittedByInnerHash(innerHash: string): RelayHistoryRecord | undefined {
    if (this.db) {
      const row = this.db
        .prepare(
          "SELECT record_json FROM relay_history WHERE status = 'submitted' AND inner_hash = ? ORDER BY seq DESC LIMIT 1"
        )
        .get(innerHash);
      return row ? (JSON.parse(String(row.record_json)) as RelayHistoryRecord) : undefined;
    }
    return this.state.history.find((r) => r.status === 'submitted' && r.innerHash === innerHash);
  }

  addHistory(record: RelayHistoryRecord): void {
    if (this.db) {
      this.db
        .prepare(
          'INSERT INTO relay_history (id, inner_hash, status, record_json) VALUES (?, ?, ?, ?)'
        )
        .run(record.id, record.innerHash, record.status, JSON.stringify(record));
      return;
    }

    this.state.history.unshift(record);
    if (this.state.history.length > MAX_HISTORY_RECORDS) {
      this.state.history = this.state.history.slice(0, MAX_HISTORY_RECORDS);
    }
    this.save();
  }

  getTotalTipsEarnedXlm(): number {
    if (this.db) {
      const row = this.db
        .prepare("SELECT value FROM relay_metrics WHERE key = 'totalTipsEarnedXlm'")
        .get();
      const val = row ? Number(row.value) : 0;
      return Math.round(val * 1e7) / 1e7;
    }
    return Math.round(this.state.totalTipsEarnedXlm * 1e7) / 1e7;
  }

  addTip(amountXlm: number): void {
    if (!Number.isFinite(amountXlm) || amountXlm <= 0) return;
    if (this.db) {
      const current = this.getTotalTipsEarnedXlm();
      const next = current + amountXlm;
      this.db
        .prepare(
          "INSERT INTO relay_metrics (key, value) VALUES ('totalTipsEarnedXlm', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
        )
        .run(next);
      return;
    }
    this.state.totalTipsEarnedXlm += amountXlm;
    this.save();
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }
}

export const relayStateStore = new RelayStateStore(process.env.VITEST ? null : config.dataFile);
