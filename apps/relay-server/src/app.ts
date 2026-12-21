import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { relayRouter } from './routes/relay.js';
import { smsRouter } from './routes/sms.js';
import { buildCorsOptions, createRateLimiter } from './security.js';

export function createApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(cors(buildCorsOptions(config.corsOrigin)));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(
    '/api',
    createRateLimiter({
      windowMs: config.rateLimitWindowMs,
      maxRequests: config.rateLimitMaxRequests,
    })
  );

  app.get('/health', (_req, res) => {
    res.json({ ok: true, network: config.network, relayer: config.relayerPublicKey });
  });

  app.use('/api/relay', relayRouter);
  app.use('/api/sms', smsRouter);

  return app;
}
