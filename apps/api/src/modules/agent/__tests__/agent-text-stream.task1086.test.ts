/**
 * TASK-1086 — the side-copy reader of an `apps/text` `/generate` SSE stream: the text pieces as they
 * arrive (an agent run's token frames), the guardrail notices, and the terminal error.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AgentTextStreamReader } from '../agent-text-stream';

const overlay = JSON.parse(readFileSync(join(__dirname, '../../../../../../tests/contracts', 'guardrail-run-events.fixture.json'), 'utf-8'));
const notices = overlay.notices as Record<string, unknown>[];
const warning = notices.find((notice) => notice.type === 'guardrail.warning') as Record<string, unknown>;
const blocked = notices.find((notice) => notice.type === 'guardrail.blocked') as Record<string, unknown>;

const frame = (event: string, payload: unknown, crlf = false): string => {
  const text = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  return crlf ? text.replace(/\n/g, '\r\n') : text;
};

describe('AgentTextStreamReader', () => {
  it('yields each chunk piece in order and accumulates the text', () => {
    const reader = new AgentTextStreamReader();
    expect(reader.observe(frame('chunk', { type: 'chunk', content: 'The ' }))).toEqual(['The ']);
    expect(reader.observe(frame('chunk', { type: 'chunk', content: 'note.' }, true))).toEqual(['note.']);
    expect(reader.text).toBe('The note.');
  });

  it('handles a frame split across chunk boundaries', () => {
    const reader = new AgentTextStreamReader();
    const whole = frame('chunk', { type: 'chunk', content: 'Hello' });
    expect(reader.observe(whole.slice(0, 10))).toEqual([]);
    expect(reader.observe(whole.slice(10))).toEqual(['Hello']);
    expect(reader.text).toBe('Hello');
  });

  it('ignores reasoning, meta and keepalive frames', () => {
    const reader = new AgentTextStreamReader();
    expect(
      reader.observe(`:keepalive\n\n${frame('reasoning', { type: 'reasoning', content: 'thinking' })}${frame('meta', { type: 'meta' })}`),
    ).toEqual([]);
    expect(reader.text).toBe('');
  });

  it('collects valid guardrail notices once each (from guardrail.notice and the terminal lists), dropping invalid ones', () => {
    const reader = new AgentTextStreamReader();
    reader.observe(frame('guardrail.notice', { type: 'guardrail.notice', data: warning }));
    reader.observe(frame('guardrail.notice', { type: 'guardrail.notice', data: { ...warning, noticeId: 'x', defaultMessage: 'free text' } }));
    reader.observe(frame('done', { type: 'done', data: { finish_reason: 'stop', guardrail_notices: [warning] } }));
    expect(reader.notices).toEqual([warning]);
    expect(reader.failure).toBeNull();
  });

  it('reads the usage counts off the terminal frame', () => {
    const reader = new AgentTextStreamReader();
    reader.observe(frame('usage', { type: 'usage', data: { prompt_tokens: 12, completion_tokens: 4 } }));
    expect(reader.usage).toEqual({ promptTokens: 12, completionTokens: 4 });
  });

  it('records a terminal error frame as a failure, flagging a guardrail block with its notice', () => {
    const reader = new AgentTextStreamReader();
    reader.observe(frame('guardrail.notice', { type: 'guardrail.notice', data: blocked }));
    reader.observe(frame('error', { type: 'error', data: { error: 'blocked', code: 'CONTENT_BLOCKED', guardrail_notices: [blocked] } }));
    expect(reader.failure).toEqual({ code: 'CONTENT_BLOCKED', guardrailBlocked: true });
    expect(reader.notices).toEqual([blocked]);
  });

  it('a plain model error is a failure without a guardrail flag', () => {
    const reader = new AgentTextStreamReader();
    reader.observe(frame('error', { type: 'error', data: { error: 'Generation failed due to an internal error.' } }));
    expect(reader.failure).toEqual({ code: null, guardrailBlocked: false });
  });
});
