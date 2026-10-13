/**
 * The live draft stopped refreshing after its first flush.
 *
 * ## What was observed (consultation `01a133e1-ebcc-…`, `hope-v2-dev`, 2026-10-13)
 *
 * Encounter 1 recorded for ~2.5 minutes (with a pause/resume in the middle). The live lane made ONE
 * TEXT call (flush 1, 06:11:05 → 06:11:47) and then nothing until stop at 06:13:48 — no NLP call, no
 * guardrail screen, no DB read, no log line — while STT kept publishing finals on the same session.
 *
 * ## Why
 *
 * `flush()` stamps `lastFlushAt` in its `finally` (the END-to-start floor) on EVERY exit — including
 * the exit where `runFlush` did no work because the min-interval window was still closed. A flush
 * requested inside the window therefore pushed the window forward, and the trailing re-run it
 * scheduled found the window closed again when it fired, re-scheduled, re-stamped… A self-sustaining
 * timer loop that never reaches the generation: the draft froze on the first note for the rest of the
 * session. During continuous dictation the trigger is the very next final after a flush completes,
 * because `pendingSegments` is still over the threshold and calls `flush()` directly.
 *
 * These tests pin: a flush the throttle deferred costs nothing and moves no window, so the deferred
 * re-run does reach the model — across a pause/resume (a re-`start` on the same STT session) and in a
 * later encounter's fresh session.
 */
import { describe, it, expect, vi } from 'vitest';
import { LiveDocumentationService } from '../live-documentation.service';
import { CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY } from '../../consultation-gates.constants';
import { DEFAULT_LIVE_TOOL_PLAN, type FrozenLiveAgentSnapshot } from '../live-agent.port';

const CID = 'consultation-throttle-livelock-001';
const TENANT = 'tenant-throttle-livelock-001';
const STT = 'stt-session-001';
const NOTE = 'Subjective: patient reports cough\nObjective:\nAssessment:\nPlan:';
const MIN_INTERVAL_MS = 300;

const snapshot = (): FrozenLiveAgentSnapshot => ({
  resolvedFrom: 'agent',
  agentId: 'agent-1',
  agentName: 'Agent',
  promptTemplateId: 'tmpl-1',
  promptVersionNumber: 1,
  stableUserPrefix: 'PREFIX.',
  systemPrompt: 'SYSTEM.',
  toolPlan: DEFAULT_LIVE_TOOL_PLAN,
  frozenAt: '2026-10-13T00:00:00.000Z',
});

/** `/generate` whose FIRST call blocks until `release()` — the slow model behind flush 1. */
function textHttpMock() {
  let release!: () => void;
  let started!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const firstCallStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  let generateCalls = 0;
  const post = vi.fn(async (url: string) => {
    if (url.includes('/classify/tokens')) return { data: { entities: [] } };
    if (url.includes('/generate')) {
      generateCalls += 1;
      if (generateCalls === 1) {
        started();
        await blocked;
      }
      return { data: { summary: NOTE } };
    }
    return { data: {} };
  });
  return {
    axiosRef: { post },
    release: () => release(),
    firstCallStarted,
    generateCalls: () => generateCalls,
  };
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
  // Every final crosses the threshold (continuous dictation), the idle debounce is short, and the
  // floor is real but small enough for a unit test.
  const env: Record<string, unknown> = {
    LIVE_DOC_MIN_INTERVAL_MS: String(MIN_INTERVAL_MS),
    LIVE_DOC_SEGMENT_THRESHOLD: '1',
    LIVE_DOC_DEBOUNCE_MS: '20',
  };
  const configService = { get: vi.fn().mockImplementation((k: string) => env[k]) };
  const effectiveSettings = {
    resolveEffective: vi.fn(async (key: string) =>
      key === CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY ? { value: true, sourceScope: 'tenant' } : { value: undefined, sourceScope: 'code-default' },
    ),
  };

  return new LiveDocumentationService(
    http as never,
    configService as never,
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
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Poll until `predicate` holds or `timeoutMs` elapses; returns the final verdict. */
async function eventually(predicate: () => boolean, timeoutMs = 2000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(10);
  }
  return predicate();
}

/** Flush 1 runs slowly; finals keep arriving during it and right after it completes. */
async function firstFlushThenMoreFinals(service: LiveDocumentationService, http: ReturnType<typeof textHttpMock>): Promise<void> {
  service.ingestSegment(CID, { text: 'patient reports a cough', isFinal: true, segmentId: 's1' });
  await http.firstCallStarted;
  // Finals during the generation coalesce into one trailing re-run.
  service.ingestSegment(CID, { text: 'for two weeks', isFinal: true, segmentId: 's2' });
  service.ingestSegment(CID, { text: 'worse at night', isFinal: true, segmentId: 's3' });
  http.release();
  // Flush 1 completes (a few ms with the mocks); the trailing re-run now waits for the window.
  await sleep(40);
  // The next final lands INSIDE the window — exactly what continuous dictation does.
  service.ingestSegment(CID, { text: 'with a mild fever', isFinal: true, segmentId: 's4' });
}

describe('live flush cadence — a throttled flush must not move the min-interval window', () => {
  it('keeps refreshing after the first flush while finals keep arriving', async () => {
    const http = textHttpMock();
    const service = buildService(http);
    service.start({ consultationId: CID, tenantId: TENANT });
    await tick();

    await firstFlushThenMoreFinals(service, http);

    expect(
      await eventually(() => http.generateCalls() >= 2),
      'the deferred re-run never reached the model — the throttle kept re-stamping its own window',
    ).toBe(true);

    await service.stop(CID, { persistSnapshot: false });
  });

  it('keeps refreshing across a pause/resume (a re-start on the same STT session)', async () => {
    const http = textHttpMock();
    const service = buildService(http);
    service.start({ consultationId: CID, tenantId: TENANT, sessionId: STT });
    await tick();

    await firstFlushThenMoreFinals(service, http);
    expect(await eventually(() => http.generateCalls() >= 2)).toBe(true);

    // Pause, then resume: the recording controller re-starts the SAME STT session.
    await sleep(MIN_INTERVAL_MS + 20);
    service.start({ consultationId: CID, tenantId: TENANT, sessionId: STT });
    const before = http.generateCalls();
    service.ingestSegment(CID, { text: 'after the pause the cough persists', isFinal: true, segmentId: 's5' });
    service.ingestSegment(CID, { text: 'no chest pain', isFinal: true, segmentId: 's6' });

    expect(await eventually(() => http.generateCalls() > before), 'no flush after resume').toBe(true);

    await service.stop(CID, { persistSnapshot: false });
  });

  it('a later encounter (a fresh session after stop) refreshes past its first flush too', async () => {
    const first = textHttpMock();
    first.release();
    const service = buildService(first);
    service.start({ consultationId: CID, tenantId: TENANT, sessionId: STT });
    await tick();
    service.ingestSegment(CID, { text: 'encounter one', isFinal: true, segmentId: 'e1' });
    expect(await eventually(() => first.generateCalls() >= 1)).toBe(true);
    await service.stop(CID, { persistSnapshot: false });

    // Encounter 3's session: a new STT session on the same consultation, same service instance.
    service.start({ consultationId: CID, tenantId: TENANT, sessionId: 'stt-session-003' });
    await tick();
    const before = first.generateCalls();
    service.ingestSegment(CID, { text: 'revisit the cough has improved', isFinal: true, segmentId: 'x1' });
    expect(await eventually(() => first.generateCalls() > before), 'the later encounter never flushed').toBe(true);
    await sleep(5);
    service.ingestSegment(CID, { text: 'fever resolved', isFinal: true, segmentId: 'x2' });
    expect(await eventually(() => first.generateCalls() > before + 1), 'the later encounter froze after its first flush').toBe(true);

    await service.stop(CID, { persistSnapshot: false });
  });
});
