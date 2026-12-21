import pako from 'pako';
import { crc16, crc16Hex, crc16HexString } from './crc16.js';
import type {
  AccountSyncReply,
  BinaryFrame,
  CompressionStats,
  RelayReceipt,
  SmsChunk,
} from './types.js';

const GSM7_SAFE_REGEX = /^[A-Za-z0-9\-_:/]+$/;
const FRAME_MAGIC = 0x534d; // 'SM'
const FRAME_VERSION = 1;

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.trim();
  const binStr = atob(clean);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(b64url: string): Uint8Array {
  let b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) {
    b64 += '=';
  }
  return base64ToBytes(b64);
}

/**
 * Compresses raw Stellar XDR bytes with deflateRaw, automatically falling back
 * to uncompressed bytes if deflate does not reduce size.
 */
export function compressXdr(base64Xdr: string): {
  bytes: Uint8Array;
  compressed: boolean;
  stats: Omit<CompressionStats, 'smsSegments' | 'maxSegmentChars'>;
} {
  const rawBytes = base64ToBytes(base64Xdr);
  const deflated = pako.deflateRaw(rawBytes, { level: 9 });
  const compressed = deflated.length < rawBytes.length;
  const bytes = compressed ? deflated : rawBytes;
  const savingsPercent =
    rawBytes.length > 0
      ? Math.round(((rawBytes.length - bytes.length) / rawBytes.length) * 1000) / 10
      : 0;

  return {
    bytes,
    compressed,
    stats: {
      rawXdrBytes: rawBytes.length,
      rawBase64Chars: base64Xdr.trim().length,
      encodedBytes: bytes.length,
      compressed,
      savingsPercent,
    },
  };
}

export function decompressXdr(bytes: Uint8Array, compressed: boolean): string {
  const raw = compressed ? pako.inflateRaw(bytes) : bytes;
  return bytesToBase64(raw);
}

/**
 * Encodes a signed Stellar XDR into 100% GSM-7 safe SMS chunks (<= maxSmsLen chars each).
 * Wire format: SM1:<txId4>:<idx>/<total>:<Z|R>:<crc4>:<b64url>
 */
export function encodeSmsChunks(
  base64Xdr: string,
  maxSmsLen = 160
): {
  chunks: string[];
  txId: string;
  stats: CompressionStats;
} {
  const { bytes, compressed, stats: compStats } = compressXdr(base64Xdr);
  const b64url = bytesToBase64Url(bytes);
  const txId = crc16Hex(bytes);
  const flag = compressed ? 'Z' : 'R';

  // Compute total chunks iteratively so header length accounts for digit count
  let total = 1;
  while (true) {
    const sampleHeader = `SM1:${txId}:${total}/${total}:${flag}:0000:`;
    const maxPayloadLen = maxSmsLen - sampleHeader.length;
    if (maxPayloadLen <= 8) {
      throw new Error(`maxSmsLen (${maxSmsLen}) is too small for SM1 header`);
    }
    const needed = Math.max(1, Math.ceil(b64url.length / maxPayloadLen));
    if (needed <= total) {
      total = needed;
      break;
    }
    total = needed;
  }

  const chunks: string[] = [];
  const sampleHeader = `SM1:${txId}:${total}/${total}:${flag}:0000:`;
  const chunkPayloadSize = maxSmsLen - sampleHeader.length;

  for (let i = 0; i < total; i++) {
    const idx = i + 1;
    const payload = b64url.slice(i * chunkPayloadSize, (i + 1) * chunkPayloadSize);
    const metaForCrc = `${txId}:${idx}/${total}:${flag}:${payload}`;
    const crc = crc16HexString(metaForCrc);
    const chunk = `SM1:${txId}:${idx}/${total}:${flag}:${crc}:${payload}`;
    if (chunk.length > maxSmsLen) {
      throw new Error(`Chunk ${idx} exceeded maxSmsLen (${chunk.length} > ${maxSmsLen})`);
    }
    if (!GSM7_SAFE_REGEX.test(chunk)) {
      throw new Error(`Chunk ${idx} contains non-GSM-7 characters`);
    }
    chunks.push(chunk);
  }

  return {
    chunks,
    txId,
    stats: {
      ...compStats,
      smsSegments: chunks.length,
      maxSegmentChars: Math.max(...chunks.map((c) => c.length)),
    },
  };
}

export function isGsm7Safe(text: string): boolean {
  return GSM7_SAFE_REGEX.test(text);
}

/**
 * Parses and CRC-verifies a single SM1 SMS chunk.
 */
export function parseSmsChunk(text: string): SmsChunk {
  const trimmed = text.trim();
  const parts = trimmed.split(':');
  if (parts.length !== 6 || parts[0] !== 'SM1') {
    throw new Error('Invalid SM1 chunk header');
  }

  const [, txId, idxTotal, flag, crc, payload] = parts;
  if (!/^[0-9A-Fa-f]{4}$/.test(txId)) {
    throw new Error('Invalid txId in SM1 chunk');
  }

  const match = idxTotal.match(/^(\d+)\/(\d+)$/);
  if (!match) {
    throw new Error('Invalid index/total in SM1 chunk');
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (index < 1 || total < 1 || index > total) {
    throw new Error(`Out-of-range chunk index ${index}/${total}`);
  }

  if (flag !== 'Z' && flag !== 'R') {
    throw new Error(`Invalid compression flag: ${flag}`);
  }

  const expectedCrc = crc16HexString(`${txId.toUpperCase()}:${index}/${total}:${flag}:${payload}`);
  if (crc.toUpperCase() !== expectedCrc) {
    throw new Error(
      `CRC16 mismatch on chunk ${index}/${total} (expected ${expectedCrc}, got ${crc})`
    );
  }

  return {
    version: 'SM1',
    txId: txId.toUpperCase(),
    index,
    total,
    compressed: flag === 'Z',
    crc: crc.toUpperCase(),
    payload,
    raw: trimmed,
  };
}

/**
 * Reassembles out-of-order SM1 chunks into the original Base64 Stellar XDR.
 */
export function reassembleSmsChunks(chunks: SmsChunk[]): string {
  if (chunks.length === 0) {
    throw new Error('No chunks provided');
  }
  const first = chunks[0];
  const byIndex = new Map<number, SmsChunk>();

  for (const c of chunks) {
    if (c.txId !== first.txId) {
      throw new Error(`Mismatched txId: expected ${first.txId}, got ${c.txId}`);
    }
    if (c.total !== first.total) {
      throw new Error(`Mismatched total count: expected ${first.total}, got ${c.total}`);
    }
    if (c.compressed !== first.compressed) {
      throw new Error('Mismatched compression flag across chunks');
    }
    byIndex.set(c.index, c);
  }

  if (byIndex.size !== first.total) {
    throw new Error(`Incomplete chunks: have ${byIndex.size} of ${first.total}`);
  }

  let combinedB64Url = '';
  for (let i = 1; i <= first.total; i++) {
    const chunk = byIndex.get(i);
    if (!chunk) {
      throw new Error(`Missing chunk ${i}/${first.total}`);
    }
    combinedB64Url += chunk.payload;
  }

  const bytes = base64UrlToBytes(combinedB64Url);
  return decompressXdr(bytes, first.compressed);
}

/**
 * Encodes a signed Stellar XDR into compact binary frames for BLE GATT or LoRa Radio.
 * Frame layout:
 * [0..1] magic (0x53, 0x4D = 'SM')
 * [2]    version (0x01)
 * [3]    flags (bit 0 = compressed)
 * [4..5] txId (2 bytes, CRC16 of compressed payload)
 * [6]    index (1-based)
 * [7]    total
 * [8..N-3] payload bytes
 * [N-2..N-1] CRC16-CCITT over bytes [0..N-3]
 */
export function encodeBinaryFrames(base64Xdr: string, maxFrameBytes = 200): Uint8Array[] {
  const { bytes, compressed } = compressXdr(base64Xdr);
  const txIdNum = crc16(bytes);
  const overhead = 8 + 2; // 8-byte header + 2-byte trailing CRC16
  const maxPayload = maxFrameBytes - overhead;
  if (maxPayload < 16) {
    throw new Error(`maxFrameBytes (${maxFrameBytes}) too small`);
  }

  const total = Math.max(1, Math.ceil(bytes.length / maxPayload));
  if (total > 255) {
    throw new Error('Payload too large for 8-bit frame index');
  }

  const frames: Uint8Array[] = [];
  for (let i = 0; i < total; i++) {
    const slice = bytes.slice(i * maxPayload, (i + 1) * maxPayload);
    const frame = new Uint8Array(8 + slice.length + 2);
    frame[0] = (FRAME_MAGIC >> 8) & 0xff;
    frame[1] = FRAME_MAGIC & 0xff;
    frame[2] = FRAME_VERSION;
    frame[3] = compressed ? 0x01 : 0x00;
    frame[4] = (txIdNum >> 8) & 0xff;
    frame[5] = txIdNum & 0xff;
    frame[6] = i + 1;
    frame[7] = total;
    frame.set(slice, 8);

    const frameCrc = crc16(frame.subarray(0, 8 + slice.length));
    frame[8 + slice.length] = (frameCrc >> 8) & 0xff;
    frame[8 + slice.length + 1] = frameCrc & 0xff;
    frames.push(frame);
  }

  return frames;
}

export function parseBinaryFrame(frame: Uint8Array): BinaryFrame {
  if (frame.length < 11) {
    throw new Error('Binary frame too short');
  }
  const magic = (frame[0] << 8) | frame[1];
  if (magic !== FRAME_MAGIC) {
    throw new Error('Invalid binary frame magic');
  }
  const version = frame[2];
  if (version !== FRAME_VERSION) {
    throw new Error(`Unsupported binary frame version ${version}`);
  }
  const flags = frame[3];
  const txIdBytes = frame.slice(4, 6);
  const txId =
    txIdBytes[0].toString(16).toUpperCase().padStart(2, '0') +
    txIdBytes[1].toString(16).toUpperCase().padStart(2, '0');
  const index = frame[6];
  const total = frame[7];
  if (index < 1 || total < 1 || index > total) {
    throw new Error(`Out-of-range binary frame index ${index}/${total}`);
  }
  const payload = frame.slice(8, frame.length - 2);
  const crc = (frame[frame.length - 2] << 8) | frame[frame.length - 1];
  const expected = crc16(frame.subarray(0, frame.length - 2));
  if (crc !== expected) {
    throw new Error(`Binary frame CRC mismatch (expected ${expected}, got ${crc})`);
  }
  return {
    magic,
    version,
    flags,
    txIdBytes,
    txId,
    index,
    total,
    payload,
    crc,
  };
}

export function decodeBinaryFrames(frames: Uint8Array[]): string {
  const parsed = frames.map(parseBinaryFrame);
  if (parsed.length === 0) {
    throw new Error('No binary frames provided');
  }
  const first = parsed[0];
  const byIndex = new Map<number, BinaryFrame>();
  for (const f of parsed) {
    if (f.txId !== first.txId || f.total !== first.total || f.flags !== first.flags) {
      throw new Error('Mismatched binary frame metadata');
    }
    byIndex.set(f.index, f);
  }
  if (byIndex.size !== first.total) {
    throw new Error(`Incomplete binary frames: ${byIndex.size}/${first.total}`);
  }

  const parts: Uint8Array[] = [];
  let totalLen = 0;
  for (let i = 1; i <= first.total; i++) {
    const f = byIndex.get(i);
    if (!f) throw new Error(`Missing binary frame ${i}/${first.total}`);
    parts.push(f.payload);
    totalLen += f.payload.length;
  }

  const combined = new Uint8Array(totalLen);
  let offset = 0;
  for (const p of parts) {
    combined.set(p, offset);
    offset += p.length;
  }

  return decompressXdr(combined, (first.flags & 0x01) !== 0);
}

export function formatReceiptSms(receipt: RelayReceipt): string {
  if (receipt.ok && receipt.txHash) {
    const shortHash = receipt.txHash.slice(0, 12);
    return `SM1:OK:${shortHash}:${receipt.ledger ?? 0}:${receipt.feeChargedStroops ?? '0'}`;
  }
  const code = (receipt.errorCode ?? 'UNKNOWN').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48);
  return `SM1:ERR:${code}`;
}

export function parseReceiptSms(text: string): RelayReceipt {
  const parts = text.trim().split(':');
  if (parts[0] !== 'SM1') {
    throw new Error('Invalid SM1 receipt');
  }
  if (parts[1] === 'OK') {
    return {
      ok: true,
      txHash: parts[2],
      ledger: Number(parts[3] ?? 0),
      feeChargedStroops: parts[4] ?? '0',
    };
  }
  if (parts[1] === 'ERR') {
    return {
      ok: false,
      errorCode: parts[2] ?? 'UNKNOWN',
    };
  }
  throw new Error('Unknown SM1 receipt type');
}

const STELLAR_PUBLIC_KEY_REGEX = /^G[A-Z2-7]{55}$/;

export function formatSyncRequestSms(publicKey: string): string {
  const pub = publicKey.trim();
  if (!STELLAR_PUBLIC_KEY_REGEX.test(pub)) {
    throw new Error('Invalid Stellar public key for SM1:SYNC request');
  }
  return `SM1:SYNC:${pub}`;
}

export function parseSyncRequestSms(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('SM1:SYNC:')) {
    throw new Error('Invalid SM1:SYNC request');
  }
  const pub = trimmed.slice('SM1:SYNC:'.length).trim();
  if (!STELLAR_PUBLIC_KEY_REGEX.test(pub)) {
    throw new Error('Invalid Stellar public key in SM1:SYNC request');
  }
  return pub;
}

export function formatSyncReplySms(reply: AccountSyncReply): string {
  return `SM1:SYNC:${reply.exists ? '1' : '0'}:${reply.sequence}:${reply.xlmBalance}`;
}

export function parseSyncReplySms(text: string): AccountSyncReply {
  const parts = text.trim().split(':');
  if (parts.length !== 5 || parts[0] !== 'SM1' || parts[1] !== 'SYNC') {
    throw new Error('Invalid SM1:SYNC reply');
  }
  const [, , existsFlag, sequence, xlmBalance] = parts;
  if (existsFlag !== '0' && existsFlag !== '1') {
    throw new Error(`Invalid exists flag in SM1:SYNC reply: ${existsFlag}`);
  }
  if (!/^\d+$/.test(sequence)) {
    throw new Error(`Invalid sequence in SM1:SYNC reply: ${sequence}`);
  }
  if (!/^\d+(\.\d+)?$/.test(xlmBalance)) {
    throw new Error(`Invalid balance in SM1:SYNC reply: ${xlmBalance}`);
  }
  return {
    exists: existsFlag === '1',
    sequence,
    xlmBalance,
  };
}
