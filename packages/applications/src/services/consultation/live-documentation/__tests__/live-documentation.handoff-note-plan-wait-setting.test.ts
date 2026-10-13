/**
 * The live-handoff read's note-plan wait is a governed platform setting, not a constant.
 *
 * The fact ledger a note plan waits on completes 10–27 s after the stop, so a 10 s wait forced
 * almost every stop through a second harness poll (15 s later). The wait is now
 * `consultation.realtime.handoff.notePlanWaitMs` — platform-only `global-kv`, default 30 s, bounded
 * 5–60 s (the harness read and activity timeouts are sized against the upper bound).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_KEY,
  CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MAX,
  CONSULTATION_REALTIME_SETTINGS,
} from '../../../settings-registry/descriptors/consultation-realtime.descriptors';
import { LIVE_HANDOFF_NOTE_PLAN_WAIT_MS, LiveDocumentationService } from '../live-documentation.service';

const TENANT = 'tenant-handoff-wait';
const CID = 'consultation-handoff-wait';
const REF = { consultationId: CID, mode: 'final' as const, planId: '0199a000-0000-7000-8000-0000000000cc' };
const RECORD = { endedAt: '2026-10-13T04:21:00.000Z', tenantId: TENANT, outputs: {}, noteNodeIds: ['n_summary'] };

function buildService(composeNotePlan: ReturnType<typeof vi.fn>, effectiveSettings?: unknown) {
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
  args[9] = effectiveSettings;
  args[15] = {
    findById: vi.fn(async () => ({ id: CID, tenantId: TENANT, doctorId: 'doctor-1', departmentId: null, status: 'STOPPED', metadata: null })),
  };
  args[32] = { composeNotePlan };
  return new (LiveDocumentationService as unknown as new (...a: unknown[]) => LiveDocumentationService)(...args);
}

function settingsReturning(value: unknown, sourceScope = 'global-kv') {
  return { resolveEffective: vi.fn(async () => ({ value, sourceScope })) };
}

const never = () => new Promise<never>(() => undefined);

describe('consultation.realtime.handoff.notePlanWaitMs descriptor', () => {
  const descriptor = CONSULTATION_REALTIME_SETTINGS.find((d) => d.key === CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_KEY);

  it('is a platform-only global-kv tuning knob defaulting to 30 s', () => {
    expect(descriptor).toMatchObject({
      key: 'consultation.realtime.handoff.notePlanWaitMs',
      tier: 'global-kv',
      dataType: 'number',
      maxScope: 'system',
      globalOnly: true,
      failMode: 'open-to-default',
      default: 30_000,
    });
    expect(LIVE_HANDOFF_NOTE_PLAN_WAIT_MS).toBe(30_000);
  });

  it('accepts 5–60 s whole milliseconds and refuses anything outside', () => {
    expect(CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MAX).toBe(60_000);
    const validate = descriptor!.validate!;
    expect(validate(5_000)).toBeUndefined();
    expect(validate(30_000)).toBeUndefined();
    expect(validate(60_000)).toBeUndefined();
    expect(validate(4_999)).toEqual(expect.any(String));
    expect(validate(60_001)).toEqual(expect.any(String));
    expect(validate(12_000.5)).toEqual(expect.any(String));
    expect(validate('30000')).toEqual(expect.any(String));
  });
});

describe('readLiveHandoff — the note-plan wait comes from the setting', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits the default 30 s with no settings facade: a plan landing at 25 s is answered in the same read', async () => {
    let resolvePlan!: (v: unknown) => void;
    const composeNotePlan = vi.fn().mockReturnValue(new Promise((r) => (resolvePlan = r)));
    const service = buildService(composeNotePlan);

    const read = service.readLiveHandoff(CID, ['n_summary']);
    await vi.advanceTimersByTimeAsync(25_000);
    resolvePlan({ notePlanRef: REF, strategy: 'single_pass', callCount: 1 });

    const answer = await read;
    expect(answer.ended).toBe(true);
    expect(answer.outputs).toEqual({ n_summary: { text: '', note_plan_ref: REF } });
  });

  it('a stored value governs the wait, resolved for the consultation tenant', async () => {
    const effectiveSettings = settingsReturning(8_000);
    const service = buildService(vi.fn().mockReturnValue(never()), effectiveSettings);

    let settled = false;
    const read = service.readLiveHandoff(CID, ['n_summary']).then((a) => {
      settled = true;
      return a;
    });
    await vi.advanceTimersByTimeAsync(7_900);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await expect(read).resolves.toMatchObject({ ended: false, pendingReason: 'NOTE_PLAN_COMPOSING' });
    expect(effectiveSettings.resolveEffective).toHaveBeenCalledWith(CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_KEY, { tenantId: TENANT });
  });

  it('a stored value above the bound is clamped, so the harness timeouts sized on the bound still hold', async () => {
    const service = buildService(vi.fn().mockReturnValue(never()), settingsReturning(600_000));

    const read = service.readLiveHandoff(CID, ['n_summary']);
    await vi.advanceTimersByTimeAsync(CONSULTATION_REALTIME_HANDOFF_NOTE_PLAN_WAIT_MS_MAX);
    await expect(read).resolves.toMatchObject({ ended: false, pendingReason: 'NOTE_PLAN_COMPOSING' });
  });

  it('a settings-backend failure degrades to the default wait, never to an error', async () => {
    const effectiveSettings = { resolveEffective: vi.fn(async () => Promise.reject(new Error('redis down'))) };
    const service = buildService(vi.fn().mockReturnValue(never()), effectiveSettings);

    let settled = false;
    const read = service.readLiveHandoff(CID, ['n_summary']).then((a) => {
      settled = true;
      return a;
    });
    await vi.advanceTimersByTimeAsync(29_900);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await expect(read).resolves.toMatchObject({ ended: false, pendingReason: 'NOTE_PLAN_COMPOSING' });
  });
});
