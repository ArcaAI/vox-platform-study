/**
 * TASK-1177 AC-6/AC-7 + OD-7 (A, build on demand) — the note composer with the fact ledger OFF.
 *
 *  - Off: the composer reads no ledger and does not wait for one; the plan's coverage carries
 *    `ledger: 'disabled'` (no critical facts), which the harness reports as `ledger_disabled`.
 *  - A note that does not fit the model's window without a ledger: the composer queues ledgers ON
 *    DEMAND for the EARLIER encounters only (the planner reduces nothing else), waits for them, and
 *    composes again with them. Coverage still says `disabled`.
 *  - A note that cannot be helped (one encounter) is refused as before, and nothing is queued.
 *  - On (or unwired): byte-for-byte today's plan — no `ledger` field.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ContextItemType } from '@arcaai/domains';
import { computeInputDigest } from '../../fact-ledger/fact-ledger.schema';
import { NoteInputComposerService, NoteInputExceedsContextError } from '../note-input-composer.service';
import { estimateCounts } from '../text-token-count.client';

const HEADINGS = [
  { key: 'complaints', title: 'Presenting Complaints' },
  { key: 'plan', title: 'Plan of Care' },
];
const at = (minute: number) => new Date(Date.UTC(2026, 10, 11, 5, minute));

const LONG_LINE =
  'The patient describes the chest tightness again in detail, how it started, what makes it better and what makes it worse, in many words.';

function segments(encounters: number, linesInFirst: number) {
  const items = [];
  for (let i = 0; i < linesInFirst; i += 1) {
    items.push({
      id: `e1-s${i + 1}`,
      type: ContextItemType.TRANSCRIPT_SEGMENT,
      content: i === 0 ? 'I take aspirin 75 mg once daily.' : `${LONG_LINE} (${i})`,
      currentVersionNumber: 1,
      encounterSeq: 1,
      segmentSeq: i + 1,
      speaker: 'patient',
      t0Ms: 1000 * (i + 1),
      createdAt: at(10),
    });
  }
  if (encounters > 1) {
    items.push({
      id: 'e2-s1',
      type: ContextItemType.TRANSCRIPT_SEGMENT,
      content: 'Today the tightness is gone.',
      currentVersionNumber: 1,
      encounterSeq: 2,
      segmentSeq: 1,
      speaker: 'patient',
      t0Ms: 1000,
      createdAt: at(40),
    });
  }
  return items;
}

function ledgerFor(seq: number, items: ReturnType<typeof segments>) {
  const own = items.filter((s) => s.encounterSeq === seq);
  const digest = computeInputDigest(
    own.map((s) => ({ id: s.id, versionNumber: s.currentVersionNumber })),
    [],
  );
  return {
    digest,
    item: {
      id: `ledger-${seq}`,
      type: ContextItemType.FACT_LEDGER,
      currentVersionNumber: 1,
      encounterSeq: seq,
      createdAt: at(50),
      content: JSON.stringify({
        schema: 'hope.fact_ledger.v1',
        consultationId: 'c1',
        encounterSeq: seq,
        inputDigest: digest,
        sources: own.map((s) => ({ segmentId: s.id, versionNumber: 1, label: `S${s.segmentSeq} E${seq}` })),
        attachmentSources: [],
        agent: { slug: 'fact-ledger-extraction', version: 1 },
        model: 'gemma',
        createdAt: '2026-11-11T05:50:00.000Z',
        facts: [
          {
            factId: `E${seq}-F1`,
            key: 'medication:aspirin',
            kind: 'medication',
            statement: 'Aspirin 75 mg once daily.',
            critical: true,
            numbers: [{ value: '75', unit: 'mg' }],
            aliases: [],
            citations: [own[0]!.id],
          },
        ],
        stats: { segmentCount: own.length, attachmentCount: 0, factCount: 1, criticalCount: 1, droppedUncited: 0, droppedInvalid: 0, callCount: 1 },
      }),
    },
  };
}

let now = 0;
afterEach(() => vi.restoreAllMocks());

class ClockedComposer extends NoteInputComposerService {
  protected override sleep(ms: number): Promise<void> {
    now += ms;
    return Promise.resolve();
  }
}

function composer(options: {
  enabled?: boolean | null;
  encounters?: number;
  linesInFirst?: number;
  contextLength?: number;
  /** When each encounter's ledger appears (ms on the fake clock); absent ⇒ never. */
  ledgerReadyAtMs?: Partial<Record<number, number>>;
}) {
  now = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const items = segments(options.encounters ?? 2, options.linesInFirst ?? 3);
  const ledgers = new Map([1, 2].map((seq) => [seq, items.some((s) => s.encounterSeq === seq) ? ledgerFor(seq, items) : null]));
  const findEncounterArtifact = vi.fn(async (_cid: string, type: string, seq: number) => {
    if (type !== ContextItemType.FACT_LEDGER) return null;
    const readyAt = options.ledgerReadyAtMs?.[seq];
    return readyAt !== undefined && now >= readyAt ? (ledgers.get(seq)?.item ?? null) : null;
  });
  const contextItemRepository = {
    findSegments: vi.fn(async () => items),
    findTranscripts: vi.fn(async () => []),
    findEncounterArtifact,
    findAttachments: vi.fn(async () => []),
    findPreSummaries: vi.fn(async () => []),
    findByType: vi.fn(async () => []),
    findByConsultation: vi.fn(async () => items),
    findLatestByKindKey: vi.fn(async () => null),
    decryptContentFromEntity: vi.fn(),
  };
  const aiModelRepository = {
    findBySlug: vi.fn(async (_t: string, slug: string) => ({
      slug,
      wireModelId: 'gemma',
      provider: 'lm-studio',
      metaData: { contextLength: options.contextLength ?? 32768 },
    })),
    findPlatformDefaultsFor: vi.fn(async () => []),
    findByTaskTypeSharedRead: vi.fn(async () => []),
  };
  const documentTemplates = {
    resolveForGeneration: vi.fn(async () => ({ compiled: { checklist: HEADINGS.map((s) => ({ ...s, form: 'PROSE', required: false })) } })),
  };
  const encounterRepository = {
    findByConsultation: vi.fn(async () =>
      [1, 2].slice(0, options.encounters ?? 2).map((seq) => ({ seq, visitType: 'new-visit', startedAt: at(seq === 1 ? 10 : 40) })),
    ),
  };
  const probe = {
    isLive: vi.fn(async () => true),
    retryIfFailed: vi.fn(async () => false),
    failedOnOutput: vi.fn(async () => false),
    enqueue: vi.fn(async () => undefined),
  };
  const policy =
    options.enabled === null
      ? undefined
      : {
          resolve: vi.fn(async () => ({
            enabled: options.enabled ?? false,
            source: 'tenant' as const,
            extractorAgentSlug: 'fact-ledger-extraction',
            workflowDefinitionSlug: null,
          })),
        };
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
    probe as never,
    undefined,
    undefined,
    policy as never,
  );
  return { svc, probe, policy, findEncounterArtifact, ledgers };
}

const composeFinal = (svc: NoteInputComposerService) =>
  svc.compose({ tenantId: 't1', consultationId: 'c1', mode: 'final', model: 'gemma', system: 'SYSTEM', waitForLedgers: true, cache: false });

/** Lines in the first encounter that overflow `SMALL_WINDOW` verbatim but fit once it is reduced. */
const SMALL_WINDOW = 4096;
const OVERFLOW_LINES = 60;

describe('TASK-1177 — ledger off, the note fits', () => {
  it('AC-6: no ledger is read or waited for; coverage says disabled', async () => {
    const { svc, findEncounterArtifact, probe, policy } = composer({ enabled: false, ledgerReadyAtMs: { 1: 0, 2: 0 } });

    const { plan } = await composeFinal(svc);

    expect(plan.coverage.ledger).toBe('disabled');
    expect(plan.coverage.criticalFacts).toBeNull();
    expect(findEncounterArtifact.mock.calls.some(([, type]) => type === ContextItemType.FACT_LEDGER)).toBe(false);
    expect(now).toBe(0);
    expect(probe.enqueue).not.toHaveBeenCalled();
    expect(policy!.resolve).toHaveBeenCalledWith({ tenantId: 't1', consultationId: 'c1' });
  });

  it('ledger on: today’s plan, no ledger field', async () => {
    const { svc } = composer({ enabled: true, ledgerReadyAtMs: { 1: 0, 2: 0 } });

    const { plan } = await composeFinal(svc);

    expect(plan.coverage).not.toHaveProperty('ledger');
    expect(plan.coverage.criticalFacts).not.toBeNull();
  });

  it('policy unwired: today’s plan', async () => {
    const { svc } = composer({ enabled: null, ledgerReadyAtMs: { 1: 0, 2: 0 } });

    const { plan } = await composeFinal(svc);

    expect(plan.coverage).not.toHaveProperty('ledger');
  });
});

describe('TASK-1177 OD-7 — ledger off, the note does not fit without one', () => {
  it('fixture sanity: with the ledger ON and both ledgers ready the note fits the small window', async () => {
    const { svc } = composer({ enabled: true, linesInFirst: OVERFLOW_LINES, contextLength: SMALL_WINDOW, ledgerReadyAtMs: { 1: 0, 2: 0 } });

    await expect(composeFinal(svc)).resolves.toBeDefined();
  });

  it('fixture sanity: with no ledger the same note is refused', async () => {
    const { svc } = composer({ enabled: true, linesInFirst: OVERFLOW_LINES, contextLength: SMALL_WINDOW, ledgerReadyAtMs: {} });

    await expect(composeFinal(svc)).rejects.toBeInstanceOf(NoteInputExceedsContextError);
  });

  it('queues the EARLIER encounter’s ledger on demand, waits for it, and composes with it', async () => {
    const { svc, probe, ledgers } = composer({
      enabled: false,
      linesInFirst: OVERFLOW_LINES,
      contextLength: SMALL_WINDOW,
      ledgerReadyAtMs: { 1: 30_000, 2: 0 },
    });

    const { plan } = await composeFinal(svc);

    expect(probe.enqueue).toHaveBeenCalledTimes(1);
    expect(probe.enqueue).toHaveBeenCalledWith({
      tenantId: 't1',
      consultationId: 'c1',
      encounterSeq: 1,
      inputDigest: ledgers.get(1)!.digest,
      onDemand: true,
    });
    expect(now).toBeGreaterThanOrEqual(30_000);
    expect(plan.blocks.some((block) => block.role === 'encounter_ledger')).toBe(true);
    expect(plan.coverage.ledger).toBe('disabled');
    expect(plan.coverage.criticalFacts).toBeNull();
  });

  it('a single encounter cannot be helped: refused as before, nothing queued', async () => {
    const { svc, probe } = composer({ enabled: false, encounters: 1, linesInFirst: OVERFLOW_LINES * 2, contextLength: SMALL_WINDOW });

    await expect(composeFinal(svc)).rejects.toBeInstanceOf(NoteInputExceedsContextError);
    expect(probe.enqueue).not.toHaveBeenCalled();
  });

  it('the on-demand ledger never arrives: refused after the bounded wait', async () => {
    const { svc, probe } = composer({ enabled: false, linesInFirst: OVERFLOW_LINES, contextLength: SMALL_WINDOW, ledgerReadyAtMs: {} });

    await expect(composeFinal(svc)).rejects.toBeInstanceOf(NoteInputExceedsContextError);
    expect(probe.enqueue).toHaveBeenCalledTimes(1);
    expect(now).toBeLessThanOrEqual(240_000);
  });
});
