/**
 * TASK-1100 L6 — browser SDK parity: `sendClock`, `speaker_role` validation on `setMetadata`, and the
 * capture fields surviving `normalizeTranscript`.
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SttWebSocketClient } from '../SttWebSocketClient';
import { createMockLogger } from '../../__tests__/setup';

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  url: string;
  readyState = 0;
  onopen: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  binaryType: BinaryType = 'blob';
  bufferedAmount = 0;
  sent: Array<string | ArrayBufferLike> = [];
  constructor(url: string) {
    this.url = url;
  }
  send(data: string | ArrayBufferLike): void {
    this.sent.push(data);
  }
  close(code?: number): void {
    this.readyState = 3;
    this.onclose?.(new CloseEvent('close', { code: code ?? 1000 }));
  }
  simulateOpen(): void {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }
  simulateMessage(data: string): void {
    this.onmessage?.(new MessageEvent('message', { data }));
  }
}

const original = globalThis.WebSocket;
let ws: MockWebSocket | null = null;

beforeEach(() => {
  ws = null;
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = class extends MockWebSocket {
    constructor(url: string) {
      super(url);
      ws = this;
    }
  };
});
afterEach(() => {
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = original;
});

async function connectedClient() {
  const client = new SttWebSocketClient(createMockLogger());
  const p = client.connect('wss://api.example.com/ws/stream?tenantId=t');
  ws!.simulateOpen();
  await p;
  return client;
}

describe('SttWebSocketClient capture group (TASK-1100)', () => {
  it('sendClock sends {type:"clock", captureMs}', async () => {
    const client = await connectedClient();
    client.sendClock(1_793_012_345_678);
    expect(JSON.parse(ws!.sent[ws!.sent.length - 1] as string)).toEqual({ type: 'clock', captureMs: 1_793_012_345_678 });
    client.disconnect();
  });

  it('sendClock defaults to Date.now() and rejects a non-finite value', async () => {
    const client = await connectedClient();
    vi.spyOn(Date, 'now').mockReturnValue(1_793_000_000_000);
    client.sendClock();
    expect(JSON.parse(ws!.sent[ws!.sent.length - 1] as string)).toEqual({ type: 'clock', captureMs: 1_793_000_000_000 });
    expect(() => client.sendClock(Number.NaN)).toThrow(RangeError);
    vi.restoreAllMocks();
    client.disconnect();
  });

  it('setMetadata accepts a SpeakerRole and rejects anything else before sending', async () => {
    const client = await connectedClient();
    client.setMetadata({ speaker_role: 'ATTENDANT' });
    expect(JSON.parse(ws!.sent[ws!.sent.length - 1] as string)).toEqual({ type: 'metadata', metadata: { speaker_role: 'ATTENDANT' } });
    const before = ws!.sent.length;
    expect(() => client.setMetadata({ speaker_role: 'nurse' })).toThrow(TypeError);
    expect(ws!.sent).toHaveLength(before);
    client.disconnect();
  });

  it('normalizeTranscript keeps the capture fields and drops malformed ones', async () => {
    const client = await connectedClient();
    const cb = vi.fn();
    client.onTranscript(cb);
    ws!.simulateMessage(
      JSON.stringify({
        type: 'transcript',
        text: 'hi',
        start_time: 0,
        end_time: 1,
        is_final: true,
        speakerRole: 'PATIENT',
        micId: 'pat',
        captureGroupId: 'g1',
        wallStartMs: 100,
        wallEndMs: 900,
        levelDbfs: -21.5,
      }),
    );
    expect(cb).toHaveBeenLastCalledWith(
      expect.objectContaining({ speakerRole: 'PATIENT', micId: 'pat', captureGroupId: 'g1', wallStartMs: 100, wallEndMs: 900, levelDbfs: -21.5 }),
    );
    ws!.simulateMessage(
      JSON.stringify({ type: 'transcript', text: 'x', start_time: 0, end_time: 1, is_final: true, speakerRole: 'nurse', micId: 5, wallStartMs: 'x' }),
    );
    const last = cb.mock.calls[cb.mock.calls.length - 1]![0];
    expect(last).not.toHaveProperty('speakerRole');
    expect(last).not.toHaveProperty('micId');
    expect(last).not.toHaveProperty('wallStartMs');
    client.disconnect();
  });

  it('an ungrouped transcript gains no capture keys', async () => {
    const client = await connectedClient();
    const cb = vi.fn();
    client.onTranscript(cb);
    ws!.simulateMessage(JSON.stringify({ type: 'transcript', text: 'hi', start_time: 0, end_time: 1, is_final: true }));
    const r = cb.mock.calls[cb.mock.calls.length - 1]![0];
    for (const k of ['speakerRole', 'micId', 'captureGroupId', 'wallStartMs', 'wallEndMs', 'levelDbfs']) expect(r).not.toHaveProperty(k);
    client.disconnect();
  });

  it('an ungrouped final keeps its levelDbfs and gains no capture identity', async () => {
    const client = await connectedClient();
    const cb = vi.fn();
    client.onTranscript(cb);
    ws!.simulateMessage(JSON.stringify({ type: 'transcript', text: 'hi', start_time: 0, end_time: 1, is_final: true, levelDbfs: -24.25 }));
    const r = cb.mock.calls[cb.mock.calls.length - 1]![0];
    expect(r.levelDbfs).toBe(-24.25);
    for (const k of ['speakerRole', 'micId', 'captureGroupId', 'wallStartMs', 'wallEndMs']) expect(r).not.toHaveProperty(k);
    client.disconnect();
  });
});
