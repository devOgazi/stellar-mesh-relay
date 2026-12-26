import { useEffect, useRef, useState } from 'react';
import { Activity, ExternalLink, MessageSquareCode, Radio, RefreshCw, Usb } from 'lucide-react';
import {
  fetchRelayHistory,
  fetchRelayerRegistry,
  getRelayWsUrl,
  sendRelayChunk,
  testTwilioWebhook,
  type RelayHistoryRecord,
  type RelayInfoResponse,
  type RelayRegistryResponse,
} from '../lib/api';
import { isWebSerialSupported, listenLoraSerialBridge } from '../lib/loraTransport';

interface RelayerConsoleProps {
  relayInfo: RelayInfoResponse | null;
  onRefreshRelay: () => void;
}

export function RelayerConsole({ relayInfo, onRefreshRelay }: RelayerConsoleProps) {
  const [history, setHistory] = useState<RelayHistoryRecord[]>([]);
  const [pendingChunks, setPendingChunks] = useState<RelayInfoResponse['pendingChunks']>([]);
  const [registry, setRegistry] = useState<RelayRegistryResponse | null>(null);
  const [wsEvents, setWsEvents] = useState<string[]>([]);
  const [manualSms, setManualSms] = useState('');
  const [webhookReply, setWebhookReply] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [usbListening, setUsbListening] = useState(false);
  const usbAbortRef = useRef<AbortController | null>(null);

  async function loadHistory() {
    try {
      const res = await fetchRelayHistory();
      setHistory(res.history);
      setPendingChunks(res.pendingChunks);
    } catch {
      // ignore if server offline
    }
  }

  async function loadRegistry() {
    try {
      const res = await fetchRelayerRegistry();
      setRegistry(res);
    } catch {
      // ignore if server offline
    }
  }

  useEffect(() => {
    void loadHistory();
    void loadRegistry();
    const ws = new WebSocket(getRelayWsUrl());
    ws.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data) as { type: string; timestamp: string; data: unknown };
        setWsEvents((prev) =>
          [
            `[${parsed.timestamp.slice(11, 19)}] ${parsed.type}: ${JSON.stringify(parsed.data)}`,
            ...prev,
          ].slice(0, 25)
        );
        if (
          parsed.type === 'chunk_received' ||
          parsed.type === 'tx_submitted' ||
          parsed.type === 'tx_failed'
        ) {
          void loadHistory();
          if (parsed.type !== 'chunk_received') {
            onRefreshRelay();
          }
        }
      } catch {
        // ignore
      }
    };
    return () => {
      ws.close();
      usbAbortRef.current?.abort();
    };
  }, [onRefreshRelay]);

  async function toggleUsbLoraReceiver() {
    if (usbListening) {
      usbAbortRef.current?.abort();
      usbAbortRef.current = null;
      setUsbListening(false);
      return;
    }
    setError(null);
    const controller = new AbortController();
    usbAbortRef.current = controller;
    setUsbListening(true);
    try {
      await listenLoraSerialBridge((line) => {
        if (!line.startsWith('SM1:')) return;
        void sendRelayChunk(line, 'lora', 'usb-lora-bridge')
          .then((res) => {
            setWebhookReply(JSON.stringify(res, null, 2));
            void loadHistory();
            onRefreshRelay();
          })
          .catch((err) => setError((err as Error).message));
      }, controller.signal);
    } catch (err) {
      if (!controller.signal.aborted) {
        setError((err as Error).message);
      }
    } finally {
      setUsbListening(false);
    }
  }

  async function handleSubmitManualSms(asTwilio: boolean) {
    setError(null);
    setWebhookReply(null);
    const lines = manualSms
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;

    try {
      if (asTwilio) {
        let lastXml = '';
        for (const line of lines) {
          lastXml = await testTwilioWebhook(line);
        }
        setWebhookReply(lastXml);
      } else {
        let lastJson: Record<string, unknown> = {};
        for (const line of lines) {
          lastJson = await sendRelayChunk(line, 'sms', 'manual-console');
        }
        setWebhookReply(JSON.stringify(lastJson, null, 2));
      }
      void loadHistory();
      onRefreshRelay();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="text-[11px] text-slate-400">Relayer Network</div>
          <div className="mt-1 text-lg font-semibold uppercase text-emerald-400">
            {relayInfo?.network ?? 'offline'}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="text-[11px] text-slate-400">Relayer Gas Balance</div>
          <div className="mt-1 font-mono text-lg font-semibold text-white">
            {relayInfo?.relayerBalanceXlm ?? '0'} XLM
          </div>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="text-[11px] text-slate-400">Total Tips Earned</div>
          <div className="mt-1 font-mono text-lg font-semibold text-indigo-400">
            {relayInfo?.totalTipsEarnedXlm ?? 0} XLM
          </div>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="text-[11px] text-slate-400">Relayed Transactions</div>
          <div className="mt-1 font-mono text-lg font-semibold text-white">{history.length}</div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* MANUAL SMS / TWILIO INGEST */}
        <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <MessageSquareCode className="h-4 w-4 text-indigo-400" />
            SMS / Twilio Webhook Ingest
          </div>
          <p className="text-xs text-slate-400">
            Paste one or more <code className="text-emerald-300">SM1:...</code> SMS segments (one
            per line) or <code className="text-emerald-300">SM1:SYNC:G...</code> to test the live
            relayer &amp; TwiML webhook.
          </p>
          <textarea
            rows={4}
            value={manualSms}
            onChange={(e) => setManualSms(e.target.value)}
            placeholder={'SM1:A1B2:1/2:Z:9F01:...\nSM1:A1B2:2/2:Z:4C22:...'}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-xs text-emerald-300 focus:border-indigo-500 focus:outline-none"
          />
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => handleSubmitManualSms(false)}
              className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
            >
              Submit to /api/relay/chunk
            </button>
            <button
              onClick={() => handleSubmitManualSms(true)}
              className="rounded-xl border border-slate-700 px-4 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800"
            >
              Test Twilio TwiML Webhook
            </button>
            <button
              onClick={toggleUsbLoraReceiver}
              disabled={!isWebSerialSupported() && !usbListening}
              title={
                isWebSerialSupported()
                  ? 'Connect USB LoRa transceiver to auto-relay SM1 packets'
                  : 'Web Serial requires Chrome/Edge on desktop'
              }
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                usbListening
                  ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-700 text-slate-200 hover:bg-slate-800 disabled:opacity-40'
              }`}
            >
              <Usb className="h-3.5 w-3.5" />
              {usbListening ? 'Listening USB LoRa (Stop)' : 'Connect USB LoRa Receiver'}
            </button>
          </div>
          {error && <div className="text-xs text-rose-400">{error}</div>}
          {webhookReply && (
            <pre className="overflow-x-auto rounded-xl bg-slate-950 p-3 font-mono text-[11px] text-slate-300">
              {webhookReply}
            </pre>
          )}
        </div>

        {/* LIVE WEBSOCKET TELEMETRY */}
        <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Activity className="h-4 w-4 text-emerald-400" />
              Live Relayer Telemetry
            </div>
            <Radio className="h-4 w-4 animate-pulse text-emerald-400" />
          </div>
          <div className="h-56 overflow-y-auto rounded-xl bg-slate-950 p-3 font-mono text-[11px] text-slate-300">
            {wsEvents.length === 0 ? (
              <div className="text-slate-600">Waiting for mesh events...</div>
            ) : (
              wsEvents.map((ev, i) => (
                <div key={i} className="border-b border-slate-900 py-1">
                  {ev}
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* PENDING MULTI-PART REASSEMBLIES */}
      {pendingChunks.length > 0 && (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-950/20 p-4">
          <div className="mb-2 text-sm font-semibold text-amber-300">
            Pending Multi-Part Reassemblies ({pendingChunks.length})
          </div>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {pendingChunks.map((p) => (
              <div
                key={`${p.txId}-${p.from ?? 'anon'}`}
                className="flex items-center justify-between rounded-xl border border-amber-500/20 bg-slate-950/80 px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-mono font-semibold text-amber-300">{p.txId}</span>{' '}
                  <span className="uppercase text-indigo-300">{p.channel}</span>
                  {p.from && <span className="ml-2 text-slate-400">from {p.from}</span>}
                </div>
                <span className="font-mono text-emerald-300">
                  {p.receivedCount}/{p.total} chunks
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* RELAY HISTORY */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">Fee-Bump Relay History</h3>
          <button
            onClick={loadHistory}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
          >
            <RefreshCw className="h-3 w-3" /> Refresh
          </button>
        </div>

        {history.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500">
            No transactions relayed yet. Run the Split-Screen Simulator to submit a live Testnet
            Fee-Bump!
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-[11px] text-slate-400">
                <tr>
                  <th className="py-2 pr-3">Channel</th>
                  <th className="py-2 pr-3">Sender</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Tip</th>
                  <th className="py-2 pr-3">Ledger</th>
                  <th className="py-2">Explorer</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {history.map((h) => (
                  <tr key={h.id}>
                    <td className="py-2 pr-3 uppercase text-indigo-300">{h.channel}</td>
                    <td className="py-2 pr-3 font-mono text-[11px] text-slate-300">
                      {h.source.slice(0, 8)}...{h.source.slice(-4)}
                    </td>
                    <td className="py-2 pr-3">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          h.status === 'submitted'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {h.status}
                      </span>
                    </td>
                    <td className="py-2 pr-3 font-mono text-emerald-400">{h.tipXlm} XLM</td>
                    <td className="py-2 pr-3 font-mono text-slate-300">{h.ledger ?? '-'}</td>
                    <td className="py-2">
                      {h.explorerUrl ? (
                        <a
                          href={h.explorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-indigo-400 hover:underline"
                        >
                          Stellar Expert <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : (
                        <span className="text-[11px] text-rose-400">{h.error}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* SOROBAN RELAYER REGISTRY */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-white">Soroban Relayer Registry</h3>
            <p className="text-[11px] text-slate-400">
              {registry?.enabled && registry.contractId
                ? `Contract: ${registry.contractId}`
                : 'Set SOROBAN_CONTRACT_ID on the relay server to enable on-chain discovery & reputation.'}
            </p>
          </div>
          <button
            onClick={loadRegistry}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
          >
            <RefreshCw className="h-3 w-3" /> Refresh
          </button>
        </div>

        {registry?.error && <div className="mb-2 text-xs text-amber-400">{registry.error}</div>}

        {!registry?.enabled ? (
          <div className="py-4 text-center text-xs text-slate-500">
            Soroban registry integration is currently unconfigured.
          </div>
        ) : registry.relayers.length === 0 ? (
          <div className="py-4 text-center text-xs text-slate-500">
            No relayers registered on-chain yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-[11px] text-slate-400">
                <tr>
                  <th className="py-2 pr-3">Address</th>
                  <th className="py-2 pr-3">Region</th>
                  <th className="py-2 pr-3">SMS Gateway</th>
                  <th className="py-2 pr-3">Min Tip (stroops)</th>
                  <th className="py-2 pr-3">Relays</th>
                  <th className="py-2 pr-3">Verified</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {registry.relayers.map((r) => (
                  <tr key={r.address}>
                    <td className="py-2 pr-3 font-mono text-[11px] text-slate-300">
                      {r.address.slice(0, 8)}...{r.address.slice(-4)}
                    </td>
                    <td className="py-2 pr-3 text-slate-300">{r.region}</td>
                    <td className="py-2 pr-3 font-mono text-emerald-300">{r.smsGateway}</td>
                    <td className="py-2 pr-3 font-mono text-slate-300">{r.minTipStroops}</td>
                    <td className="py-2 pr-3 font-mono text-indigo-300">{r.relaysCompleted}</td>
                    <td className="py-2 pr-3 font-mono text-emerald-300">
                      {r.verifiedRelays ?? 0}
                    </td>
                    <td className="py-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          r.active
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-slate-700/50 text-slate-400'
                        }`}
                      >
                        {r.active ? 'active' : 'inactive'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
