/**
 * TASK-1086 — the agent run LEDGER: what an agent-run row carries beyond the run resource
 * (the caller's input beside the output, purged with it; the run's source, metrics and guardrail
 * outcome in `_metadata`), and the PHI mask the history routes apply by default.
 */
import { describe, expect, it } from 'vitest';
import { readPersistedRunResult } from '../../workflow-run/run-result';
import {
  agentRunGuardrailRecord,
  inlineRunResultWithInput,
  maskRunPayload,
  readAgentRunGuardrail,
  readAgentRunInput,
  readAgentRunSource,
} from '../agent-run-ledger';

describe('the input rides inside resultRef (purged with the output)', () => {
  it('is still a valid inline result for every existing reader', () => {
    const stored = inlineRunResultWithInput({ text: 'The note.' }, { message: 'Summarise.' });
    expect(readPersistedRunResult(stored)).toMatchObject({ kind: 'inline', value: { text: 'The note.' } });
    expect(readAgentRunInput(stored)).toEqual({ kind: 'present', value: { message: 'Summarise.' } });
  });

  it('a failed run keeps its input with a null output', () => {
    const stored = inlineRunResultWithInput(null, { message: 'x' });
    expect(readPersistedRunResult(stored)).toMatchObject({ kind: 'inline', value: null });
    expect(readAgentRunInput(stored)).toEqual({ kind: 'present', value: { message: 'x' } });
  });

  it('the retention tombstone reads as expired; a pre-ledger row as absent', () => {
    expect(readAgentRunInput({ kind: 'expired', expiredAt: '2026-10-01T00:00:00.000Z' })).toEqual({ kind: 'expired' });
    expect(readAgentRunInput({ kind: 'inline', value: { text: 'x' } })).toEqual({ kind: 'absent' });
    expect(readAgentRunInput(null)).toEqual({ kind: 'absent' });
  });
});

describe('_metadata readers', () => {
  it('source defaults to run (every pre-ledger agent row came from POST runs)', () => {
    expect(readAgentRunSource({})).toBe('run');
    expect(readAgentRunSource({ runSource: 'invocation' })).toBe('invocation');
    expect(readAgentRunSource({ runSource: 'nonsense' })).toBe('run');
    expect(readAgentRunSource(null)).toBe('run');
  });

  it('guardrail: passed / warned / blocked, read defensively', () => {
    expect(agentRunGuardrailRecord([], null)).toEqual({ outcome: 'passed', code: null, notices: [] });
    expect(agentRunGuardrailRecord([{ noticeId: 'n1' }], null)).toEqual({ outcome: 'warned', code: null, notices: [{ noticeId: 'n1' }] });
    expect(agentRunGuardrailRecord([], 'CONTENT_BLOCKED_NOT_MEDICAL')).toEqual({
      outcome: 'blocked',
      code: 'CONTENT_BLOCKED_NOT_MEDICAL',
      notices: [],
    });
    expect(readAgentRunGuardrail({ guardrail: { outcome: 'blocked', code: 'X', notices: [{ noticeId: 'n' }, 'junk'] } })).toEqual({
      outcome: 'blocked',
      code: 'X',
      notices: [{ noticeId: 'n' }],
    });
    expect(readAgentRunGuardrail({ guardrail: { outcome: 'odd' } })).toBeNull();
    expect(readAgentRunGuardrail(undefined)).toBeNull();
  });
});

describe('maskRunPayload — PHI hidden, structure kept', () => {
  it('keeps keys and shape, replaces every scalar with a placeholder', () => {
    expect(
      maskRunPayload({ message: 'Patient Jane Roe, 54, chest pain', variables: { age: 54, urgent: true, note: null }, items: ['a', 'bb'] }),
    ).toEqual({
      message: '[redacted · 32 chars]',
      variables: { age: '[redacted]', urgent: '[redacted]', note: null },
      items: ['[redacted · 1 chars]', '[redacted · 2 chars]'],
    });
  });

  it('a bare string or null', () => {
    expect(maskRunPayload('hello')).toBe('[redacted · 5 chars]');
    expect(maskRunPayload(null)).toBeNull();
  });

  it('never echoes a value hidden deep in a structure', () => {
    let deep: Record<string, unknown> = { secret: 'MRN-123' };
    for (let i = 0; i < 40; i++) deep = { nested: deep };
    expect(JSON.stringify(maskRunPayload(deep))).not.toContain('MRN-123');
  });
});
