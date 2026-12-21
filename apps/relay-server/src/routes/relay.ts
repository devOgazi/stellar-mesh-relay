import { Router } from 'express';
import {
  decodeBinaryFrames,
  inspectAndVerifyInnerTx,
  type TransportChannel,
} from '@stellar-mesh/protocol';
import { config } from '../config.js';
import { chunkStore } from '../chunkStore.js';
import {
  fundTestnetAccount,
  getAccountState,
  getRelayHistory,
  getTotalTipsEarnedXlm,
  submitVerifiedInnerXdr,
} from '../relayer.js';
import { sorobanRegistry } from '../sorobanRegistry.js';
import { relayStateStore } from '../storage.js';
import { eventBus } from '../ws.js';

export const relayRouter = Router();

relayRouter.get('/info', async (_req, res) => {
  try {
    const account = await getAccountState(config.relayerPublicKey);
    res.json({
      network: config.network,
      networkPassphrase: config.networkPassphrase,
      horizonUrl: config.horizonUrl,
      relayerPublicKey: config.relayerPublicKey,
      relayerBalanceXlm: account.xlmBalance,
      relayerExists: account.exists,
      minTipXlm: config.minTipXlm,
      feeBumpMaxFeeStroops: config.feeBumpMaxFeeStroops,
      totalTipsEarnedXlm: getTotalTipsEarnedXlm(),
      pendingChunks: chunkStore.listPending(),
      sorobanContractId: config.sorobanContractId || null,
      sorobanRpcUrl: config.sorobanRpcUrl,
    });
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

relayRouter.get('/registry', async (_req, res) => {
  if (!sorobanRegistry.isEnabled()) {
    res.json({
      enabled: false,
      contractId: null,
      rpcUrl: config.sorobanRpcUrl,
      relayers: [],
    });
    return;
  }
  try {
    const relayers = await sorobanRegistry.listRelayers();
    res.json({
      enabled: true,
      contractId: config.sorobanContractId,
      rpcUrl: config.sorobanRpcUrl,
      relayers,
    });
  } catch (err) {
    res.json({
      enabled: true,
      contractId: config.sorobanContractId,
      rpcUrl: config.sorobanRpcUrl,
      relayers: [],
      error: (err as Error).message,
    });
  }
});

relayRouter.get('/history', (_req, res) => {
  res.json({
    history: getRelayHistory(),
    pendingChunks: chunkStore.listPending(),
  });
});

relayRouter.post('/sync-account', async (req, res) => {
  try {
    const { publicKey } = req.body as { publicKey?: string };
    if (!publicKey || !publicKey.startsWith('G')) {
      res.status(400).json({ error: 'Valid Stellar publicKey (G...) required' });
      return;
    }
    const state = await getAccountState(publicKey);
    res.json(state);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

relayRouter.post('/fund-testnet', async (req, res) => {
  try {
    const { publicKey } = req.body as { publicKey?: string };
    if (!publicKey || !publicKey.startsWith('G')) {
      res.status(400).json({ error: 'Valid Stellar publicKey (G...) required' });
      return;
    }
    const result = await fundTestnetAccount(publicKey);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

relayRouter.post('/chunk', async (req, res) => {
  try {
    const {
      chunk,
      channel = 'sms',
      from,
    } = req.body as {
      chunk?: string;
      channel?: TransportChannel;
      from?: string;
    };
    if (!chunk) {
      res.status(400).json({ error: 'Missing chunk string' });
      return;
    }

    const added = chunkStore.addSmsChunk(chunk, channel, from);
    eventBus.emit('chunk_received', {
      txId: added.chunk.txId,
      index: added.chunk.index,
      total: added.chunk.total,
      receivedCount: added.receivedCount,
      channel,
      from,
    });

    if (!added.complete || !added.xdr) {
      res.json({
        status: 'partial',
        txId: added.chunk.txId,
        received: added.receivedCount,
        total: added.total,
      });
      return;
    }

    const relayResult = await submitVerifiedInnerXdr(added.xdr, { channel, from });
    res.status(relayResult.ok ? 200 : 422).json({
      status: relayResult.ok ? 'relayed' : 'rejected',
      txId: added.chunk.txId,
      ...relayResult,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

relayRouter.post('/binary-frames', async (req, res) => {
  try {
    const {
      framesBase64,
      channel = 'ble',
      from,
    } = req.body as {
      framesBase64?: string[];
      channel?: TransportChannel;
      from?: string;
    };
    if (!Array.isArray(framesBase64) || framesBase64.length === 0) {
      res.status(400).json({ error: 'framesBase64 array required' });
      return;
    }
    const frames = framesBase64.map((b64) => Uint8Array.from(Buffer.from(b64, 'base64')));
    const xdr = decodeBinaryFrames(frames);
    const relayResult = await submitVerifiedInnerXdr(xdr, { channel, from });
    res.status(relayResult.ok ? 200 : 422).json({
      status: relayResult.ok ? 'relayed' : 'rejected',
      ...relayResult,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

relayRouter.post('/inspect', (req, res) => {
  try {
    const { xdr } = req.body as { xdr?: string };
    if (!xdr) {
      res.status(400).json({ error: 'Missing xdr' });
      return;
    }

    const inspection = inspectAndVerifyInnerTx(xdr, config.networkPassphrase);
    const relayerTipXlm = inspection.operations
      .filter(
        (op) =>
          op.type === 'payment' && op.destination === config.relayerPublicKey && op.asset === 'XLM'
      )
      .reduce((sum, op) => sum + Number(op.amount ?? 0), 0);

    res.json({
      inspection,
      relayerTipXlm,
      minTipXlm: config.minTipXlm,
      meetsMinTip: relayerTipXlm >= config.minTipXlm,
      alreadyRelayed: Boolean(relayStateStore.findSubmittedByInnerHash(inspection.txHash)),
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

relayRouter.post('/xdr', async (req, res) => {
  try {
    const {
      xdr,
      channel = 'api',
      from,
    } = req.body as {
      xdr?: string;
      channel?: TransportChannel;
      from?: string;
    };
    if (!xdr) {
      res.status(400).json({ error: 'Missing xdr' });
      return;
    }
    const relayResult = await submitVerifiedInnerXdr(xdr, { channel, from });
    res.status(relayResult.ok ? 200 : 422).json({
      status: relayResult.ok ? 'relayed' : 'rejected',
      ...relayResult,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});
