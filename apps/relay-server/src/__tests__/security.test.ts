import { describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { config, getMainnetSecurityWarnings } from '../config.js';
import {
  buildCorsOptions,
  computeTwilioSignature,
  createRateLimiter,
  verifyTwilioSignature,
} from '../security.js';

describe('Security middleware & helpers', () => {
  it('computes and verifies valid Twilio HMAC-SHA1 signatures', () => {
    const authToken = 'super-secret-twilio-token';
    const url = 'https://relay.example.com/api/sms/twilio';
    const params = {
      From: '+15550109999',
      Body: 'SM1:A1B2:1/2:Z:9F01:payload',
    };

    const sig = computeTwilioSignature(authToken, url, params);
    expect(verifyTwilioSignature(authToken, url, params, sig)).toBe(true);
    expect(verifyTwilioSignature(authToken, url, { ...params, Body: 'tampered' }, sig)).toBe(false);
    expect(verifyTwilioSignature(authToken, url, params, 'invalid-sig')).toBe(false);
  });

  it('enforces per-IP rate limits and returns 429 when exceeded', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2 });

    const makeRes = () => {
      const headers = new Map<string, string>();
      const res = {
        statusCode: 200,
        body: null as unknown,
        setHeader(k: string, v: string) {
          headers.set(k, v);
        },
        status(code: number) {
          this.statusCode = code;
          return this;
        },
        json(payload: unknown) {
          this.body = payload;
          return this;
        },
      };
      return res;
    };

    const req = { ip: '127.0.0.1' } as Request;

    const next1 = vi.fn() as unknown as NextFunction;
    limiter(req, makeRes() as unknown as Response, next1);
    expect(next1).toHaveBeenCalledTimes(1);

    const next2 = vi.fn() as unknown as NextFunction;
    limiter(req, makeRes() as unknown as Response, next2);
    expect(next2).toHaveBeenCalledTimes(1);

    const res3 = makeRes();
    const next3 = vi.fn() as unknown as NextFunction;
    limiter(req, res3 as unknown as Response, next3);
    expect(next3).not.toHaveBeenCalled();
    expect(res3.statusCode).toBe(429);
  });

  it('builds CORS options for wildcard and comma-separated allowlists', () => {
    expect(buildCorsOptions('*')).toEqual({ origin: true });
    expect(buildCorsOptions('https://app.example.com, https://admin.example.com')).toEqual({
      origin: ['https://app.example.com', 'https://admin.example.com'],
    });
  });

  it('emits security warnings when running public mainnet with permissive defaults', () => {
    const warnings = getMainnetSecurityWarnings(
      {
        ...config,
        network: 'public',
        corsOrigin: '*',
        twilioAuthToken: '',
        africasTalkingWebhookToken: '',
      },
      {}
    );
    expect(warnings.length).toBe(4);
    expect(getMainnetSecurityWarnings({ ...config, network: 'testnet' }, {})).toEqual([]);
  });
});
