/**
 * TASK-1085 — "Test this edit": run the UNSAVED Overview edit from the Test run tab.
 *
 *  - the Overview offers "Test this edit" only while the content or variables differ from the saved
 *    row, and clicking it opens the Test run tab with "Your unsaved edit" selected;
 *  - the run sends `inline: { content, variables }` (never a `versionNumber`), the variable inputs
 *    follow the EDIT's declarations, and finalize echoes the same `inline`;
 *  - every result of such a run is labelled as coming from the unsaved edit, and says nothing was saved;
 *  - a screening refusal is a persistent safety-check panel naming the finding, not a vanishing toast;
 *  - "Recent runs" marks an inline test row.
 */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { setTemplateEditorValue } from '@/test/template-editor';
import type { PromptTemplate, PromptVariableDeclaration } from '../../api/types';
import { AgentDetailDrawer } from '../agent-detail';
import { EditTemplateForm } from '../template-form-dialog';
import { TestRunPanel } from '../test-run-panel';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const TEMPLATE: PromptTemplate = {
  id: 'pt-1',
  tenantId: 'tnt-1',
  name: 'Cardiology Notes',
  content: 'Saved body about {{topic}}.',
  category: 'SUMMARY',
  status: 'DRAFT',
  currentVersionNumber: 2,
  approvedVersionNumber: null,
  declaredVariables: [{ name: 'topic', type: 'string', required: true }],
  tags: [],
  createdAt: '2026-05-01T10:00:00.000Z',
  updatedAt: '2026-07-02T10:00:00.000Z',
  version: 2,
};

const EDIT: { content: string; variables: PromptVariableDeclaration[] } = {
  content: 'Unsaved edit about {{audience}}.',
  variables: [{ name: 'audience', type: 'string', required: true }],
};

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();
  onopen: (() => void) | null = null;
  onerror: ((event?: Event) => void) | null = null;
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(name: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }
  close() {}
  emit(type: string, data: string) {
    for (const listener of this.listeners.get(type) ?? []) listener({ data } as MessageEvent);
  }
}

type Call = { path: string; method: string; body: Record<string, unknown> | null };

function stub(opts: { test?: () => Response; records?: unknown[]; inlineAck?: boolean } = {}) {
  const calls: Call[] = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input), 'http://test.local').pathname;
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      calls.push({ path, method, body });
      if (path === '/api/hope/admin/prompt-templates/pt-1') return Response.json(TEMPLATE, { headers: { etag: '"2"' } });
      if (path.endsWith('/analytics/usage')) return Response.json({ totalUsages: 0, byDepartment: [], byDoctor: [], byDay: [] });
      if (path.endsWith('/usage')) return Response.json({ totalUsages: 0, lastUsedAt: null });
      if (path.endsWith('/usage-records')) {
        const data = opts.records ?? [];
        return Response.json({ data, count: data.length, limit: 5, page: 0 });
      }
      if (path.endsWith('/versions')) return Response.json([]);
      if (path === '/api/hope/admin/departments') return Response.json([]);
      if (path === '/api/hope/admin/ai-models/catalogue') return Response.json({ providers: [], models: [] });
      if (path.includes('/users/me/permission-checks')) return Response.json({ userId: 'u', tenantId: 't', permissions: [] });
      if (path.endsWith('/where-used')) return Response.json({ count: 0, agents: [], workflows: [], departments: [] });
      if (method === 'POST' && path.endsWith('/test/finalize'))
        return Response.json({ id: 'pt-1', score: 0.8, output: 'model note', testedAt: '2026-08-01T00:00:00.000Z', version: 2, inline: !!body?.inline });
      if (method === 'POST' && path.endsWith('/test')) {
        if (opts.test) return opts.test();
        const inline = body?.inline !== undefined;
        return body?.dryRun
          ? Response.json({ mode: 'dry-run', provider: 'lm-studio', model: 'medgemma', assembledPrompt: 'ASSEMBLED', ...(inline ? { inline: true } : {}) })
          : Response.json({ mode: 'stream', provider: 'lm-studio', model: 'medgemma', assembledPrompt: 'P', taskId: 'task-9', streamUrl: 'x', ...(inline ? { inline: true } : {}) });
      }
      if (path === '/api/auth/stream-ticket') return Response.json({ ticket: 't', expiresAt: Date.now() + 30000, scope: 'text_task:task-9' });
      return Response.json({});
    }),
  );
  return calls;
}

const testPosts = (calls: Call[]) => calls.filter((call) => call.method === 'POST' && call.path.endsWith('/test'));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  FakeEventSource.instances = [];
  cleanup();
});

async function readyToRun() {
  await waitFor(() => expect(screen.getByRole('button', { name: /run test/i })).toHaveProperty('disabled', false));
}

describe('EditTemplateForm — "Test this edit" (TASK-1085)', () => {
  function ui(onUnsavedEditChange = vi.fn(), onTestEdit = vi.fn()) {
    return (
      <EditTemplateForm
        template={TEMPLATE}
        etag='"2"'
        onSaved={vi.fn()}
        onReload={vi.fn()}
        onUnsavedEditChange={onUnsavedEditChange}
        onTestEdit={onTestEdit}
      />
    );
  }

  it('offers no test while the content and variables match the saved row', () => {
    const onUnsavedEditChange = vi.fn();
    renderWithProviders(ui(onUnsavedEditChange));
    expect(screen.queryByRole('button', { name: /test this edit/i })).toBeNull();
    expect(onUnsavedEditChange).not.toHaveBeenCalledWith(expect.objectContaining({ content: expect.any(String) }));
  });

  it('offers "Test this edit" once the content changes, reports the edit, and hands off on click', async () => {
    const onUnsavedEditChange = vi.fn();
    const onTestEdit = vi.fn();
    renderWithProviders(ui(onUnsavedEditChange, onTestEdit));

    setTemplateEditorValue(screen.getByRole('textbox', { name: 'Prompt content' }), 'Edited body about {{topic}}.');

    await waitFor(() =>
      expect(onUnsavedEditChange).toHaveBeenLastCalledWith({ content: 'Edited body about {{topic}}.', variables: TEMPLATE.declaredVariables }),
    );
    fireEvent.click(screen.getByRole('button', { name: /test this edit/i }));
    expect(onTestEdit).toHaveBeenCalledTimes(1);
  });

  it('does not offer a test when only the name changed — nothing the run reads is different', () => {
    renderWithProviders(ui());
    fireEvent.change(document.getElementById('edit-template-name')!, { target: { value: 'Renamed' } });
    expect(screen.queryByRole('button', { name: /test this edit/i })).toBeNull();
  });
});

describe('TestRunPanel — testing the unsaved edit (TASK-1085)', () => {
  it('selects "Your unsaved edit" on request and sends it inline, with the edit`s variable inputs', async () => {
    const calls = stub();
    renderWithProviders(<TestRunPanel template={TEMPLATE} unsavedEdit={EDIT} testEditRequest={1} />);
    await readyToRun();

    expect(screen.getByRole('combobox', { name: 'Version' }).textContent).toMatch(/your unsaved edit/i);
    // The inputs follow the EDIT's declarations, not the saved row's.
    expect(document.getElementById('test-run-var-audience')).not.toBeNull();
    expect(document.getElementById('test-run-var-topic')).toBeNull();
    fireEvent.change(document.getElementById('test-run-var-audience')!, { target: { value: 'a GP' } });
    fireEvent.click(screen.getByRole('button', { name: /run test/i }));

    await waitFor(() => expect(testPosts(calls)).toHaveLength(1));
    const body = testPosts(calls)[0]!.body!;
    expect(body.inline).toEqual(EDIT);
    expect(body.versionNumber).toBeUndefined();
    expect(body.variables).toEqual({ audience: 'a GP' });
  });

  it('labels the dry-run result as coming from the unsaved edit', async () => {
    stub();
    renderWithProviders(<TestRunPanel template={TEMPLATE} unsavedEdit={EDIT} testEditRequest={1} />);
    await readyToRun();
    fireEvent.change(document.getElementById('test-run-var-audience')!, { target: { value: 'a GP' } });
    fireEvent.click(screen.getByRole('button', { name: /run test/i }));

    expect(await screen.findByText(/from your unsaved edit/i)).toBeTruthy();
    expect(screen.getByText('ASSEMBLED')).toBeTruthy();
  });

  it('finalizes a streamed inline run with the same edit and says the score was not saved', async () => {
    const calls = stub();
    renderWithProviders(<TestRunPanel template={TEMPLATE} unsavedEdit={EDIT} testEditRequest={1} />);
    await readyToRun();
    fireEvent.change(document.getElementById('test-run-var-audience')!, { target: { value: 'a GP' } });
    fireEvent.click(await screen.findByRole('switch', { name: 'Dry run' }));
    fireEvent.click(screen.getByRole('button', { name: /run test/i }));
    await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));
    const source = FakeEventSource.instances[0]!;
    act(() => source.onopen?.());
    act(() => source.emit('chunk', JSON.stringify({ type: 'chunk', content: 'model note' })));
    act(() => source.emit('done', JSON.stringify({ type: 'done', data: { finish_reason: 'stop' } })));

    await waitFor(() => expect(calls.some((call) => call.path.endsWith('/test/finalize'))).toBe(true));
    const finalize = calls.find((call) => call.path.endsWith('/test/finalize'))!;
    expect(finalize.body!.inline).toEqual(EDIT);
    expect(finalize.body!.versionNumber).toBeUndefined();
    expect(await screen.findByText(/not saved to the template/i)).toBeTruthy();
    expect(screen.getByText(/from your unsaved edit/i)).toBeTruthy();
  });

  it('shows a screening refusal as a persistent safety-check panel naming the finding', async () => {
    stub({
      test: () =>
        Response.json(
          {
            statusCode: 409,
            message: 'Prompt screening refused this edit — the test did not run.',
            reason: 'PROMPT_SCREENING_REFUSED',
            code: 'PROMPT_SCREENING_INJECTION',
            findings: [{ code: 'PROMPT_SCREENING_INJECTION', reason: 'prompt_injection', digest: 'd' }],
          },
          { status: 409 },
        ),
    });
    renderWithProviders(<TestRunPanel template={TEMPLATE} unsavedEdit={EDIT} testEditRequest={1} />);
    await readyToRun();
    fireEvent.change(document.getElementById('test-run-var-audience')!, { target: { value: 'a GP' } });
    fireEvent.click(screen.getByRole('button', { name: /run test/i }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/safety check/i);
    expect(alert.textContent).toMatch(/prompt_injection|prompt injection/i);
    expect(alert.textContent).toMatch(/nothing ran/i);
  });

  it('without an unsaved edit the run tests the saved draft and sends no inline body', async () => {
    const calls = stub();
    renderWithProviders(<TestRunPanel template={TEMPLATE} />);
    await readyToRun();
    fireEvent.change(document.getElementById('test-run-var-topic')!, { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: /run test/i }));

    await waitFor(() => expect(testPosts(calls)).toHaveLength(1));
    expect(testPosts(calls)[0]!.body!.inline).toBeUndefined();
    expect(screen.getByRole('combobox', { name: 'Version' }).textContent).toMatch(/draft/i);
  });

  it('falls back to the saved draft when the edit goes away (saved or reverted)', async () => {
    const calls = stub();
    const { rerender } = renderWithProviders(<TestRunPanel template={TEMPLATE} unsavedEdit={EDIT} testEditRequest={1} />);
    await readyToRun();
    rerender(<TestRunPanel template={TEMPLATE} unsavedEdit={null} testEditRequest={1} />);

    expect(screen.getByRole('combobox', { name: 'Version' }).textContent).toMatch(/draft/i);
    fireEvent.change(document.getElementById('test-run-var-topic')!, { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: /run test/i }));
    await waitFor(() => expect(testPosts(calls)).toHaveLength(1));
    expect(testPosts(calls)[0]!.body!.inline).toBeUndefined();
  });

  it('marks an inline test row in Recent runs', async () => {
    stub({ records: [{ id: 'r1', promptTemplateId: 'pt-1', promptVersionNumber: null, createdAt: '2026-08-01T00:00:00.000Z', source: 'PROMPT_TEST', inline: true }] });
    renderWithProviders(<TestRunPanel template={TEMPLATE} />);

    const table = await screen.findByRole('table', { name: /recent runs/i });
    expect(table.textContent).toMatch(/unsaved edit/i);
  });
});

describe('AgentDetailDrawer — Overview → Test run hand-off (TASK-1085)', () => {
  it('"Test this edit" opens the Test run tab with the unsaved edit selected', async () => {
    stub();
    renderWithProviders(
      <AgentDetailDrawer templateId="pt-1" creating={false} departmentLabel={null} onOpenChange={vi.fn()} onCreated={vi.fn()} onRequestDelete={vi.fn()} />,
      { searchParams: '?atab=overview' },
    );
    const editor = await screen.findByRole('textbox', { name: 'Prompt content' });
    setTemplateEditorValue(editor, 'Edited body about {{topic}}.');
    fireEvent.click(await screen.findByRole('button', { name: /test this edit/i }));

    await waitFor(() => expect(screen.getByRole('tab', { name: /test run/i }).getAttribute('data-state')).toBe('active'));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Version' }).textContent).toMatch(/your unsaved edit/i));
  });
});
