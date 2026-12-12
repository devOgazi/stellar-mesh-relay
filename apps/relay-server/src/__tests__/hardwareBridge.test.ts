import { describe, expect, it } from 'vitest';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { buildAndSignOfflinePayment, encodeBinaryFrames } from '@stellar-mesh/protocol';
import {
  BinaryFrameAccumulator,
  forwardPacketToRelay,
  parseBridgeLine,
} from '../hardwareBridge.js';

describe('Hardware bridge helpers', () => {
  it('parses SM1 SMS and SM1BIN binary bridge lines', () => {
    expect(parseBridgeLine('')).toBeNull();
    expect(parseBridgeLine('debug log line')).toBeNull();

    const sms = parseBridgeLine('  SM1:A1B2:1/2:Z:9F01:abc  ');
    expect(sms).toEqual({ type: 'sms', chunk: 'SM1:A1B2:1/2:Z:9F01:abc' });

    const payload = Uint8Array.from([0x53, 0x4d, 0x01, 0x00, 0x12, 0x34, 1, 1, 9, 0, 0]);
    const bin = parseBridgeLine(`SM1BIN:${Buffer.from(payload).toString('base64')}`);
    expect(bin?.type).toBe('binary');
    if (bin?.type === 'binary') {
      expect(Array.from(bin.frame)).toEqual(Array.from(payload));
    }
  });

  it('buffers out-of-order binary frames and forwards complete payload to /api/relay/binary-frames', async () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '8',
      sequence: '20',
      networkPassphrase: Networks.TESTNET,
    });

    const frames = encodeBinaryFrames(signed.xdr, 120);
    expect(frames.length).toBeGreaterThanOrEqual(2);

    const acc = new BinaryFrameAccumulator();
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(url),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      });
      return new Response(JSON.stringify({ status: 'relayed', smsReceipt: 'SM1:OK:1234' }), {
        status: 200,
      });
    }) as typeof fetch;

    const reversed = [...frames].reverse();
    for (let i = 0; i < reversed.length - 1; i++) {
      const partial = await forwardPacketToRelay(
        { type: 'binary', frame: reversed[i] },
        { relayUrl: 'http://localhost:4000', channel: 'lora', accumulator: acc, fetchFn: mockFetch }
      );
      expect(partial.status).toBe('partial');
      expect(calls).toHaveLength(0);
    }

    const done = await forwardPacketToRelay(
      { type: 'binary', frame: reversed[reversed.length - 1] },
      { relayUrl: 'http://localhost:4000', channel: 'lora', accumulator: acc, fetchFn: mockFetch }
    );
    expect(done.status).toBe('relayed');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://localhost:4000/api/relay/binary-frames');
    expect(calls[0].body.channel).toBe('lora');
    expect(calls[0].body.framesBase64).toHaveLength(frames.length);
  });
});
