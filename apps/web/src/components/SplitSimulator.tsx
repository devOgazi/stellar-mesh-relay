import { useState } from 'react';
import { Keypair } from '@stellar/stellar-sdk';
import {
  buildAndSignOfflinePayment,
  encodeBinaryFrames,
  encodeSmsChunks,
  type CompressionStats,
} from '@stellar-mesh/protocol';
import {
  WifiOff,
  Wifi,
  Send,
  ShieldCheck,
  Radio,
  Bluetooth,
  MessageSquare,
  ExternalLink,
  AlertTriangle,
  Sparkles,
  RefreshCw,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import {
  fundTestnet,
  sendBinaryFramesToRelay,
  sendRelayChunk,
  syncAccount,
  type RelayInfoResponse,
} from '../lib/api';

interface SplitSimulatorProps {
  relayInfo: RelayInfoResponse | null;
  onRefreshRelay: () => void;
}

type SimChannel = 'sms' | 'ble' | 'lora';

export function SplitSimulator({ relayInfo, onRefreshRelay }: SplitSimulatorProps) {
  const [senderSecret, setSenderSecret] = useState('');
  const [senderPub, setSenderPub] = useState('');
  const [senderBalance, setSenderBalance] = useState('0');
  const [senderSeq, setSenderSeq] = useState('0');
  const [recipientPub, setRecipientPub] = useState('');
  const [amountXlm, setAmountXlm] = useState('15');
  const [tipXlm, setTipXlm] = useState('0.05');
  const [memo, setMemo] = useState('mesh-pay');
  const [airplaneMode, setAirplaneMode] = useState(true);

  const [channel, setChannel] = useState<SimChannel>('sms');
  const [signedXdr, setSignedXdr] = useState('');
  const [signedHash, setSignedHash] = useState('');
  const [chunks, setChunks] = useState<string[]>([]);
  const [binaryFrames, setBinaryFrames] = useState<Uint8Array[]>([]);
  const [stats, setStats] = useState<CompressionStats | null>(null);
  const [corruptBit, setCorruptBit] = useState(false);

  const [settingUp, setSettingUp] = useState(false);
  const [transmitting, setTransmitting] = useState(false);
  const [hopLog, setHopLog] = useState<string[]>([]);
  const [relayResult, setRelayResult] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSetupTestnetAccounts() {
    setError(null);
    setSettingUp(true);
    try {
      const sKp = Keypair.random();
      const rKp = Keypair.random();
      const [sState] = await Promise.all([
        fundTestnet(sKp.publicKey()),
        fundTestnet(rKp.publicKey()),
      ]);
      setSenderSecret(sKp.secret());
      setSenderPub(sKp.publicKey());
      setSenderSeq(sState.sequence);
      setSenderBalance(sState.xlmBalance);
      setRecipientPub(rKp.publicKey());
      setSignedXdr('');
      setChunks([]);
      setBinaryFrames([]);
      setRelayResult(null);
      setHopLog([]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSettingUp(false);
    }
  }

  function handleSignOffline() {
    setError(null);
    setRelayResult(null);
    setHopLog([]);
    setCorruptBit(false);

    if (!senderSecret || !recipientPub) {
      setError('Click "Create & Fund Testnet Accounts" first (or paste keys).');
      return;
    }

    try {
      const networkPassphrase = relayInfo?.networkPassphrase ?? 'Test SDF Network ; September 2015';
      const signed = buildAndSignOfflinePayment({
        senderSecret,
        recipientPublicKey: recipientPub,
        relayerPublicKey: relayInfo?.relayerPublicKey,
        amountXlm,
        tipXlm: relayInfo?.relayerPublicKey ? tipXlm : undefined,
        memo,
        sequence: senderSeq,
        networkPassphrase,
      });

      const smsEncoded = encodeSmsChunks(signed.xdr, 160);
      const frames = encodeBinaryFrames(signed.xdr, channel === 'lora' ? 120 : 180);

      setSignedXdr(signed.xdr);
      setSignedHash(signed.txHash);
      setChunks(smsEncoded.chunks);
      setStats(smsEncoded.stats);
      setBinaryFrames(frames);
      setSenderSeq(signed.sequenceUsed);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function handleTransmit() {
    if (!signedXdr) return;
    setError(null);
    setTransmitting(true);
    setRelayResult(null);
    setHopLog([]);

    try {
      if (channel === 'sms') {
        const toSend = [...chunks];
        if (corruptBit && toSend.length > 0) {
          const last = toSend[0][toSend[0].length - 1];
          toSend[0] = toSend[0].slice(0, -1) + (last === 'A' ? 'B' : 'A');
        }

        for (let i = 0; i < toSend.length; i++) {
          setHopLog((prev) => [
            ...prev,
            `[SMS ${i + 1}/${toSend.length}] Sending ${toSend[i].length} GSM-7 chars...`,
          ]);
          const res = await sendRelayChunk(toSend[i], 'sms', '+1555-OFFLINE-SIM');
          if (res.status === 'partial') {
            setHopLog((prev) => [
              ...prev,
              `[Relayer] Buffered chunk ${res.received}/${res.total} (txId ${res.txId})`,
            ]);
          } else {
            setRelayResult(res);
            setHopLog((prev) => [
              ...prev,
              res.ok
                ? `[Relayer] Fee-Bump submitted! Hash: ${res.feeBumpHash}`
                : `[Relayer] Rejected: ${res.error}`,
            ]);
          }
        }
      } else {
        setHopLog([
          `[${channel.toUpperCase()}] Transmitting ${binaryFrames.length} binary frames (${stats?.encodedBytes ?? 0} bytes)...`,
        ]);
        const res = await sendBinaryFramesToRelay(binaryFrames, channel, `sim-${channel}`);
        setRelayResult(res);
        setHopLog((prev) => [
          ...prev,
          res.ok
            ? `[Relayer] Fee-Bump submitted! Hash: ${res.feeBumpHash}`
            : `[Relayer] Rejected: ${res.error}`,
        ]);
      }

      // Refresh balances
      if (senderPub) {
        const updated = await syncAccount(senderPub);
        setSenderBalance(updated.xlmBalance);
        setSenderSeq(updated.sequence);
      }
      onRefreshRelay();
    } catch (err) {
      const msg = (err as Error).message;
      setError(msg);
      setHopLog((prev) => [...prev, `[Channel Error] ${msg}`]);
    } finally {
      setTransmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-4">
        <div>
          <h2 className="text-base font-semibold text-white">
            Zero-Internet Split-Screen Simulator
          </h2>
          <p className="text-xs text-slate-400">
            Left phone signs offline in Airplane Mode. Middle compresses into 2 SMS / BLE / LoRa
            hops. Right relayer pays gas via Stellar Fee-Bump & submits to Testnet.
          </p>
        </div>
        <button
          onClick={handleSetupTestnetAccounts}
          disabled={settingUp}
          className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-lg shadow-indigo-950/50 transition hover:bg-indigo-500 disabled:opacity-50"
        >
          {settingUp ? (
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Sparkles className="h-3.5 w-3.5" />
          )}
          {settingUp ? 'Funding on Testnet...' : '1-Click Create & Fund Testnet Accounts'}
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-2.5 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* LEFT: OFFLINE SENDER PHONE */}
        <div className="flex flex-col rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="mb-3 flex items-center justify-between border-b border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400">
                <WifiOff className="h-4 w-4" />
              </div>
              <div>
                <div className="text-sm font-semibold text-white">Offline Sender Phone</div>
                <div className="text-[11px] text-amber-400">
                  {airplaneMode ? 'Airplane Mode • 0 Internet' : 'Cached Online Mode'}
                </div>
              </div>
            </div>
            <button
              onClick={() => setAirplaneMode((v) => !v)}
              className="rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
            >
              {airplaneMode ? '0 Bars' : 'Online'}
            </button>
          </div>

          <div className="space-y-3 text-xs">
            <div className="rounded-xl bg-slate-950/80 p-3">
              <div className="flex justify-between text-slate-400">
                <span>Sender Public Key</span>
                <span className="text-emerald-400">{senderBalance} XLM</span>
              </div>
              <div className="mt-1 truncate font-mono text-[11px] text-slate-200">
                {senderPub || 'Not initialized — click Create & Fund above'}
              </div>
              <div className="mt-1 text-[11px] text-slate-500">
                Cached Sequence: <span className="font-mono text-slate-300">{senderSeq}</span>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Recipient Address</label>
              <input
                value={recipientPub}
                onChange={(e) => setRecipientPub(e.target.value)}
                placeholder="G..."
                className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-[11px] text-slate-200 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Amount (XLM)</label>
                <input
                  value={amountXlm}
                  onChange={(e) => setAmountXlm(e.target.value)}
                  className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Relayer Tip (XLM)</label>
                <input
                  value={tipXlm}
                  onChange={(e) => setTipXlm(e.target.value)}
                  className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-xs text-emerald-400 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Memo (optional)</label>
              <input
                value={memo}
                onChange={(e) => setMemo(e.target.value)}
                maxLength={28}
                className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <button
              onClick={handleSignOffline}
              disabled={!senderSecret || !recipientPub}
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-2.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-400 disabled:opacity-40"
            >
              <ShieldCheck className="h-4 w-4" />
              Sign Locally & Compress (Zero Internet)
            </button>

            {signedHash && (
              <div className="rounded-xl border border-emerald-500/20 bg-emerald-950/20 p-2.5 text-[11px]">
                <div className="font-semibold text-emerald-400">Signed Offline with Ed25519</div>
                <div className="mt-0.5 truncate font-mono text-slate-400">
                  Inner Hash: {signedHash}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* CENTER: ZERO-INTERNET CHANNEL */}
        <div className="flex flex-col rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="mb-3 flex items-center justify-between border-b border-slate-800 pb-3">
            <div className="text-sm font-semibold text-white">Zero-Internet Transport</div>
            <div className="flex rounded-lg bg-slate-950 p-0.5 text-[11px]">
              <button
                onClick={() => setChannel('sms')}
                className={`flex items-center gap-1 rounded-md px-2 py-1 ${
                  channel === 'sms' ? 'bg-indigo-600 text-white' : 'text-slate-400'
                }`}
              >
                <MessageSquare className="h-3 w-3" /> SMS
              </button>
              <button
                onClick={() => setChannel('ble')}
                className={`flex items-center gap-1 rounded-md px-2 py-1 ${
                  channel === 'ble' ? 'bg-indigo-600 text-white' : 'text-slate-400'
                }`}
              >
                <Bluetooth className="h-3 w-3" /> BLE
              </button>
              <button
                onClick={() => setChannel('lora')}
                className={`flex items-center gap-1 rounded-md px-2 py-1 ${
                  channel === 'lora' ? 'bg-indigo-600 text-white' : 'text-slate-400'
                }`}
              >
                <Radio className="h-3 w-3" /> LoRa
              </button>
            </div>
          </div>

          {stats ? (
            <div className="flex flex-1 flex-col justify-between space-y-3">
              <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-950 p-2.5 text-center text-[11px]">
                <div>
                  <div className="text-slate-500">Raw XDR</div>
                  <div className="font-mono font-semibold text-slate-200">
                    {stats.rawXdrBytes} B
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Compressed</div>
                  <div className="font-mono font-semibold text-emerald-400">
                    {stats.encodedBytes} B ({stats.savingsPercent}%)
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">{channel === 'sms' ? 'SMS Hops' : 'Frames'}</div>
                  <div className="font-mono font-semibold text-indigo-400">
                    {channel === 'sms' ? chunks.length : binaryFrames.length}
                  </div>
                </div>
              </div>

              {channel === 'sms' ? (
                <div className="space-y-2">
                  {chunks.map((c, idx) => (
                    <div key={c} className="rounded-xl border border-slate-800 bg-slate-950 p-2.5">
                      <div className="mb-1 flex items-center justify-between text-[10px]">
                        <span className="font-semibold text-indigo-400">
                          SMS Segment {idx + 1}/{chunks.length} (GSM-7)
                        </span>
                        <span className="font-mono text-slate-400">{c.length}/160 chars</span>
                      </div>
                      <div className="break-all font-mono text-[11px] text-emerald-300">{c}</div>
                    </div>
                  ))}
                  <label className="flex cursor-pointer items-center gap-2 pt-1 text-[11px] text-slate-400">
                    <input
                      type="checkbox"
                      checked={corruptBit}
                      onChange={(e) => setCorruptBit(e.target.checked)}
                      className="rounded border-slate-700 bg-slate-950"
                    />
                    Simulate 1-bit radio noise (test CRC16 rejection)
                  </label>
                </div>
              ) : (
                <div className="space-y-2">
                  {binaryFrames.map((f, idx) => (
                    <div
                      key={idx}
                      className="rounded-xl border border-slate-800 bg-slate-950 p-2.5 text-[11px]"
                    >
                      <div className="flex justify-between text-indigo-400">
                        <span>
                          {channel.toUpperCase()} Frame {idx + 1}/{binaryFrames.length}
                        </span>
                        <span className="font-mono text-slate-400">{f.length} bytes</span>
                      </div>
                      <div className="mt-1 truncate font-mono text-slate-300">
                        {Array.from(f.slice(0, 24))
                          .map((b) => b.toString(16).padStart(2, '0'))
                          .join(' ')}
                        ...
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <button
                onClick={handleTransmit}
                disabled={transmitting}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {transmitting ? 'Relaying...' : `Transmit via ${channel.toUpperCase()} to Relayer`}
              </button>
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center py-12 text-center text-xs text-slate-500">
              <MessageSquare className="mb-2 h-8 w-8 text-slate-700" />
              Sign a transaction on the left to inspect its compressed {channel.toUpperCase()}{' '}
              packets.
            </div>
          )}
        </div>

        {/* RIGHT: ONLINE RELAYER NODE */}
        <div className="flex flex-col rounded-2xl border border-slate-800 bg-slate-900/80 p-4">
          <div className="mb-3 flex items-center justify-between border-b border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
                <Wifi className="h-4 w-4" />
              </div>
              <div>
                <div className="text-sm font-semibold text-white">Online Relayer Node</div>
                <div className="text-[11px] text-emerald-400">
                  Horizon {relayInfo?.network ?? 'testnet'} • Fee-Bump Ready
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-3 text-xs">
            <div className="rounded-xl bg-slate-950/80 p-3">
              <div className="flex justify-between text-slate-400">
                <span>Relayer Public Key</span>
                <span className="text-emerald-400">
                  {relayInfo?.relayerBalanceXlm ?? '...'} XLM
                </span>
              </div>
              <div className="mt-1 truncate font-mono text-[11px] text-slate-300">
                {relayInfo?.relayerPublicKey ?? 'Connecting to relay server...'}
              </div>
            </div>

            {hopLog.length > 0 && (
              <div className="space-y-1 rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px]">
                {hopLog.map((line, i) => (
                  <div key={i} className="text-slate-300">
                    {line}
                  </div>
                ))}
              </div>
            )}

            {relayResult && (
              <div
                className={`rounded-xl border p-3 ${
                  relayResult.ok
                    ? 'border-emerald-500/40 bg-emerald-950/30'
                    : 'border-rose-500/40 bg-rose-950/30'
                }`}
              >
                <div className="flex items-center gap-2 font-semibold">
                  {relayResult.ok ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                      <span className="text-emerald-300">Settled on Stellar Testnet</span>
                    </>
                  ) : (
                    <>
                      <XCircle className="h-4 w-4 text-rose-400" />
                      <span className="text-rose-300">Relay Rejected</span>
                    </>
                  )}
                </div>

                {relayResult.ok ? (
                  <div className="mt-2 space-y-1 text-[11px] text-slate-300">
                    <div>
                      Ledger: <span className="font-mono">{String(relayResult.ledger)}</span>
                    </div>
                    <div>
                      Gas Paid by Relayer:{' '}
                      <span className="font-mono">
                        {String(relayResult.feeChargedStroops)} stroops
                      </span>
                    </div>
                    <div>
                      Tip Earned:{' '}
                      <span className="font-mono text-emerald-400">
                        {String(relayResult.tipXlm)} XLM
                      </span>
                    </div>
                    <div className="pt-1 font-mono text-[10px] text-slate-400">
                      SMS Receipt: {String(relayResult.smsReceipt)}
                    </div>
                    {typeof relayResult.explorerUrl === 'string' && (
                      <a
                        href={relayResult.explorerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 px-3 py-1.5 font-semibold text-emerald-300 hover:bg-emerald-500/30"
                      >
                        View on Stellar Expert <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                ) : (
                  <p className="mt-1 text-[11px] text-rose-200">{String(relayResult.error)}</p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
