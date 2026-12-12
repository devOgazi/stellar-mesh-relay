import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { Keypair, Networks } from '@stellar/stellar-sdk';

dotenv.config();

export interface RelayConfig {
  port: number;
  network: 'testnet' | 'public';
  networkPassphrase: string;
  horizonUrl: string;
  relayerSecret: string;
  relayerPublicKey: string;
  minTipXlm: number;
  feeBumpMaxFeeStroops: string;
  dataFile: string;
}

function loadOrCreateRelayerKeypair(): Keypair {
  const envSecret = process.env.RELAYER_SECRET?.trim();
  if (envSecret) {
    return Keypair.fromSecret(envSecret);
  }

  const keyFile = path.resolve(process.cwd(), '.relayer-key.json');
  if (fs.existsSync(keyFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
      if (parsed.secret) {
        return Keypair.fromSecret(parsed.secret);
      }
    } catch {
      // Fall through to generate a new keypair
    }
  }

  const kp = Keypair.random();
  fs.writeFileSync(
    keyFile,
    JSON.stringify(
      {
        publicKey: kp.publicKey(),
        secret: kp.secret(),
        createdAt: new Date().toISOString(),
      },
      null,
      2
    ),
    'utf8'
  );
  return kp;
}

const network = process.env.STELLAR_NETWORK === 'public' ? 'public' : 'testnet';
const kp = loadOrCreateRelayerKeypair();

export const config: RelayConfig = {
  port: Number(process.env.PORT ?? 4000),
  network,
  networkPassphrase: network === 'public' ? Networks.PUBLIC : Networks.TESTNET,
  horizonUrl:
    process.env.HORIZON_URL?.trim() ||
    (network === 'public' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org'),
  relayerSecret: kp.secret(),
  relayerPublicKey: kp.publicKey(),
  minTipXlm: Number(process.env.MIN_TIP_XLM ?? '0'),
  feeBumpMaxFeeStroops: process.env.FEE_BUMP_MAX_FEE ?? '10000',
  dataFile: process.env.RELAY_DATA_FILE?.trim() || path.resolve(process.cwd(), '.relay-state.json'),
};
