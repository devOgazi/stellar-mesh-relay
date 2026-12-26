import type { TransportChannel } from '@stellar-mesh/protocol';

export const RELAY_BASE_URL =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_RELAY_URL ||
  'http://localhost:4000';

export interface RelayInfoResponse {
  network: 'testnet' | 'public';
  networkPassphrase: string;
  horizonUrl: string;
  relayerPublicKey: string;
  relayerBalanceXlm: string;
  relayerExists: boolean;
  minTipXlm: number;
  feeBumpMaxFeeStroops: string;
  totalTipsEarnedXlm: number;
  sorobanContractId?: string | null;
  sorobanRpcUrl?: string;
  pendingChunks: Array<{
    txId: string;
    receivedCount: number;
    total: number;
    channel: TransportChannel;
    from?: string;
    updatedAt: number;
  }>;
}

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

export async function fetchRelayInfo(): Promise<RelayInfoResponse> {
  const res = await fetch(`${RELAY_BASE_URL}/api/relay/info`);
  if (!res.ok) throw new Error(`Relay info failed (${res.status})`);
  return res.json();
}

export async function fetchRelayHistory(): Promise<{
  history: RelayHistoryRecord[];
  pendingChunks: RelayInfoResponse['pendingChunks'];
}> {
  const res = await fetch(`${RELAY_BASE_URL}/api/relay/history`);
  if (!res.ok) throw new Error(`Relay history failed (${res.status})`);
  return res.json();
}

export async function syncAccount(publicKey: string): Promise<{
  exists: boolean;
  sequence: string;
  xlmBalance: string;
}> {
  const res = await fetch(`${RELAY_BASE_URL}/api/relay/sync-account`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ publicKey }),
  });
  if (!res.ok) throw new Error(`Account sync failed (${res.status})`);
  return res.json();
}

export async function fundTestnet(publicKey: string): Promise<{
  funded: boolean;
  sequence: string;
  xlmBalance: string;
}> {
  const res = await fetch(`${RELAY_BASE_URL}/api/relay/fund-testnet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ publicKey }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Friendbot failed (${res.status})`);
  }
  return res.json();
}

export async function sendRelayChunk(
  chunk: string,
  channel: TransportChannel = 'sms',
  from = 'web-simulator'
): Promise<Record<string, unknown>> {
  const res = await fetch(`${RELAY_BASE_URL}/api/relay/chunk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chunk, channel, from }),
  });
  const data = await res.json();
  if (!res.ok && res.status !== 422) {
    throw new Error(data.error || `Chunk failed (${res.status})`);
  }
  return data;
}

export async function sendBinaryFramesToRelay(
  frames: Uint8Array[],
  channel: TransportChannel = 'ble',
  from = 'web-ble'
): Promise<Record<string, unknown>> {
  const framesBase64 = frames.map((f) => {
    let bin = '';
    for (let i = 0; i < f.length; i++) bin += String.fromCharCode(f[i]);
    return btoa(bin);
  });
  const res = await fetch(`${RELAY_BASE_URL}/api/relay/binary-frames`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ framesBase64, channel, from }),
  });
  const data = await res.json();
  if (!res.ok && res.status !== 422) {
    throw new Error(data.error || `Binary frame relay failed (${res.status})`);
  }
  return data;
}

export async function sendRawXdrToRelay(
  xdr: string,
  channel: TransportChannel = 'api',
  from = 'tamper-lab'
): Promise<Record<string, unknown>> {
  const res = await fetch(`${RELAY_BASE_URL}/api/relay/xdr`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ xdr, channel, from }),
  });
  const data = await res.json();
  return { httpStatus: res.status, ...data };
}

export async function testTwilioWebhook(Body: string, From = '+15550109999'): Promise<string> {
  const params = new URLSearchParams({ Body, From });
  const res = await fetch(`${RELAY_BASE_URL}/api/sms/twilio`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  return res.text();
}

export interface OnChainRelayerInfo {
  address: string;
  smsGateway: string;
  minTipStroops: string;
  region: string;
  relaysCompleted: number;
  verifiedRelays?: number;
  lastActiveLedger?: number;
  active: boolean;
}

export interface RelayRegistryResponse {
  enabled: boolean;
  contractId: string | null;
  rpcUrl: string;
  relayers: OnChainRelayerInfo[];
  error?: string;
}

export async function fetchRelayerRegistry(): Promise<RelayRegistryResponse> {
  const res = await fetch(`${RELAY_BASE_URL}/api/relay/registry`);
  if (!res.ok) throw new Error(`Registry fetch failed (${res.status})`);
  return res.json();
}

export function getRelayWsUrl(): string {
  return RELAY_BASE_URL.replace(/^http/, 'ws') + '/ws';
}
