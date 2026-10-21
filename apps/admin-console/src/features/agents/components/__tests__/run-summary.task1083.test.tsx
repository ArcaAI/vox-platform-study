/**
 * TASK-1083 — the shared run summary shows SERVER-measured latency and cost when it has them,
 * labels cost an estimate, and leaves out a value the server could not measure.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { RunMetrics } from '@/shared/run-metrics';
import { RunSummary, withServerMetrics } from '../run-summary';

afterEach(cleanup);

const SERVER: RunMetrics = {
  latencyMs: 3200,
  ttftMs: 410,
  inputTokens: 1000,
  outputTokens: 200,
  costEstimate: { amount: 0.0042, currency: 'USD' },
  provider: 'lm-studio',
  model: 'gemma-4',
};

describe('withServerMetrics', () => {
  it('overlays the server values onto the browser-measured ones', () => {
    const facts = withServerMetrics({ firstMs: 5, totalMs: 20, promptTokens: 1, completionTokens: 2, provider: 'x', model: 'y', versionNumber: 3 }, SERVER);

    expect(facts).toMatchObject({
      firstMs: 410,
      totalMs: 3200,
      promptTokens: 1000,
      completionTokens: 200,
      provider: 'lm-studio',
      model: 'gemma-4',
      versionNumber: 3,
      costEstimate: { amount: 0.0042, currency: 'USD' },
      serverMeasured: true,
    });
  });

  it('keeps the browser value for anything the server could not measure', () => {
    const facts = withServerMetrics({ firstMs: 5, totalMs: 20 }, { ...SERVER, ttftMs: null, latencyMs: null, costEstimate: null });

    expect(facts).toMatchObject({ firstMs: 5, totalMs: 20, costEstimate: null });
    expect(facts.serverMeasured).toBeFalsy();
  });

  it('returns the browser facts untouched when there are no server metrics', () => {
    const base = { firstMs: 5, totalMs: 20 };
    expect(withServerMetrics(base, null)).toEqual(base);
    expect(withServerMetrics(base, undefined)).toEqual(base);
  });
});

describe('RunSummary — server metrics', () => {
  it('marks the time as server-measured and shows the cost as an estimate', () => {
    render(<RunSummary facts={withServerMetrics({ totalMs: 20 }, SERVER)} />);

    const summary = screen.getByLabelText('Run summary');
    expect(summary.textContent).toMatch(/3\.2 s/);
    expect(summary.textContent).toMatch(/server/i);
    expect(summary.textContent).toMatch(/Cost/);
    expect(summary.textContent).toMatch(/≈ \$0\.0042/);
    expect(summary.textContent).toMatch(/estimate/i);
  });

  it('shows no cost row, and does not claim a server measurement, for browser-only facts', () => {
    render(<RunSummary facts={{ totalMs: 2000, promptTokens: 3, completionTokens: 4 }} />);

    const summary = screen.getByLabelText('Run summary');
    expect(summary.textContent).not.toMatch(/Cost/);
    expect(summary.textContent).not.toMatch(/server/i);
  });
});
