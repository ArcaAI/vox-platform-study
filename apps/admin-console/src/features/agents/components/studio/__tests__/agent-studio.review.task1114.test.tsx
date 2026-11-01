/**
 * TASK-1114 review fixes on the Agent Studio host (lane L-FIX-STUDIO): keyboard shortcuts that
 * respect open popups (U-1), Re-run saves unsaved edits first (U-3), focus follows Run ↔ Stop
 * (U-4), and the header's Run explains itself (minors).
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { agentRunEvents } from '@/shared/run-inspector/lib/__tests__/fixtures';
import { AgentStudioScreen } from '../agent-studio';
import { lineageRows, stubFetch, taskStream, taskStreamMock, traceStream, useRunTraceStreamMock } from './studio-harness';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/agents/clinic-summarizer/studio' }));
vi.mock('@/shared/streams', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/shared/streams')>()), useTaskStream: (taskId: string | null) => taskStreamMock(taskId) }));
vi.mock('@/shared/sandbox/api/use-run-trace-stream', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/sandbox/api/use-run-trace-stream')>()),
  useRunTraceStream: (runId: string | null) => useRunTraceStreamMock(runId),
}));

const RUN_START = { runId: 'run_agent_1', status: 'RUNNING', links: { self: '', events: '', result: '', cancel: '' } };

beforeEach(() => {
  traceStream.reset();
  taskStream.state = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.body.querySelectorAll('[data-test-popup]').forEach((node) => node.remove());
});

function studio() {
  return renderWithProviders(<AgentStudioScreen agentRef="clinic-summarizer" />);
}

function testPane() {
  return screen.getByRole('region', { name: 'Test' });
}

function liveRunFetch() {
  return stubFetch(lineageRows(), (call) => {
    if (call.method === 'POST' && call.path === '/api/hope/agents/clinic-summarizer/runs') return Response.json(RUN_START, { status: 202 });
    if (call.method === 'POST' && call.path.endsWith('/cancel')) return Response.json({ runId: 'run_agent_1', status: 'CANCELED' });
    if (call.path.endsWith('/result')) return Response.json({ text: 'done' });
    return undefined;
  });
}

async function startLiveRun() {
  fireEvent.click(await screen.findByRole('radio', { name: 'Live v1' }));
  fireEvent.change(await within(testPane()).findByLabelText('Message'), { target: { value: 'hi' } });
  fireEvent.click(screen.getByRole('button', { name: /^Run$/ }));
  await waitFor(() => expect(traceStream.opened).toContain('run_agent_1'));
  act(() => traceStream.push(...agentRunEvents().slice(0, 7)));
  await screen.findByRole('button', { name: /^Stop/ });
}

const headerRun = () => document.querySelector<HTMLButtonElement>('button[aria-keyshortcuts="Control+Enter Meta+Enter"]')!;

const cancels = (calls: ReturnType<typeof stubFetch>) => calls.filter((call) => call.method === 'POST' && call.path.endsWith('/runs/run_agent_1/cancel'));

describe('Agent Studio — Esc respects open popups (review U-1)', () => {
  it('an Esc another layer already handled (defaultPrevented) does not cancel the run', async () => {
    const calls = liveRunFetch();
    studio();
    await startLiveRun();
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    event.preventDefault();
    act(() => void window.dispatchEvent(event));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(cancels(calls)).toHaveLength(0);
  });

  it('an Esc pressed inside an open listbox / menu / dialog does not cancel the run', async () => {
    const calls = liveRunFetch();
    studio();
    await startLiveRun();
    for (const role of ['listbox', 'menu', 'dialog']) {
      const popup = document.createElement('div');
      popup.setAttribute('role', role);
      popup.setAttribute('data-test-popup', '');
      const item = document.createElement('button');
      popup.append(item);
      document.body.append(popup);
      fireEvent.keyDown(item, { key: 'Escape' });
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(cancels(calls)).toHaveLength(0);
    // Outside any popup, Esc still stops the run.
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(cancels(calls)).toHaveLength(1));
  });

  it('Ctrl+Enter inside an open popup does not start a run', async () => {
    const calls = liveRunFetch();
    studio();
    fireEvent.click(await screen.findByRole('radio', { name: 'Live v1' }));
    fireEvent.change(await within(testPane()).findByLabelText('Message'), { target: { value: 'hi' } });
    await waitFor(() => expect((screen.getByRole('button', { name: /^Run$/ }) as HTMLButtonElement).disabled).toBe(false));
    const popup = document.createElement('div');
    popup.setAttribute('role', 'listbox');
    popup.setAttribute('data-test-popup', '');
    const item = document.createElement('button');
    popup.append(item);
    document.body.append(popup);
    fireEvent.keyDown(item, { key: 'Enter', ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.filter((call) => call.path === '/api/hope/agents/clinic-summarizer/runs')).toHaveLength(0);
  });
});

const DRY_ACK = {
  mode: 'dry-run',
  findings: [],
  assembledSystemPrompt: 's',
  assembledUserPrompt: 'u',
  resolved: { provider: 'lm-studio', model: 'gemma-4', fundingTier: 'tenant', source: 'row' },
  taskId: null,
  streamUrl: null,
};

function draftTestFetch() {
  taskStream.state = { status: 'done', content: 'ok', chunkCount: 1, finishReason: 'stop' };
  return stubFetch(lineageRows(), (call) => {
    if (call.method === 'POST' && call.path === '/api/hope/admin/agents/a-2/test') return Response.json({ ...DRY_ACK, mode: 'stream', taskId: 't-1', streamUrl: '/x' });
    if (call.method === 'POST' && call.path === '/api/hope/admin/agents/a-2/test/finalize') return Response.json({ provider: 'lm-studio', model: 'gemma-4', usage: null });
    return undefined;
  });
}

describe('Agent Studio — Re-run saves unsaved edits first (review U-3)', () => {
  it('Re-run with a dirty draft PATCHes the draft before it re-sends the test', async () => {
    const calls = draftTestFetch();
    studio();
    fireEvent.click(await within(await screen.findByRole('region', { name: 'Test' })).findByRole('switch', { name: 'Dry run' }));
    fireEvent.change(within(testPane()).getByLabelText('Input text'), { target: { value: 'A' } });
    fireEvent.click(screen.getByRole('button', { name: /^Run$/ }));
    await screen.findByText('Completed');
    const name = within(screen.getByRole('region', { name: 'Configuration' })).getByLabelText(/^Name/);
    fireEvent.change(name, { target: { value: 'Clinic summarizer v2' } });
    await screen.findByText('Unsaved edits are saved before the run.');

    fireEvent.click(await screen.findByRole('button', { name: 'Re-run same inputs' }));
    await waitFor(() => expect(calls.filter((call) => call.path === '/api/hope/admin/agents/a-2/test')).toHaveLength(2));
    const patchAt = calls.findIndex((call) => call.method === 'PATCH' && call.path === '/api/hope/admin/agents/a-2');
    const secondTestAt = calls.findLastIndex((call) => call.path === '/api/hope/admin/agents/a-2/test');
    expect(patchAt).toBeGreaterThan(-1);
    expect(patchAt).toBeLessThan(secondTestAt);
  });
});

describe('Agent Studio — focus follows Run ↔ Stop (review U-4, WCAG 2.4.3)', () => {
  it('moves focus from Run to Stop when the run starts, and back to Run when it ends', async () => {
    liveRunFetch();
    studio();
    fireEvent.click(await screen.findByRole('radio', { name: 'Live v1' }));
    fireEvent.change(await within(testPane()).findByLabelText('Message'), { target: { value: 'hi' } });
    const run = screen.getByRole('button', { name: /^Run$/ });
    await waitFor(() => expect((run as HTMLButtonElement).disabled).toBe(false));
    run.focus();
    fireEvent.click(run);
    const stop = await screen.findByRole('button', { name: /^Stop/ });
    await waitFor(() => expect(document.activeElement).toBe(stop));
    act(() => traceStream.push(...agentRunEvents()));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Stop/ })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(run));
  });

  it('leaves focus alone when it was elsewhere (Esc from the message field)', async () => {
    liveRunFetch();
    studio();
    fireEvent.click(await screen.findByRole('radio', { name: 'Live v1' }));
    const message = await within(testPane()).findByLabelText('Message');
    fireEvent.change(message, { target: { value: 'hi' } });
    await waitFor(() => expect((screen.getByRole('button', { name: /^Run$/ }) as HTMLButtonElement).disabled).toBe(false));
    message.focus();
    fireEvent.keyDown(message, { key: 'Enter', ctrlKey: true });
    await screen.findByRole('button', { name: /^Stop/ });
    expect(document.activeElement).toBe(message);
  });
});

describe('Agent Studio — the header Run explains itself (review minors)', () => {
  it('says why Run is disabled when the test panel cannot run yet', async () => {
    stubFetch(lineageRows());
    studio();
    fireEvent.click(await screen.findByRole('radio', { name: 'Live v1' }));
    await within(testPane()).findByLabelText('Message');
    const run = headerRun();
    expect(run.disabled).toBe(true);
    const describedBy = run.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe('Fill in the test input to run.');
  });

  it('Ctrl+Enter while the draft is saving does not save (and PATCH) twice', async () => {
    const calls = stubFetch(lineageRows(), (call) => (call.method === 'PATCH' ? (new Promise<Response>(() => undefined) as unknown as Response) : undefined));
    studio();
    fireEvent.change(await within(await screen.findByRole('region', { name: 'Test' })).findByLabelText('Input text'), { target: { value: 'A' } });
    fireEvent.change(within(screen.getByRole('region', { name: 'Configuration' })).getByLabelText(/^Name/), { target: { value: 'Renamed' } });
    await screen.findByText('Unsaved edits are saved before the run.');
    await waitFor(() => expect((screen.getByRole('button', { name: /^Run$/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1));
    await waitFor(() => expect(headerRun().disabled).toBe(true));
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
  });

  it('shows the Ctrl shortcut on a non-Apple platform and ⌘ on an Apple one', async () => {
    const platform = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Win32');
    stubFetch(lineageRows());
    const first = studio();
    const run = await screen.findByRole('button', { name: /^Run$/ });
    expect(within(run).getByText('Ctrl ↵')).toBeTruthy();
    first.unmount();
    platform.mockReturnValue('MacIntel');
    studio();
    expect(within(await screen.findByRole('button', { name: /^Run$/ })).getByText('⌘ ↵')).toBeTruthy();
    platform.mockRestore();
  });
});

describe('Agent Studio — a live trace that cannot open says so (review U-6)', () => {
  it('shows the stream error with Retry, and the inspector is told the stream is closed', async () => {
    liveRunFetch();
    const { container } = studio();
    fireEvent.click(await screen.findByRole('radio', { name: 'Live v1' }));
    fireEvent.change(await within(testPane()).findByLabelText('Message'), { target: { value: 'hi' } });
    fireEvent.click(headerRun());
    await waitFor(() => expect(traceStream.opened).toContain('run_agent_1'));
    act(() => traceStream.fail('You do not have access to this run’s live trace.'));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/live trace is unavailable/i)).toBeTruthy();
    expect(within(alert).getByText('You do not have access to this run’s live trace.')).toBeTruthy();
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(traceStream.reconnect).toHaveBeenCalledTimes(1);
    expect(await axe(container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(container)).toHaveNoViolations();
    document.documentElement.classList.remove('dark');
  });
});
