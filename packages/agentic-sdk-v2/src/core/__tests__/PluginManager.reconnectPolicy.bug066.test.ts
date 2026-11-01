/**
 * BUG-066 OD-2 — the SDK's own audio path adopts the reconnect policy the gateway SERVED on
 * stream-session create (`reconnectPolicy`): PluginManager hands it to the socket client, which
 * clamps it to the shared bounds. A gateway that predates the field changes nothing.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@arcaai/stt', () => ({ createSTT: vi.fn() }));

const captured: { onSessionCreated?: (response: unknown) => void } = {};
const applyReconnectPolicy = vi.fn();

vi.mock('../StreamingSessionManager', () => ({
  StreamingSessionManager: class {
    refreshTicket = vi.fn(async () => 'ticket');
    bindControlChannel = vi.fn();
    onSessionCreated(cb: (response: unknown) => void) {
      captured.onSessionCreated = cb;
    }
  },
}));

vi.mock('../SttWebSocketClient', () => ({
  SttWebSocketClient: class {
    applyReconnectPolicy = applyReconnectPolicy;
    onDisconnect() {}
    onReconnect() {}
    onReconnected() {}
    onReconnectFailed() {}
    onCaptureTakenOver() {}
    onGap() {}
    onStatus() {}
  },
}));

import { PluginManager } from '../PluginManager';
import { createMockLogger } from '../../__tests__/setup';
import type { AgenticClient } from '../AgenticClient';

const apiClient = {
  post: vi.fn(),
  get: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  getBaseUrl: vi.fn(() => 'https://api.test'),
} as unknown as AgenticClient;

describe('PluginManager — served reconnect policy (BUG-066 OD-2)', () => {
  beforeEach(() => {
    delete captured.onSessionCreated;
    applyReconnectPolicy.mockClear();
    const manager = new PluginManager({ stt: { enabled: true, provider: 'backend', language: 'en' } }, createMockLogger(), apiClient, false);
    manager.buildStreamingTransport({ enabled: true, provider: 'backend' }, 'asr-1');
  });

  it('hands a served policy to the socket client', () => {
    const reconnectPolicy = { maxAttempts: 7, baseDelayMs: 500, maxDelayMs: 8_000, resumeGraceMs: 20_000 };
    captured.onSessionCreated?.({ sessionId: 's', reconnectPolicy });
    expect(applyReconnectPolicy).toHaveBeenCalledWith(reconnectPolicy);
  });

  it('an older gateway with no reconnectPolicy leaves the client policy alone', () => {
    captured.onSessionCreated?.({ sessionId: 's' });
    expect(applyReconnectPolicy).not.toHaveBeenCalled();
  });
});
