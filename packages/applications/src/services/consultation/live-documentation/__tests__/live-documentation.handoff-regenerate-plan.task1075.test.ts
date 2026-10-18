/**
 * TASK-1075 — a regenerate gets a FRESH note plan.
 *
 * Round 4 (consultation 01a14e1a-…): a regenerate while the note waited for review superseded the
 * governing run (TASK-1074). The new run's finalizer read the live handoff, which handed it the plan
 * remembered on the handoff record for the FIRST run (same transcript ⇒ same segment head ⇒
 * "current"). Its calls carried the same `note-plan:{planId}:{callId}` idempotency keys, Text
 * answered every one from its cache, and the "regenerated" note was byte-identical with no LLM call.
 *
 * Contract: the remembered plan is reused only by the run it was composed for (its own retries and
 * polls). A different run — a superseding regenerate — composes a fresh plan from the current state.
 */
import { describe, expect, it, vi } from 'vitest';

import { LiveDocumentationService } from '../live-documentation.service';

const TENANT = 'tenant-regen-plan';
const CID = 'consultation-regen-plan';
const RECORD = { endedAt: '2026-10-18T08:27:00.000Z', tenantId: TENANT, outputs: {}, noteNodeIds: ['n_summary'] };
const ref = (n: number) => ({ consultationId: CID, mode: 'final' as const, planId: `0199a000-0000-7000-8000-00000000000${n}` });

function buildService(composeNotePlan: ReturnType<typeof vi.fn>) {
  const stored = new Map<string, string>([[`live-doc:handoff:${CID}`, JSON.stringify(RECORD)]]);
  const cache = {
    get: vi.fn(async (key: string) => stored.get(key) ?? null),
    exists: vi.fn(async (key: string) => stored.has(key)),
    set: vi.fn().mockResolvedValue(undefined),
    setex: vi.fn(async (key: string, _ttl: number, value: string) => {
      stored.set(key, value);
    }),
    publish: vi.fn().mockResolvedValue(undefined),
    del: vi.fn().mockResolvedValue(undefined),
  };
  const args: unknown[] = new Array(34).fill(undefined);
  args[0] = { axiosRef: { post: vi.fn() }, post: vi.fn() };
  args[1] = { get: vi.fn(() => undefined) };
  args[2] = cache;
  args[3] = { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() };
  args[15] = {
    findById: vi.fn(async () => ({
      id: CID,
      tenantId: TENANT,
      doctorId: 'doctor-1',
      departmentId: null,
      status: 'STOPPED',
      metadata: null,
      // The SAME transcript for both runs: a regenerate adds no speech.
      segmentSeqHead: 79,
      currentEncounterSeq: 1,
    })),
  };
  args[32] = { composeNotePlan };
  const service = new (LiveDocumentationService as unknown as new (...a: unknown[]) => LiveDocumentationService)(...args);
  return { service, stored };
}

describe('readLiveHandoff — a superseding run composes its own note plan (TASK-1075)', () => {
  it('a different run on the same transcript gets a fresh plan, not the one remembered for the first run', async () => {
    const composeNotePlan = vi
      .fn()
      .mockResolvedValueOnce({ notePlanRef: ref(1), strategy: 'single_pass', callCount: 1 })
      .mockResolvedValueOnce({ notePlanRef: ref(2), strategy: 'single_pass', callCount: 1 });
    const { service, stored } = buildService(composeNotePlan);

    const first = await service.readLiveHandoff(CID, ['n_summary'], 'run-first');
    expect(first.outputs).toEqual({ n_summary: { text: '', note_plan_ref: ref(1) } });

    const regenerate = await service.readLiveHandoff(CID, ['n_summary'], 'run-regenerate');
    expect(regenerate.ended).toBe(true);
    expect(regenerate.outputs).toEqual({ n_summary: { text: '', note_plan_ref: ref(2) } });
    expect(composeNotePlan).toHaveBeenCalledTimes(2);
    expect(JSON.parse(stored.get(`live-doc:handoff:${CID}`)!)).toMatchObject({ notePlanRef: ref(2), notePlanRunId: 'run-regenerate' });
  });

  it('the same run polling again reuses its own remembered plan', async () => {
    const composeNotePlan = vi.fn().mockResolvedValue({ notePlanRef: ref(1), strategy: 'single_pass', callCount: 1 });
    const { service } = buildService(composeNotePlan);

    await service.readLiveHandoff(CID, ['n_summary'], 'run-first');
    const again = await service.readLiveHandoff(CID, ['n_summary'], 'run-first');

    expect(again.outputs).toEqual({ n_summary: { text: '', note_plan_ref: ref(1) } });
    expect(composeNotePlan).toHaveBeenCalledTimes(1);
  });
});
