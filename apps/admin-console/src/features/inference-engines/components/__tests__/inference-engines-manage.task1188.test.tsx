/**
 * TASK-1188 Phase 2 follow-up F3 — a platform admin registers, edits and retires inference engines
 * from the console (`POST/PATCH/retire admin/inference-engines`).
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ENGINES, gatewayRefusal, stubProviderFetch, type RecordedCall } from '@/features/ai-providers/components/__tests__/provider-fixtures.task1166';
import { RegisterProviderWizard } from '@/features/ai-providers/components/platform/register-provider-wizard';
import { renderWithProviders } from '@/test/render';
import { InferenceEnginesScreen } from '../inference-engines-screen';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  toast.success.mockReset();
  toast.error.mockReset();
});

const lm = { ...ENGINES[0]!, id: 'eng-lm', slug: 'lm-studio', name: 'LM Studio', engineType: 'lmstudio', version: 4 };
const PATH = '/api/hope/admin/inference-engines';

function created(body: Record<string, unknown>) {
  return Response.json({ ...lm, id: 'eng-new', version: 1, ...body }, { status: 201 });
}

function fillBasics(slug: string) {
  fireEvent.change(screen.getByLabelText('Slug'), { target: { value: slug } });
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ollama GPU 2' } });
  fireEvent.change(screen.getByLabelText('Engine type'), { target: { value: 'ollama' } });
  fireEvent.change(screen.getByLabelText('Mode'), { target: { value: 'external' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'LLM' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'GGUF' }));
}

async function openRegister() {
  fireEvent.click(await screen.findByRole('button', { name: 'Register engine' }));
  return screen.findByRole('dialog', { name: 'Register engine' });
}

describe('Register engine', () => {
  it('posts a new endpoint (slug, type, mode, tasks, formats, baseUrl) and refreshes the list', async () => {
    let posted = false;
    const calls = stubProviderFetch({
      engines: [lm],
      override: (call: RecordedCall) => {
        if (call.path === PATH && call.method === 'POST') {
          posted = true;
          return created(call.body as Record<string, unknown>);
        }
        if (call.path === PATH && call.method === 'GET' && posted) return Response.json([lm, { ...lm, id: 'eng-new', slug: 'ollama-gpu-2', name: 'Ollama GPU 2', engineType: 'ollama' }]);
        return undefined;
      },
    });
    renderWithProviders(<InferenceEnginesScreen />);
    await openRegister();
    fillBasics('ollama-gpu-2');
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://ollama.hope.example/v1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Register' }));

    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.path === PATH)).toBeTruthy());
    const body = calls.find((c) => c.method === 'POST' && c.path === PATH)!.body as Record<string, unknown>;
    expect(body).toMatchObject({
      slug: 'ollama-gpu-2',
      name: 'Ollama GPU 2',
      engineType: 'ollama',
      mode: 'external',
      servedTasks: ['llm'],
      acceptedFormats: ['GGUF'],
      connection: { service: 'llm', baseUrl: 'https://ollama.hope.example/v1' },
    });
    expect(body).not.toHaveProperty('connectionId');
    expect(await screen.findByText('ollama-gpu-2')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Register engine' })).toBeNull();
  });

  it('links an existing connection by id instead of creating one', async () => {
    const calls = stubProviderFetch({ engines: [lm], override: (call) => (call.path === PATH && call.method === 'POST' ? created({}) : undefined) });
    renderWithProviders(<InferenceEnginesScreen />);
    await openRegister();
    fillBasics('ollama-link');
    fireEvent.click(screen.getByRole('radio', { name: 'Link an existing connection' }));
    expect(screen.queryByLabelText('Base URL')).toBeNull();
    fireEvent.change(screen.getByLabelText('Connection ID'), { target: { value: '11111111-1111-4111-8111-111111111111' } });
    fireEvent.click(screen.getByRole('button', { name: 'Register' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === PATH)).toBe(true));
    const body = calls.find((c) => c.method === 'POST' && c.path === PATH)!.body as Record<string, unknown>;
    expect(body.connectionId).toBe('11111111-1111-4111-8111-111111111111');
    expect(body).not.toHaveProperty('connection');
  });

  it('validates the slug inline and sends nothing', async () => {
    const calls = stubProviderFetch({ engines: [lm] });
    renderWithProviders(<InferenceEnginesScreen />);
    await openRegister();
    fillBasics('Bad Slug');
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://x.example/v1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Register' }));
    expect(await screen.findByText(/lowercase letters, digits or hyphens/)).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('shows ENGINE_SLUG_TAKEN (409) on the slug field and keeps the dialog open', async () => {
    stubProviderFetch({
      engines: [lm],
      override: (call) => (call.path === PATH && call.method === 'POST' ? gatewayRefusal(409, { code: 'ENGINE_SLUG_TAKEN', message: 'Engine slug is taken' }) : undefined),
    });
    renderWithProviders(<InferenceEnginesScreen />);
    await openRegister();
    fillBasics('lm-studio');
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://x.example/v1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Register' }));
    const slugError = await screen.findByText('An engine with this slug already exists. Choose another slug.');
    expect(slugError.closest('[data-slot="field-error"]')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Register engine' })).toBeTruthy();
  });

  it('shows a validation refusal (400) from the server inline', async () => {
    stubProviderFetch({
      engines: [lm],
      override: (call) => (call.path === PATH && call.method === 'POST' ? gatewayRefusal(400, { code: 'ENGINE_CONNECTION_MISMATCH', message: 'Connection serves a task outside servedTasks' }) : undefined),
    });
    renderWithProviders(<InferenceEnginesScreen />);
    await openRegister();
    fillBasics('ollama-x');
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://x.example/v1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Register' }));
    expect(await screen.findByText('Connection serves a task outside servedTasks')).toBeTruthy();
  });

  it('disables the submit while the request is pending', async () => {
    stubProviderFetch({ engines: [lm], override: (call) => (call.path === PATH && call.method === 'POST' ? (new Promise<Response>(() => {}) as unknown as Response) : undefined) });
    renderWithProviders(<InferenceEnginesScreen />);
    await openRegister();
    fillBasics('ollama-p');
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://x.example/v1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Register' }));
    await waitFor(() => expect((screen.getByRole('button', { name: /Registering/ }) as HTMLButtonElement).disabled).toBe(true));
  });

  it('a registered ollama engine makes Ollama appear in the Register provider wizard', async () => {
    stubProviderFetch({ engines: [{ ...lm, id: 'eng-o', slug: 'ollama-gpu-2', engineType: 'ollama' }] });
    renderWithProviders(<RegisterProviderWizard />);
    const selfHosted = await screen.findByRole('radiogroup', { name: 'Self-hosted' });
    expect(within(selfHosted).getByRole('radio', { name: /Ollama/ })).toBeTruthy();
    expect(within(selfHosted).queryByRole('radio', { name: /LM Studio/ })).toBeNull();
  });
});

describe('Retire engine', () => {
  it('asks for confirmation naming the consequences, then posts retire and refreshes', async () => {
    let retired = false;
    const calls = stubProviderFetch({
      engines: [lm],
      override: (call) => {
        if (call.path === `${PATH}/eng-lm/retire`) {
          retired = true;
          return Response.json({ ...lm, status: 'RETIRED' });
        }
        if (call.path === PATH && call.method === 'GET' && retired) return Response.json([]);
        return undefined;
      },
    });
    renderWithProviders(<InferenceEnginesScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retire lm-studio' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/connection it owns is disabled/)).toBeTruthy();
    expect(within(dialog).getByText(/models on it stop being served/)).toBeTruthy();
    expect(calls.some((c) => c.path.endsWith('/retire'))).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retire engine' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path === `${PATH}/eng-lm/retire`)).toBe(true));
    expect(await screen.findByText('No inference engines are registered')).toBeTruthy();
  });
});

describe('Edit engine', () => {
  const patch = (call: RecordedCall) => call.method === 'PATCH' && call.path === `${PATH}/eng-lm`;

  it('PATCHes name, tasks and formats with If-Match carrying the row version', async () => {
    let ifMatch: string | null = null;
    const calls = stubProviderFetch({
      engines: [lm],
      override: (call) => (patch(call) ? Response.json({ ...lm, name: 'LM Studio 2', version: 5 }) : undefined),
    });
    const fetchSpy = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    renderWithProviders(<InferenceEnginesScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit lm-studio' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit engine' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'LM Studio 2' } });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Speech-to-text' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.some(patch)).toBe(true));
    const sent = fetchSpy.mock.calls.find(([url, init]) => String(url) === `${PATH}/eng-lm` && (init as RequestInit).method === 'PATCH')!;
    ifMatch = new Headers((sent[1] as RequestInit).headers).get('if-match');
    expect(ifMatch).toBe('"4"');
    expect(calls.find(patch)!.body).toMatchObject({ name: 'LM Studio 2', servedTasks: ['llm', 'stt'], acceptedFormats: ['GGUF'] });
  });

  it('shows "changed by someone else, reload" on a 412', async () => {
    stubProviderFetch({ engines: [lm], override: (call) => (patch(call) ? Response.json({ message: 'stale' }, { status: 412 }) : undefined) });
    renderWithProviders(<InferenceEnginesScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit lm-studio' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit engine' });
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Other' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    expect(await within(dialog).findByText(/changed by someone else/)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: /Reload/ })).toBeTruthy();
  });
});
