/**
 * TASK-1092 D1 (round 19) — the guardrail judge was down after Stop and the note waited up to 2 h
 * as RUNNING / SUMMARIZING, with no failure anyone could see. Owner decision (2026-10-22): stay
 * fail-closed (no note without the judge), but BOUND the wait. Once the judge has been unavailable
 * for a consultation's note composition for `consultation.note.safetyCheck.unavailableMaxWaitSeconds`
 * (default 300, tenant → SYSTEM, open-to-default) the composer stops answering the retryable
 * `GUARDRAIL_UNAVAILABLE` and refuses with `SAFETY_CHECK_UNAVAILABLE`, which every note path fails
 * closed on (processing FAILED with that reason).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpException } from '@nestjs/common';
import { ContextItemType } from '@arcaai/domains';
import { NoteInputComposerService } from '../note-input-composer.service';
import { SAFETY_CHECK_UNAVAILABLE } from '../note-plan.types';
import { estimateCounts, type TokenCountResult } from '../text-token-count.client';
import {
  ContextJudgeUnavailableError,
  type ContextJudgeRequest,
  type ContextJudgeResult,
} from '../../../guardrail-context-judge/IContextMedicalJudgeService';
import {
  NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_KEY,
  CONSULTATION_NOTE_COMPOSITION_SETTINGS,
} from '../../../settings-registry/descriptors/consultation-note-composition.descriptors';
import { HOPE_SETTINGS_REGISTRY } from '../../../settings-registry/registry';

const SOAP = [
  { key: 'subjective', title: 'Subjective' },
  { key: 'plan', title: 'Plan' },
];
const exact = async (texts: readonly string[]): Promise<TokenCountResult> => ({ ...estimateCounts(texts), mode: 'exact', id: 'lm-studio:gemma' });
const NOW = Date.UTC(2026, 9, 22, 6, 0, 0);
const OUTAGE_KEY = 'note-safety-check:outage:t1:c1';

const segment = {
  id: 's1',
  type: ContextItemType.TRANSCRIPT_SEGMENT,
  content: 'Patient reports cough for three days.',
  currentVersionNumber: 1,
  encounterSeq: 1,
  segmentSeq: 1,
  speaker: 'doctor',
  t0Ms: 1000,
  createdAt: new Date(NOW - 600_000),
};

const inScope = async (request: ContextJudgeRequest): Promise<ContextJudgeResult> => {
  const verdicts = request.items.map((entry) => ({
    id: entry.id,
    digest: 'd',
    inScope: true,
    contextType: 'clinical',
    confidence: 0.9,
    cached: false,
  }));
  return { verdicts, inScopeIds: verdicts.map((v) => v.id), excludedIds: [], refused: false };
};
const down = async (): Promise<ContextJudgeResult> => Promise.reject(new ContextJudgeUnavailableError());

function redisStub(initial: Record<string, string> = {}, opts: { broken?: boolean } = {}) {
  const store = new Map(Object.entries(initial));
  const fail = () => {
    if (opts.broken) throw new Error('redis down');
  };
  return {
    store,
    get: vi.fn(async (key: string) => {
      fail();
      return store.get(key) ?? null;
    }),
    setex: vi.fn(async (key: string, _ttl: number, value: string) => {
      fail();
      store.set(key, value);
    }),
    del: vi.fn(async (key: string) => {
      fail();
      store.delete(key);
    }),
  };
}

function service(judge: { judge: ReturnType<typeof vi.fn> }, redis: ReturnType<typeof redisStub>, boundSeconds?: number) {
  const contextItemRepository = {
    findSegments: vi.fn(async () => [segment]),
    findTranscripts: vi.fn(async () => []),
    findEncounterArtifact: vi.fn(async () => null),
    findAttachments: vi.fn(async () => []),
    findPreSummaries: vi.fn(async () => []),
    findByType: vi.fn(async () => []),
    findByConsultation: vi.fn(async () => [segment]),
    findLatestByKindKey: vi.fn(async () => null),
    decryptContentFromEntity: vi.fn(),
  };
  const aiModelRepository = {
    findBySlug: vi.fn(async (_t: string, slug: string) => ({
      slug,
      wireModelId: 'gemma',
      provider: 'lm-studio',
      metaData: { contextLength: 32768 },
    })),
    findPlatformDefaultsFor: vi.fn(async () => []),
    findByTaskTypeSharedRead: vi.fn(async () => []),
  };
  const documentTemplates = {
    resolveForGeneration: vi.fn(async () => ({ compiled: { checklist: SOAP.map((s) => ({ ...s, form: 'PROSE', required: false })) } })),
  };
  const effectiveSettings = {
    resolveEffective: vi.fn(async (key: string) =>
      key === NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_KEY && boundSeconds !== undefined ? { value: boundSeconds } : { value: undefined },
    ),
  };
  return {
    effectiveSettings,
    svc: new NoteInputComposerService(
      contextItemRepository as never,
      aiModelRepository as never,
      { count: vi.fn(async (texts: readonly string[]) => exact(texts)) } as never,
      undefined,
      effectiveSettings as never,
      undefined,
      redis as never,
      documentTemplates as never,
      { getVersionsByChangeReason: vi.fn(async () => []) } as never,
      undefined,
      undefined,
      undefined,
      judge as never,
    ),
  };
}

const request = { tenantId: 't1', consultationId: 'c1', mode: 'final' as const, model: 'gemma', system: 'SYSTEM', waitForLedgers: false };

async function refusal(promise: Promise<unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HttpException);
  return { status: (error as HttpException).getStatus(), body: (error as HttpException).getResponse() as Record<string, unknown> };
}

describe('TASK-1092 D1 — the note composer bounds a guardrail-judge outage', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('the setting is declared: tenant → SYSTEM, open-to-default, default 300 s, bounded', () => {
    const descriptor = CONSULTATION_NOTE_COMPOSITION_SETTINGS.find((entry) => entry.key === NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_KEY);
    expect(descriptor).toMatchObject({
      key: 'consultation.note.safetyCheck.unavailableMaxWaitSeconds',
      tier: 'global-kv',
      dataType: 'number',
      maxScope: 'tenant',
      globalOnly: false,
      failMode: 'open-to-default',
      default: 300,
    });
    // Registered: the governed cascade can resolve it (the registry assembles with it).
    expect(HOPE_SETTINGS_REGISTRY.get(NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_KEY)?.maxScope).toBe('tenant');
    expect(descriptor!.validate!(300)).toBeUndefined();
    expect(descriptor!.validate!(10)).toEqual(expect.any(String));
    expect(descriptor!.validate!(7200)).toEqual(expect.any(String));
    expect(descriptor!.validate!(12.5)).toEqual(expect.any(String));
  });

  it('first failure: still the retryable 503 GUARDRAIL_UNAVAILABLE, and the outage start is remembered', async () => {
    const redis = redisStub();
    const { svc } = service({ judge: vi.fn(down) }, redis);
    const { status, body } = await refusal(svc.compose(request));
    expect(status).toBe(503);
    expect(body).toMatchObject({ code: 'GUARDRAIL_UNAVAILABLE', retryable: true });
    expect(redis.store.get(OUTAGE_KEY)).toBe(String(NOW));
  });

  it('within the bound (default 300 s): keeps waiting — GUARDRAIL_UNAVAILABLE, the outage start is kept', async () => {
    const since = NOW - 299_000;
    const redis = redisStub({ [OUTAGE_KEY]: String(since) });
    const { svc } = service({ judge: vi.fn(down) }, redis);
    expect((await refusal(svc.compose(request))).body).toMatchObject({ code: 'GUARDRAIL_UNAVAILABLE' });
    expect(redis.store.get(OUTAGE_KEY)).toBe(String(since));
  });

  it('unavailable for longer than the bound: refuses with SAFETY_CHECK_UNAVAILABLE (the note path fails closed on it)', async () => {
    const redis = redisStub({ [OUTAGE_KEY]: String(NOW - 300_000) });
    const { svc } = service({ judge: vi.fn(down) }, redis);
    const { status, body } = await refusal(svc.compose(request));
    expect(status).toBe(503);
    expect(body).toMatchObject({ code: SAFETY_CHECK_UNAVAILABLE, retryable: true });
    expect(SAFETY_CHECK_UNAVAILABLE).toBe('SAFETY_CHECK_UNAVAILABLE');
  });

  it('the judge recovers within the bound: the note plan is composed and the outage is forgotten', async () => {
    const redis = redisStub({ [OUTAGE_KEY]: String(NOW - 120_000) });
    const { svc } = service({ judge: vi.fn(inScope) }, redis);
    const { plan } = await svc.compose(request);
    expect(JSON.stringify(plan.blocks)).toContain('cough for three days');
    expect(redis.store.has(OUTAGE_KEY)).toBe(false);
  });

  it('the governed setting decides the bound (tenant → SYSTEM resolution)', async () => {
    const tight = redisStub({ [OUTAGE_KEY]: String(NOW - 90_000) });
    const a = service({ judge: vi.fn(down) }, tight, 60);
    expect((await refusal(a.svc.compose(request))).body).toMatchObject({ code: SAFETY_CHECK_UNAVAILABLE });
    expect(a.effectiveSettings.resolveEffective).toHaveBeenCalledWith(NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_KEY, { tenantId: 't1' });

    const loose = redisStub({ [OUTAGE_KEY]: String(NOW - 400_000) });
    const b = service({ judge: vi.fn(down) }, loose, 600);
    expect((await refusal(b.svc.compose(request))).body).toMatchObject({ code: 'GUARDRAIL_UNAVAILABLE' });
  });

  it('an out-of-range stored value falls back to the default (open-to-default)', async () => {
    const redis = redisStub({ [OUTAGE_KEY]: String(NOW - 301_000) });
    const { svc } = service({ judge: vi.fn(down) }, redis, 5);
    expect((await refusal(svc.compose(request))).body).toMatchObject({ code: SAFETY_CHECK_UNAVAILABLE });
  });

  it('a preview names no consultation: never bounded, never remembered', async () => {
    const redis = redisStub({ [OUTAGE_KEY]: String(NOW - 3_600_000) });
    const { svc } = service({ judge: vi.fn(down) }, redis);
    expect((await refusal(svc.compose({ ...request, cache: false }))).body).toMatchObject({ code: 'GUARDRAIL_UNAVAILABLE' });
    expect(redis.setex).not.toHaveBeenCalled();
  });

  it('an unreadable outage marker (Redis down) keeps the retryable answer — never a failure on a guess', async () => {
    const redis = redisStub({}, { broken: true });
    const { svc } = service({ judge: vi.fn(down) }, redis);
    expect((await refusal(svc.compose(request))).body).toMatchObject({ code: 'GUARDRAIL_UNAVAILABLE' });
  });
});
