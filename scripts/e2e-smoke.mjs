import { Keypair } from '@stellar/stellar-sdk';
import { buildAndSignOfflinePayment, encodeSmsChunks } from '../packages/protocol/dist/index.js';

const BASE = process.env.RELAY_URL || 'http://localhost:4000';

const info = await (await fetch(`${BASE}/api/relay/info`)).json();
console.log('Relayer info:', {
  network: info.network,
  relayerPublicKey: info.relayerPublicKey,
  balance: info.relayerBalanceXlm,
});

const sender = Keypair.random();
const recipient = Keypair.random();

const sFund = await (
  await fetch(`${BASE}/api/relay/fund-testnet`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ publicKey: sender.publicKey() }),
  })
).json();

await fetch(`${BASE}/api/relay/fund-testnet`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ publicKey: recipient.publicKey() }),
});
console.log('Funded sender seq:', sFund.sequence, 'bal:', sFund.xlmBalance);

const signed = buildAndSignOfflinePayment({
  senderSecret: sender.secret(),
  recipientPublicKey: recipient.publicKey(),
  relayerPublicKey: info.relayerPublicKey,
  amountXlm: '5',
  tipXlm: '0.05',
  sequence: sFund.sequence,
  networkPassphrase: info.networkPassphrase,
  memo: 'e2e-sms-test',
});

const { chunks, stats } = encodeSmsChunks(signed.xdr, 160);
console.log('Compression stats:', stats);

let lastXml = '';
for (const chunk of chunks) {
  const res = await fetch(`${BASE}/api/sms/twilio`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ From: '+15550109999', Body: chunk }).toString(),
  });
  lastXml = await res.text();
  console.log('Twilio TwiML reply:', lastXml);
}

if (!lastXml.includes('SM1:OK:')) {
  throw new Error(`Expected SM1:OK: in final TwiML reply, got: ${lastXml}`);
}

console.log('E2E_SUCCESS');
