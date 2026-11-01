/**
 * TASK-1114 AC-3 (review U-2) — the Agent Studio hands the Run Inspector the working tenant's
 * connection names (`{ id: name }`, both tiers of the cascade), so a model call names the account
 * it ran on instead of a raw connection UUID. The inspector is a prop recorder here: how it renders
 * the name is its own suite's business.
 */
import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { RunInspectorProps } from '@/shared/run-inspector';
import { AgentStudioScreen } from '../agent-studio';
import { lineageRows, stubFetch, taskStreamMock, useRunTraceStreamMock } from './studio-harness';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), usePathname: () => '/agents/clinic-summarizer/studio' }));
vi.mock('@/shared/streams', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/shared/streams')>()), useTaskStream: (taskId: string | null) => taskStreamMock(taskId) }));
vi.mock('@/shared/sandbox/api/use-run-trace-stream', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/sandbox/api/use-run-trace-stream')>()),
  useRunTraceStream: (runId: string | null) => useRunTraceStreamMock(runId),
}));
const inspector = vi.hoisted(() => ({ props: null as RunInspectorProps | null }));
vi.mock('@/shared/run-inspector', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/run-inspector')>()),
  RunInspector: (props: RunInspectorProps) => {
    inspector.props = props;
    return <section aria-label="Run inspector" />;
  },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  inspector.props = null;
});

describe('Agent Studio — connection names (review U-2)', () => {
  it('passes { id: name } for the tenant’s connections and the platform defaults it inherits', async () => {
    const calls = stubFetch(lineageRows(), (call) => {
      if (call.path === '/api/hope/admin/providers/llm') return Response.json([{ id: 'conn-own', provider: 'openai', slug: 'openai-clinic', name: 'Clinic OpenAI' }, { provider: 'azure', slug: 'azure', version: 0 }]);
      if (call.path === '/api/hope/admin/providers/llm/platform-defaults') return Response.json({ connections: [{ id: 'conn-sys', provider: 'azure' }] });
      if (call.path === '/api/hope/admin/providers/stt') return Response.json([{ id: 'conn-stt', provider: 'sarvam', slug: 'sarvam', name: null }]);
      return undefined;
    });
    renderWithProviders(<AgentStudioScreen agentRef="clinic-summarizer" />);
    await screen.findByRole('heading', { level: 1, name: 'Clinic summarizer' });
    await waitFor(() => expect(inspector.props?.connectionNames).toEqual({ 'conn-own': 'Clinic OpenAI', 'conn-sys': 'Platform · azure', 'conn-stt': 'sarvam' }));
    expect(calls.some((call) => call.path === '/api/hope/admin/providers/llm')).toBe(true);
  });

  it('a forbidden provider read degrades to no names (the inspector falls back to the id)', async () => {
    stubFetch(lineageRows(), (call) => (call.path.startsWith('/api/hope/admin/providers/') ? Response.json({ message: 'Forbidden' }, { status: 403 }) : undefined));
    renderWithProviders(<AgentStudioScreen agentRef="clinic-summarizer" />);
    await screen.findByRole('heading', { level: 1, name: 'Clinic summarizer' });
    await waitFor(() => expect(inspector.props).not.toBeNull());
    expect(inspector.props?.connectionNames ?? {}).toEqual({});
  });
});
