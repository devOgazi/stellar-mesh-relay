export type ParsedBridgePacket =
  { type: 'sms'; chunk: string } | { type: 'binary'; frame: Uint8Array };

export function parseBridgeLine(line: string): ParsedBridgePacket | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('SM1BIN:')) {
    const b64 = trimmed.slice('SM1BIN:'.length).trim();
    if (!b64) return null;
    const frame = Uint8Array.from(Buffer.from(b64, 'base64'));
    return { type: 'binary', frame };
  }

  if (trimmed.startsWith('SM1:')) {
    return { type: 'sms', chunk: trimmed };
  }

  return null;
}

interface PendingBinaryEntry {
  txId: string;
  total: number;
  frames: Map<number, Uint8Array>;
  updatedAt: number;
}

const TTL_MS = 30 * 60 * 1000;

export class BinaryFrameAccumulator {
  private entries = new Map<string, PendingBinaryEntry>();

  pruneExpired(): void {
    const now = Date.now();
    for (const [key, entry] of this.entries.entries()) {
      if (now - entry.updatedAt > TTL_MS) {
        this.entries.delete(key);
      }
    }
  }

  addFrame(frame: Uint8Array): {
    txId: string;
    receivedCount: number;
    total: number;
    complete: boolean;
    frames?: Uint8Array[];
  } {
    this.pruneExpired();

    if (frame.length < 11) {
      throw new Error('Binary frame too short (minimum 11 bytes)');
    }
    if (frame[0] !== 0x53 || frame[1] !== 0x4d) {
      throw new Error('Invalid StellarMesh binary magic header');
    }
    if (frame[2] !== 0x01) {
      throw new Error(`Unsupported binary frame version: ${frame[2]}`);
    }

    const txId = ((frame[4] << 8) | frame[5]).toString(16).toUpperCase().padStart(4, '0');
    const index = frame[6];
    const total = frame[7];

    if (total < 1 || index < 1 || index > total) {
      throw new Error(`Invalid binary frame index ${index}/${total}`);
    }

    let entry = this.entries.get(txId);
    if (!entry) {
      entry = {
        txId,
        total,
        frames: new Map(),
        updatedAt: Date.now(),
      };
      this.entries.set(txId, entry);
    }

    entry.frames.set(index, frame);
    entry.updatedAt = Date.now();

    const receivedCount = entry.frames.size;
    if (receivedCount < entry.total) {
      return {
        txId,
        receivedCount,
        total: entry.total,
        complete: false,
      };
    }

    const orderedFrames: Uint8Array[] = [];
    for (let i = 1; i <= entry.total; i++) {
      const f = entry.frames.get(i);
      if (!f) {
        throw new Error(`Missing binary frame ${i}/${entry.total}`);
      }
      orderedFrames.push(f);
    }
    this.entries.delete(txId);

    return {
      txId,
      receivedCount,
      total: entry.total,
      complete: true,
      frames: orderedFrames,
    };
  }
}

export async function forwardPacketToRelay(
  packet: ParsedBridgePacket,
  opts: {
    relayUrl: string;
    channel: 'lora' | 'ble';
    from?: string;
    accumulator?: BinaryFrameAccumulator;
    fetchFn?: typeof fetch;
  }
): Promise<Record<string, unknown>> {
  const baseUrl = opts.relayUrl.replace(/\/$/, '');
  const fetchImpl = opts.fetchFn ?? fetch;
  const from = opts.from ?? `${opts.channel}-hardware-bridge`;

  if (packet.type === 'sms') {
    const res = await fetchImpl(`${baseUrl}/api/relay/chunk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chunk: packet.chunk,
        channel: opts.channel,
        from,
      }),
    });
    return (await res.json()) as Record<string, unknown>;
  }

  const acc = opts.accumulator ?? new BinaryFrameAccumulator();
  const state = acc.addFrame(packet.frame);
  if (!state.complete || !state.frames) {
    return {
      status: 'partial',
      txId: state.txId,
      received: state.receivedCount,
      total: state.total,
    };
  }

  const framesBase64 = state.frames.map((f) => Buffer.from(f).toString('base64'));
  const res = await fetchImpl(`${baseUrl}/api/relay/binary-frames`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      framesBase64,
      channel: opts.channel,
      from,
    }),
  });
  return (await res.json()) as Record<string, unknown>;
}
