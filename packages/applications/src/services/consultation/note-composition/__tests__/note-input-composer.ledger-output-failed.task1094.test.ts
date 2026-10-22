/**
 * TASK-1094 lane B (B2) — the note composer stops waiting for a fact ledger whose job failed on the
 * extractor's OUTPUT (`FACT_LEDGER_OUTPUT_INVALID`, terminal: the worker never retries it and the
 * composer never re-runs it). TASK-1093 e2e: the note waited 4 min 44 s for a ledger that could not
 * come, then composed with coverage "not checked" anyway.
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
  failedOnOutput?: (job: unknown) => boolean;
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
  const failedOnOutput = vi.fn(async (job: unknown) => (options.failedOnOutput ? options.failedOnOutput(job) : false));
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
    options.wired === false ? undefined : ({ isLive, retryIfFailed, failedOnOutput } as never),
  );
  return { svc, isLive, retryIfFailed, failedOnOutput };
}

const composeFinal = (svc: NoteInputComposerService) =>
  svc.compose({ tenantId: 't1', consultationId: 'c1', mode: 'final', model: 'gemma', system: 'SYSTEM', waitForLedgers: true, cache: false });

describe('TASK-1094 B2 — a ledger job that failed on its output ends the wait at once', () => {
  it('the note composes without the ledger (coverage unchecked) on the first poll, not after the wait', async () => {
    const { svc, failedOnOutput } = composer({ ledgerReadyAtMs: Number.POSITIVE_INFINITY, failedOnOutput: () => true });

    const { plan } = await composeFinal(svc);

    expect(plan.coverage.criticalFacts).toBeNull();
    expect(now).toBe(0);
    expect(failedOnOutput).toHaveBeenCalledWith({ consultationId: 'c1', encounterSeq: 1, inputDigest: DIGEST });
  });

  it('any other failure (or none) keeps the configured wait', async () => {
    const { svc } = composer({ ledgerReadyAtMs: Number.POSITIVE_INFINITY, failedOnOutput: () => false });

    const { plan } = await composeFinal(svc);

    expect(plan.coverage.criticalFacts).toBeNull();
    expect(now).toBeGreaterThanOrEqual(110_000);
  });

  it('a probe without failedOnOutput (older wiring) still waits as before', async () => {
    const { svc } = composer({ ledgerReadyAtMs: Number.POSITIVE_INFINITY });
    (svc as unknown as { ledgerJobs: Record<string, unknown> }).ledgerJobs = { isLive: async () => false };

    await composeFinal(svc);

    expect(now).toBeGreaterThanOrEqual(110_000);
  });
});
