/**
 * F-04 / F-22 — the node drawer reads Input/Output from the protocol-v2 trace fold (keyed by the
 * exact node id) instead of always saying "not available", and treats `core.loop` (not the
 * retired `agentic.loop`) as the loop container.
 */
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { NodeView } from '@/shared/sandbox/api/run-fold';
import type { RunNodeRollup } from '../../api/types';
import { RunNodeDetailDrawer } from '../run-node-detail-drawer';

afterEach(cleanup);

const ROLLUP: RunNodeRollup = {
  nodeType: 'core.agent',
  order: 0,
  status: 'OK',
  startedAt: '2026-08-16T10:00:00.000Z',
  endedAt: '2026-08-16T10:00:01.000Z',
  durationMs: 1000,
  errorCode: null,
  attemptSeqs: [0],
  attemptCount: 1,
  attemptGroupingIsDerived: true,
};

const NODE_VIEW: NodeView = {
  nodeId: 'triage',
  status: 'completed',
  attempt: 1,
  warnings: 0,
  inputs: [{ input: 'transcript', source: { kind: 'consultation', path: 'transcript' } as never, value: 'Patient reports cough' }],
  outputs: { summary: 'Likely viral infection' },
  streaming: [],
  bindingWarnings: [],
  modelRequests: [],
  guardrails: [],
  outputChecks: [],
};

function open(props: Partial<React.ComponentProps<typeof RunNodeDetailDrawer>> = {}) {
  return renderWithProviders(<RunNodeDetailDrawer open nodeType="core.agent" rollup={ROLLUP} onOpenChange={() => {}} {...props} />);
}

describe('RunNodeDetailDrawer', () => {
  it('shows the bound input and the declared output from the trace fold', () => {
    open({ nodeView: NODE_VIEW });
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Input' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Input' }));
    expect(screen.getByText('transcript')).toBeDefined();
    expect(screen.getByText(/Patient reports cough/)).toBeDefined();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Output' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Output' }));
    expect(screen.getByText(/Likely viral infection/)).toBeDefined();
  });

  it('says plainly when no trace payload is retained, without HTTP or storage jargon', () => {
    open({ nodeView: null });
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Input' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Input' }));
    expect(screen.getByText(/isn.t available/i)).toBeDefined();
    expect(screen.queryByText(/payloadRef|PHI posture/i)).toBeNull();
  });

  it('offers the loop stepper for core.loop and not for the retired agentic.loop', () => {
    const { unmount } = open({ nodeType: 'core.loop', loopIterations: { current: 2, total: 3 } });
    expect(screen.getByText('Loop iteration')).toBeDefined();
    expect(screen.getByText('2/3')).toBeDefined();
    unmount();
    open({ nodeType: 'agentic.loop' });
    expect(screen.queryByText('Loop iteration')).toBeNull();
  });
});
