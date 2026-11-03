/**
 * TASK-1133 (F-15, F-18) — in the Agent Studio a Live test run that finished on the server shows its
 * result, or why it failed, even though the live trace never delivered an event: Output filled, Stop
 * gone, Run enabled again, the inspector header "Completed" or "Failed" instead of "Not started".
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { AgentStudioScreen } from '../agent-studio';
import { lineageRows, stubFetch, taskStream, taskStreamMock, traceStream, useRunTraceStreamMock } from './studio-harness';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/agents/clinic-summarizer/studio' }));
vi.mock('@/shared/streams', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/shared/streams')>()), useTaskStream: (taskId: string | null) => taskStreamMock(taskId) }));
vi.mock('@/shared/sandbox/api/use-run-trace-stream', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/sandbox/api/use-run-trace-stream')>()),
  useRunTraceStream: (runId: string | null) => useRunTraceStreamMock(runId),
}));

const headerRun = () => document.querySelector<HTMLButtonElement>('button[aria-keyshortcuts="Control+Enter Meta+Enter"]')!;

const RUN_START = { runId: 'run_agent_1', status: 'RUNNING', links: { self: '', events: '', result: '', cancel: '' } };
const RUN = '/api/hope/agents/clinic-summarizer/runs/run_agent_1';

beforeEach(() => {
  traceStream.reset();
  taskStream.state = null;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function endedRun(state: Record<string, unknown>) {
  let reads = 0;
  return stubFetch(lineageRows(), (call) => {
    if (call.method === 'POST' && call.path === '/api/hope/agents/clinic-summarizer/runs') return Response.json(RUN_START, { status: 202 });
    if (call.method === 'GET' && call.path === RUN) {
      reads += 1;
      return Response.json(reads < 2 ? { runId: 'run_agent_1', status: 'RUNNING', error: null, durationMs: null } : { runId: 'run_agent_1', error: null, durationMs: 36_463, ...state });
    }
    if (call.method === 'GET' && call.path === `${RUN}/result`) return Response.json({ text: 'The visit summary.' });
    return undefined;
  });
}

async function runLive() {
  const view = renderWithProviders(<AgentStudioScreen agentRef="clinic-summarizer" />);
  fireEvent.click(await screen.findByRole('radio', { name: 'Live v1' }));
  const pane = screen.getByRole('region', { name: 'Test' });
  fireEvent.change(await within(pane).findByLabelText('Message'), { target: { value: 'hi' } });
  fireEvent.click(headerRun());
  await waitFor(() => expect(traceStream.opened).toContain('run_agent_1'));
  act(() => traceStream.fail('The trace connection was lost.'));
  return { view, pane };
}

describe('Agent Studio — a finished run shows although the live trace was lost', () => {
  it('a COMPLETED run: Output filled, Stop gone, Run enabled, inspector says Completed', async () => {
    endedRun({ status: 'COMPLETED' });
    const { view, pane } = await runLive();

    expect(await within(pane).findByText('The visit summary.', undefined, { timeout: 6_000 })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Stop/ })).toBeNull());
    expect(headerRun().disabled).toBe(false);
    expect(screen.getAllByText('Completed').length).toBeGreaterThan(0);
    expect(screen.queryByText('Not started')).toBeNull();
    expect(await axe(view.container)).toHaveNoViolations();
  });

  it('a FAILED run: the code and message are on screen, the inspector says Failed', async () => {
    endedRun({ status: 'FAILED', error: { code: 'INPUT_INVALID', message: 'The run input does not match its schema.' } });
    const { view, pane } = await runLive();

    expect(await within(pane).findByText(/The run input does not match its schema\. \(INPUT_INVALID\)/, undefined, { timeout: 6_000 })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Stop/ })).toBeNull());
    expect(screen.getAllByText('Failed').length).toBeGreaterThan(0);
    expect(screen.queryByText('Not started')).toBeNull();
    expect(await axe(view.container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(view.container)).toHaveNoViolations();
    document.documentElement.classList.remove('dark');
  });
});
