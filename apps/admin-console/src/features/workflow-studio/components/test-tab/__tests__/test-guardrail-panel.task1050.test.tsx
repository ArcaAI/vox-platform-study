/**
 * TASK-1050 W3b round 2 — the Test tab adopts the shared guardrail trace: a Guardrail panel
 * (`RunGuardrailSummary`) that appears once the run has guardrail activity. (TASK-1114 OD-2: the Step
 * panel and its guardrail badge were replaced by the Run Inspector, whose guardrail spans carry the
 * per-step verdicts; the paused-on-hold statement stays here, in the panel.)
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { foldRunEvents } from '@/shared/sandbox/api/run-fold';
import type { RunEvent } from '@/shared/sandbox/api/run-protocol';
import { TestGuardrailPanel } from '../test-guardrail-panel';

afterEach(cleanup);

const started: RunEvent = {
  seq: 1,
  runId: 'r',
  type: 'run.started',
  ts: '2026-10-07T09:14:00.000Z',
  data: { kind: 'workflow', slug: 'w', versionNumber: 1 },
};
const nodeStarted: RunEvent = {
  seq: 2,
  runId: 'r',
  type: 'node.started',
  ts: '2026-10-07T09:14:00.000Z',
  nodeId: 'n_note',
  data: { kind: 'core.agent', label: 'Note' },
};
const warn: RunEvent = {
  seq: 3,
  runId: 'r',
  type: 'guardrail.inbound',
  ts: '2026-10-07T09:14:01.000Z',
  nodeId: 'n_note',
  data: { action: 'WARN', detected: 1, checks: [{ checkId: 'unsafe_content_judge', verdict: 'flag', actionTaken: 'warn', category: 'violence' }] },
};
const paused: RunEvent = {
  seq: 4,
  runId: 'r',
  type: 'run.paused',
  ts: '2026-10-07T09:14:02.000Z',
  data: { reason: 'guardrail_hold', noticeId: 'n-1', nodeId: 'n_note' },
};

describe('TestGuardrailPanel', () => {
  it('renders nothing for a run without guardrail activity', () => {
    const { container } = render(<TestGuardrailPanel view={foldRunEvents([started, nodeStarted])} />);
    expect(container.textContent).toBe('');
  });

  it('renders the shared guardrail summary once the run screens or pauses', () => {
    render(<TestGuardrailPanel view={foldRunEvents([started, nodeStarted, warn, paused])} />);
    expect(screen.getByRole('region', { name: 'Guardrail' })).toBeDefined();
    expect(screen.getByText(/paused at note on a guardrail hold/i)).toBeDefined();
    expect(screen.getAllByText('Warned').length).toBeGreaterThan(0);
  });
});
