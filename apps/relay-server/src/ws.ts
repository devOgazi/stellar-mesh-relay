import { WebSocketServer, WebSocket } from 'ws';
import type { Server } from 'node:http';

export type RelayWsEventType =
  | 'chunk_received'
  | 'tx_verified'
  | 'tx_submitted'
  | 'tx_deduplicated'
  | 'tx_failed'
  | 'soroban_recorded';

export interface RelayWsEvent {
  type: RelayWsEventType;
  timestamp: string;
  data: Record<string, unknown>;
}

class RelayEventBus {
  private wss: WebSocketServer | null = null;

  attach(server: Server): void {
    this.wss = new WebSocketServer({ server, path: '/ws' });
    this.wss.on('connection', (socket) => {
      socket.send(
        JSON.stringify({
          type: 'connected',
          timestamp: new Date().toISOString(),
          data: { message: 'Connected to StellarMesh Relayer telemetry' },
        })
      );
    });
  }

  emit(type: RelayWsEventType, data: Record<string, unknown>): void {
    if (!this.wss) return;
    const payload = JSON.stringify({
      type,
      timestamp: new Date().toISOString(),
      data,
    } satisfies RelayWsEvent);

    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }
}

export const eventBus = new RelayEventBus();
