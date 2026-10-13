/**
 * The run detail's tables scroll horizontally inside a bordered wrapper (`min-w-[26rem]` in a narrow
 * drawer). A scrollable region with no focusable content cannot be scrolled from the keyboard
 * (WCAG 2.1.1, axe `scrollable-region-focusable`), so each wrapper is itself a named, focusable region.
 */
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { RunDetail, RunGuardrailChecks } from '../run-detail';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const RUN = {
  id: 'r-1',
  runId: 'run-1',
  nodeId: 'finalize',
  nodeLabel: 'Finalize',
  activityKind: 'agent',
  agentSlug: 'soap-writer',
  durationMs: 1200,
  tokensIn: 100,
  tokensOut: 50,
  contextUsed: 150,
  contextWindow: 8192,
  costMicros: 0,
  outputCap: null,
  deployment: null,
  endedAt: '2026-10-13T07:37:00.000Z',
  versionNumber: 1,
};

const EVALUATIONS = {
  consultationId: 'c-1',
  items: [
    {
      evaluationId: 'e-1',
      runId: 'run-1',
      runKey: 'run-1',
      direction: 'OUTPUT',
      checks: [{ checkId: 'pii', verdict: 'PASS', actionTaken: 'NONE', category: null }],
    },
  ],
  nextCursor: null,
  hasMore: false,
  limit: 100,
};

function stub() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://t');
      if (url.pathname.endsWith('/runs')) return Response.json([RUN]);
      if (url.pathname.includes('guardrail')) return Response.json(EVALUATIONS);
      return Response.json({});
    }),
  );
}

function expectKeyboardScrollRegion(name: string) {
  const region = screen.getByRole('region', { name });
  expect(region.getAttribute('tabindex')).toBe('0');
  expect(region.className).toContain('overflow-x-auto');
  expect(region.className).toMatch(/focus-visible:ring/);
  expect(region.querySelector('table')).not.toBeNull();
}

describe('RunDetail table wrapper', () => {
  it('is a focusable, named scroll region', async () => {
    stub();
    const { container } = renderWithProviders(<RunDetail consultationId="c-1" itemId="note-1" version={1} />);
    await screen.findByText('soap-writer');
    expectKeyboardScrollRegion('AI runs that produced version 1');
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('RunGuardrailChecks table wrapper', () => {
  it('is a focusable, named scroll region', async () => {
    stub();
    const { container } = renderWithProviders(<RunGuardrailChecks consultationId="c-1" runIds={['run-1']} />);
    await screen.findByText('Guardrail checks');
    expectKeyboardScrollRegion('Guardrail check results');
    expect(await axe(container)).toHaveNoViolations();
  });
});
