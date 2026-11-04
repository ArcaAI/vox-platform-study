/**
 * TASK-1079 round-9 lane V (c) — the live note after a refused turn.
 *
 * ## What was observed (e2e r9, consultation 01a1526e…, encounter 1, local stack)
 *
 * The first live turn (11:32:59) failed: TEXT answered 503 (`POOL_UNHEALTHY` — its lm-studio pool was
 * marked down after a failed health probe; at the same moment every inbound prompt-screening check was
 * UNVERIFIED because the PG2 classifier is a gated model locally, so the governed prompt pieces were
 * refused with `PROMPT_SCREENING_UNAVAILABLE` and the system prompt went out ungoverned). The flush
 * published `flushFailed` + `degradeReason: text_unavailable` and a `state: 'empty'` patch per section.
 * The next turn was only ever triggered by NEW speech: it started at 11:33:10 and was still generating
 * when the clinician pressed stop at 11:33:20, which ends live generation by design (TASK-1063). The
 * live note of encounter 1 was therefore never generated.
 *
 * A failed turn whose cause is transient (TEXT unreachable / 5xx — which is how a screening outage
 * reaches the live lane — a timeout, KV exhaustion, the redaction hold) now schedules its own re-run
 * at the min-interval floor, with the same transcript, so the note recovers as soon as the dependency
 * returns — whether or not anyone is still talking. The fail-closed policy itself is untouched: the
 * re-run is the same request, refused the same way while the outage lasts.
 */
import { describe, expect, it, vi } from 'vitest';
import { GUARDRAIL_BLOCKED_PROBLEM_TYPE } from '@arcaai/types';

import { LiveDocumentationService } from '../live-documentation.service';
import { CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY } from '../../consultation-gates.constants';
import { DEFAULT_LIVE_TOOL_PLAN, type FrozenLiveAgentSnapshot } from '../live-agent.port';

const CID = 'consultation-failed-flush-recovery';
const RETRY_FLOOR_MS = 150;
const TENANT = 'tenant-failed-flush-recovery';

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

interface Published {
  readonly runningSummary?: string;
  readonly flushFailed?: boolean;
  readonly degradeReason?: string;
  readonly event?: string;
}

function cacheMock() {
  const published: Published[] = [];
  return {
    published,
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    setex: vi.fn().mockResolvedValue(undefined),
    publish: vi.fn(async (_channel: string, raw: string) => {
      published.push(JSON.parse(raw) as Published);
    }),
    del: vi.fn().mockResolvedValue(undefined),
    eval: vi.fn().mockResolvedValue(1),
    sadd: vi.fn().mockResolvedValue(1),
    srem: vi.fn().mockResolvedValue(1),
    smembers: vi.fn().mockResolvedValue([]),
    expire: vi.fn().mockResolvedValue(true),
  };
}

type GenerateAnswer = (call: number) => Promise<{ data: unknown }>;

function buildService(answer: GenerateAnswer, graphExecutor: boolean) {
  const cache = cacheMock();
  const prompts: string[] = [];
  let call = 0;
  const post = vi.fn(async (url: string, body: { prompt?: string }) => {
    if (url.includes('/classify/tokens')) return { data: { entities: [] } };
    if (url.includes('/generate')) {
      prompts.push(body?.prompt ?? '');
      return answer(call++);
    }
    return { data: {} };
  });
  const env: Record<string, unknown> = {
    LIVE_DOC_MIN_INTERVAL_MS: '60',
    LIVE_DOC_SEGMENT_THRESHOLD: '1',
    LIVE_DOC_DEBOUNCE_MS: '20',
  };
  const configService = { get: vi.fn().mockImplementation((k: string) => env[k]) };
  const effectiveSettings = {
    resolveEffective: vi.fn(async (key: string) =>
      key === CONSULTATION_REALTIME_GRAPH_EXECUTOR_KEY
        ? { value: graphExecutor, sourceScope: 'tenant' }
        : { value: undefined, sourceScope: 'code-default' },
    ),
  };
  const service = new LiveDocumentationService(
    { axiosRef: { post }, post } as never,
    configService as never,
    cache as never,
    { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() } as never,
    undefined,
    undefined,
    { resolveTextSelection: vi.fn().mockResolvedValue({ provider: 'vllm', model: 'gemma' }), resolveTextFallbackWalk: vi.fn().mockResolvedValue({ selections: [] }) } as never,
    { encrypt: vi.fn(async () => 'cipher'), decrypt: vi.fn(), getSecretOptional: vi.fn().mockResolvedValue('svc-token') } as never,
    undefined,
    effectiveSettings as never,
    { resolveDefault: vi.fn().mockResolvedValue({ model: { sourceUri: 'blaze999/Medical-NER' } }) } as never,
    { run: vi.fn((cb: () => unknown) => cb()), set: vi.fn(), get: vi.fn() } as never,
    { resolveForSession: vi.fn().mockResolvedValue(snapshot()) } as never,
    undefined,
    undefined,
    { findById: vi.fn(async () => ({ id: CID, metadata: null })) } as never,
  );
  (service as unknown as { textConcurrencyRetryMs: number }).textConcurrencyRetryMs = 5;
  // The production floor is 2 s; shortened so the suite does not sleep for real.
  (service as unknown as { failedTurnRetryFloorMs: number }).failedTurnRetryFloorMs = RETRY_FLOOR_MS;
  const generateCalls = () => post.mock.calls.filter(([url]) => String(url).includes('/generate')).length;
  return { service, cache, prompts, generateCalls };
}

const NOTE = 'Subjective: chest tightness for two days\nObjective:\nAssessment:\nPlan:';
const ok = (): Promise<{ data: unknown }> => Promise.resolve({ data: { summary: NOTE } });

function textRefusal(status: number, body: Record<string, unknown>) {
  return Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, response: { status, data: body } });
}
/** The r9 refusal: TEXT's pool marked down while screening was unavailable. */
const poolUnhealthy = () => Promise.reject(textRefusal(503, { detail: 'Provider is marked unhealthy', error_code: 'POOL_UNHEALTHY' }));

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
async function eventually(predicate: () => boolean, timeoutMs = 2000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(10);
  }
  return predicate();
}
const isSnapshot = (entry: Published) => entry.event === undefined;

describe.each([
  ['graph executor', true],
  ['legacy flush', false],
])('a refused live turn degrades visibly and recovers without new speech (%s)', (_name, graphExecutor) => {
  it('publishes the degrade, re-runs the same transcript at the floor, and the note lands', async () => {
    const built = buildService((call) => (call === 0 ? poolUnhealthy() : ok()), graphExecutor);
    built.service.start({ consultationId: CID, tenantId: TENANT });
    await sleep(0);
    built.service.ingestSegment(CID, { text: 'I have had chest tightness for two days', isFinal: true, segmentId: 's1' });

    // What the clinician sees today: a failed flush, named.
    expect(
      await eventually(() => built.cache.published.some((entry) => isSnapshot(entry) && entry.flushFailed === true)),
      'the failed turn was not published as degraded',
    ).toBe(true);
    const degraded = built.cache.published.find((entry) => isSnapshot(entry) && entry.flushFailed === true)!;
    expect(degraded.degradeReason).toBe('text_unavailable');

    // No further speech arrives — the next turn must still run.
    expect(await eventually(() => built.generateCalls() >= 2), 'the live note stayed empty: no turn ran after the refusal').toBe(true);
    expect(built.prompts[1]).toContain('chest tightness for two days');
    expect(
      await eventually(() =>
        built.cache.published.some((entry) => isSnapshot(entry) && !entry.flushFailed && (entry.runningSummary ?? '').includes('chest tightness')),
      ),
      'the recovered note was never published',
    ).toBe(true);

    await built.service.stop(CID, { persistSnapshot: false });
  });

  it('keeps re-running while the outage lasts — never faster than the retry floor — and stops at stop', async () => {
    const built = buildService(() => poolUnhealthy(), graphExecutor);
    built.service.start({ consultationId: CID, tenantId: TENANT });
    await sleep(0);
    built.service.ingestSegment(CID, { text: 'I have had chest tightness for two days', isFinal: true, segmentId: 's1' });
    expect(await eventually(() => built.generateCalls() >= 1)).toBe(true);
    const failedAt = Date.now();
    expect(await eventually(() => built.generateCalls() >= 2)).toBe(true);
    // The min-interval here is 60 ms; the floor (150 ms) is what paces a re-run with no new speech.
    expect(Date.now() - failedAt).toBeGreaterThanOrEqual(RETRY_FLOOR_MS - 20);

    await built.service.stop(CID, { persistSnapshot: false });
    const atStop = built.generateCalls();
    await sleep(200);
    expect(built.generateCalls(), 'a turn ran after stop').toBe(atStop);
  });

  it('does not re-run a turn a guardrail BLOCKED — that is a verdict, not an outage', async () => {
    const built = buildService(
      () => Promise.reject(textRefusal(422, { type: GUARDRAIL_BLOCKED_PROBLEM_TYPE, title: 'blocked', code: 'GUARDRAIL_BLOCKED' })),
      graphExecutor,
    );
    built.service.start({ consultationId: CID, tenantId: TENANT });
    await sleep(0);
    built.service.ingestSegment(CID, { text: 'I have had chest tightness for two days', isFinal: true, segmentId: 's1' });
    expect(await eventually(() => built.generateCalls() >= 1)).toBe(true);
    await sleep(250);
    expect(built.generateCalls()).toBe(1);

    await built.service.stop(CID, { persistSnapshot: false });
  });
});
