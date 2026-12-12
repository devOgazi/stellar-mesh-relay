import { Keypair } from '@stellar/stellar-sdk';
import {
  decryptSecretVault,
  encryptSecretVault,
  type EncryptedVaultPayload,
} from '@stellar-mesh/protocol';

const STORAGE_KEY = 'stellarmesh.wallet.v1';

export interface StoredWalletState {
  publicKey: string;
  /** Either plaintext secret (for instant demo) or encrypted vault */
  secret?: string;
  encryptedVault?: EncryptedVaultPayload;
  cachedSequence: string;
  cachedBalanceXlm: string;
  lastSyncedAt?: string;
}

export function loadWalletState(): StoredWalletState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as StoredWalletState;
  } catch {
    return null;
  }
}

export function saveWalletState(state: StoredWalletState): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

export function clearWalletState(): void {
  localStorage.removeItem(STORAGE_KEY);
}

export function createNewWallet(initialSequence = '0', initialBalance = '0'): StoredWalletState {
  const kp = Keypair.random();
  const state: StoredWalletState = {
    publicKey: kp.publicKey(),
    secret: kp.secret(),
    cachedSequence: initialSequence,
    cachedBalanceXlm: initialBalance,
  };
  saveWalletState(state);
  return state;
}

export function importWalletSecret(secret: string): StoredWalletState {
  const kp = Keypair.fromSecret(secret.trim());
  const state: StoredWalletState = {
    publicKey: kp.publicKey(),
    secret: kp.secret(),
    cachedSequence: '0',
    cachedBalanceXlm: '0',
  };
  saveWalletState(state);
  return state;
}

export async function lockWalletWithPassphrase(
  state: StoredWalletState,
  passphrase: string
): Promise<StoredWalletState> {
  if (!state.secret) throw new Error('Wallet is already locked');
  const encryptedVault = await encryptSecretVault(state.secret, passphrase);
  const next: StoredWalletState = {
    publicKey: state.publicKey,
    encryptedVault,
    cachedSequence: state.cachedSequence,
    cachedBalanceXlm: state.cachedBalanceXlm,
    lastSyncedAt: state.lastSyncedAt,
  };
  saveWalletState(next);
  return next;
}

export async function unlockWalletSecret(
  state: StoredWalletState,
  passphrase?: string
): Promise<string> {
  if (state.secret) return state.secret;
  if (!state.encryptedVault) throw new Error('No key stored');
  if (!passphrase) throw new Error('Passphrase required to unlock wallet');
  return decryptSecretVault(state.encryptedVault, passphrase);
}
