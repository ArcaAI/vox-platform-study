/**
 * TASK-1094 M8 (console half) — a failed step's real error, and each step's recorded input and
 * output, reach the trace. The List view was a column of badges (nothing about WHY or WHAT), and the
 * node drawer's Error tab dropped the run's own error message the moment the rollup carried a code.
 */
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { NodeView } from '@/shared/sandbox/api/run-fold';
import type { RunNodeRollup } from '../../api/types';
import { RunNodeDetailDrawer } from '../run-node-detail-drawer';
import { RunTraceListView } from '../run-trace-list-view';

afterEach(cleanup);

function rollup(overrides: Partial<RunNodeRollup> = {}): RunNodeRollup {
  return {
    nodeType: 'core.agent',
    order: 0,
    status: 'ERROR',
    startedAt: '2026-08-16T10:00:00.000Z',
    endedAt: '2026-08-16T10:00:01.000Z',
    durationMs: 1000,
    errorCode: 'INTERNAL_ERROR',
    attemptSeqs: [0],
    attemptCount: 1,
    attemptGroupingIsDerived: true,
    ...overrides,
  };
}

function view(overrides: Partial<NodeView> = {}): NodeView {
  return {
    nodeId: 'draft',
    status: 'failed',
    attempt: 1,
    warnings: 0,
    inputs: [{ input: 'transcript', source: { kind: 'consultation', path: 'transcript' } as never, value: 'Patient reports cough' }],
    outputs: {},
    streaming: [],
    error: { code: 'INTERNAL_ERROR', message: 'An internal error occurred.', detail: 'activity_error: TextServiceError: text generate failed: 503' },
    bindingWarnings: [],
    modelRequests: [],
    guardrails: [],
    outputChecks: [],
    ...overrides,
  };
}

describe('RunTraceListView — TASK-1094', () => {
  it('shows a failed step’s error code, message and real cause without opening anything', () => {
    renderWithProviders(<RunTraceListView nodes={[rollup()]} onSelect={() => {}} nodeViewFor={() => view()} />);
    const item = screen.getByRole('listitem');
    expect(within(item).getByText(/INTERNAL_ERROR/)).toBeDefined();
    expect(within(item).getByText(/An internal error occurred\./)).toBeDefined();
    expect(within(item).getByText(/text generate failed: 503/)).toBeDefined();
  });

  it('offers each step’s recorded input and output on demand', () => {
    renderWithProviders(
      <RunTraceListView
        nodes={[rollup({ status: 'OK', errorCode: null })]}
        onSelect={() => {}}
        nodeViewFor={() => view({ status: 'completed', error: undefined, outputs: { summary: 'Likely viral infection' } })}
      />,
    );
    const item = screen.getByRole('listitem');
    fireEvent.click(within(item).getByText(/input and output/i));
    expect(within(item).getByText('transcript')).toBeDefined();
    expect(within(item).getByText(/Patient reports cough/)).toBeDefined();
    expect(within(item).getByText('summary')).toBeDefined();
    expect(within(item).getByText(/Likely viral infection/)).toBeDefined();
  });

  it('stays a plain list of steps when no trace detail was kept', () => {
    renderWithProviders(<RunTraceListView nodes={[rollup({ status: 'OK', errorCode: null })]} onSelect={() => {}} nodeViewFor={() => null} />);
    expect(screen.queryByText(/input and output/i)).toBeNull();
  });
});

describe('RunNodeDetailDrawer Error tab — TASK-1094', () => {
  it('keeps the error message and detail beside the code the rollup carries', () => {
    renderWithProviders(<RunNodeDetailDrawer open nodeType="core.agent" rollup={rollup()} nodeView={view()} onOpenChange={() => {}} />);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Error' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Error' }));
    expect(screen.getByText('An internal error occurred.')).toBeDefined();
    expect(screen.getByText(/text generate failed: 503/)).toBeDefined();
  });
});
