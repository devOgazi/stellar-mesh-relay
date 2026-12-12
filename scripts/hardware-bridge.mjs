import fs from 'node:fs';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);

function getArg(name, fallback) {
  const idx = args.indexOf(name);
  if (idx !== -1 && idx + 1 < args.length) {
    return args[idx + 1];
  }
  return fallback;
}

if (args.includes('--help') || args.includes('-h')) {
  console.log(`StellarMesh Hardware Receiver Bridge
Usage:
  node scripts/hardware-bridge.mjs [options]

Options:
  --relay <url>      Relay server URL (default: http://localhost:4000)
  --channel <type>   Transport channel: lora | ble (default: lora)
  --from <label>     Sender label for telemetry (default: hardware-bridge)
  --serial <device>  Serial device path (e.g. /dev/ttyUSB0). Defaults to stdin.
  --baud <rate>      Serial baud rate (default: 115200)
  --stdin            Read newline-delimited SM1: / SM1BIN: packets from stdin
`);
  process.exit(0);
}

const relayUrl = getArg('--relay', process.env.RELAY_URL || 'http://localhost:4000').replace(
  /\/$/,
  ''
);
const channel = getArg('--channel', 'lora') === 'ble' ? 'ble' : 'lora';
const from = getArg('--from', `${channel}-bridge`);
const serialPath = getArg('--serial', '');
const baudRate = Number(getArg('--baud', '115200'));

const binaryBuffers = new Map();

function parseLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('SM1BIN:')) {
    const b64 = trimmed.slice('SM1BIN:'.length).trim();
    if (!b64) return null;
    return { type: 'binary', frame: Uint8Array.from(Buffer.from(b64, 'base64')) };
  }
  if (trimmed.startsWith('SM1:')) {
    return { type: 'sms', chunk: trimmed };
  }
  return null;
}

async function handleLine(line) {
  const packet = parseLine(line);
  if (!packet) return;

  try {
    if (packet.type === 'sms') {
      const res = await fetch(`${relayUrl}/api/relay/chunk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chunk: packet.chunk, channel, from }),
      });
      const data = await res.json();
      console.log('[Bridge]', data.smsReceipt || JSON.stringify(data));
      return;
    }

    const f = packet.frame;
    if (f.length < 11 || f[0] !== 0x53 || f[1] !== 0x4d) {
      console.error('[Bridge] Ignoring invalid binary frame');
      return;
    }

    const txId = ((f[4] << 8) | f[5]).toString(16).toUpperCase().padStart(4, '0');
    const index = f[6];
    const total = f[7];
    let entry = binaryBuffers.get(txId);
    if (!entry) {
      entry = { total, frames: new Map() };
      binaryBuffers.set(txId, entry);
    }
    entry.frames.set(index, f);

    if (entry.frames.size < entry.total) {
      console.log(`[Bridge] Buffered binary frame ${txId} (${entry.frames.size}/${entry.total})`);
      return;
    }

    const ordered = [];
    for (let i = 1; i <= entry.total; i++) {
      ordered.push(Buffer.from(entry.frames.get(i)).toString('base64'));
    }
    binaryBuffers.delete(txId);

    const res = await fetch(`${relayUrl}/api/relay/binary-frames`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ framesBase64: ordered, channel, from }),
    });
    const data = await res.json();
    console.log('[Bridge]', data.smsReceipt || JSON.stringify(data));
  } catch (err) {
    console.error('[Bridge] Forward error:', err instanceof Error ? err.message : err);
  }
}

let inputStream = process.stdin;
if (serialPath) {
  try {
    execFileSync('stty', ['-F', serialPath, String(baudRate), 'raw', '-echo']);
  } catch {
    // Best-effort baud configuration on Linux/macOS
  }
  inputStream = fs.createReadStream(serialPath, { encoding: 'utf8' });
  console.log(
    `[Bridge] Listening on serial ${serialPath} @ ${baudRate} baud -> ${relayUrl} (${channel})`
  );
} else {
  console.log(`[Bridge] Listening on stdin for SM1:/SM1BIN: lines -> ${relayUrl} (${channel})`);
}

const rl = readline.createInterface({ input: inputStream, crlfDelay: Infinity });
rl.on('line', (line) => {
  void handleLine(line);
});
