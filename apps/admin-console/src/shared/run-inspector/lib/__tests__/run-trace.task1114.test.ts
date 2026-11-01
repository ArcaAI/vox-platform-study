/**
 * TASK-1114 AC-1 — the pure fold from v2 envelopes to the inspector's `RunTrace`, plus the three
 * adapters that feed the same model from non-v2 sources.
 */
import { describe, expect, it } from 'vitest';
import { foldRunTrace, fromTaskStream, fromTranscriptionJobDetail, fromTtsBlob, childrenOf, llmCallsOf } from '../run-trace';
import { agentRunEvents, RUN_START_EPOCH, workflowRetryEvents } from './fixtures';

describe('foldRunTrace — agent run', () => {
  const trace = foldRunTrace(agentRunEvents());

  it('builds run → node "agent" → attempt → {guardrail, prompt, llm calls, validation}', () => {
    expect(trace.status).toBe('completed');
    expect(trace.kind).toBe('agent');
    expect(childrenOf(trace, 'run').map((s) => s.id)).toEqual(['node:agent']);
    expect(childrenOf(trace, 'node:agent').map((s) => s.kind)).toEqual(['attempt']);
    const kinds = childrenOf(trace, 'node:agent/a1').map((s) => s.kind);
    expect(kinds).toEqual(['guardrail', 'prompt', 'llm', 'llm', 'validation', 'guardrail']);
  });

  it('keeps fallback attempts as siblings, each with its own outcome', () => {
    const calls = llmCallsOf(trace, 'node:agent/a1');
    expect(calls.map((c) => [c.model?.attempt, c.status, c.error?.code])).toEqual([
      [1, 'error', 'TEXT_PROVIDER_TIMEOUT'],
      [2, 'ok', undefined],
    ]);
    expect(calls[1]!.parentId).toBe(calls[0]!.parentId);
  });

  it('carries timing, tokens, cost and the streamed output on the serving call', () => {
    const serving = llmCallsOf(trace, 'node:agent/a1')[1]!;
    expect(serving.startMs).toBe(8402);
    expect(serving.durationMs).toBe(2882);
    expect(serving.firstTokenMs).toBe(8402 + 410);
    expect(serving.tokens).toEqual({ in: 1204, out: 380 });
    expect(serving.cost).toEqual({ amount: 0.004, currency: 'USD' });
    expect(serving.outputs).toEqual({ text: 'Subjective: symptoms.' });
    expect(serving.model?.parameters).toEqual({ temperature: 0.2, maxTokens: 2048 });
  });

  it('rolls the run up: duration, TTFT of the first token, tokens, cost, attempts, request id', () => {
    expect(trace.startEpochMs).toBe(RUN_START_EPOCH);
    expect(trace.durationMs).toBe(11600);
    expect(trace.ttftMs).toBe(410);
    expect(trace.tokens).toEqual({ in: 1204, out: 380 });
    expect(trace.cost).toEqual({ amount: 0.004, currency: 'USD' });
    expect(trace.attempts).toBe(2);
    expect(trace.requestId).toBe('req_2');
  });

  it('places a guardrail screen before its settle event, by its latency', () => {
    const inbound = childrenOf(trace, 'node:agent/a1')[0]!;
    expect(inbound.startMs).toBe(0);
    expect(inbound.endMs).toBe(84);
    expect(inbound.status).toBe('ok');
  });
});

describe('foldRunTrace — ordering and dedupe', () => {
  it('never duplicates a span for a duplicate, late or out-of-order seq', () => {
    const events = agentRunEvents();
    const shuffled = [events[11]!, ...events.slice(0, 6).reverse(), events[3]!, events[4]!, ...events.slice(6), events[8]!, events[8]!];
    const clean = foldRunTrace(events);
    const messy = foldRunTrace(shuffled);
    expect(Object.keys(messy.spans).sort()).toEqual(Object.keys(clean.spans).sort());
    expect(messy.events.map((e) => e.seq)).toEqual(events.map((e) => e.seq));
    expect(llmCallsOf(messy, 'node:agent/a1')).toHaveLength(2);
    expect(messy.status).toBe('completed');
  });

  it('is pure: folding twice gives the same trace', () => {
    expect(foldRunTrace(agentRunEvents())).toEqual(foldRunTrace(agentRunEvents()));
  });

  it('attributes node-scoped events without a nodeId to the agent node on an agent run', () => {
    const events = agentRunEvents().map((e) => (e.nodeId === 'agent' ? { ...e, nodeId: undefined } : e));
    const trace = foldRunTrace(events);
    expect(llmCallsOf(trace, 'node:agent/a1')).toHaveLength(2);
  });

  it('merges a resync snapshot over the spans already folded and flags it', () => {
    const events = agentRunEvents().slice(0, 8);
    events.push({
      seq: 20,
      runId: 'run_agent_1',
      type: 'run.resync',
      ts: new Date(RUN_START_EPOCH + 9000).toISOString(),
      data: { reason: 'gap', snapshot: { status: 'FAILED', lastSeq: 19, nodes: { agent: { status: 'failed', durationMs: 9000 } }, outputs: {} } },
    });
    const trace = foldRunTrace(events);
    expect(trace.resync).toEqual({ reason: 'gap', seq: 20 });
    expect(trace.status).toBe('failed');
    expect(trace.spans['node:agent']!.status).toBe('error');
    expect(llmCallsOf(trace, 'node:agent/a1')).toHaveLength(2);
  });
});

describe('foldRunTrace — workflow retry and failure', () => {
  it('folds each node attempt as its own span, failed attempt kept', () => {
    const trace = foldRunTrace(workflowRetryEvents());
    const attempts = childrenOf(trace, 'node:n_ner');
    expect(attempts.map((a) => [a.attempt, a.status, a.willRetry])).toEqual([
      [1, 'error', true],
      [2, 'ok', undefined],
    ]);
    expect(attempts[0]!.durationMs).toBe(500);
    expect(trace.spans['node:n_ner']!.status).toBe('ok');
    expect(trace.spans['node:n_ner']!.name).toBe('Medical NER');
    expect(childrenOf(trace, 'node:n_ner/a1').map((s) => s.kind)).toEqual(['binding']);
  });

  it('keeps partial output and running spans settled as failed after run.failed', () => {
    const events = agentRunEvents().slice(0, 8);
    events.push({
      seq: 9,
      runId: 'run_agent_1',
      type: 'run.failed',
      ts: new Date(RUN_START_EPOCH + 9100).toISOString(),
      data: { status: 'FAILED', durationMs: 9100, error: { code: 'ALL_MODELS_FAILED', message: 'All models failed' } },
    });
    const trace = foldRunTrace(events);
    expect(trace.status).toBe('failed');
    expect(trace.error).toEqual({ code: 'ALL_MODELS_FAILED', message: 'All models failed' });
    const serving = llmCallsOf(trace, 'node:agent/a1')[1]!;
    expect(serving.status).toBe('error');
    expect(serving.outputs).toEqual({ text: 'Subjective: symptoms.' });
  });

  it('marks running spans cancelled after run.cancelled', () => {
    const events = agentRunEvents().slice(0, 7);
    events.push({ seq: 8, runId: 'run_agent_1', type: 'run.cancelled', ts: new Date(RUN_START_EPOCH + 9000).toISOString(), data: { status: 'CANCELED', durationMs: 9000, reason: 'user' } });
    const trace = foldRunTrace(events);
    expect(trace.status).toBe('cancelled');
    expect(trace.cancelReason).toBe('user');
    expect(llmCallsOf(trace, 'node:agent/a1')[1]!.status).toBe('cancelled');
  });

  it('returns an idle trace for no events', () => {
    const trace = foldRunTrace([]);
    expect(trace.status).toBe('idle');
    expect(trace.spans.run).toBeDefined();
  });
});

describe('foldRunTrace — several calls per model attempt (review C-1)', () => {
  const ts = (ms: number) => new Date(RUN_START_EPOCH + ms).toISOString();
  const ev = (seq: number, ms: number, type: string, data: unknown, nodeId: string | undefined = 'agent') => ({ seq, runId: 'run_np', type, ts: ts(ms), ...(nodeId ? { nodeId } : {}), data });
  const response = (attempt: number, tin: number, tout: number, amount: number, latencyMs: number, composedPromptId: string, outcome = 'ok') => ({
    attempt, provider: 'lm-studio', model: 'model-a', outcome, latencyMs, tokens: { in: tin, out: tout }, costEstimate: { amount, currency: 'USD' }, composedPromptId,
  });
  const notePlan = () => [
    ev(1, 0, 'run.started', { kind: 'agent', slug: 'note-plan', versionNumber: 1 }, undefined),
    ev(2, 10, 'model.request', { provider: 'lm-studio', model: 'model-a', attempt: 1, fallback: false, stream: false }),
    ev(3, 1010, 'model.response', response(1, 100, 10, 0.001, 1000, 'cp_a')),
    ev(4, 2010, 'model.response', response(1, 200, 20, 0.002, 900, 'cp_b')),
    ev(5, 3010, 'model.response', response(1, 300, 30, 0.003, 800, 'cp_c')),
  ];

  it('gives each settled model.response its own call span with its own tokens, cost, latency and prompt', () => {
    const trace = foldRunTrace([...notePlan(), ev(6, 3100, 'run.completed', { status: 'COMPLETED', durationMs: 3100, tokens: { in: 0, out: 0 } }, undefined)]);
    const calls = llmCallsOf(trace, 'node:agent/a1');
    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((c) => c.id)).size).toBe(3);
    expect(calls.map((c) => [c.tokens, c.cost?.amount, c.durationMs, c.model?.composedPromptId])).toEqual([
      [{ in: 100, out: 10 }, 0.001, 1000, 'cp_a'],
      [{ in: 200, out: 20 }, 0.002, 900, 'cp_b'],
      [{ in: 300, out: 30 }, 0.003, 800, 'cp_c'],
    ]);
    expect(calls.every((c) => c.status === 'ok' && c.model?.provider === 'lm-studio')).toBe(true);
    expect(trace.attempts).toBe(3);
    expect(trace.tokens).toEqual({ in: 600, out: 60 });
    expect(trace.cost).toEqual({ amount: 0.006, currency: 'USD' });
    expect(trace.spans['node:agent']!.tokens).toEqual({ in: 600, out: 60 });
    expect(trace.spans['node:agent']!.cost).toEqual({ amount: 0.006, currency: 'USD' });
  });

  it('still settles the running request span first and keeps a fallback attempt as a sibling', () => {
    const trace = foldRunTrace([
      ...notePlan().slice(0, 3),
      ev(4, 1100, 'model.request', { provider: 'lm-studio', model: 'model-b', attempt: 2, fallback: true, stream: false }),
      ev(5, 2100, 'model.response', { ...response(2, 50, 5, 0.0005, 1000, 'cp_b'), model: 'model-b' }),
    ]);
    const calls = llmCallsOf(trace, 'node:agent/a1');
    expect(calls.map((c) => [c.id, c.model?.attempt, c.model?.model, c.model?.fallback])).toEqual([
      ['node:agent/a1/c1', 1, 'model-a', false],
      ['node:agent/a1/c2', 2, 'model-b', true],
    ]);
  });
});

describe('foldRunTrace — terminal resync (review C-2)', () => {
  it('settles running attempt, call and guardrail spans the way run.completed does', () => {
    const events = agentRunEvents().slice(0, 7);
    events.push({
      seq: 20,
      runId: 'run_agent_1',
      type: 'run.resync',
      ts: new Date(RUN_START_EPOCH + 9000).toISOString(),
      data: { reason: 'expired', snapshot: { status: 'COMPLETED', lastSeq: 19, nodes: { agent: { status: 'completed', durationMs: 9000 } }, outputs: {} } },
    });
    const trace = foldRunTrace(events);
    expect(trace.status).toBe('completed');
    const running = Object.values(trace.spans).filter((s) => s.status === 'running');
    expect(running.map((s) => s.id)).toEqual([]);
    expect(trace.spans['node:agent/a1']!.status).toBe('ok');
    expect(llmCallsOf(trace, 'node:agent/a1')[1]!.endMs).toBe(9000);
  });

  it('settles running descendants as failed on a FAILED snapshot and leaves a RUNNING one alone', () => {
    const base = agentRunEvents().slice(0, 7);
    const snap = (status: string) => ({ seq: 20, runId: 'run_agent_1', type: 'run.resync', ts: new Date(RUN_START_EPOCH + 9000).toISOString(), data: { reason: 'gap', snapshot: { status, lastSeq: 19, nodes: {}, outputs: {} } } });
    const failed = foldRunTrace([...base, snap('FAILED')]);
    expect(llmCallsOf(failed, 'node:agent/a1')[1]!.status).toBe('error');
    expect(failed.spans.run!.status).toBe('error');
    const live = foldRunTrace([...base, snap('RUNNING')]);
    expect(llmCallsOf(live, 'node:agent/a1')[1]!.status).toBe('running');
  });
});

describe('adapters', () => {
  it('fromTaskStream folds TEXT task frames into one LLM call', () => {
    const t = RUN_START_EPOCH;
    const trace = fromTaskStream(
      [
        { type: 'meta', data: { generation_id: 'gen_1' }, receivedAt: t },
        { type: 'reasoning', content: 'thinking', receivedAt: t + 100 },
        { type: 'chunk', content: 'Hello ', receivedAt: t + 300 },
        { type: 'chunk', content: 'world', receivedAt: t + 350 },
        { type: 'usage', data: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }, receivedAt: t + 400 },
        { type: 'done', data: { finish_reason: 'stop' }, receivedAt: t + 410 },
      ],
      { taskId: 'task_1', provider: 'lm-studio', model: 'gemma-4', startedAt: t },
    );
    expect(trace.kind).toBe('task');
    expect(trace.status).toBe('completed');
    const call = llmCallsOf(trace, 'node:agent/a1')[0]!;
    expect(call.outputs).toEqual({ text: 'Hello world', reasoning: 'thinking' });
    expect(call.tokens).toEqual({ in: 10, out: 2 });
    expect(call.model?.response?.finishReason).toBe('stop');
    expect(call.firstTokenMs).toBe(300);
    expect(trace.ttftMs).toBe(300);
    expect(trace.requestId).toBe('gen_1');
  });

  it('fromTaskStream keeps the partial output of a failed task', () => {
    const trace = fromTaskStream(
      [
        { type: 'chunk', content: 'Part', receivedAt: 1000 },
        { type: 'error', data: { error: 'Provider down' }, receivedAt: 1200 },
      ],
      { taskId: 'task_2', startedAt: 1000 },
    );
    expect(trace.status).toBe('failed');
    expect(trace.error?.message).toBe('Provider down');
    expect(llmCallsOf(trace, 'node:agent/a1')[0]!.outputs).toEqual({ text: 'Part' });
  });

  it('fromTtsBlob maps the blob metrics onto one synthesis call', () => {
    const trace = fromTtsBlob(
      {
        mediaId: 'm_1',
        format: 'wav',
        sampleRate: 24000,
        durationMs: 3100,
        metrics: { ttfaMs: 180, synthesisMs: 950, audioSeconds: 3.1, characters: 120, sampleRate: 24000, format: 'wav', device: 'cuda', provider: 'kokoro', model: 'kokoro-v1', connectionId: 'conn_1' },
      },
      { runId: 'tts_1', startedAt: RUN_START_EPOCH },
    );
    expect(trace.kind).toBe('tts');
    const call = Object.values(trace.spans).find((s) => s.kind === 'tts')!;
    expect(call.model?.response).toMatchObject({ ttfaMs: 180, latencyMs: 950, audioSeconds: 3.1, characters: 120, device: 'cuda', connectionId: 'conn_1', outcome: 'ok' });
    expect(call.firstTokenMs).toBe(180);
    expect(trace.status).toBe('completed');
  });

  it('fromTranscriptionJobDetail builds queue + transcription spans and keeps masked text masked', () => {
    const trace = fromTranscriptionJobDetail({
      jobId: 'job_1',
      status: 'COMPLETED',
      queuedAt: new Date(RUN_START_EPOCH).toISOString(),
      startedAt: new Date(RUN_START_EPOCH + 400).toISOString(),
      completedAt: new Date(RUN_START_EPOCH + 2400).toISOString(),
      queueWaitMs: 400,
      processingMs: 2000,
      audio: { durationSeconds: 12.5, sampleRate: 16000, vadApplied: true },
      language: { code: 'en', probability: 0.98 },
      wordCount: 30,
      servedBy: { chainIndex: 1, source: 'fallback', modelSlug: 'whisper-large', provider: 'vllm', engine: 'whisper' },
      retryCount: 0,
      maxRetries: 2,
      segments: [{ start: 0, end: 2, speakerId: 'S1', text: null }],
      masked: true,
      payload: 'present',
    });
    expect(trace.kind).toBe('asr');
    expect(trace.queueWaitMs).toBe(400);
    expect(trace.status).toBe('completed');
    const queue = Object.values(trace.spans).find((s) => s.kind === 'queue')!;
    const asr = Object.values(trace.spans).find((s) => s.kind === 'asr')!;
    expect([queue.startMs, queue.endMs]).toEqual([0, 400]);
    expect([asr.startMs, asr.endMs, asr.durationMs]).toEqual([400, 2400, 2000]);
    expect(asr.model).toMatchObject({ attempt: 2, provider: 'vllm', model: 'whisper-large', fallback: true });
    expect(asr.outputs?.segments).toEqual([{ start: 0, end: 2, speakerId: 'S1', text: null }]);
  });

  it('fromTranscriptionJobDetail reports a failed job', () => {
    const trace = fromTranscriptionJobDetail({ jobId: 'job_2', status: 'FAILED', queuedAt: new Date(0).toISOString(), startedAt: null, completedAt: null, retryCount: 2, maxRetries: 2, segments: null, masked: true, payload: 'absent' });
    expect(trace.status).toBe('failed');
  });
});
