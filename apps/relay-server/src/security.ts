import crypto from 'node:crypto';
import type { CorsOptions } from 'cors';
import type { Request, RequestHandler } from 'express';

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Computes Twilio's X-Twilio-Signature (HMAC-SHA1 base64 over URL + sorted POST params).
 */
export function computeTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string>
): string {
  const sortedKeys = Object.keys(params).sort();
  let data = url;
  for (const key of sortedKeys) {
    data += key + params[key];
  }
  return crypto.createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
}

export function verifyTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string>,
  signature: string
): boolean {
  if (!authToken || !signature) return false;
  const expected = computeTwilioSignature(authToken, url, params);
  return timingSafeStringEqual(expected, signature);
}

function extractBodyParams(body: unknown): Record<string, string> {
  if (!body || typeof body !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    if (v !== undefined && v !== null) {
      out[k] = String(v);
    }
  }
  return out;
}

export function createTwilioSignatureMiddleware(
  getAuthToken: () => string,
  getPublicBaseUrl: () => string
): RequestHandler {
  return (req, res, next) => {
    const authToken = getAuthToken().trim();
    if (!authToken) {
      next();
      return;
    }

    const base =
      getPublicBaseUrl().trim().replace(/\/$/, '') ||
      `${req.protocol}://${req.get('host') ?? 'localhost'}`;
    const fullUrl = `${base}${req.originalUrl}`;
    const signature = req.header('x-twilio-signature') ?? '';
    const params = extractBodyParams(req.body);

    if (!verifyTwilioSignature(authToken, fullUrl, params, signature)) {
      res
        .status(403)
        .type('text/xml')
        .send(
          '<?xml version="1.0" encoding="UTF-8"?><Response><Message>SM1:ERR:INVALID_SIG</Message></Response>'
        );
      return;
    }

    next();
  };
}

export function createAfricasTalkingAuthMiddleware(getToken: () => string): RequestHandler {
  return (req, res, next) => {
    const expected = getToken().trim();
    if (!expected) {
      next();
      return;
    }

    const headerToken = req.header('x-webhook-token') ?? '';
    const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
    const provided = headerToken || queryToken;

    if (!provided || !timingSafeStringEqual(expected, provided)) {
      res.status(403).json({ ok: false, error: 'Invalid webhook token' });
      return;
    }

    next();
  };
}

function getClientIp(req: Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function createRateLimiter(opts: { windowMs: number; maxRequests: number }): RequestHandler {
  const windowMs = Math.max(1000, opts.windowMs);
  const maxRequests = Math.max(1, opts.maxRequests);
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return (req, res, next) => {
    const now = Date.now();
    if (buckets.size > 1000) {
      for (const [key, bucket] of buckets.entries()) {
        if (now >= bucket.resetAt) {
          buckets.delete(key);
        }
      }
    }

    const ip = getClientIp(req);
    let bucket = buckets.get(ip);
    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(ip, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, maxRequests - bucket.count);
    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > maxRequests) {
      res.status(429).json({ error: 'Too many requests, please try again later.' });
      return;
    }

    next();
  };
}

export function buildCorsOptions(corsOrigin: string): CorsOptions {
  const trimmed = corsOrigin.trim();
  if (!trimmed || trimmed === '*') {
    return { origin: true };
  }
  const allowlist = trimmed
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  return { origin: allowlist };
}
