/** TASK-1100 L6 — `ConsultationHandle#startGroup`: `POST :id/start { sessionIds }`. Hermetic. */

import { describe, expect, it, vi } from 'vitest';

import { Transport } from '../../core/transport';
import { ConsultationHandle, type ConsultationHandleDeps } from '../consultation-handle';

const BASE = 'http://localhost:8868';

function build(response: Record<string, unknown> | (() => Response)) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    calls.push({ method: init?.method ?? 'GET', path: String(input).slice(`${BASE}/api/v1/`.length), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    return typeof response === 'function'
      ? response()
      : new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const sleep = vi.fn(async () => undefined);
  const transport = new Transport({ baseUrl: BASE, apiKey: 'k', fetch: fetchImpl, sleep, random: () => 0.5, maxRetries: 0 });
  const deps = { transport, stt: {} as never, fetch: fetchImpl, sleep, random: () => 0.5 } as ConsultationHandleDeps;
  const handle = new ConsultationHandle({ id: 'c1', patientId: 'p1', status: 'OPEN', processing: 'IDLE', version: 1 } as never, deps);
  return { handle, calls };
}

const STATE = {
  consultationId: 'c1',
  status: 'RECORDING',
  processing: 'IDLE',
  encounterSeq: 1,
  recording: true,
  paused: false,
  version: 2,
  updatedAt: 't',
  sessionIds: ['s-doc', 's-pat'],
  captureGroupId: 'g1',
};

describe('ConsultationHandle#startGroup', () => {
  it('posts { sessionIds } (never sessionId) and returns the state with the echo', async () => {
    const { handle, calls } = build(STATE);
    const state = await handle.startGroup(['s-doc', 's-pat']);
    expect(calls[0]).toMatchObject({ method: 'POST', path: 'consultations/c1/start', body: { sessionIds: ['s-doc', 's-pat'] } });
    expect(calls[0]!.body).not.toHaveProperty('sessionId');
    expect(state.sessionIds).toEqual(['s-doc', 's-pat']);
    expect(state.captureGroupId).toBe('g1');
    expect(handle.status).toBe('RECORDING');
  });

  it('emits capture-state capturing', async () => {
    const { handle } = build(STATE);
    const seen: unknown[] = [];
    handle.on('capture-state', (e) => seen.push(e));
    await handle.startGroup(['s-doc', 's-pat']);
    expect(seen).toContainEqual(expect.objectContaining({ state: 'capturing' }));
  });

  it('rejects locally (TypeError, no request) for 0, more than 4, blank or repeated ids', async () => {
    const { handle, calls } = build(STATE);
    await expect(handle.startGroup([])).rejects.toThrow(TypeError);
    await expect(handle.startGroup(['a', 'b', 'c', 'd', 'e'])).rejects.toThrow(TypeError);
    await expect(handle.startGroup(['a', ' '])).rejects.toThrow(TypeError);
    await expect(handle.startGroup(['a', 'a'])).rejects.toThrow(TypeError);
    expect(calls).toHaveLength(0);
  });
});
