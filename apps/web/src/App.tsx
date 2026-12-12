import { useCallback, useEffect, useState } from 'react';
import { Radio, ShieldAlert, Smartphone, Terminal, Wifi, WifiOff } from 'lucide-react';
import { fetchRelayInfo, type RelayInfoResponse } from './lib/api';
import { OfflineSigner } from './components/OfflineSigner';
import { RelayerConsole } from './components/RelayerConsole';
import { SplitSimulator } from './components/SplitSimulator';
import { TamperLab } from './components/TamperLab';

type Tab = 'simulator' | 'signer' | 'relayer' | 'tamper';

export default function App() {
  const [tab, setTab] = useState<Tab>('simulator');
  const [relayInfo, setRelayInfo] = useState<RelayInfoResponse | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(() => !navigator.onLine);

  const refreshRelay = useCallback(async () => {
    try {
      const info = await fetchRelayInfo();
      setRelayInfo(info);
    } catch {
      // Relay server may be offline or unreachable
    }
  }, []);

  useEffect(() => {
    void refreshRelay();
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [refreshRelay]);

  return (
    <div className="min-h-screen bg-[#090d16] text-slate-100">
      <header className="border-b border-slate-800/80 bg-[#0c1220]/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-emerald-500 shadow-lg shadow-indigo-950/60">
              <Radio className="h-5 w-5 text-white" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-white">StellarMesh Relay</h1>
              <p className="text-[11px] text-slate-400">
                Zero-Internet Non-Custodial Stellar Payments • Compressed XDR over SMS / BLE / LoRa
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-medium ${
                isOffline ? 'bg-amber-500/15 text-amber-300' : 'bg-emerald-500/15 text-emerald-300'
              }`}
            >
              {isOffline ? <WifiOff className="h-3.5 w-3.5" /> : <Wifi className="h-3.5 w-3.5" />}
              {isOffline ? 'Browser Offline (PWA)' : 'Relayer Connected'}
            </span>
            {relayInfo && (
              <span className="hidden rounded-full border border-slate-700 bg-slate-900 px-3 py-1 font-mono text-[11px] text-slate-300 sm:inline-block">
                {relayInfo.network.toUpperCase()} • {relayInfo.relayerBalanceXlm} XLM
              </span>
            )}
          </div>
        </div>

        <nav className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-4 pb-2">
          <button
            onClick={() => setTab('simulator')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === 'simulator'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-200'
            }`}
          >
            <Radio className="h-3.5 w-3.5" /> Split-Screen Simulator
          </button>
          <button
            onClick={() => setTab('signer')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === 'signer'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-200'
            }`}
          >
            <Smartphone className="h-3.5 w-3.5" /> Offline Signer &amp; Wallet
          </button>
          <button
            onClick={() => setTab('relayer')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === 'relayer'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-200'
            }`}
          >
            <Terminal className="h-3.5 w-3.5" /> Relayer Console
          </button>
          <button
            onClick={() => setTab('tamper')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === 'tamper'
                ? 'bg-indigo-600 text-white'
                : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-200'
            }`}
          >
            <ShieldAlert className="h-3.5 w-3.5" /> Tamper Proof Lab
          </button>
        </nav>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6">
        {tab === 'simulator' && (
          <SplitSimulator relayInfo={relayInfo} onRefreshRelay={refreshRelay} />
        )}
        {tab === 'signer' && <OfflineSigner relayInfo={relayInfo} isOffline={isOffline} />}
        {tab === 'relayer' && (
          <RelayerConsole relayInfo={relayInfo} onRefreshRelay={refreshRelay} />
        )}
        {tab === 'tamper' && <TamperLab />}
      </main>
    </div>
  );
}
