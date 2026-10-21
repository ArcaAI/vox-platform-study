/**
 * TASK-1086 — the agent drawer's Runs tab: the lineage's run history (`GET admin/agents/:slug/runs`),
 * filters (status, test / real), Load more (keyset cursor), a row opens the run; the run detail shows
 * the input and output MASKED and reveals them only after a confirmation (the gateway audits it).
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { AgentRunDetail, AgentRunHistoryItem } from '../../api/types';
import { AgentRunsTab } from '../agent-runs-tab';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function item(runId: string, over: Partial<AgentRunHistoryItem> = {}): AgentRunHistoryItem {
  return {
    runId,
    at: '2026-10-21T10:00:00.000Z',
    endedAt: '2026-10-21T10:00:01.000Z',
    kind: 'real',
    source: 'invocation',
    task: 'TEXT_GENERATION',
    versionNumber: 3,
    status: 'COMPLETED',
    errorCode: null,
    latencyMs: 812,
    ttftMs: 140,
    tokens: { input: 12, output: 4 },
    costEstimate: { amount: 0.0021, currency: 'USD' },
    provider: 'lm-studio',
    model: 'gemma',
    guardrailOutcome: 'passed',
    caller: { type: 'user', id: 'user-1', displayName: 'Ada Smith' },
    ...over,
  };
}

function detail(runId: string, revealed: boolean): AgentRunDetail {
  return {
    ...item(runId, { guardrailOutcome: 'warned' }),
    agentVersionId: 'agent-v3',
    masked: !revealed,
    payload: 'present',
    input: revealed ? { message: 'Summarise Jane Roe.' } : { message: '[redacted · 19 chars]' },
    output: revealed ? { text: 'Jane Roe has chest pain.' } : { text: '[redacted · 24 chars]' },
    guardrail: { outcome: 'warned', code: null, notices: [] },
  };
}

interface Call {
  path: string;
  search: URLSearchParams;
}

function stub(pages: Record<string, { data: AgentRunHistoryItem[]; nextCursor: string | null; hasMore: boolean }>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://test.local');
      calls.push({ path: url.pathname, search: url.searchParams });
      const runMatch = url.pathname.match(/^\/api\/hope\/admin\/agents\/clinic-summarizer\/runs\/([^/]+)$/);
      if (runMatch) return Response.json(detail(runMatch[1], url.searchParams.get('reveal') === 'true'));
      if (url.pathname === '/api/hope/admin/agents/clinic-summarizer/runs') {
        const key = url.searchParams.get('cursor') ?? url.searchParams.get('status') ?? url.searchParams.get('kind') ?? 'first';
        return Response.json({ ...(pages[key] ?? { data: [], nextCursor: null, hasMore: false }), limit: 20 });
      }
      return Response.json([]);
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AgentRunsTab — the list', () => {
  it('lists the runs with version, status, latency, tokens, cost, guardrail outcome and caller — and no axe violations', async () => {
    stub({
      first: {
        data: [
          item('r1', { kind: 'test', guardrailOutcome: 'warned' }),
          item('r2', { status: 'FAILED', errorCode: 'GUARDRAIL_BLOCKED', guardrailOutcome: 'blocked' }),
        ],
        nextCursor: null,
        hasMore: false,
      },
    });
    const { container } = renderWithProviders(<AgentRunsTab slug="clinic-summarizer" runId={null} onRunChange={vi.fn()} />);
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    const first = within(rows[1]);
    expect(first.getByText('v3')).toBeTruthy();
    expect(first.getByText('Test')).toBeTruthy();
    expect(first.getByText('Ada Smith')).toBeTruthy();
    expect(first.getByText('Warned')).toBeTruthy();
    expect(first.getByText(/12 in · 4 out/)).toBeTruthy();
    const second = within(rows[2]);
    expect(second.getByText('Blocked')).toBeTruthy();
    expect(second.getByText(/GUARDRAIL_BLOCKED/)).toBeTruthy();
    expect(screen.getByText('Runs (2)')).toBeTruthy();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('narrows by status and by test / real', async () => {
    const calls = stub({
      first: { data: [item('r1')], nextCursor: null, hasMore: false },
      FAILED: { data: [item('r9', { status: 'FAILED' })], nextCursor: null, hasMore: false },
    });
    renderWithProviders(<AgentRunsTab slug="clinic-summarizer" runId={null} onRunChange={vi.fn()} />);
    await screen.findByRole('table');
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'FAILED' } });
    await waitFor(() => expect(calls.some((call) => call.search.get('status') === 'FAILED')).toBe(true));
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'test' } });
    await waitFor(() => expect(calls.some((call) => call.search.get('kind') === 'test')).toBe(true));
  });

  it('loads the next page with the cursor and appends it', async () => {
    const calls = stub({
      first: { data: [item('r1'), item('r2')], nextCursor: 'cursor-2', hasMore: true },
      'cursor-2': { data: [item('r3')], nextCursor: null, hasMore: false },
    });
    renderWithProviders(<AgentRunsTab slug="clinic-summarizer" runId={null} onRunChange={vi.fn()} />);
    await screen.findByRole('table');
    fireEvent.click(screen.getByRole('button', { name: 'Load more runs' }));
    await waitFor(() => expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(4));
    expect(calls.some((call) => call.search.get('cursor') === 'cursor-2')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Load more runs' })).toBeNull();
  });

  it('shows an empty state when there are no runs', async () => {
    stub({});
    renderWithProviders(<AgentRunsTab slug="clinic-summarizer" runId={null} onRunChange={vi.fn()} />);
    expect(await screen.findByText('No runs yet')).toBeTruthy();
  });

  it('opening a run tells the screen (so the deep link carries ?run=)', async () => {
    stub({ first: { data: [item('r1')], nextCursor: null, hasMore: false } });
    const onRunChange = vi.fn();
    renderWithProviders(<AgentRunsTab slug="clinic-summarizer" runId={null} onRunChange={onRunChange} />);
    fireEvent.click(await screen.findByRole('button', { name: /Open run r1/ }));
    expect(onRunChange).toHaveBeenCalledWith('r1');
  });
});

describe('AgentRunsTab — the run detail', () => {
  it('shows the input and output masked, and reveals them only after confirming', async () => {
    const calls = stub({});
    const { container } = renderWithProviders(<AgentRunsTab slug="clinic-summarizer" runId="r1" onRunChange={vi.fn()} />);
    expect(await screen.findByText(/\[redacted · 19 chars\]/)).toBeTruthy();
    expect(screen.queryByText(/Jane Roe/)).toBeNull();
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(screen.getByRole('button', { name: 'Reveal input and output' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/audit log/i)).toBeTruthy();
    expect(calls.some((call) => call.search.get('reveal') === 'true')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reveal' }));

    expect(await screen.findByText(/Summarise Jane Roe\./)).toBeTruthy();
    expect(calls.some((call) => call.search.get('reveal') === 'true')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Hide again' }));
    await waitFor(() => expect(screen.queryByText(/Jane Roe/)).toBeNull());
    expect(screen.getByRole('button', { name: 'Reveal input and output' })).toBeTruthy();
  });

  it('Back to all runs clears the run', async () => {
    stub({});
    const onRunChange = vi.fn();
    renderWithProviders(<AgentRunsTab slug="clinic-summarizer" runId="r1" onRunChange={onRunChange} />);
    fireEvent.click(await screen.findByRole('button', { name: 'All runs' }));
    expect(onRunChange).toHaveBeenCalledWith(null);
  });
});
