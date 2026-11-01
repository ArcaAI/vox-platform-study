/** TASK-1105 L4 — exclusive capture lock + stop is final on `ConsultationHandle`. Hermetic. */

import { describe, expect, it, vi } from 'vitest';

import { Transport } from '../../core/transport';
import { CaptureHeldError, ConflictError, StopFinalError } from '../../core/errors';
import { ConsultationHandle, type ConsultationHandleDeps } from '../consultation-handle';

const BASE = 'http://localhost:8868';

const HOLDER = {
  heldSince: '2026-11-01T00:00:00.000Z',
  leaseExpiresAt: '2026-11-01T00:01:00.000Z',
  credentialClass: 'jwt',
  heldByCaller: false,
  status: 'RECORDING',
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function build(respond: (path: string, body: Record<string, unknown> | undefined) => Response) {
  const calls: Array<{ path: string; body: Record<string, unknown> | undefined }> = [];
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const path = String(input).slice(`${BASE}/api/v1/`.length);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ path, body });
    return respond(path, body);
  });
  const sleep = vi.fn(async () => undefined);
  const transport = new Transport({ baseUrl: BASE, apiKey: 'k', fetch: fetchImpl, sleep, random: () => 0.5, maxRetries: 0 });
  const closeStreamSession = vi.fn(async () => undefined);
  const stt = {
    createStreamSession: vi.fn(async () => ({ sessionId: 's1' })),
    closeStreamSession,
    socket: vi.fn(() => ({ sessionId: 's1', connected: true, connect: async () => undefined, on: () => () => undefined, close: () => undefined })),
  };
  const deps = { transport, stt: stt as never, fetch: fetchImpl, sleep, random: () => 0.5 } as ConsultationHandleDeps;
  const handle = new ConsultationHandle({ id: 'c1', patientId: 'p1', status: 'OPEN', processing: 'IDLE', version: 1 } as never, deps);
  return { handle, calls, closeStreamSession };
}

const STATE = {
  consultationId: 'c1',
  status: 'RECORDING',
  processing: 'IDLE',
  encounterSeq: 1,
  sessionId: 's1',
  recording: true,
  paused: false,
  captureHeld: true,
  version: 2,
  updatedAt: 't',
};

describe('ConsultationHandle capture lock (TASK-1105)', () => {
  it('start({ takeover: true }) sends takeover in the start body', async () => {
    const { handle, calls } = build(() => json(200, STATE));
    await handle.start({ takeover: true });
    expect(calls.find((c) => c.path === 'consultations/c1/start')!.body).toEqual({ sessionId: 's1', takeover: true });
  });

  it('start() without takeover sends no takeover key', async () => {
    const { handle, calls } = build(() => json(200, STATE));
    await handle.start();
    expect(calls.find((c) => c.path === 'consultations/c1/start')!.body).not.toHaveProperty('takeover');
  });

  it('maps 409 CONSULTATION_CAPTURE_HELD to CaptureHeldError carrying the holder, and closes the opened STT session', async () => {
    const { handle, closeStreamSession } = build(() => json(409, { code: 'CONSULTATION_CAPTURE_HELD', message: 'held', holder: HOLDER }));
    const error = await handle.start().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CaptureHeldError);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as CaptureHeldError).holder).toEqual(HOLDER);
    expect((error as CaptureHeldError).status).toBe(409);
    expect(closeStreamSession).toHaveBeenCalledWith('s1');
  });

  it('maps 409 CONSULTATION_STOP_FINAL to StopFinalError', async () => {
    const { handle } = build(() => json(409, { code: 'CONSULTATION_STOP_FINAL', message: 'final', status: 'STOPPED' }));
    const error = await handle.start().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(StopFinalError);
    expect((error as StopFinalError).consultationStatus).toBe('STOPPED');
  });

  it('tracks captureHeld from the start response and from capture_released / capture_taken_over events', async () => {
    const { handle } = build(() => json(200, STATE));
    expect(handle.captureHeld).toBeUndefined();
    await handle.start();
    expect(handle.captureHeld).toBe(true);
    const seen: string[] = [];
    handle.on('capture-taken-over', () => seen.push('taken'));
    handle.on('capture-released', () => seen.push('released'));
    handle.applyLifecycleEvent({
      type: 'capture_taken_over',
      consultationId: 'c1',
      status: 'RECORDING',
      processing: 'IDLE',
      captureHeld: true,
      version: 3,
      at: 't',
      seq: 1,
    } as never);
    expect(seen).toEqual(['taken']);
    expect(handle.captureHeld).toBe(true);
    handle.applyLifecycleEvent({
      type: 'capture_released',
      consultationId: 'c1',
      status: 'RECORDING',
      processing: 'IDLE',
      captureHeld: false,
      version: 4,
      at: 't',
      seq: 2,
    } as never);
    expect(seen).toEqual(['taken', 'released']);
    expect(handle.captureHeld).toBe(false);
  });

  it('reads the capture view from the open result', () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const transport = new Transport({ baseUrl: BASE, apiKey: 'k', fetch: fetchImpl, maxRetries: 0 });
    const handle = new ConsultationHandle(
      {
        id: 'c1',
        patientId: 'p1',
        status: 'RECORDING',
        processing: 'IDLE',
        version: 1,
        capture: { held: true, heldByCaller: false, heldSince: 't' },
      } as never,
      { transport, stt: {} as never, fetch: fetchImpl } as ConsultationHandleDeps,
    );
    expect(handle.captureHeld).toBe(true);
    expect(handle.capture).toEqual({ held: true, heldByCaller: false, heldSince: 't' });
  });
});

describe('ConsultationHandle takeover socket close (TASK-1105)', () => {
  it('a 4409 close on the capture socket sets captureTakenOver and emits capture-socket-taken-over', async () => {
    const listeners = new Map<string, (e: unknown) => void>();
    const socket = {
      sessionId: 's1',
      connected: true,
      connect: async () => undefined,
      on: (name: string, fn: (e: unknown) => void) => {
        listeners.set(name, fn);
        return () => undefined;
      },
      close: () => undefined,
    };
    const depsStt = { createStreamSession: async () => ({ sessionId: 's1' }), closeStreamSession: async () => undefined, socket: () => socket };
    const h2 = new ConsultationHandle(
      { id: 'c1', patientId: 'p1', status: 'OPEN', processing: 'IDLE', version: 1 } as never,
      { ...(handleDeps(json(200, STATE))), stt: depsStt as never },
    );
    const seen: unknown[] = [];
    h2.on('capture-socket-taken-over', (e) => seen.push(e));
    expect(h2.captureTakenOver).toBe(false);
    await h2.start();
    listeners.get('close')!({ code: 4409, requested: false, resuming: false, takenOver: true });
    expect(h2.captureTakenOver).toBe(true);
    expect(seen).toEqual([{ code: 4409 }]);
  });
});

function handleDeps(response: Response): ConsultationHandleDeps {
  const fetchImpl = vi.fn<typeof fetch>(async () => response.clone());
  const sleep = vi.fn(async () => undefined);
  const transport = new Transport({ baseUrl: BASE, apiKey: 'k', fetch: fetchImpl, sleep, random: () => 0.5, maxRetries: 0 });
  return { transport, fetch: fetchImpl, sleep, random: () => 0.5 } as unknown as ConsultationHandleDeps;
}
