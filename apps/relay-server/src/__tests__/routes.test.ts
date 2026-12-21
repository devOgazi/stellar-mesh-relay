import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Asset,
  Keypair,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { buildAndSignOfflinePayment, encodeSmsChunks } from '@stellar-mesh/protocol';
import { createApp } from '../app.js';
import { config } from '../config.js';
import { relayStateStore } from '../storage.js';

let server: http.Server;
let baseUrl: string;

beforeAll(async () => {
  server = http.createServer(createApp());
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

describe('Relay server HTTP routes', () => {
  it('GET /health returns ok, network, and relayer public key', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; network: string; relayer: string };
    expect(body).toEqual({
      ok: true,
      network: config.network,
      relayer: config.relayerPublicKey,
    });
  });

  it('POST /api/relay/inspect decodes valid custom-asset tx, flags tampered XDR, and rejects bad input', async () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const issuer = Keypair.random();

    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      assetCode: 'USDC',
      assetIssuer: issuer.publicKey(),
      amountXlm: '15.0000000',
      relayerPublicKey: config.relayerPublicKey,
      tipXlm: '0.0500000',
      sequence: '100',
      networkPassphrase: config.networkPassphrase,
    });

    const okRes = await fetch(`${baseUrl}/api/relay/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ xdr: signed.xdr }),
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as {
      inspection: { validSignature: boolean; operations: Array<{ asset?: string }> };
      relayerTipXlm: number;
      meetsMinTip: boolean;
      alreadyRelayed: boolean;
    };
    expect(okBody.inspection.validSignature).toBe(true);
    expect(okBody.inspection.operations[0].asset).toBe(`USDC:${issuer.publicKey()}`);
    expect(okBody.relayerTipXlm).toBeCloseTo(0.05, 6);
    expect(okBody.meetsMinTip).toBe(true);
    expect(okBody.alreadyRelayed).toBe(false);

    // Tamper recipient while keeping original signature
    const origTx = TransactionBuilder.fromXDR(signed.xdr, config.networkPassphrase) as Transaction;
    const attacker = Keypair.random();
    const tamperedTx = new TransactionBuilder(
      {
        accountId: () => origTx.source,
        sequenceNumber: () => (BigInt(origTx.sequence) - 1n).toString(),
        incrementSequenceNumber: () => {},
      },
      { fee: origTx.fee, networkPassphrase: config.networkPassphrase }
    )
      .addOperation(
        Operation.payment({
          destination: attacker.publicKey(),
          asset: Asset.native(),
          amount: '15',
        })
      )
      .setTimeout(86400)
      .build();
    tamperedTx.signatures.push(...origTx.signatures);

    const tamperRes = await fetch(`${baseUrl}/api/relay/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ xdr: tamperedTx.toEnvelope().toXDR('base64') }),
    });
    expect(tamperRes.status).toBe(200);
    const tamperBody = (await tamperRes.json()) as {
      inspection: { validSignature: boolean };
    };
    expect(tamperBody.inspection.validSignature).toBe(false);

    const missingRes = await fetch(`${baseUrl}/api/relay/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(missingRes.status).toBe(400);
  });

  it('POST /api/relay/chunk buffers partial chunks and rejects corrupted CRC', async () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '5',
      sequence: '200',
      networkPassphrase: Networks.TESTNET,
    });

    const { chunks, txId } = encodeSmsChunks(signed.xdr, 160);
    expect(chunks.length).toBeGreaterThanOrEqual(2);

    const partialRes = await fetch(`${baseUrl}/api/relay/chunk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chunk: chunks[0], channel: 'sms', from: 'route-test' }),
    });
    expect(partialRes.status).toBe(200);
    expect(await partialRes.json()).toEqual({
      status: 'partial',
      txId,
      received: 1,
      total: chunks.length,
    });

    const badChunk = chunks[0].slice(0, -1) + (chunks[0].endsWith('A') ? 'B' : 'A');
    const badRes = await fetch(`${baseUrl}/api/relay/chunk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chunk: badChunk }),
    });
    expect(badRes.status).toBe(400);
  });

  it('POST /api/relay/xdr returns deduplicated cached receipt when innerHash was already submitted', async () => {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '8',
      sequence: '300',
      networkPassphrase: config.networkPassphrase,
    });

    relayStateStore.addHistory({
      id: 'dedup-test-1',
      timestamp: new Date().toISOString(),
      channel: 'sms',
      source: sender.publicKey(),
      innerHash: signed.txHash,
      feeBumpHash: 'abcdef1234567890abcdef1234567890',
      ledger: 987654,
      feeChargedStroops: '200',
      tipXlm: '0.05',
      status: 'submitted',
      explorerUrl: 'https://stellar.expert/explorer/testnet/tx/abcdef1234567890abcdef1234567890',
    });

    const res = await fetch(`${baseUrl}/api/relay/xdr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ xdr: signed.xdr, channel: 'sms' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      ok: boolean;
      deduplicated: boolean;
      smsReceipt: string;
      ledger: number;
    };
    expect(body.status).toBe('relayed');
    expect(body.ok).toBe(true);
    expect(body.deduplicated).toBe(true);
    expect(body.ledger).toBe(987654);
    expect(body.smsReceipt).toBe('SM1:OK:abcdef123456:987654:200');
  });

  it('POST /api/sms/twilio and /api/sms/africastalking handle SM1:SYNC and partial chunks', async () => {
    const twilioRes = await fetch(`${baseUrl}/api/sms/twilio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ Body: 'SM1:SYNC:not-a-key', From: '+15550001111' }).toString(),
    });
    expect(twilioRes.status).toBe(200);
    const twiml = await twilioRes.text();
    expect(twiml).toContain('<Message>SM1:ERR:BAD_ADDR</Message>');

    const sender = Keypair.random();
    const recipient = Keypair.random();
    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '3',
      sequence: '400',
      networkPassphrase: Networks.TESTNET,
    });
    const { chunks, txId } = encodeSmsChunks(signed.xdr, 160);

    const atRes = await fetch(`${baseUrl}/api/sms/africastalking`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: chunks[0], from: '+254700000000' }),
    });
    expect(atRes.status).toBe(200);
    const atBody = (await atRes.json()) as { ok: boolean; reply: string };
    expect(atBody.ok).toBe(true);
    expect(atBody.reply).toBe(`SM1:ACK:${txId}:1/${chunks.length}`);
  });
});
