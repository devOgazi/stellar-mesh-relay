import { Router } from 'express';
import { formatSyncReplySms, parseSyncRequestSms } from '@stellar-mesh/protocol';
import { chunkStore } from '../chunkStore.js';
import { config } from '../config.js';
import { getAccountState, submitVerifiedInnerXdr } from '../relayer.js';
import {
  createAfricasTalkingAuthMiddleware,
  createTwilioSignatureMiddleware,
} from '../security.js';
import { eventBus } from '../ws.js';

export const smsRouter = Router();

const verifyTwilio = createTwilioSignatureMiddleware(
  () => config.twilioAuthToken,
  () => config.publicBaseUrl
);
const verifyAfricasTalking = createAfricasTalkingAuthMiddleware(
  () => config.africasTalkingWebhookToken
);

function twimlMessage(body: string): string {
  const escaped = body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escaped}</Message></Response>`;
}

async function handleIncomingSms(
  bodyText: string,
  from: string
): Promise<{ reply: string; detail?: unknown }> {
  const trimmed = bodyText.trim();

  // Optional SMS balance & sequence sync command: SM1:SYNC:<G...>
  if (trimmed.startsWith('SM1:SYNC:')) {
    let pub: string;
    try {
      pub = parseSyncRequestSms(trimmed);
    } catch {
      return { reply: 'SM1:ERR:BAD_ADDR' };
    }
    const state = await getAccountState(pub);
    return {
      reply: formatSyncReplySms(state),
      detail: state,
    };
  }

  const added = chunkStore.addSmsChunk(trimmed, 'sms', from);
  eventBus.emit('chunk_received', {
    txId: added.chunk.txId,
    index: added.chunk.index,
    total: added.chunk.total,
    receivedCount: added.receivedCount,
    channel: 'sms',
    from,
  });

  if (!added.complete || !added.xdr) {
    return {
      reply: `SM1:ACK:${added.chunk.txId}:${added.receivedCount}/${added.total}`,
      detail: { partial: true, received: added.receivedCount, total: added.total },
    };
  }

  const relayResult = await submitVerifiedInnerXdr(added.xdr, {
    channel: 'sms',
    from,
  });

  return {
    reply: relayResult.smsReceipt,
    detail: relayResult,
  };
}

/**
 * Twilio SMS Webhook (application/x-www-form-urlencoded or JSON)
 * Returns TwiML <Response><Message>...</Message></Response>
 */
smsRouter.post('/twilio', verifyTwilio, async (req, res) => {
  try {
    const body = (req.body?.Body ?? req.body?.body ?? '') as string;
    const from = (req.body?.From ?? req.body?.from ?? 'unknown') as string;
    const { reply } = await handleIncomingSms(body, from);
    res.type('text/xml').send(twimlMessage(reply));
  } catch (err) {
    res.type('text/xml').send(twimlMessage(`SM1:ERR:${(err as Error).message.slice(0, 40)}`));
  }
});

/**
 * Africa's Talking SMS Webhook
 */
smsRouter.post('/africastalking', verifyAfricasTalking, async (req, res) => {
  try {
    const text = (req.body?.text ?? '') as string;
    const from = (req.body?.from ?? 'unknown') as string;
    const result = await handleIncomingSms(text, from);
    res.json({ ok: true, reply: result.reply, detail: result.detail });
  } catch (err) {
    res.status(400).json({ ok: false, reply: `SM1:ERR:${(err as Error).message}` });
  }
});
