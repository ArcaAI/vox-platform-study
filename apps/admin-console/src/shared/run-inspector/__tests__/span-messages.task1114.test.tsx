/**
 * TASK-1114 AC-4 — Messages: the system/user messages are fetched by `composedPromptId` through
 * the BFF proxy, shown as role-labelled blocks masked until Reveal, next to the streamed assistant
 * output. 403 and 404 have their own copy; a call with no record id never fetches.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { foldRunTrace, llmCallsOf } from '../lib/run-trace';
import { agentRunEvents } from '../lib/__tests__/fixtures';
import { SpanMessages } from '../span-detail/span-messages';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.documentElement.classList.remove('dark');
});

const trace = foldRunTrace(agentRunEvents());
const serving = llmCallsOf(trace, 'node:agent/a1')[1]!;

function stubFetch(status: number, body: unknown) {
  const fetchMock = vi.fn((_url: string) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const RECORD = { id: 'cp_1', consultationId: null, agentSlug: 'clinical-summary', phase: 'test', provider: 'lm-studio', locality: 'local', createdAt: '2026-10-31T12:00:00Z', system: 'SYSTEM SECRET', user: 'USER SECRET' };

describe('SpanMessages', () => {
  it('fetches the record by id and shows role blocks masked until Reveal', async () => {
    const fetchMock = stubFetch(200, RECORD);
    renderWithProviders(<SpanMessages span={serving} />);
    await screen.findByText('System');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/hope/admin/composed-prompts/cp_1');
    expect(screen.getByText('User')).toBeTruthy();
    expect(screen.getByText('Assistant')).toBeTruthy();
    expect(document.body.textContent).not.toContain('SYSTEM SECRET');
    expect(document.body.textContent).not.toContain('Subjective');
    expect(screen.getAllByText('••• masked (13 chars)')).toHaveLength(1);
    expect(screen.getByText('••• masked (21 chars)')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Reveal' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
    expect(screen.getByText('Subjective: symptoms.')).toBeTruthy();
    expect(screen.getByText('SYSTEM SECRET')).toBeTruthy();
    expect(screen.getByText('USER SECRET')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide' })).toBeTruthy();
  });

  it('shows a skeleton while the record loads', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const { container } = renderWithProviders(<SpanMessages span={serving} />);
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
  });

  it('explains a 403', async () => {
    stubFetch(403, { statusCode: 403, message: 'Forbidden' });
    renderWithProviders(<SpanMessages span={serving} />);
    expect(await screen.findByText('Prompt messages need Tenant admin')).toBeTruthy();
  });

  it('explains a 404', async () => {
    stubFetch(404, { statusCode: 404, message: 'Not Found' });
    renderWithProviders(<SpanMessages span={serving} />);
    expect(await screen.findByText("This call's messages weren't recorded")).toBeTruthy();
    expect(screen.getByText(/expired/)).toBeTruthy();
  });

  it('does not fetch when the call carries no record id, and says so (review U-2)', () => {
    const fetchMock = stubFetch(200, RECORD);
    const bare = { ...serving, model: { ...serving.model!, composedPromptId: undefined, response: { ...serving.model!.response!, composedPromptId: undefined } } };
    renderWithProviders(<SpanMessages span={bare} />);
    expect(screen.getByText('No prompt record on this call')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/encryption/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says a failed call with no record id never sent its messages (review U-2)', () => {
    stubFetch(200, RECORD);
    const failed = { ...serving, status: 'error' as const, model: { ...serving.model!, composedPromptId: undefined, response: { ...serving.model!.response!, composedPromptId: undefined } } };
    renderWithProviders(<SpanMessages span={failed} />);
    expect(screen.getByText('No prompt record on this call')).toBeTruthy();
    expect(screen.getByText(/did not complete/)).toBeTruthy();
  });

  it('waits for a running call to settle before reading its record, then reads it (review U-2)', async () => {
    const fetchMock = stubFetch(200, RECORD);
    const running = { ...serving, status: 'running' as const, model: { ...serving.model!, response: undefined, composedPromptId: 'cp_1' } };
    const { rerender } = renderWithProviders(<SpanMessages span={running} />);
    expect(screen.getByText('Messages appear when this call settles')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    rerender(<SpanMessages span={serving} />);
    await screen.findByText('System');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('waits on an in-flight call that has no record id yet (review U-2)', () => {
    stubFetch(200, RECORD);
    const running = { ...serving, status: 'running' as const, model: { ...serving.model!, response: undefined, composedPromptId: undefined } };
    renderWithProviders(<SpanMessages span={running} />);
    expect(screen.getByText('Messages appear when this call settles')).toBeTruthy();
  });

  it('has no axe violations in either theme', async () => {
    stubFetch(200, RECORD);
    const { container } = renderWithProviders(<SpanMessages span={serving} />);
    await screen.findByText('System');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reveal' })).toBeTruthy());
    expect(await axe(container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(container)).toHaveNoViolations();
  });
});
