import { Keypair } from '@stellar/stellar-sdk';
import {
  decryptSecretVault,
  encryptSecretVault,
  type EncryptedVaultPayload,
  type RelayReceipt,
} from '@stellar-mesh/protocol';

const STORAGE_KEY = 'stellarmesh.wallet.v1';

export interface OfflineOutboxItem {
  id: string;
  createdAt: string;
  txId: string;
  txHash: string;
  recipient: string;
  amount: string;
  asset: string;
  tipXlm?: string;
  memo?: string;
  sequenceUsed: string;
  chunks: string[];
  xdr: string;
  receipt?: RelayReceipt;
}

export interface StoredWalletState {
  publicKey: string;
  /** Either plaintext secret (for instant demo) or encrypted vault */
  secret?: string;
  encryptedVault?: EncryptedVaultPayload;
  cachedSequence: string;
  cachedBalanceXlm: string;
  lastSyncedAt?: string;
  outbox?: OfflineOutboxItem[];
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
    outbox: state.outbox,
  };
  saveWalletState(next);
  return next;
}

const MAX_OUTBOX_ITEMS = 20;

export function appendOutboxItem(
  state: StoredWalletState,
  item: OfflineOutboxItem
): StoredWalletState {
  const existing = state.outbox ?? [];
  const next: StoredWalletState = {
    ...state,
    outbox: [item, ...existing].slice(0, MAX_OUTBOX_ITEMS),
  };
  saveWalletState(next);
  return next;
}

export function attachReceiptToOutbox(
  state: StoredWalletState,
  receipt: RelayReceipt
): StoredWalletState {
  const existing = state.outbox ?? [];
  if (existing.length === 0) return state;

  let updated = false;
  const nextOutbox = existing.map((item) => {
    if (updated) return item;
    if (receipt.txHash && item.txHash.startsWith(receipt.txHash)) {
      updated = true;
      return { ...item, receipt };
    }
    return item;
  });

  if (!updated) {
    const idx = nextOutbox.findIndex((item) => !item.receipt);
    if (idx !== -1) {
      nextOutbox[idx] = { ...nextOutbox[idx], receipt };
      updated = true;
    }
  }

  if (!updated) return state;

  const next: StoredWalletState = {
    ...state,
    outbox: nextOutbox,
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
