/** TASK-1114 — recorded-shape v2 envelopes for the inspector tests (placeholder values, no PHI). */
import type { TraceEnvelope } from '../types';

const T0 = Date.parse('2026-10-31T12:01:03.000Z');
const at = (ms: number) => new Date(T0 + ms).toISOString();

export const RUN_START_EPOCH = T0;

/** An agent run: attempt 1 times out, the fallback attempt 2 streams and settles ok. */
export function agentRunEvents(): TraceEnvelope[] {
  const runId = 'run_agent_1';
  const e = (seq: number, ms: number, type: string, data: unknown, nodeId: string | undefined = 'agent'): TraceEnvelope => ({
    seq,
    runId,
    type,
    ts: at(ms),
    ...(nodeId ? { nodeId } : {}),
    data,
  });
  return [
    e(1, 0, 'run.started', { kind: 'agent', slug: 'clinical-summary', versionNumber: 3, mode: 'test' }, undefined),
    e(2, 84, 'guardrail.inbound', { action: 'ALLOW', detected: 0, latencyMs: 84, checks: [{ checkId: 'phi', verdict: 'pass', actionTaken: 'none', latencyMs: 41 }] }),
    e(3, 121, 'prompt.composed', { layers: [{ name: 'instruction', chars: 900 }], charsTotal: 1860, tokensTotal: 1204, selected: ['a'], excluded: [], blocks: [], composedPromptId: 'cp_1' }),
    e(4, 130, 'model.request', { provider: 'lm-studio', model: 'model-a', attempt: 1, fallback: false, stream: true, parameters: { temperature: 0.2, maxTokens: 2048 } }),
    e(5, 8131, 'model.response', { attempt: 1, provider: 'lm-studio', model: 'model-a', outcome: 'error', errorCode: 'TEXT_PROVIDER_TIMEOUT', latencyMs: 8000 }),
    e(6, 8402, 'model.request', { provider: 'lm-studio', model: 'model-b', attempt: 2, fallback: true, stream: true, parameters: { temperature: 0.2, maxTokens: 2048 } }),
    e(7, 8812, 'output.text.delta', { field: 'text', text: 'Subjective: ' }),
    e(8, 8900, 'output.text.delta', { field: 'text', text: 'symptoms.' }),
    e(9, 11284, 'model.response', {
      attempt: 2,
      provider: 'lm-studio',
      model: 'model-b',
      fundingTier: 'platform',
      outcome: 'ok',
      finishReason: 'stop',
      ttftMs: 410,
      latencyMs: 2882,
      tokens: { in: 1204, out: 380 },
      costEstimate: { amount: 0.004, currency: 'USD' },
      requestId: 'req_2',
      composedPromptId: 'cp_1',
    }),
    e(10, 11290, 'output.validated', { valid: true, problems: [] }),
    e(11, 11502, 'guardrail.outbound', { action: 'ALLOW', detected: 0, latencyMs: 212 }),
    e(12, 11600, 'run.completed', { status: 'COMPLETED', durationMs: 11600, tokens: { in: 1204, out: 380 } }, undefined),
  ];
}

/** A workflow run whose `n_ner` node fails attempt 1 (will retry) and succeeds on attempt 2. */
export function workflowRetryEvents(): TraceEnvelope[] {
  const runId = 'run_wf_1';
  const e = (seq: number, ms: number, type: string, data: unknown, nodeId?: string): TraceEnvelope => ({
    seq,
    runId,
    type,
    ts: at(ms),
    ...(nodeId ? { nodeId } : {}),
    data,
  });
  return [
    e(1, 0, 'run.started', { kind: 'workflow', slug: 'consult-summary', versionNumber: 2 }),
    e(2, 10, 'node.started', { kind: 'nlp', label: 'Medical NER', attempt: 1 }, 'n_ner'),
    e(3, 20, 'data.bound', { inputs: [{ input: 'text', source: { kind: 'from', path: 'input.text' }, value: 'secret', phiClass: 'PHI' }] }, 'n_ner'),
    e(4, 510, 'node.failed', { durationMs: 500, attempt: 1, willRetry: true, error: { code: 'NLP_DOWN', message: 'down' } }, 'n_ner'),
    e(5, 1510, 'node.started', { kind: 'nlp', label: 'Medical NER', attempt: 2 }, 'n_ner'),
    e(6, 2090, 'node.completed', { status: 'COMPLETED', durationMs: 580 }, 'n_ner'),
    e(7, 2100, 'run.completed', { status: 'COMPLETED', durationMs: 2100, tokens: { in: 0, out: 0 } }),
  ];
}
