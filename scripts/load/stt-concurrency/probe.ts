/**
 * What the SDK socket does not surface. `RealtimeSttCloseEvent` carries the close code but not the reason, and the
 * send buffer and the raw socket are private. Since `RealtimeSttSocket` takes `globalThis.WebSocket` at open time,
 * a subclass installed there sees all three without changing the SDK or what goes on the wire.
 */
import type { TransportProbe } from './session';

interface ProbeEntry {
  socket?: WebSocket;
  closeCode?: number;
  closeReason?: string;
}

export interface WebSocketProbes {
  forSession(sessionId: string): TransportProbe;
}

export function installWebSocketProbe(scope: { WebSocket: typeof WebSocket } = globalThis): WebSocketProbes {
  const entries = new Map<string, ProbeEntry>();
  const entryFor = (sessionId: string): ProbeEntry => {
    const entry = entries.get(sessionId) ?? {};
    entries.set(sessionId, entry);
    return entry;
  };

  const Native = scope.WebSocket;
  scope.WebSocket = class ProbedWebSocket extends Native {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      const sessionId = new URL(String(url)).searchParams.get('sessionId');
      if (!sessionId) return;
      const entry = entryFor(sessionId);
      entry.socket = this;
      this.addEventListener('close', (event) => {
        entry.closeCode = event.code;
        entry.closeReason = event.reason;
      });
    }
  };

  return {
    forSession(sessionId) {
      const entry = entryFor(sessionId);
      return {
        closeCode: () => entry.closeCode,
        closeReason: () => entry.closeReason,
        bufferedBytes: () => entry.socket?.bufferedAmount ?? 0,
        forceClose: () => {
          try {
            entry.socket?.close();
          } catch {
            // Already closing: nothing left to do.
          }
        },
      };
    },
  };
}
