/**
 * TASK-1114 AC-10 — *Re-run same inputs* on a finished run starts a new run with IDENTICAL inputs:
 * the request last sent, not whatever the input fields hold now.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

beforeEach(() => {
  traceStream.reset();
  taskStream.state = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function testPane() {
  return screen.getByRole('region', { name: 'Test' });
}

describe('Agent Studio re-run — TASK-1114 AC-10', () => {
  it('Live: re-run sends the body of the finished run, not the edited fields', async () => {
    let started = 0;
    const calls = stubFetch(lineageRows(), (call) => {
      if (call.method === 'POST' && call.path === '/api/hope/agents/clinic-summarizer/runs') {
        started += 1;
        return Response.json({ runId: started === 1 ? 'run_agent_1' : 'run_agent_2', status: 'RUNNING', links: {} }, { status: 202 });
      }
      if (call.path.endsWith('/result')) return Response.json({ text: 'done' });
      return undefined;
    });
    renderWithProviders(<AgentStudioScreen agentRef="clinic-summarizer" />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Live v1' }));
    const message = await within(testPane()).findByLabelText('Message');
    fireEvent.change(message, { target: { value: 'first message' } });
    fireEvent.click(screen.getByRole('button', { name: /^Run$/ }));
    await waitFor(() => expect(traceStream.opened).toContain('run_agent_1'));
    act(() => traceStream.push(...agentRunEvents()));
    fireEvent.change(message, { target: { value: 'edited afterwards' } });

    fireEvent.click(await screen.findByRole('button', { name: 'Re-run same inputs' }));
    await waitFor(() => expect(calls.filter((call) => call.path === '/api/hope/agents/clinic-summarizer/runs')).toHaveLength(2));
    const [first, second] = calls.filter((call) => call.path === '/api/hope/agents/clinic-summarizer/runs');
    expect(second.body).toEqual(first.body);
    expect(second.body).toEqual({ message: 'first message' });
    expect(second.search.get('runKind')).toBe('test');
    await waitFor(() => expect(traceStream.opened).toContain('run_agent_2'));
  });

  it('Draft: re-run sends the same test request (input, values, dry-run flag)', async () => {
    taskStream.state = { status: 'done', content: 'ok', chunkCount: 1, finishReason: 'stop' };
    const calls = stubFetch(lineageRows(), (call) => {
      if (call.method === 'POST' && call.path === '/api/hope/admin/agents/a-2/test') return Response.json({ mode: 'stream', findings: [], assembledSystemPrompt: 's', assembledUserPrompt: 'u', resolved: { provider: 'lm-studio', model: 'gemma-4', fundingTier: 'tenant', source: 'row' }, taskId: 't-1', streamUrl: '/x' });
      if (call.method === 'POST' && call.path === '/api/hope/admin/agents/a-2/test/finalize') return Response.json({ provider: 'lm-studio', model: 'gemma-4', usage: null });
      return undefined;
    });
    renderWithProviders(<AgentStudioScreen agentRef="clinic-summarizer" />);
    fireEvent.click(await within(await screen.findByRole('region', { name: 'Test' })).findByRole('switch', { name: 'Dry run' }));
    const input = within(testPane()).getByLabelText('Input text');
    fireEvent.change(input, { target: { value: 'A' } });
    fireEvent.click(screen.getByRole('button', { name: /^Run$/ }));
    await screen.findByText('Completed');
    fireEvent.change(input, { target: { value: 'B' } });

    fireEvent.click(await screen.findByRole('button', { name: 'Re-run same inputs' }));
    await waitFor(() => expect(calls.filter((call) => call.path === '/api/hope/admin/agents/a-2/test')).toHaveLength(2));
    const [first, second] = calls.filter((call) => call.path === '/api/hope/admin/agents/a-2/test');
    expect(second.body).toEqual(first.body);
    expect(second.body).toMatchObject({ input: { text: 'A' }, dryRun: false });
  });
});
