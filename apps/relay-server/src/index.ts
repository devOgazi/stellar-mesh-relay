import http from 'node:http';
import { createApp } from './app.js';
import { config, getMainnetSecurityWarnings } from './config.js';
import { ensureRelayerFunded } from './relayer.js';
import { relayStateStore } from './storage.js';
import { eventBus } from './ws.js';

const app = createApp();
const server = http.createServer(app);
eventBus.attach(server);

server.listen(config.port, () => {
  console.log(`[StellarMesh Relay] Listening on http://localhost:${config.port}`);
  console.log(`[StellarMesh Relay] Network: ${config.network} (${config.horizonUrl})`);
  console.log(`[StellarMesh Relay] Relayer Public Key: ${config.relayerPublicKey}`);
  for (const warning of getMainnetSecurityWarnings(config)) {
    console.warn(`[StellarMesh Relay][SECURITY] ${warning}`);
  }
  void ensureRelayerFunded();
});

function shutdown(signal: string): void {
  console.log(`[StellarMesh Relay] Received ${signal}, shutting down gracefully...`);
  server.close(() => {
    relayStateStore.close();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
