/**
 * TASK-1079 round 10 lane K (#7) — the note composer's wait for an encounter's fact ledger.
 *
 * e2e r10 encounter 1 (consultation 01a152b6…): stop 12:51:58; the ledger job's input judge failed
 * twice (granite-guardian "Model is unloaded" after 39.8 s, then a 60 s timeout) and BullMQ retried
 * it with exponential backoff; the composer's fixed `consultation.note.ledger.waitSeconds` (120 s)
 * ran out at 12:54:16 ("Fact ledger not current after the wait"), the third attempt built the ledger
 * at 12:54:30, and the note was written with coverage "not checked".
 *
 * The configured wait still bounds the wait for a ledger nobody is building. While the encounter's
 * ledger job is live — waiting, running, or delayed for a retry — the composer keeps waiting, for
 * at most one more configured wait.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ContextItemType } from '@arcaai/domains';
import { computeInputDigest } from '../../fact-ledger/fact-ledger.schema';
import { NoteInputComposerService } from '../note-input-composer.service';
import { estimateCounts } from '../text-token-count.client';

const HEADINGS = [
  { key: 'complaints', title: 'Presenting Complaints' },
  { key: 'plan', title: 'Plan of Care' },
];
const at = (minute: number) => new Date(Date.UTC(2026, 9, 19, 5, minute));
const SEGMENTS = [
  {
    id: 's2',
    type: ContextItemType.TRANSCRIPT_SEGMENT,
    content: 'I have had chest tightness for two days.',
    currentVersionNumber: 1,
    encounterSeq: 1,
    segmentSeq: 2,
    speaker: 'patient',
    t0Ms: 2000,
    createdAt: at(51),
  },
];
const DIGEST = computeInputDigest(
  SEGMENTS.map((s) => ({ id: s.id, versionNumber: s.currentVersionNumber })),
  [],
);
const LEDGER_ITEM = {
  id: 'ledger-1',
  type: ContextItemType.FACT_LEDGER,
  currentVersionNumber: 1,
  encounterSeq: 1,
  createdAt: at(54),
  content: JSON.stringify({
    schema: 'hope.fact_ledger.v1',
    consultationId: 'c1',
    encounterSeq: 1,
    inputDigest: DIGEST,
    sources: [],
    attachmentSources: [],
    agent: { slug: 'fact-ledger-extraction', version: 1 },
    model: 'gemma',
    createdAt: '2026-10-19T05:54:30.000Z',
    facts: [],
    stats: { segmentCount: 1, attachmentCount: 0, factCount: 0, criticalCount: 0, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
  }),
};

let now = 0;
afterEach(() => vi.restoreAllMocks());

/** The composer on a fake clock: every poll sleep advances it. */
class ClockedComposer extends NoteInputComposerService {
  protected override sleep(ms: number): Promise<void> {
    now += ms;
    return Promise.resolve();
  }
}

function composer(options: {
  ledgerReadyAtMs: number;
  live?: (job: unknown) => boolean;
  wired?: boolean;
  retryIfFailed?: (job: unknown) => boolean;
}) {
  now = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const contextItemRepository = {
    findSegments: vi.fn(async () => SEGMENTS),
    findTranscripts: vi.fn(async () => []),
    findEncounterArtifact: vi.fn(async () => (now >= options.ledgerReadyAtMs ? LEDGER_ITEM : null)),
    findAttachments: vi.fn(async () => []),
    findPreSummaries: vi.fn(async () => []),
    findByType: vi.fn(async () => []),
    findByConsultation: vi.fn(async () => SEGMENTS),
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
    resolveForGeneration: vi.fn(async () => ({ compiled: { checklist: HEADINGS.map((s) => ({ ...s, form: 'PROSE', required: false })) } })),
  };
  const encounterRepository = { findByConsultation: vi.fn(async () => [{ seq: 1, visitType: 'new-visit', startedAt: at(51) }]) };
  const isLive = vi.fn(async (job: unknown) => (options.live ? options.live(job) : false));
  const retryIfFailed = vi.fn(async (job: unknown) => (options.retryIfFailed ? options.retryIfFailed(job) : false));
  const svc = new ClockedComposer(
    contextItemRepository as never,
    aiModelRepository as never,
    { count: vi.fn(async (texts: readonly string[]) => ({ ...estimateCounts(texts), mode: 'exact' as const, id: 'lm-studio:gemma' })) } as never,
    undefined,
    undefined,
    encounterRepository as never,
    undefined,
    documentTemplates as never,
    { getVersionsByChangeReason: vi.fn(async () => []) } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    options.wired === false ? undefined : ({ isLive, retryIfFailed } as never),
  );
  return { svc, isLive, retryIfFailed };
}

const composeFinal = (svc: NoteInputComposerService) =>
  svc.compose({ tenantId: 't1', consultationId: 'c1', mode: 'final', model: 'gemma', system: 'SYSTEM', waitForLedgers: true, cache: false });

describe('#7 — a ledger whose job is still live is waited for past the configured wait', () => {
  it('e2e r10: the third attempt lands 14 s after the 120 s wait — the plan carries the ledger (coverage checked)', async () => {
    const { svc, isLive } = composer({ ledgerReadyAtMs: 134_000, live: () => true });

    const { plan } = await composeFinal(svc);

    expect(plan.coverage.criticalFacts).toEqual([]);
    expect(isLive).toHaveBeenCalledWith({ consultationId: 'c1', encounterSeq: 1, inputDigest: DIGEST });
  });

  it('no live job: the configured wait still ends it (coverage unchecked)', async () => {
    const { svc } = composer({ ledgerReadyAtMs: 134_000, live: () => false });

    const { plan } = await composeFinal(svc);

    expect(plan.coverage.criticalFacts).toBeNull();
    expect(now).toBeLessThanOrEqual(120_000);
  });

  it('a live job extends the wait by at most one more configured wait', async () => {
    const { svc } = composer({ ledgerReadyAtMs: 300_000, live: () => true });

    const { plan } = await composeFinal(svc);

    expect(plan.coverage.criticalFacts).toBeNull();
    expect(now).toBeGreaterThanOrEqual(240_000);
    expect(now).toBeLessThan(300_000);
  });

  it('a ledger ready inside the configured wait never asks the queue', async () => {
    const { svc, isLive } = composer({ ledgerReadyAtMs: 10_000, live: () => true });

    const { plan } = await composeFinal(svc);

    expect(plan.coverage.criticalFacts).toEqual([]);
    expect(isLive).not.toHaveBeenCalled();
  });

  it('no queue wired (unit fixtures): the earlier behaviour', async () => {
    const { svc } = composer({ ledgerReadyAtMs: 134_000, wired: false });

    const { plan } = await composeFinal(svc);

    expect(plan.coverage.criticalFacts).toBeNull();
  });
});

describe('TASK-1092 D4 — a ledger job that exhausted its retries is re-run once, and the note waits for it', () => {
  it('a FAILED job is re-enqueued once; the rebuilt ledger lands after the configured wait and the plan carries it', async () => {
    let retried = false;
    const { svc, retryIfFailed } = composer({
      ledgerReadyAtMs: 134_000,
      retryIfFailed: () => !retried && (retried = true),
      live: () => retried,
    });

    const { plan } = await composeFinal(svc);

    expect(plan.coverage.criticalFacts).toEqual([]);
    expect(retryIfFailed).toHaveBeenCalledTimes(1);
    expect(retryIfFailed).toHaveBeenCalledWith({ tenantId: 't1', consultationId: 'c1', encounterSeq: 1, inputDigest: DIGEST });
  });

  it('nothing failed (no such job, or already re-run): no retry takes effect and the configured wait ends it', async () => {
    const { svc, retryIfFailed } = composer({ ledgerReadyAtMs: 134_000, retryIfFailed: () => false, live: () => false });

    const { plan } = await composeFinal(svc);

    expect(plan.coverage.criticalFacts).toBeNull();
    expect(retryIfFailed).toHaveBeenCalledTimes(1);
    expect(now).toBeLessThanOrEqual(120_000);
  });

  it('a probe without retryIfFailed (older wiring) still waits as before', async () => {
    const { svc } = composer({ ledgerReadyAtMs: 134_000, live: () => true });
    (svc as unknown as { ledgerJobs: Record<string, unknown> }).ledgerJobs = { isLive: async () => true };

    const { plan } = await composeFinal(svc);

    expect(plan.coverage.criticalFacts).toEqual([]);
  });
});
