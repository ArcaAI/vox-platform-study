import { describe, expect, it } from 'vitest';
import { installWebSocketProbe } from '../probe';

class FakeWebSocket extends EventTarget {
  bufferedAmount = 4096;
  closed: number[] = [];
  constructor(readonly url: string) {
    super();
  }
  close(code?: number): void {
    this.closed.push(code ?? 1005);
  }
}

function closeEvent(code: number, reason: string): Event {
  return Object.assign(new Event('close'), { code, reason });
}

describe('installWebSocketProbe', () => {
  it('captures the close reason the SDK close event does not carry, by session', () => {
    const scope = { WebSocket: FakeWebSocket as unknown as typeof WebSocket };
    const probes = installWebSocketProbe(scope);
    const socket = new scope.WebSocket('wss://host/ws/stt/stream?sessionId=abc&ticket=t') as unknown as FakeWebSocket;
    socket.dispatchEvent(closeEvent(1011, 'TENANT_LOCK_UNAVAILABLE'));
    const probe = probes.forSession('abc');
    expect(probe.closeCode()).toBe(1011);
    expect(probe.closeReason()).toBe('TENANT_LOCK_UNAVAILABLE');
  });

  it('reads the send buffer of the live socket, and force-closes it', () => {
    const scope = { WebSocket: FakeWebSocket as unknown as typeof WebSocket };
    const probes = installWebSocketProbe(scope);
    const socket = new scope.WebSocket('wss://host/x?sessionId=abc') as unknown as FakeWebSocket;
    const probe = probes.forSession('abc');
    expect(probe.bufferedBytes()).toBe(4096);
    probe.forceClose();
    expect(socket.closed).toHaveLength(1);
  });

  it('answers quietly for a session that has no socket yet', () => {
    const probes = installWebSocketProbe({ WebSocket: FakeWebSocket as unknown as typeof WebSocket });
    const probe = probes.forSession('none');
    expect(probe.closeCode()).toBeUndefined();
    expect(probe.bufferedBytes()).toBe(0);
    expect(() => probe.forceClose()).not.toThrow();
  });
});
