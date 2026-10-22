/**
 * Frame N — Workflow Runs list screen.
 *
 * fetch is stubbed at the network boundary. Assertions cover: the fill-height
 * grid renders keyset rows, the sandbox toggle round-trips `includeSandbox`
 * through the URL and the request, row click navigates to the trace route
 * keyed by `WorkflowRun.runId` (never the row `id`), the empty state, and an
 * axe scan (AC: 0 violations).
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { WorkflowRun, WorkflowRunsPage } from '../../api/types';
import { WorkflowRunsScreen } from '../workflow-runs-screen';
import { installFetchStub, sessionPayload, type RecordedCall } from './fetch-stub';

const push = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

function run(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: 'wr-1',
    tenantId: 'tnt-1',
    workflowVersionId: 'wfv-1',
    workflowSlug: 'triage',
    workflowVersionNumber: 3,
    definitionName: 'Triage Workflow',
    sessionId: 'workflow-interpreter-run-1',
    runId: 'run-1',
    trigger: 'api invoke',
    status: 'COMPLETED',
    isSandbox: false,
    startedAt: '2026-08-16T10:00:00.000Z',
    endedAt: '2026-08-16T10:01:00.000Z',
    durationMs: 60_000,
    nodeCount: 3,
    failedNodeCount: 0,
    degradedNodeCount: 0,
    firstErrorCode: null,
    createdAt: '2026-08-16T10:01:00.000Z',
    ...overrides,
  };
}

const RUNS_PAGE: WorkflowRunsPage = { data: [run()], nextCursor: null, hasMore: false, limit: 25 };
const EMPTY_PAGE: WorkflowRunsPage = { data: [], nextCursor: null, hasMore: false, limit: 25 };

function stubRoutes(overrides: { runs?: WorkflowRunsPage; workingTenantId?: string | null } = {}) {
  return installFetchStub(({ url, method }: RecordedCall) => {
    if (url === '/api/auth/session') return sessionPayload({ workingTenantId: overrides.workingTenantId });
    if (url.includes('/users/me/settings')) return method === 'GET' ? [] : { ok: true };
    if (url.startsWith('/api/hope/admin/workflow-runs?')) return overrides.runs ?? RUNS_PAGE;
    if (url.startsWith('/api/hope/admin/workflow-definitions/lineages')) {
      return { data: [{ slug: 'triage', name: 'Triage Workflow' }, { slug: 'soap', name: 'SOAP note' }], count: 2, limit: 50, page: 1 };
    }
    return { success: true };
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockClear();
});

describe('WorkflowRunsScreen', () => {
  it('renders the header, grid rows and the cross-tenant cross-link', async () => {
    stubRoutes();
    renderWithProviders(<WorkflowRunsScreen />);
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Workflow Runs' })).toBeDefined());
    await waitFor(() => expect(screen.getByRole('grid', { name: 'Workflow runs' })).toBeDefined());
    expect(await screen.findByText('Triage Workflow')).toBeDefined();
    expect(screen.getByRole('link', { name: /See all agentic runs/ }).getAttribute('href')).toBe('/ai-operations/runs');
  });

  it('excludes sandbox runs by default', async () => {
    const calls = stubRoutes();
    renderWithProviders(<WorkflowRunsScreen />);
    await waitFor(() => expect(screen.getByRole('grid', { name: 'Workflow runs' })).toBeDefined());
    const listCall = calls.find((call) => call.url.startsWith('/api/hope/admin/workflow-runs?'));
    expect(listCall?.url).not.toContain('includeSandbox=true');
  });

  it('the sandbox toggle round-trips into the request', async () => {
    const calls = stubRoutes();
    renderWithProviders(<WorkflowRunsScreen />);
    await waitFor(() => expect(screen.getByRole('grid', { name: 'Workflow runs' })).toBeDefined());
    screen.getByLabelText('Include sandbox runs').click();
    await waitFor(() => expect(calls.some((call) => call.url.includes('includeSandbox=true'))).toBe(true));
  });

  it('navigates to the trace route keyed by runId (never the row id) on row click', async () => {
    stubRoutes();
    renderWithProviders(<WorkflowRunsScreen />);
    const row = await screen.findByText('Triage Workflow');
    row.closest('[data-slot="data-grid-row"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/workflow-runs/run-1'));
  });

  it('shows the empty state when there are no runs', async () => {
    stubRoutes({ runs: EMPTY_PAGE });
    renderWithProviders(<WorkflowRunsScreen />);
    expect(await screen.findByText('No workflow runs yet')).toBeDefined();
  });

  it('has no axe violations', async () => {
    stubRoutes();
    const { container } = renderWithProviders(<WorkflowRunsScreen />);
    await waitFor(() => expect(screen.getByRole('grid', { name: 'Workflow runs' })).toBeDefined());
    await screen.findByText('Triage Workflow');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('offers every trigger the backend stamps, including consultation resume and workbench sandbox (F-23)', async () => {
    stubRoutes();
    renderWithProviders(<WorkflowRunsScreen />);
    await waitFor(() => expect(screen.getByRole('grid', { name: 'Workflow runs' })).toBeDefined());
    fireEvent.click(screen.getByRole('combobox', { name: /trigger/i }));
    for (const label of ['Consultation open', 'Consultation resume', 'API invoke', 'Webhook', 'Workbench sandbox']) {
      expect(await screen.findByRole('option', { name: label })).toBeDefined();
    }
    expect(screen.queryByRole('option', { name: 'Schedule' })).toBeNull();
  });

  it('filters by definition from a picker fed by the tenant\u2019s workflows, not a free-text slug (F-23)', async () => {
    stubRoutes();
    renderWithProviders(<WorkflowRunsScreen />);
    await waitFor(() => expect(screen.getByRole('grid', { name: 'Workflow runs' })).toBeDefined());
    fireEvent.click(await screen.findByRole('combobox', { name: /definition/i }));
    expect(await screen.findByRole('option', { name: 'SOAP note' })).toBeDefined();
    expect(screen.queryByPlaceholderText(/definition slug/i)).toBeNull();
  });

  it('honours ?workflowSlug=&includeSandbox=true from the URL (F-05)', async () => {
    const calls = stubRoutes();
    renderWithProviders(<WorkflowRunsScreen />, { searchParams: '?workflowSlug=triage&includeSandbox=true' });
    await waitFor(() => expect(calls.some((call) => call.url.includes('workflowSlug=triage') && call.url.includes('includeSandbox=true'))).toBe(true));
  });

  it('keeps developer strings out of the footer and states the count honestly (F-24)', async () => {
    stubRoutes({ runs: { ...RUNS_PAGE, hasMore: true, nextCursor: 'c2' } });
    renderWithProviders(<WorkflowRunsScreen />);
    await screen.findByText('Triage Workflow');
    expect(screen.queryByText(/GET \/admin/)).toBeNull();
    expect(screen.queryByText(/agentic\.trajectory\.retentionDays/)).toBeNull();
    expect(await screen.findByText(/Showing 1 run — more available/)).toBeDefined();
  });

  it('reads the page cursor from the URL so Back and shared links land on the same page (F-24)', async () => {
    const calls = stubRoutes();
    renderWithProviders(<WorkflowRunsScreen />, { searchParams: '?cursor=abc123' });
    await waitFor(() => expect(calls.some((call) => call.url.startsWith('/api/hope/admin/workflow-runs?') && call.url.includes('cursor=abc123'))).toBe(true));
  });
});

describe('WorkflowRunsScreen — TASK-1094', () => {
  function stubAs(options: { isElevated: boolean; runs?: WorkflowRunsPage }) {
    return installFetchStub(({ url, method }: RecordedCall) => {
      if (url === '/api/auth/session') return sessionPayload({ isElevated: options.isElevated });
      if (url.includes('/users/me/settings')) return method === 'GET' ? [] : { ok: true };
      if (url.startsWith('/api/hope/admin/workflow-runs?')) return options.runs ?? RUNS_PAGE;
      if (url.startsWith('/api/hope/admin/workflow-definitions/lineages')) return { data: [], count: 0, limit: 50, page: 1 };
      return { success: true };
    });
  }

  it('does not send includeSandbox at all while the toggle is off (the gateway reads the string "false" as true)', async () => {
    const calls = stubRoutes();
    renderWithProviders(<WorkflowRunsScreen />);
    await waitFor(() => expect(screen.getByRole('grid', { name: 'Workflow runs' })).toBeDefined());
    const listCall = calls.find((call) => call.url.startsWith('/api/hope/admin/workflow-runs?'));
    expect(listCall?.url).not.toContain('includeSandbox');
  });

  it('hides the cross-tenant platform-ops link from a tenant admin, who would only reach a 404', async () => {
    stubAs({ isElevated: false });
    renderWithProviders(<WorkflowRunsScreen />);
    await screen.findByText('Triage Workflow');
    expect(screen.queryByRole('link', { name: /See all agentic runs/ })).toBeNull();
  });

  it('keeps the cross-tenant link for a super admin', async () => {
    stubAs({ isElevated: true });
    renderWithProviders(<WorkflowRunsScreen />);
    await screen.findByText('Triage Workflow');
    expect(await screen.findByRole('link', { name: /See all agentic runs/ })).toBeDefined();
  });

  it('shows durations as readable times, never raw floats', async () => {
    stubAs({
      isElevated: true,
      runs: {
        ...RUNS_PAGE,
        data: [run({ id: 'a', runId: 'ra', durationMs: 4231.987654 }), run({ id: 'b', runId: 'rb', definitionName: 'Slow', durationMs: 125400.5 }), run({ id: 'c', runId: 'rc', definitionName: 'Quick', durationMs: 87.6 })],
      },
    });
    renderWithProviders(<WorkflowRunsScreen />);
    await screen.findByText('Slow');
    expect(screen.getByText('4.2 s')).toBeDefined();
    expect(screen.getByText('2 min 5 s')).toBeDefined();
    expect(screen.getByText('88 ms')).toBeDefined();
    expect(screen.queryByText(/\d\.\d{3,}/)).toBeNull();
  });

  it('flags a completed run that carries degraded steps, so its status is not read as clean', async () => {
    stubAs({ isElevated: true, runs: { ...RUNS_PAGE, data: [run({ degradedNodeCount: 2 })] } });
    renderWithProviders(<WorkflowRunsScreen />);
    await screen.findByText('Triage Workflow');
    expect(screen.getByText(/2 degraded steps/i)).toBeDefined();
  });
});
