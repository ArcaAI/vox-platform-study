/**
 * TASK-1079 round 12 lane L — a live turn superseded by `stop()` is REPORTED, never dropped silently.
 *
 * ## What e2e round 12b measured (consultation 01a15347-…, both encounters)
 *
 * Zero `section.patch`, empty snapshots, no degrade, no hold — and no `Live summary flush` line. The
 * turn WAS scheduled and DID reach TEXT: e1's `/generate` started 5 s before stop and took 62.6 s
 * (44.4 s of it in its inbound guardrail screen, behind a 135-source governed-prompt backfill that
 * ran 15:29:47 → 15:35:04 after the reseed); e2's started 14 s before stop and took ~58 s. `stop()`
 * superseded both (TASK-1063 1a, owner decision) and the late answers went through `dropStale`, which
 * logs nothing. Rounds 10 and 12a ended the same way. A recording whose only live turn is still in
 * flight at stop therefore closed on an empty live note with no line saying why.
 *
 * ## The rule pinned here
 *
 * The supersede itself is unchanged (no generation at stop, the in-flight one is aborted). What is new
 * is that `stop()` says so: one PHI-safe WARN naming the turn's age and whether a live note was ever
 * published, so "the live note is empty" can be told apart from "the live turn never ran".
 */
import { describe, expect, it, vi } from 'vitest';
import { LiveDocumentationService } from '../live-documentation.service';
import { CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY } from '../../consultation-gates.constants';
import { DEFAULT_LIVE_TOOL_PLAN, type FrozenLiveAgentSnapshot } from '../live-agent.port';

const CID = 'consultation-stop-superseded-1079';
const TENANT = 'tenant-stop-superseded-1079';
const NOTE = 'Subjective: chest tightness for two days\nObjective:\nAssessment: chest pain\nPlan: ECG';
const SUPERSEDED = 'Live turn still in flight at stop — superseded; the live note closes on the last good note';

const snapshot = (): FrozenLiveAgentSnapshot => ({
  resolvedFrom: 'agent',
  agentId: 'agent-1',
  agentName: 'Agent',
  promptTemplateId: 'tmpl-1',
  promptVersionNumber: 1,
  stableUserPrefix: 'PREFIX.',
  systemPrompt: 'SYSTEM.',
  toolPlan: DEFAULT_LIVE_TOOL_PLAN,
  frozenAt: '2026-10-19T00:00:00.000Z',
});

/** `/generate` held open until aborted (the round-12b TEXT call that outlived the recording), or answered at once. */
function textHttpMock(options: { hold: boolean }) {
  let startedResolve: () => void = () => undefined;
  const firstStarted = new Promise<void>((resolve) => (startedResolve = resolve));
  let holding = options.hold;
  const post = vi.fn(async (url: string, _body: unknown, config?: { signal?: AbortSignal }) => {
    if (url.includes('/classify/tokens')) return { data: { entities: [] } };
    if (!url.includes('/generate')) return { data: {} };
    startedResolve();
    if (holding) {
      await new Promise<void>((_resolve, reject) => {
        config?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('canceled'), { name: 'CanceledError' })));
      });
    }
    return { data: { summary: NOTE } };
  });
  return { axiosRef: { post }, firstStarted, holdNext: (hold: boolean) => (holding = hold) };
}

function cacheMock() {
  return {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    setex: vi.fn().mockResolvedValue(undefined),
    publish: vi.fn().mockResolvedValue(undefined),
    del: vi.fn().mockResolvedValue(undefined),
    eval: vi.fn().mockResolvedValue(1),
    sadd: vi.fn().mockResolvedValue(1),
    srem: vi.fn().mockResolvedValue(1),
    smembers: vi.fn().mockResolvedValue([]),
    expire: vi.fn().mockResolvedValue(true),
  };
}

function buildService(http: unknown) {
  const env: Record<string, unknown> = { LIVE_DOC_MIN_INTERVAL_MS: '0' };
  const effectiveSettings = {
    resolveEffective: vi.fn(async (key: string) =>
      key === CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY ? { value: true, sourceScope: 'tenant' } : { value: undefined, sourceScope: 'code-default' },
    ),
  };
  const service = new LiveDocumentationService(
    http as never,
    { get: vi.fn().mockImplementation((k: string) => env[k]) } as never,
    cacheMock() as never,
    { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() } as never,
    undefined, // audioBridge
    undefined, // contextItemRepository
    { resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'vllm', model: 'gemma' }) } as never,
    { encrypt: vi.fn(), decrypt: vi.fn(), getSecretOptional: vi.fn().mockResolvedValue('svc-token') } as never,
    undefined, // trajectoryService
    effectiveSettings as never,
    { resolveDefault: vi.fn().mockResolvedValue({ model: { sourceUri: 'blaze999/Medical-NER' } }) } as never,
    { run: vi.fn((cb: () => unknown) => cb()), set: vi.fn(), get: vi.fn() } as never,
    { resolveForSession: vi.fn().mockResolvedValue(snapshot()) } as never,
    undefined, // textRequestEnrichment
    undefined, // documentTemplateService
    { findById: vi.fn(async () => ({ id: CID, metadata: null })) } as never,
  );
  const warn = vi.spyOn((service as unknown as { logger: { warn: (m: unknown) => void } }).logger, 'warn');
  return { service, warn };
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const supersededLines = (warn: ReturnType<typeof vi.spyOn>): Array<Record<string, unknown>> =>
  warn.mock.calls.map(([entry]) => entry as Record<string, unknown>).filter((entry) => entry?.message === SUPERSEDED);

describe('TASK-1079 r12 lane L — a live turn superseded at stop is reported', () => {
  it('round 12b: the only live turn is still in TEXT at stop — stop says so (no live note was ever published)', async () => {
    const http = textHttpMock({ hold: true });
    const { service, warn } = buildService(http);
    service.start({ consultationId: CID, tenantId: TENANT });
    await tick();

    service.ingestSegment(CID, { text: 'I have had chest tightness for two days', isFinal: true, segmentId: 's1' });
    const inFlight = service.flush(CID);
    await http.firstStarted;

    await service.stop(CID, { persistSnapshot: false });
    await inFlight;

    const lines = supersededLines(warn);
    expect(lines, 'stop() superseded the in-flight live turn without a word').toHaveLength(1);
    expect(lines[0]).toMatchObject({ consultationId: CID, hasLiveNote: false, flushCount: 0 });
    expect(typeof lines[0]!.inFlightMs).toBe('number');
    expect(lines[0]!.inFlightMs as number).toBeGreaterThanOrEqual(0);
  });

  it('a later turn superseded at stop names that a live note already stands', async () => {
    const http = textHttpMock({ hold: false });
    const { service, warn } = buildService(http);
    service.start({ consultationId: CID, tenantId: TENANT });
    await tick();

    service.ingestSegment(CID, { text: 'I have had chest tightness for two days', isFinal: true, segmentId: 's1' });
    expect((await service.flush(CID))?.runningSummary, 'the first turn produced no note').toBeTruthy();

    http.holdNext(true);
    service.ingestSegment(CID, { text: 'we will do an ECG today', isFinal: true, segmentId: 's2' });
    const inFlight = service.flush(CID);
    await vi.waitFor(() => expect(http.axiosRef.post.mock.calls.filter(([url]) => String(url).includes('/generate'))).toHaveLength(2));

    await service.stop(CID, { persistSnapshot: false });
    await inFlight;

    const lines = supersededLines(warn);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ consultationId: CID, hasLiveNote: true, flushCount: 1 });
  });

  it('no turn in flight at stop: no superseded line', async () => {
    const http = textHttpMock({ hold: false });
    const { service, warn } = buildService(http);
    service.start({ consultationId: CID, tenantId: TENANT });
    await tick();

    service.ingestSegment(CID, { text: 'I have had chest tightness for two days', isFinal: true, segmentId: 's1' });
    await service.flush(CID);
    await service.stop(CID, { persistSnapshot: false });

    expect(supersededLines(warn)).toHaveLength(0);
  });
});
