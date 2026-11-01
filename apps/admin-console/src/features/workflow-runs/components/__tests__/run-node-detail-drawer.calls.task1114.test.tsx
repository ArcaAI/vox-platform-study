/**
 * TASK-1114 OD-7 / AC-11 — the node drawer lists the node's historical model calls (`calls[]`):
 * the durable source when the live trace is gone. Absent `calls` (older server) renders no section.
 */
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { RunCall, RunNodeRollup } from '../../api/types';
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

const CALLS: RunCall[] = [
  { attempt: 1, provider: 'lm-studio', model: 'model-a', outcome: 'error', errorCode: 'TEXT_PROVIDER_TIMEOUT', latencyMs: 8000, startedAt: '2026-08-16T10:00:00.000Z' },
  {
    attempt: 2,
    provider: 'lm-studio',
    model: 'model-b',
    outcome: 'ok',
    finishReason: 'stop',
    latencyMs: 2882,
    tokens: { in: 1204, out: 380 },
    costEstimate: { amount: 0.004, currency: 'USD' },
    requestId: 'req_2',
    startedAt: '2026-08-16T10:00:08.000Z',
  },
];

function open(rollup: RunNodeRollup) {
  return renderWithProviders(<RunNodeDetailDrawer open nodeType="core.agent" rollup={rollup} onOpenChange={() => {}} />);
}

describe('RunNodeDetailDrawer — model calls', () => {
  it('lists each call with model, outcome, latency, tokens, cost estimate, finish reason and a copyable request id', () => {
    open({ ...ROLLUP, calls: CALLS });
    const section = screen.getByRole('region', { name: 'Model calls' });
    const rows = within(section).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('model-a')).toBeDefined();
    expect(within(rows[0]!).getByText('Error')).toBeDefined();
    expect(within(rows[0]!).getByText(/TEXT_PROVIDER_TIMEOUT/)).toBeDefined();
    expect(within(rows[1]!).getByText('model-b')).toBeDefined();
    expect(within(rows[1]!).getByText('Ok')).toBeDefined();
    expect(within(rows[1]!).getByText('2.9 s')).toBeDefined();
    expect(within(rows[1]!).getByText('1,204 → 380')).toBeDefined();
    expect(within(rows[1]!).getByText('$0.004 est.')).toBeDefined();
    expect(within(rows[1]!).getByText('stop')).toBeDefined();
    expect(within(rows[1]!).getByText('req_2')).toBeDefined();
    expect(within(rows[1]!).getByRole('button', { name: 'Copy request id req_2' })).toBeDefined();
  });

  it('renders no section and does not crash when calls is absent or empty', () => {
    open(ROLLUP);
    expect(screen.queryByRole('region', { name: 'Model calls' })).toBeNull();
    cleanup();
    open({ ...ROLLUP, calls: [] });
    expect(screen.queryByRole('region', { name: 'Model calls' })).toBeNull();
  });
});
