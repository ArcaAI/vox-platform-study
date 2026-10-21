/**
 * TASK-1086 — `run.failed` carries the guardrail details of a BLOCKED run, additively.
 *
 * A guardrail block used to reach an agent run's stream as `INPUT_INVALID` with nothing else. The
 * code is now `GUARDRAIL_BLOCKED` (already in the vocabulary) and the frame MAY carry
 * `guardrailNotices` — the same PHI-free `GuardrailNotice` v1 objects `run.completed` already
 * carries, held to the same cross-field rules. Optional: every `run.failed` that was valid stays
 * valid, and nothing else may ride on the frame.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { runErrorMessage, runEventProblems, type RunEventV2 } from '../run-protocol';

// __dirname, not import.meta.url: this package's tests compile to CommonJS (see envelope.test.ts).
const overlay = JSON.parse(readFileSync(join(__dirname, '../../../../tests/contracts', 'guardrail-run-events.fixture.json'), 'utf-8'));
const blocked = (overlay.notices as Record<string, unknown>[]).find((notice) => notice.type === 'guardrail.blocked') as Record<string, unknown>;

function failed(data: Record<string, unknown>): RunEventV2 {
  return { seq: 4, runId: 'run-1', type: 'run.failed', ts: '2026-10-21T10:00:00.000Z', data } as unknown as RunEventV2;
}

const base = { status: 'FAILED', durationMs: 12, error: { code: 'GUARDRAIL_BLOCKED', message: runErrorMessage('GUARDRAIL_BLOCKED') } };

describe('run.failed — guardrailNotices (TASK-1086)', () => {
  it('a run.failed without notices is still valid (the field is optional)', () => {
    expect(runEventProblems(failed(base), { runKind: 'agent', plane: 'public' })).toEqual([]);
  });

  it('accepts a blocked run.failed carrying a valid GuardrailNotice', () => {
    expect(blocked).toBeDefined();
    expect(runEventProblems(failed({ ...base, guardrailNotices: [blocked] }), { runKind: 'agent', plane: 'public' })).toEqual([]);
  });

  it('holds every carried notice to the cross-field rules (free text in defaultMessage is refused)', () => {
    const tampered = { ...blocked, defaultMessage: 'Patient John Doe said something unsafe.' };
    const problems = runEventProblems(failed({ ...base, guardrailNotices: [tampered] }), { runKind: 'agent', plane: 'public' });
    expect(problems.some((problem) => problem.includes('data.guardrailNotices[0]'))).toBe(true);
  });

  it('still refuses any other extra property on run.failed', () => {
    const problems = runEventProblems(failed({ ...base, findings: ['x'] }), { runKind: 'agent', plane: 'public' });
    expect(problems.some((problem) => problem.includes("unexpected property 'findings'"))).toBe(true);
  });
});
