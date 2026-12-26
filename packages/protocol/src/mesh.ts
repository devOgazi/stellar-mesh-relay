import { crc16HexString } from './crc16.js';

export interface MeshForwardEnvelope {
  hop: number;
  maxHops: number;
  innerPacket: string;
}

/**
 * Wraps an SM1 packet in a lightweight hop-tracked mesh forwarding envelope:
 * SM1FWD:<hop>/<maxHops>:<crc4>:<innerPacket>
 */
export function wrapMeshForwardPacket(innerPacket: string, hop = 0, maxHops = 3): string {
  if (hop < 0 || maxHops < 1 || hop > maxHops) {
    throw new Error(`Invalid hop parameters: ${hop}/${maxHops}`);
  }
  const clean = innerPacket.trim();
  const crc = crc16HexString(`${hop}/${maxHops}:${clean}`);
  return `SM1FWD:${hop}/${maxHops}:${crc}:${clean}`;
}

/**
 * Parses and CRC-verifies an SM1FWD mesh forwarding envelope.
 */
export function unwrapMeshForwardPacket(packet: string): MeshForwardEnvelope {
  const trimmed = packet.trim();
  if (!trimmed.startsWith('SM1FWD:')) {
    throw new Error('Invalid SM1FWD prefix');
  }
  const rest = trimmed.slice('SM1FWD:'.length);
  const firstColon = rest.indexOf(':');
  const secondColon = firstColon >= 0 ? rest.indexOf(':', firstColon + 1) : -1;
  if (firstColon < 0 || secondColon < 0) {
    throw new Error('Malformed SM1FWD header');
  }

  const hopPart = rest.slice(0, firstColon);
  const crc = rest.slice(firstColon + 1, secondColon);
  const innerPacket = rest.slice(secondColon + 1);

  const match = hopPart.match(/^(\d+)\/(\d+)$/);
  if (!match) {
    throw new Error('Invalid hop/maxHops in SM1FWD');
  }
  const hop = Number(match[1]);
  const maxHops = Number(match[2]);
  if (hop > maxHops || maxHops < 1) {
    throw new Error(`Out-of-range hop ${hop}/${maxHops}`);
  }

  const expectedCrc = crc16HexString(`${hop}/${maxHops}:${innerPacket}`);
  if (crc.toUpperCase() !== expectedCrc) {
    throw new Error(`SM1FWD CRC16 mismatch (expected ${expectedCrc}, got ${crc})`);
  }

  return { hop, maxHops, innerPacket };
}

/**
 * Store-and-forward deduplication cache for BLE/LoRa mesh nodes to prevent broadcast storms.
 */
export class MeshForwardCache {
  private seen = new Map<string, number>();

  constructor(
    private readonly ttlMs = 30 * 60 * 1000,
    private readonly maxEntries = 1024
  ) {}

  prune(now = Date.now()): void {
    for (const [key, expiresAt] of this.seen.entries()) {
      if (now >= expiresAt) {
        this.seen.delete(key);
      }
    }
    while (this.seen.size > this.maxEntries) {
      const oldestKey = this.seen.keys().next().value;
      if (oldestKey === undefined) break;
      this.seen.delete(oldestKey);
    }
  }

  /**
   * Returns true if this packet key has not been seen within TTL and hop < maxHops.
   */
  shouldForward(packetKey: string, hop = 0, maxHops = 3, now = Date.now()): boolean {
    this.prune(now);
    if (hop >= maxHops) return false;
    const existing = this.seen.get(packetKey);
    if (existing !== undefined && now < existing) {
      return false;
    }
    this.seen.set(packetKey, now + this.ttlMs);
    return true;
  }

  size(): number {
    return this.seen.size;
  }
}
