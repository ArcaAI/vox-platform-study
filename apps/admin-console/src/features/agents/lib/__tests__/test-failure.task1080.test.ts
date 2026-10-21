/** TASK-1080 C1 #5 / #8 — a failed test run is read into something the panel can SHOW, not a toast. */
import { describe, expect, it } from 'vitest';
import { GatewayError } from '@/shared/api';
import { describeTestFailure } from '../test-failure';

describe('describeTestFailure', () => {
  it('reads a guardrail block (422 problem) as a guardrail outcome', () => {
    const failure = describeTestFailure(new GatewayError(422, 'blocked', undefined, { type: 'urn:hope:problem:guardrail-blocked', code: 'CONTENT_BLOCKED_INBOUND' }));
    expect(failure.kind).toBe('guardrail');
  });

  it('lists inputSchema problems and missing prompt values inline', () => {
    const problems = describeTestFailure(new GatewayError(400, 'The invocation body does not match the agent’s inputSchema.', 'Bad Request', { problems: ['/message: is required', '/x: unexpected'] }));
    expect(problems).toMatchObject({ kind: 'problems', items: ['/message: is required', '/x: unexpected'] });
    const missing = describeTestFailure(new GatewayError(400, 'x', 'Bad Request', { code: 'PROMPT_VARIABLE_UNRESOLVED', missingVariables: ['trigger.context.language'] }));
    expect(missing).toMatchObject({ kind: 'problems', title: expect.stringMatching(/values/i), items: ['trigger.context.language'] });
  });

  it('turns 402 and 429 into plain-language quota copy without status codes', () => {
    const spend = describeTestFailure(new GatewayError(402, 'Payment Required'));
    const quota = describeTestFailure(new GatewayError(429, 'Too Many Requests'));
    expect(spend.kind).toBe('limit');
    expect(quota.kind).toBe('limit');
    expect(spend.title).toMatch(/spend limit/i);
    expect(quota.title).toMatch(/allowance|too many/i);
    expect(`${spend.title} ${spend.detail} ${quota.title} ${quota.detail}`).not.toMatch(/\b(402|429)\b/);
  });

  it('names a 422 that is not a guardrail block as an input problem', () => {
    expect(describeTestFailure(new GatewayError(422, 'Unprocessable', undefined, { message: 'The agent could not use that input.' }))).toMatchObject({ kind: 'message' });
  });

  it('reads the context-window failure', () => {
    expect(describeTestFailure(new GatewayError(500, 'CONTEXT_WINDOW_EXCEEDED')).detail).toMatch(/context window/);
  });

  it('falls back to a generic message for unknown errors', () => {
    expect(describeTestFailure(new Error('boom'))).toMatchObject({ kind: 'message', title: expect.any(String) });
  });
});
