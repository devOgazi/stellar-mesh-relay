import { beforeEach, describe, expect, it } from 'vitest';
import {
  appendOutboxItem,
  attachReceiptToOutbox,
  clearWalletState,
  createNewWallet,
  importWalletSecret,
  loadWalletState,
  lockWalletWithPassphrase,
  unlockWalletSecret,
} from '../lib/walletStore';

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => {
        store.clear();
      },
    },
  });
}

describe('walletStore', () => {
  beforeEach(() => {
    installMemoryLocalStorage();
    clearWalletState();
  });

  it('creates, persists, and imports non-custodial Stellar wallets', () => {
    const created = createNewWallet('123', '50');
    expect(created.publicKey.startsWith('G')).toBe(true);
    expect(created.secret?.startsWith('S')).toBe(true);
    expect(loadWalletState()?.cachedSequence).toBe('123');

    const imported = importWalletSecret(created.secret!);
    expect(imported.publicKey).toBe(created.publicKey);
    expect(imported.cachedSequence).toBe('0');
  });

  it('locks and unlocks wallet secret with AES-GCM + PBKDF2 passphrase', async () => {
    const created = createNewWallet('10', '25');
    const originalSecret = created.secret!;

    const locked = await lockWalletWithPassphrase(created, 'mesh-passphrase');
    expect(locked.secret).toBeUndefined();
    expect(locked.encryptedVault?.v).toBe(1);

    const unlocked = await unlockWalletSecret(locked, 'mesh-passphrase');
    expect(unlocked).toBe(originalSecret);
    await expect(unlockWalletSecret(locked, 'wrong-pass')).rejects.toThrow();
  });

  it('appends outbox items and attaches SMS receipts by txId or txHash', () => {
    const wallet = createNewWallet('10', '25');
    const updated = appendOutboxItem(wallet, {
      id: 'item-1',
      createdAt: '2026-12-26T00:00:00.000Z',
      txId: 'ABCD',
      txHash: 'abcdef1234567890',
      recipient: 'GABC',
      amount: '5',
      asset: 'XLM',
      sequenceUsed: '11',
      chunks: ['SM1:ABCD:1/1:Z:0000:x'],
      xdr: 'AAAA',
    });

    expect(updated.outbox).toHaveLength(1);

    const withReceipt = attachReceiptToOutbox(updated, {
      ok: true,
      txHash: 'abcdef123456',
      ledger: 420,
      feeChargedStroops: '200',
    });

    expect(withReceipt.outbox?.[0].receipt?.ok).toBe(true);
    expect(withReceipt.outbox?.[0].receipt?.ledger).toBe(420);
  });
});
