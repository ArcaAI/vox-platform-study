/**
 * TASK-1094 R2-D — a failed step / run line names the REAL cause, not only the fixed code.
 *
 * The harness puts the cause in `error.detail` ("core.agent: nothing bound on …",
 * "activity_error: ApiClientError: … 422"); the Events list used to print only
 * "INTERNAL_ERROR — An internal error occurred.", so an admin could not tell why a test run failed.
 */
import { describe, expect, it } from 'vitest';
import type { RunEvent } from '@/shared/sandbox/api/run-protocol';
import { describeEvent } from '../lib/event-display';

function ev(type: RunEvent['type'], data: Record<string, unknown>, nodeId?: string): RunEvent {
  return { seq: 1, runId: 'r', type, ts: '2026-10-04T10:00:00.000Z', data, ...(nodeId ? { nodeId } : {}) } as RunEvent;
}

const labelOf = (id: string) => id;
const error = { code: 'INTERNAL_ERROR', message: 'An internal error occurred.', detail: 'core.agent: nothing bound on `in`/`context` to generate from' };

describe('failed events carry the cause', () => {
  it('node.failed appends error.detail', () => {
    expect(describeEvent(ev('node.failed', { durationMs: 5, error }, 'n'), labelOf)).toBe(
      'Failed: INTERNAL_ERROR — An internal error occurred. (core.agent: nothing bound on `in`/`context` to generate from)',
    );
  });

  it('run.failed appends error.detail', () => {
    expect(describeEvent(ev('run.failed', { status: 'FAILED', durationMs: 5, error }), labelOf)).toBe(
      'Failed: INTERNAL_ERROR — An internal error occurred. (core.agent: nothing bound on `in`/`context` to generate from)',
    );
  });

  it('masks the detail when PHI is hidden (it may echo values)', () => {
    expect(describeEvent(ev('node.failed', { durationMs: 5, error }, 'n'), labelOf, { hidePhi: true })).toBe('Failed: INTERNAL_ERROR — An internal error occurred. (•••)');
  });

  it('is unchanged when there is no detail', () => {
    expect(describeEvent(ev('node.failed', { durationMs: 5, error: { code: 'MODEL_ERROR', message: 'The model returned an error.' } }, 'n'), labelOf)).toBe(
      'Failed: MODEL_ERROR — The model returned an error.',
    );
  });
});
