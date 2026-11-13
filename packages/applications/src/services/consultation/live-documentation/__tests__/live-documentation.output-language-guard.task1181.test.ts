/**
 * TASK-1181 (§5.2, AC-2/AC-3/AC-7) — the live lane's NOTE turns carry the output-language guard's
 * field, and its side calls do not.
 *
 *   - every running-note `/generate` (the note turn, its JSON repair) sends
 *     `output_language: {tag, enforce: true}`, `tag` = the session's resolved platform output language;
 *   - the grammar and findings passes (entity/correction side calls) never send it (AC-7);
 *   - a turn TEXT answers `stats.output_language.status = unresolved` for is still published and
 *     persisted, and the PRE_SUMMARY snapshot is marked WARNED (OD-3) — on the first flush that
 *     creates it and on a later flush that rewrites it; a clean turn writes no marker.
 *
 * Harness copied from `live-documentation.guardrail.task1050.test.ts` (same constructor wiring).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { guardrailNoticeDefaultMessage, type GuardrailNotice } from '@arcaai/types';
import { LiveDocumentationService } from '../live-documentation.service';

const CID = 'consultation-w2g';
const TENANT = 'tenant-w2g';
const STT = 'stt-w2g';

type Sent = { url: string; body: Record<string, unknown>; headers: Record<string, string> };

function notice(overrides: Partial<GuardrailNotice> = {}): GuardrailNotice {
  return {
    schemaVersion: 1,
    noticeId: `n-${Math.random().toString(36).slice(2)}`,
    type: 'guardrail.warning',
    direction: 'inbound',
    action: 'warn',
    checks: [{ checkId: 'unsafe_content_judge', category: 'violence', severity: 'medium' }],
    consultationId: CID,
    itemIds: ['seg-1'],
    messageKey: 'guardrail.warning.generic',
    defaultMessage: guardrailNoticeDefaultMessage('guardrail.warning.generic'),
    requiresAcknowledgement: true,
    resumable: false,
    policyVersion: 'pv-1',
    occurredAt: '2026-10-07T00:00:00.000Z',
    ...overrides,
  };
}

const axiosError = (status: number, data: unknown) =>
  Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data } });

const NOTE_REPLY = { summary: JSON.stringify({ subjective: { addition: 'cough for three days' } }) };

interface Harness {
  service: LiveDocumentationService;
  sent: Sent[];
  generates: () => Sent[];
  published: Array<Record<string, unknown>>;
  enrichment: { applyTextRuntimeProfile: ReturnType<typeof vi.fn>; applyTenantProviderOverrides: ReturnType<typeof vi.fn> };
  snapshotWrites: Array<Record<string, unknown>>;
  setReply: (reply: (body: Record<string, unknown>) => unknown) => void;
  setProcessingReason: (reason: string | null) => void;
  /** W2e's `enterGuardrailHold`, when the harness wires the hold service (index 35). */
  enterGuardrailHold?: ReturnType<typeof vi.fn>;
  /** TASK-1050 finding D — the status-column marker write. */
  setGuardrailStatus: ReturnType<typeof vi.fn>;
}

function harness(
  opts: {
    flagged?: Array<{ id: string; guardrailStatus: string; segmentKey?: string }>;
    excludedNoticeItemIds?: string[];
    // TASK-1050 finding D — the CONTENT version the ingest marks against (not the OCC `_version`).
    segmentRows?: Array<{ id: string; currentVersionNumber: number; segmentKey: string }>;
    noteRows?: Array<{ id: string; currentVersionNumber: number }>;
    promptTemplate?: { status: string; content: string };
    /** Wire W2e's `GuardrailHoldService` (constructor index 35). Absent ⇒ the lane runs without it. */
    holdService?: boolean;
    /** TASK-1181 — the resolved `consultation.summary.outputLanguage` (EffectiveSettingsService, index 9). */
    outputLanguage?: string;
  } = {},
): Harness {
  const sent: Sent[] = [];
  const published: Array<Record<string, unknown>> = [];
  const snapshotWrites: Array<Record<string, unknown>> = [];
  let reply: (body: Record<string, unknown>) => unknown = () => NOTE_REPLY;
  let processingReason: string | null = null;

  const post = vi.fn(async (url: string, body: Record<string, unknown>, config: { headers: Record<string, string> }) => {
    sent.push({ url, body, headers: config?.headers ?? {} });
    if (url.includes('/generate')) {
      const answer = reply(body);
      if (answer instanceof Error) throw answer;
      return { data: answer };
    }
    return { data: { entities: [] } };
  });
  const cache = {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    setex: vi.fn().mockResolvedValue(undefined),
    publish: vi.fn(async (_channel: string, raw: string) => {
      published.push(JSON.parse(raw) as Record<string, unknown>);
    }),
    del: vi.fn().mockResolvedValue(undefined),
    eval: vi.fn().mockResolvedValue(1),
    sadd: vi.fn().mockResolvedValue(1),
    srem: vi.fn().mockResolvedValue(1),
    smembers: vi.fn().mockResolvedValue([]),
    expire: vi.fn().mockResolvedValue(true),
  };
  const contextItems = {
    findAll: vi.fn(async (props: { filters?: Record<string, unknown> }) => {
      const filters = props.filters ?? {};
      if (filters.guardrailStatus) return opts.flagged ?? [];
      if (Array.isArray(filters.OR)) return [...(opts.segmentRows ?? []), ...(opts.noteRows ?? [])];
      return [];
    }),
    findLatestPreSummaryWithDecryptedContent: vi.fn().mockResolvedValue({ entity: null }),
    create: vi.fn(async (entity: { metaData?: Record<string, unknown> }) => {
      snapshotWrites.push(entity.metaData ?? {});
      return entity;
    }),
    update: vi.fn(async (_id: string, entity: { metaData?: Record<string, unknown> }) => {
      snapshotWrites.push(entity.metaData ?? {});
      return entity;
    }),
    setGuardrailStatus: vi.fn(async () => undefined),
  };
  const enrichment = {
    applyTextRuntimeProfile: vi.fn().mockResolvedValue(undefined),
    applyTenantProviderOverrides: vi.fn().mockResolvedValue(undefined),
  };
  const args: unknown[] = new Array(36).fill(undefined);
  args[0] = { axiosRef: { post } };
  // Only the explicit `flush()` calls generate: no segment-threshold or idle-debounce flush may race them.
  const env: Record<string, string> = {
    LIVE_DOC_MIN_INTERVAL_MS: '0',
    LIVE_DOC_DURABLE_SNAPSHOT_MS: '1',
    LIVE_DOC_SEGMENT_THRESHOLD: '100000',
    LIVE_DOC_DEBOUNCE_MS: '600000',
  };
  args[1] = { get: vi.fn((k: string) => env[k]) };
  args[2] = cache;
  args[3] = { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() };
  args[5] = contextItems;
  args[6] = { resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'vllm', model: 'gemma' }), resolveTextFallbackWalk: vi.fn().mockResolvedValue({ selections: [] }) };
  args[13] = enrichment;
  args[15] = {
    findById: vi.fn(async () => ({ id: CID, tenantId: TENANT, metadata: null, departmentId: null, parentConsultationId: null })),
    findFirst: vi.fn(async () => ({ id: CID, tenantId: TENANT, processingReason })),
  };
  if (opts.outputLanguage) {
    args[9] = {
      resolveEffective: vi.fn(async (key: string) => {
        if (key === 'consultation.summary.outputLanguage') return { key, value: opts.outputLanguage, sourceScope: 'system' };
        throw new Error(`unexpected setting ${key}`);
      }),
    };
  }
  if (opts.promptTemplate) args[19] = { findById: vi.fn().mockResolvedValue(opts.promptTemplate) };
  // The SHARED resolved-notice lookup (`loadGuardrailExcludedItemIds`): RESOLVED + item_excluded, by `where`.
  args[34] = {
    findAll: vi.fn(async (props: { where?: Record<string, unknown> }) =>
      props.where?.status === 'RESOLVED' && props.where?.resolution === 'item_excluded' && props.where?.consultationId === CID
        ? [{ itemIds: opts.excludedNoticeItemIds ?? [], resolution: 'item_excluded' }]
        : [],
    ),
  };
  const enterGuardrailHold = opts.holdService ? vi.fn().mockResolvedValue(null) : undefined;
  if (enterGuardrailHold) args[35] = { enterGuardrailHold };
  const service = new (LiveDocumentationService as unknown as new (...a: unknown[]) => LiveDocumentationService)(...args);
  return {
    enterGuardrailHold,
    setGuardrailStatus: contextItems.setGuardrailStatus,
    service,
    sent,
    generates: () => sent.filter((s) => s.url.includes('/generate')),
    published,
    enrichment,
    snapshotWrites,
    setReply: (next) => {
      reply = next;
    },
    setProcessingReason: (reason) => {
      processingReason = reason;
    },
  };
}

const services: LiveDocumentationService[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) await service.stop(CID, { persistSnapshot: false }).catch(() => undefined);
});

function begin(h: Harness): LiveDocumentationService {
  services.push(h.service);
  h.service.start({ consultationId: CID, tenantId: TENANT, sessionId: STT });
  // The durable-snapshot throttle measures from `start()`; backdate it so the FIRST flush always
  // writes the snapshot (otherwise a same-millisecond flush skips it and the test is timing-dependent).
  (h.service as unknown as { sessions: Map<string, { lastDurableAt: number }> }).sessions.get(CID)!.lastDurableAt = 0;
  return h.service;
}

let utterance = 0;
function say(service: LiveDocumentationService, text: string): void {
  utterance += 1;
  service.ingestSegment(CID, { text, isFinal: true, utteranceIndex: utterance, segmentId: `utt-${utterance}` });
}

function sessionOf(service: LiveDocumentationService): Record<string, unknown> {
  return (service as unknown as { sessions: Map<string, Record<string, unknown>> }).sessions.get(CID)!;
}

const OUTPUT_LANGUAGE = (status: string) => ({ stats: { output_language: { status, indic_chars_before: 4, indic_chars_after: 4 } } });

describe('TASK-1181 — the note turn sends output_language; side calls do not', () => {
  it('the running-note call carries {tag: en, enforce: true}', async () => {
    const h = harness();
    const service = begin(h);
    say(service, 'patient reports a cough for three days');
    await service.flush(CID);

    const noteCalls = h.generates();
    expect(noteCalls.length).toBeGreaterThan(0);
    for (const call of noteCalls) expect(call.body.output_language).toEqual({ tag: 'en', enforce: true });
  });

  it('the tag is the session`s RESOLVED platform output language, not a literal', async () => {
    const h = harness({ outputLanguage: 'hi' });
    const service = begin(h);
    say(service, 'patient reports a cough for three days');
    await service.flush(CID);

    expect(h.generates().at(-1)!.body.output_language).toEqual({ tag: 'hi', enforce: true });
  });

  it('the grammar pass does not send it', async () => {
    const h = harness({ promptTemplate: { status: 'APPROVED', content: 'Propose spelling corrections as JSON.' } });
    const service = begin(h);
    h.setReply(() => ({ summary: '[]' }));
    await (
      service as unknown as {
        proposeCorrections: (input: unknown, consultationId: string) => Promise<unknown>;
      }
    ).proposeCorrections({ sourceText: 'patient has a coff', entities: [], tenantId: TENANT, config: { promptTemplateId: 't-1' } }, CID);

    expect(h.generates().at(-1)!.body).not.toHaveProperty('output_language');
  });

  it('the findings pass does not send it', async () => {
    const h = harness({ promptTemplate: { status: 'APPROVED', content: 'Extract important findings.' } });
    const service = begin(h);
    h.setReply(() => ({ summary: '[]' }));
    await (
      service as unknown as {
        extractImportantFindings: (input: unknown, signal: AbortSignal | undefined, consultationId?: string) => Promise<unknown>;
      }
    ).extractImportantFindings(
      { sourceText: 'severe chest pain on exertion', context: [], entities: [], tenantId: TENANT, config: { promptTemplateId: 't-2' } },
      undefined,
      CID,
    );

    expect(h.generates().at(-1)!.body).not.toHaveProperty('output_language');
  });
});

describe('TASK-1181 — an unresolved note turn is kept and its snapshot flagged WARNED (OD-3)', () => {
  it('first flush: the snapshot it creates is marked WARNED, and the note is still written', async () => {
    const h = harness();
    const service = begin(h);
    h.setReply(() => ({ ...NOTE_REPLY, ...OUTPUT_LANGUAGE('unresolved') }));
    say(service, 'patient reports a cough for three days');
    await service.flush(CID);

    const snapshotId = String(sessionOf(service).snapshotId);
    expect(snapshotId).not.toBe('undefined');
    expect(h.snapshotWrites.length).toBeGreaterThan(0);
    expect(h.setGuardrailStatus).toHaveBeenCalledWith(snapshotId, 'WARNED', undefined);
  });

  it('a later flush that rewrites the existing snapshot marks it WARNED', async () => {
    const h = harness();
    const service = begin(h);
    say(service, 'patient reports a cough for three days');
    await service.flush(CID);
    expect(h.setGuardrailStatus).not.toHaveBeenCalled();

    h.setReply(() => ({ summary: JSON.stringify({ subjective: { addition: 'fever since yesterday' } }), ...OUTPUT_LANGUAGE('unresolved') }));
    (service as unknown as { sessions: Map<string, { lastDurableAt: number }> }).sessions.get(CID)!.lastDurableAt = 0;
    say(service, 'and a fever since yesterday');
    await service.flush(CID);

    expect(h.setGuardrailStatus).toHaveBeenCalledWith(String(sessionOf(service).snapshotId), 'WARNED', undefined);
  });

  it.each(['clean', 'repaired', 'skipped'])('%s writes no marker', async (status) => {
    const h = harness();
    const service = begin(h);
    h.setReply(() => ({ ...NOTE_REPLY, ...OUTPUT_LANGUAGE(status) }));
    say(service, 'patient reports a cough for three days');
    await service.flush(CID);

    expect(h.setGuardrailStatus).not.toHaveBeenCalled();
  });
});
