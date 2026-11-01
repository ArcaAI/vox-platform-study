/** TASK-1100 L6 — session-create request bodies for a capture group, and the N-member helper. Hermetic (`fetch` double). */

import { describe, expect, it, vi } from 'vitest';

import { Transport } from '../../core/transport';
import { SttResource } from '../stt';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function build(opts: { failMic?: string } = {}) {
  const bodies: Array<Record<string, unknown>> = [];
  const deleted: string[] = [];
  let n = 0;
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if ((init?.method ?? 'GET') === 'DELETE') {
      deleted.push(url.split('/').pop() as string);
      return new Response(null, { status: 204 });
    }
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    if (opts.failMic && body.micId === opts.failMic) return json(409, { code: 'STT_CONCURRENCY_LIMIT', message: 'full' });
    n += 1;
    return json(200, { sessionId: `s-${n}`, status: 'active', wsUrl: '/ws/stt/stream', ticket: `t-${n}`, ticketExpiresAt: 9e12, ...body });
  });
  const stt = new SttResource(new Transport({ baseUrl: 'http://localhost:8868', fetch: fetchImpl, maxRetries: 0 }));
  return { stt, bodies, deleted };
}

describe('SttResource#createStreamSession — capture member fields', () => {
  it('sends captureGroupId, micId and speakerRole verbatim', async () => {
    const { stt, bodies } = build();
    const res = await stt.createStreamSession({ consultationId: 'c1', captureGroupId: '0193a0a0-0000-7000-8000-000000000001', micId: 'doc', speakerRole: 'CLINICIAN' });
    expect(bodies[0]).toEqual({ consultationId: 'c1', captureGroupId: '0193a0a0-0000-7000-8000-000000000001', micId: 'doc', speakerRole: 'CLINICIAN' });
    expect(res.micId).toBe('doc');
  });
});

describe('SttResource#createCaptureGroup', () => {
  it('opens one session per member sharing one captureGroupId, preserving order', async () => {
    const { stt, bodies } = build();
    const group = await stt.createCaptureGroup('c1', [
      { micId: 'doc', speakerRole: 'CLINICIAN' },
      { micId: 'pat', speakerRole: 'PATIENT' },
    ]);
    expect(group.captureGroupId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(bodies).toHaveLength(2);
    expect(new Set(bodies.map((b) => b.captureGroupId))).toEqual(new Set([group.captureGroupId]));
    expect(group.members.map((m) => [m.micId, m.speakerRole, m.session.sessionId !== undefined])).toEqual([
      ['doc', 'CLINICIAN', true],
      ['pat', 'PATIENT', true],
    ]);
    expect(bodies.every((b) => b.consultationId === 'c1')).toBe(true);
    expect(group.sessionIds).toHaveLength(2);
  });

  it('uses a caller-supplied captureGroupId and extra request fields', async () => {
    const { stt, bodies } = build();
    const group = await stt.createCaptureGroup('c1', [{ micId: 'a' }], { captureGroupId: '0193a0a0-0000-7000-8000-0000000000aa', language: 'en' });
    expect(group.captureGroupId).toBe('0193a0a0-0000-7000-8000-0000000000aa');
    expect(bodies[0]).toMatchObject({ language: 'en', micId: 'a' });
    expect(bodies[0]).not.toHaveProperty('speakerRole');
  });

  it('rejects locally: empty, more than 4, duplicate or malformed micId, bad role — no request is made', async () => {
    const { stt, bodies } = build();
    await expect(stt.createCaptureGroup('c1', [])).rejects.toThrow(TypeError);
    await expect(stt.createCaptureGroup('c1', ['a', 'b', 'c', 'd', 'e'].map((micId) => ({ micId })))).rejects.toThrow(TypeError);
    await expect(stt.createCaptureGroup('c1', [{ micId: 'a' }, { micId: 'a' }])).rejects.toThrow(TypeError);
    await expect(stt.createCaptureGroup('c1', [{ micId: 'bad id!' }])).rejects.toThrow(TypeError);
    await expect(stt.createCaptureGroup('c1', [{ micId: 'a', speakerRole: 'NURSE' as never }])).rejects.toThrow(TypeError);
    expect(bodies).toHaveLength(0);
  });

  it('closes the members it already opened when one create fails, then rethrows', async () => {
    const { stt, deleted } = build({ failMic: 'pat' });
    await expect(stt.createCaptureGroup('c1', [{ micId: 'doc' }, { micId: 'pat' }])).rejects.toThrow();
    expect(deleted).toEqual(['s-1']);
  });
});
