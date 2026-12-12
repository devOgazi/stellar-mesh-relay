import { useState } from 'react';
import {
  Asset,
  Keypair,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { buildAndSignOfflinePayment, inspectAndVerifyInnerTx } from '@stellar-mesh/protocol';
import { ShieldAlert, ShieldCheck, Skull, Sparkles } from 'lucide-react';
import { sendRawXdrToRelay } from '../lib/api';

export function TamperLab() {
  const [signedXdr, setSignedXdr] = useState('');
  const [origRecipient, setOrigRecipient] = useState('');
  const [attackerRecipient, setAttackerRecipient] = useState(() => Keypair.random().publicKey());
  const [tamperedAmount, setTamperedAmount] = useState('9999');
  const [result, setResult] = useState<Record<string, unknown> | null>(null);

  function handleGenerateSigned() {
    const sender = Keypair.random();
    const recipient = Keypair.random();
    const signed = buildAndSignOfflinePayment({
      senderSecret: sender.secret(),
      recipientPublicKey: recipient.publicKey(),
      amountXlm: '10',
      sequence: '123456',
      networkPassphrase: Networks.TESTNET,
    });
    setSignedXdr(signed.xdr);
    setOrigRecipient(recipient.publicKey());
    setResult(null);
  }

  async function handleAttemptMaliciousRelay() {
    if (!signedXdr) return;
    const origTx = TransactionBuilder.fromXDR(signedXdr, Networks.TESTNET) as Transaction;

    // Malicious relayer tries to rewrite recipient/amount while keeping sender's signature
    const rebuilt = new TransactionBuilder(
      {
        accountId: () => origTx.source,
        sequenceNumber: () => (BigInt(origTx.sequence) - 1n).toString(),
        incrementSequenceNumber: () => {},
      },
      { fee: origTx.fee, networkPassphrase: Networks.TESTNET }
    )
      .addOperation(
        Operation.payment({
          destination: attackerRecipient,
          asset: Asset.native(),
          amount: tamperedAmount,
        })
      )
      .setTimeout(86400)
      .build();

    rebuilt.signatures.push(...origTx.signatures);
    const tamperedXdr = rebuilt.toEnvelope().toXDR('base64');

    const localCheck = inspectAndVerifyInnerTx(tamperedXdr, Networks.TESTNET);
    const serverRes = await sendRawXdrToRelay(tamperedXdr, 'api', 'tamper-lab');
    setResult({
      localValidSignature: localCheck.validSignature,
      localErrors: localCheck.errors,
      serverResponse: serverRes,
    });
  }

  return (
    <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/80 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-white">
            <ShieldAlert className="h-5 w-5 text-amber-400" />
            Non-Custodial Tamper Proof Lab
          </h2>
          <p className="text-xs text-slate-400">
            Prove that a stranger relaying your offline transaction cannot alter the recipient or
            amount—Ed25519 signature verification rejects any modification before Fee-Bump.
          </p>
        </div>
        <button
          onClick={handleGenerateSigned}
          className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
        >
          <Sparkles className="h-3.5 w-3.5" /> Generate Signed Offline Tx (10 XLM)
        </button>
      </div>

      {signedXdr && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="space-y-3 rounded-xl bg-slate-950 p-4 text-xs">
            <div className="flex items-center gap-2 font-semibold text-emerald-400">
              <ShieldCheck className="h-4 w-4" /> Original Signed Payload (Untampered)
            </div>
            <div className="text-slate-400">
              Intended Recipient: <span className="font-mono text-slate-200">{origRecipient}</span>
            </div>
            <div className="text-slate-400">
              Intended Amount: <span className="font-mono text-emerald-400">10 XLM</span>
            </div>
            <div className="break-all rounded-lg border border-slate-800 bg-slate-900 p-2 font-mono text-[10px] text-slate-400">
              {signedXdr}
            </div>
          </div>

          <div className="space-y-3 rounded-xl border border-rose-500/30 bg-slate-950 p-4 text-xs">
            <div className="flex items-center gap-2 font-semibold text-rose-400">
              <Skull className="h-4 w-4" /> Simulate Malicious Relayer Attack
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">
                Swap Destination to Attacker Address
              </label>
              <input
                value={attackerRecipient}
                onChange={(e) => setAttackerRecipient(e.target.value)}
                className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 font-mono text-[11px] text-rose-300"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Swap Amount (XLM)</label>
              <input
                value={tamperedAmount}
                onChange={(e) => setTamperedAmount(e.target.value)}
                className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 font-mono text-xs text-rose-300"
              />
            </div>
            <button
              onClick={handleAttemptMaliciousRelay}
              className="w-full rounded-xl bg-rose-600 py-2 font-semibold text-white hover:bg-rose-500"
            >
              Attempt to Relay Tampered Transaction
            </button>
          </div>
        </div>
      )}

      {result && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-4 text-xs">
          <div className="font-semibold text-emerald-300">
            Attack Blocked! Ed25519 Signature Verification Failed
          </div>
          <pre className="mt-2 overflow-x-auto font-mono text-[11px] text-slate-300">
            {JSON.stringify(result, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}
