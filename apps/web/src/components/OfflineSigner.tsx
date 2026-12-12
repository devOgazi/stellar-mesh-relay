import { useState } from 'react';
import {
  buildAndSignOfflinePayment,
  encodeBinaryFrames,
  encodeSmsChunks,
  type CompressionStats,
} from '@stellar-mesh/protocol';
import {
  Bluetooth,
  Copy,
  KeyRound,
  Lock,
  MessageSquare,
  QrCode,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Unlock,
  WifiOff,
} from 'lucide-react';
import { fundTestnet, sendRelayChunk, syncAccount, type RelayInfoResponse } from '../lib/api';
import { isWebBluetoothSupported, sendFramesOverBle } from '../lib/bleTransport';
import { isWebSerialSupported, sendPacketsOverLoraSerial } from '../lib/loraTransport';
import {
  createNewWallet,
  importWalletSecret,
  loadWalletState,
  lockWalletWithPassphrase,
  saveWalletState,
  unlockWalletSecret,
  type StoredWalletState,
} from '../lib/walletStore';
import { QRModal } from './QRModal';

interface OfflineSignerProps {
  relayInfo: RelayInfoResponse | null;
  isOffline: boolean;
}

export function OfflineSigner({ relayInfo, isOffline }: OfflineSignerProps) {
  const [wallet, setWallet] = useState<StoredWalletState | null>(() => loadWalletState());
  const [importKey, setImportKey] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [unlockPass, setUnlockPass] = useState('');

  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('10');
  const [tip, setTip] = useState('0.05');
  const [memo, setMemo] = useState('');
  const [smsGatewayNumber, setSmsGatewayNumber] = useState('+15550109999');

  const [chunks, setChunks] = useState<string[]>([]);
  const [binaryFrames, setBinaryFrames] = useState<Uint8Array[]>([]);
  const [stats, setStats] = useState<CompressionStats | null>(null);
  const [showQr, setShowQr] = useState(false);

  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function handleCreate() {
    setErrorMsg(null);
    const w = createNewWallet('0', '0');
    setWallet(w);
    setStatusMsg('Generated new non-custodial Stellar keypair locally.');
  }

  function handleImport() {
    setErrorMsg(null);
    try {
      const w = importWalletSecret(importKey);
      setWallet(w);
      setImportKey('');
      setStatusMsg('Imported secret key locally.');
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleLock() {
    if (!wallet || !passphrase) return;
    setErrorMsg(null);
    try {
      const next = await lockWalletWithPassphrase(wallet, passphrase);
      setWallet(next);
      setPassphrase('');
      setStatusMsg('Secret key encrypted with AES-256-GCM + PBKDF2.');
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleSyncOrFund(fund: boolean) {
    if (!wallet) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = fund ? await fundTestnet(wallet.publicKey) : await syncAccount(wallet.publicKey);
      const next: StoredWalletState = {
        ...wallet,
        cachedSequence: res.sequence,
        cachedBalanceXlm: res.xlmBalance,
        lastSyncedAt: new Date().toISOString(),
      };
      saveWalletState(next);
      setWallet(next);
      setStatusMsg(
        fund
          ? `Funded on Testnet! Balance: ${res.xlmBalance} XLM, seq: ${res.sequence}`
          : `Synced sequence ${res.sequence}, balance ${res.xlmBalance} XLM`
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSign() {
    if (!wallet) return;
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const secret = await unlockWalletSecret(wallet, unlockPass);
      const signed = buildAndSignOfflinePayment({
        senderSecret: secret,
        recipientPublicKey: recipient.trim(),
        relayerPublicKey: relayInfo?.relayerPublicKey,
        amountXlm: amount,
        tipXlm: relayInfo?.relayerPublicKey ? tip : undefined,
        memo,
        sequence: wallet.cachedSequence,
        networkPassphrase: relayInfo?.networkPassphrase ?? 'Test SDF Network ; September 2015',
      });

      const sms = encodeSmsChunks(signed.xdr, 160);
      const frames = encodeBinaryFrames(signed.xdr, 180);
      setChunks(sms.chunks);
      setBinaryFrames(frames);
      setStats(sms.stats);

      const nextWallet: StoredWalletState = {
        ...wallet,
        cachedSequence: signed.sequenceUsed,
      };
      saveWalletState(nextWallet);
      setWallet(nextWallet);
      setStatusMsg(
        `Signed offline! Compressed ${sms.stats.rawXdrBytes}B -> ${sms.stats.encodedBytes}B (${sms.chunks.length} SMS segments).`
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleBleSend() {
    setErrorMsg(null);
    try {
      await sendFramesOverBle(binaryFrames, (i, total) =>
        setStatusMsg(`Sent BLE frame ${i}/${total}`)
      );
      setStatusMsg('All BLE frames transmitted to nearby relayer!');
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleLoraSend() {
    setErrorMsg(null);
    try {
      await sendPacketsOverLoraSerial(chunks, (i, total) =>
        setStatusMsg(`Sent LoRa packet ${i}/${total}`)
      );
      setStatusMsg('All LoRa packets transmitted!');
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  }

  async function handleTestRelayNow() {
    if (chunks.length === 0) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      let lastRes: Record<string, unknown> = {};
      for (const c of chunks) {
        lastRes = await sendRelayChunk(c, 'sms', 'offline-wallet-pwa');
      }
      setStatusMsg(
        lastRes.ok
          ? `Relayed! Hash: ${lastRes.feeBumpHash}`
          : `Relay response: ${JSON.stringify(lastRes)}`
      );
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {/* WALLET CARD */}
      <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/80 p-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-white">Non-Custodial Offline Vault</h2>
          </div>
          {isOffline && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-300">
              <WifiOff className="h-3 w-3" /> Offline Ready
            </span>
          )}
        </div>

        {!wallet ? (
          <div className="space-y-3 text-xs">
            <button
              onClick={handleCreate}
              className="w-full rounded-xl bg-indigo-600 py-2.5 font-semibold text-white hover:bg-indigo-500"
            >
              Generate New Local Keypair
            </button>
            <div className="flex gap-2">
              <input
                value={importKey}
                onChange={(e) => setImportKey(e.target.value)}
                placeholder="Or import S... secret key"
                className="flex-1 rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-[11px] text-slate-200"
              />
              <button
                onClick={handleImport}
                className="rounded-lg border border-slate-700 px-3 py-2 text-slate-200 hover:bg-slate-800"
              >
                Import
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl bg-slate-950 p-3">
              <div className="flex items-center justify-between text-slate-400">
                <span>Public Key</span>
                <span className="font-mono text-emerald-400">{wallet.cachedBalanceXlm} XLM</span>
              </div>
              <div className="mt-1 break-all font-mono text-[11px] text-slate-200">
                {wallet.publicKey}
              </div>
              <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500">
                <span>Cached Sequence: {wallet.cachedSequence}</span>
                <span>{wallet.encryptedVault ? 'AES-GCM Locked' : 'Unlocked'}</span>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => handleSyncOrFund(false)}
                disabled={busy || isOffline}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-slate-200 hover:bg-slate-800 disabled:opacity-40"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Sync Sequence
              </button>
              <button
                onClick={() => handleSyncOrFund(true)}
                disabled={busy || isOffline}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600/20 px-3 py-1.5 text-emerald-300 hover:bg-emerald-600/30 disabled:opacity-40"
              >
                Fund on Testnet
              </button>
            </div>

            {wallet.secret ? (
              <div className="flex gap-2 pt-1">
                <input
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="Set passphrase to encrypt local key"
                  className="flex-1 rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-slate-200"
                />
                <button
                  onClick={handleLock}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-slate-200 hover:bg-slate-800"
                >
                  <Lock className="h-3.5 w-3.5" /> Lock
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <Unlock className="h-3.5 w-3.5 text-amber-400" />
                <input
                  type="password"
                  value={unlockPass}
                  onChange={(e) => setUnlockPass(e.target.value)}
                  placeholder="Enter passphrase to sign"
                  className="flex-1 rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-slate-200"
                />
              </div>
            )}
          </div>
        )}

        {/* COMPOSE OFFLINE PAYMENT */}
        <div className="space-y-2.5 border-t border-slate-800 pt-4 text-xs">
          <div className="font-semibold text-white">Compose Offline Payment</div>
          <input
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
            placeholder="Recipient Stellar Address (G...)"
            className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-[11px] text-slate-200"
          />
          <div className="grid grid-cols-3 gap-2">
            <input
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="Amount XLM"
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
            />
            <input
              value={tip}
              onChange={(e) => setTip(e.target.value)}
              placeholder="Tip XLM"
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 font-mono text-xs text-emerald-400"
            />
            <input
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder="Memo"
              maxLength={28}
              className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-200"
            />
          </div>
          <button
            onClick={handleSign}
            disabled={!wallet || !recipient}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 py-2.5 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
          >
            <ShieldCheck className="h-4 w-4" /> Sign Offline & Generate Mesh Payloads
          </button>
        </div>

        {statusMsg && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/30 p-2.5 text-xs text-emerald-300">
            {statusMsg}
          </div>
        )}
        {errorMsg && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-950/30 p-2.5 text-xs text-rose-300">
            {errorMsg}
          </div>
        )}
      </div>

      {/* EXPORT / TRANSPORT BRIDGES */}
      <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/80 p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">
            Transport Bridges (SMS / BLE / LoRa / QR)
          </h2>
          {stats && (
            <span className="font-mono text-[11px] text-emerald-400">
              {stats.rawXdrBytes}B → {stats.encodedBytes}B ({stats.savingsPercent}%)
            </span>
          )}
        </div>

        {chunks.length === 0 ? (
          <div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-slate-800 text-xs text-slate-500">
            Sign a transaction on the left to generate SMS segments, QR codes, and BLE/LoRa frames.
          </div>
        ) : (
          <div className="space-y-3 text-xs">
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">
                Relayer SMS Gateway Number (for sms: URI launch)
              </label>
              <input
                value={smsGatewayNumber}
                onChange={(e) => setSmsGatewayNumber(e.target.value)}
                className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-200"
              />
            </div>

            {chunks.map((c, idx) => (
              <div key={c} className="rounded-xl border border-slate-800 bg-slate-950 p-3">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="font-semibold text-indigo-400">
                    SMS {idx + 1}/{chunks.length} ({c.length}/160 chars)
                  </span>
                  <div className="flex gap-2">
                    <button
                      onClick={() => navigator.clipboard.writeText(c)}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
                    >
                      <Copy className="h-3 w-3" /> Copy
                    </button>
                    <a
                      href={`sms:${encodeURIComponent(smsGatewayNumber)}?body=${encodeURIComponent(c)}`}
                      className="inline-flex items-center gap-1 rounded-md bg-indigo-600/25 px-2 py-0.5 text-[11px] text-indigo-300 hover:bg-indigo-600/40"
                    >
                      <MessageSquare className="h-3 w-3" /> Open SMS App
                    </a>
                  </div>
                </div>
                <div className="break-all font-mono text-[11px] text-emerald-300">{c}</div>
              </div>
            ))}

            <div className="grid grid-cols-2 gap-2 pt-2">
              <button
                onClick={() => setShowQr(true)}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 py-2 text-slate-200 hover:bg-slate-800"
              >
                <QrCode className="h-4 w-4" /> Air-Gapped QR
              </button>
              <button
                onClick={handleBleSend}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 py-2 text-slate-200 hover:bg-slate-800"
                title={isWebBluetoothSupported() ? 'Web Bluetooth Ready' : 'Requires Chrome/Edge'}
              >
                <Bluetooth className="h-4 w-4 text-sky-400" /> Send via BLE
              </button>
              <button
                onClick={handleLoraSend}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 py-2 text-slate-200 hover:bg-slate-800"
                title={isWebSerialSupported() ? 'Web Serial Ready' : 'Requires Chrome/Edge'}
              >
                <Radio className="h-4 w-4 text-amber-400" /> Send via LoRa USB
              </button>
              <button
                onClick={handleTestRelayNow}
                disabled={busy || isOffline}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
              >
                <Send className="h-4 w-4" /> Relay Now
              </button>
            </div>
          </div>
        )}
      </div>

      {showQr && <QRModal chunks={chunks} onClose={() => setShowQr(false)} />}
    </div>
  );
}
