import http from 'node:http';
import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { ensureRelayerFunded } from './relayer.js';
import { relayRouter } from './routes/relay.js';
import { smsRouter } from './routes/sms.js';
import { buildCorsOptions, createRateLimiter } from './security.js';
import { eventBus } from './ws.js';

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

const server = http.createServer(app);
eventBus.attach(server);

server.listen(config.port, () => {
  console.log(`[StellarMesh Relay] Listening on http://localhost:${config.port}`);
  console.log(`[StellarMesh Relay] Network: ${config.network} (${config.horizonUrl})`);
  console.log(`[StellarMesh Relay] Relayer Public Key: ${config.relayerPublicKey}`);
  void ensureRelayerFunded();
});

function shutdown(signal: string): void {
  console.log(`[StellarMesh Relay] Received ${signal}, shutting down gracefully...`);
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
