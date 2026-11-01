/**
 * TASK-1114 AC-8 / AC-12 — the Agent Studio: config, test and inspector side by side; Ctrl/⌘+Enter
 * runs and Esc stops; a Live test is an agent RUN (`POST agents/:slug/runs?runKind=test`) whose
 * admin trace feeds the inspector; a Draft TEXT test goes through the draft bench's task stream;
 * a non-text task mounts the frozen `TaskTestPanel` slot; axe 0 in both themes.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { foldRunTrace } from '@/shared/run-inspector';
import { agentRunEvents } from '@/shared/run-inspector/lib/__tests__/fixtures';
import type { TaskTestPanelProps } from '../../task-panels';
import { AgentStudioScreen } from '../agent-studio';
import { lineageRows, stubFetch, taskStream, taskStreamMock, traceStream, useRunTraceStreamMock } from './studio-harness';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/agents/clinic-summarizer/studio' }));
vi.mock('@/shared/streams', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/shared/streams')>()), useTaskStream: (taskId: string | null) => taskStreamMock(taskId) }));
vi.mock('@/shared/sandbox/api/use-run-trace-stream', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/sandbox/api/use-run-trace-stream')>()),
  useRunTraceStream: (runId: string | null) => useRunTraceStreamMock(runId),
}));

const panel = vi.hoisted(() => ({ props: null as TaskTestPanelProps | null }));
vi.mock('../../task-panels', () => ({
  TaskTestPanel: (props: TaskTestPanelProps) => {
    panel.props = props;
    return <p>Task panel for {props.target}</p>;
  },
  StructuredOutputView: ({ output }: { output: unknown }) => <pre>{JSON.stringify(output)}</pre>,
}));

const STREAM_ACK = {
  mode: 'stream',
  findings: [],
  assembledSystemPrompt: 'You are a scribe.',
  assembledUserPrompt: 'hi',
  resolved: { provider: 'lm-studio', model: 'gemma-4', fundingTier: 'tenant', source: 'row' },
  taskId: 't-1',
  streamUrl: '/x',
};
const DRY_ACK = { ...STREAM_ACK, mode: 'dry-run', taskId: null };
const RUN_START = { runId: 'run_agent_1', status: 'RUNNING', links: { self: '', events: '', result: '', cancel: '' } };

beforeEach(() => {
  traceStream.reset();
  taskStream.state = null;
  panel.props = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  document.documentElement.classList.remove('dark');
});

function studio() {
  return renderWithProviders(<AgentStudioScreen agentRef="clinic-summarizer" />);
}

function testPane() {
  return screen.getByRole('region', { name: 'Test' });
}

async function chooseLive() {
  fireEvent.click(await screen.findByRole('radio', { name: 'Live v1' }));
}

describe('AgentStudioScreen — TASK-1114', () => {
  it('shows the configuration, the test and the inspector side by side, with the version and the Draft | Live choice', async () => {
    stubFetch(lineageRows());
    studio();
    expect(await screen.findByRole('heading', { level: 1, name: 'Clinic summarizer' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Configuration' })).toBeTruthy();
    expect(testPane()).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Run inspector' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Draft v2' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Live v1' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Version' })).toBeTruthy();
    // The draft form is the drawer's, extracted: editable in the left pane.
    expect(await within(screen.getByRole('region', { name: 'Configuration' })).findByLabelText(/^Name/)).toBeTruthy();
  });

  it('Ctrl+Enter and ⌘+Enter run the draft test (dry by default)', async () => {
    const calls = stubFetch(lineageRows(), (call) => (call.method === 'POST' && call.path === '/api/hope/admin/agents/a-2/test' ? Response.json(DRY_ACK) : undefined));
    studio();
    fireEvent.change(await within(await screen.findByRole('region', { name: 'Test' })).findByLabelText('Input text'), { target: { value: 'hello' } });
    await waitFor(() => expect((screen.getByRole('button', { name: /^Run$/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(calls.filter((call) => call.path === '/api/hope/admin/agents/a-2/test')).toHaveLength(1));
    expect(calls.find((call) => call.path === '/api/hope/admin/agents/a-2/test')?.body).toMatchObject({ input: { text: 'hello' }, dryRun: true });
    expect(await within(testPane()).findByText('Assembled user prompt')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(calls.filter((call) => call.path === '/api/hope/admin/agents/a-2/test')).toHaveLength(2));
  });

  it('a non-dry draft TEXT test streams through the task stream into the inspector', async () => {
    taskStream.state = { status: 'done', content: 'Subjective: symptoms.', chunkCount: 1, usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 }, finishReason: 'stop' };
    const calls = stubFetch(lineageRows(), (call) => {
      if (call.method === 'POST' && call.path === '/api/hope/admin/agents/a-2/test') return Response.json(STREAM_ACK);
      if (call.method === 'POST' && call.path === '/api/hope/admin/agents/a-2/test/finalize') return Response.json({ provider: 'lm-studio', model: 'gemma-4', usage: { promptTokens: 12, completionTokens: 5, totalTokens: 17 } });
      return undefined;
    });
    studio();
    fireEvent.click(await within(await screen.findByRole('region', { name: 'Test' })).findByRole('switch', { name: 'Dry run' }));
    fireEvent.change(within(testPane()).getByLabelText('Input text'), { target: { value: 'hello' } });
    fireEvent.click(screen.getByRole('button', { name: /^Run$/ }));
    await waitFor(() => expect(calls.find((call) => call.path === '/api/hope/admin/agents/a-2/test')?.body).toMatchObject({ dryRun: false }));
    const inspector = screen.getByRole('region', { name: 'Run inspector' });
    await waitFor(() => expect(within(inspector).getByText('Completed')).toBeTruthy());
    expect(within(inspector).getAllByRole('treeitem').length).toBeGreaterThan(1);
    expect(within(testPane()).getByText('Subjective: symptoms.')).toBeTruthy();
    expect(calls.some((call) => call.path.startsWith('/api/hope/agents/'))).toBe(false);
  });

  it('Live runs through POST agents/:slug/runs?runKind=test and streams its admin trace into the inspector', async () => {
    const calls = stubFetch(lineageRows(), (call) => {
      if (call.method === 'POST' && call.path === '/api/hope/agents/clinic-summarizer/runs') return Response.json(RUN_START, { status: 202 });
      if (call.path === '/api/hope/agents/clinic-summarizer/runs/run_agent_1/result') return Response.json({ text: 'Subjective: symptoms.' });
      return undefined;
    });
    studio();
    await chooseLive();
    // TASK-1080 #6 carried over: a Live test says it is a real, billed call.
    expect(screen.getByText(/billed to the tenant/)).toBeTruthy();
    fireEvent.change(await within(testPane()).findByLabelText('Message'), { target: { value: 'hi there' } });
    fireEvent.click(screen.getByRole('button', { name: /^Run$/ }));
    await waitFor(() => expect(traceStream.opened).toContain('run_agent_1'));
    const start = calls.find((call) => call.path === '/api/hope/agents/clinic-summarizer/runs');
    expect(start?.method).toBe('POST');
    expect(start?.search.get('runKind')).toBe('test');
    expect(start?.body).toEqual({ message: 'hi there' });
    expect(calls.some((call) => call.path.includes('/invocations'))).toBe(false);

    const events = agentRunEvents();
    act(() => traceStream.push(...events.slice(0, 8)));
    const inspector = screen.getByRole('region', { name: 'Run inspector' });
    expect(await within(within(inspector).getByRole('region', { name: 'Run summary' })).findByText('Running')).toBeTruthy();
    expect(within(testPane()).getByText('Subjective: symptoms.')).toBeTruthy();
    act(() => traceStream.push(...events.slice(8)));
    await waitFor(() => expect(calls.some((call) => call.path === '/api/hope/agents/clinic-summarizer/runs/run_agent_1/result')).toBe(true));
    expect(within(within(inspector).getByRole('region', { name: 'Run summary' })).getByText('Completed')).toBeTruthy();
    // One stream per run: the trace was opened for this run id and no other.
    expect(new Set(traceStream.opened.filter(Boolean))).toEqual(new Set(['run_agent_1']));
  });

  it('Stop and Esc cancel the live run', async () => {
    const calls = stubFetch(lineageRows(), (call) => {
      if (call.method === 'POST' && call.path === '/api/hope/agents/clinic-summarizer/runs') return Response.json(RUN_START, { status: 202 });
      if (call.method === 'POST' && call.path === '/api/hope/agents/clinic-summarizer/runs/run_agent_1/cancel') return Response.json({ runId: 'run_agent_1', status: 'CANCELED' });
      return undefined;
    });
    studio();
    await chooseLive();
    fireEvent.change(await within(testPane()).findByLabelText('Message'), { target: { value: 'hi' } });
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(traceStream.opened).toContain('run_agent_1'));
    act(() => traceStream.push(...agentRunEvents().slice(0, 7)));
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(calls.filter((call) => call.path.endsWith('/runs/run_agent_1/cancel'))).toHaveLength(1));
    act(() => traceStream.push({ seq: 8, runId: 'run_agent_1', type: 'run.cancelled', ts: new Date().toISOString(), data: { status: 'CANCELED', durationMs: 900 } }));
    expect(await screen.findByText('Stopped by you')).toBeTruthy();
  });

  it('the Stop button cancels the live run', async () => {
    const calls = stubFetch(lineageRows(), (call) => {
      if (call.method === 'POST' && call.path === '/api/hope/agents/clinic-summarizer/runs') return Response.json(RUN_START, { status: 202 });
      if (call.method === 'POST' && call.path.endsWith('/cancel')) return Response.json({ runId: 'run_agent_1', status: 'CANCELED' });
      return undefined;
    });
    studio();
    await chooseLive();
    fireEvent.change(await within(testPane()).findByLabelText('Message'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: /^Run$/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Stop$/ }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST' && call.path === '/api/hope/agents/clinic-summarizer/runs/run_agent_1/cancel')).toBe(true));
  });

  it('a non-text task mounts TaskTestPanel with the frozen props; the header Run and the inspector follow it', async () => {
    const rows = lineageRows('SPEECH_TO_TEXT');
    stubFetch(rows);
    studio();
    expect(await screen.findByText('Task panel for draft')).toBeTruthy();
    const props = panel.props!;
    expect(props.agent.id).toBe('a-2');
    expect(props.target).toBe('draft');
    for (const name of ['startLiveRun', 'onTrace', 'onRunningChange', 'registerRun', 'registerStop'] as const) expect(typeof props[name]).toBe('function');

    const run = vi.fn();
    act(() => props.registerRun(run));
    fireEvent.click(screen.getByRole('button', { name: /^Run$/ }));
    expect(run).toHaveBeenCalledTimes(1);

    const stop = vi.fn();
    act(() => {
      props.onRunningChange(true);
      props.registerStop(stop);
    });
    fireEvent.click(screen.getByRole('button', { name: /^Stop$/ }));
    expect(stop).toHaveBeenCalledTimes(1);

    act(() => {
      props.onRunningChange(false);
      props.onTrace(foldRunTrace(agentRunEvents()));
    });
    expect(within(screen.getByRole('region', { name: 'Run inspector' })).getAllByRole('treeitem').length).toBeGreaterThan(1);

    await chooseLive();
    await waitFor(() => expect(panel.props?.target).toBe('active'));
    expect(panel.props?.agent.id).toBe('a-1');
  });

  it('says why Draft is unavailable when no draft is open', async () => {
    const rows = lineageRows();
    stubFetch({ active: rows.active, draft: null });
    studio();
    const draft = await screen.findByRole('radio', { name: 'Draft' });
    expect((draft as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/No draft is open/)).toBeTruthy();
    expect((screen.getByRole('radio', { name: 'Live v1' }) as HTMLButtonElement).getAttribute('data-state')).toBe('checked');
  });

  it('has no axe violations in either theme', async () => {
    stubFetch(lineageRows(), (call) => (call.method === 'POST' && call.path === '/api/hope/agents/clinic-summarizer/runs' ? Response.json(RUN_START, { status: 202 }) : undefined));
    const { container } = studio();
    await chooseLive();
    fireEvent.change(await within(testPane()).findByLabelText('Message'), { target: { value: 'hi' } });
    fireEvent.click(screen.getByRole('button', { name: /^Run$/ }));
    await waitFor(() => expect(traceStream.opened).toContain('run_agent_1'));
    act(() => traceStream.push(...agentRunEvents()));
    await screen.findByText('Completed');
    expect(await axe(container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(container)).toHaveNoViolations();
  });
});
