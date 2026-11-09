/**
 * TASK-1166 W5-C2 (AC-B2..B4, D-3) — "From a provider", the first source of the Register models drawer: pick a provider, pick the
 * models it offers, check capabilities (context length required for Ollama / LM Studio), choose availability, register.
 */
import { beforeAll, afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { RegisterModelSheet } from '../register-model-sheet';
import { providerRow, stubRoutes } from './fixtures.task1166';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const DISCOVERED = {
  ok: true,
  message: 'Read 3 models from /v1/models.',
  connectionId: 'conn-pool',
  service: 'llm',
  slug: 'llama-pool',
  provider: 'openai-compatible',
  providerType: 'custom',
  models: [
    { id: 'llama-3.3-70b-instruct', status: 'discovered', listed: true },
    { id: 'mistral-small-3.2', status: 'discovered', listed: true },
    { id: 'qwen3-8b', status: 'registered', listed: true, modelId: 'm-9' },
  ],
};

function routes(options: { extraLlm?: Record<string, unknown>[]; provider?: Record<string, unknown>; discover?: unknown; register?: Response } = {}) {
  return stubRoutes(({ url, method }) => {
    if (url.includes('admin/providers/llm') && url.includes('/discover')) return Response.json(options.discover ?? DISCOVERED);
    if (url.includes('admin/providers/llm')) return Response.json([providerRow(options.provider), providerRow({ id: 'conn-azure', slug: 'azure', provider: 'azure', providerType: 'azure', name: 'Azure OpenAI' }), ...(options.extraLlm ?? [])]);
    if (url.includes('admin/providers/')) return Response.json([]);
    if (url.endsWith('admin/ai-models/register-from-provider') && method === 'POST') return options.register ?? Response.json({ connectionId: 'conn-pool', models: [{ id: 'new-1', name: 'x' }] }, { status: 201 });
    return undefined;
  });
}

async function open() {
  renderWithProviders(<RegisterModelSheet open onOpenChange={() => {}} />);
  return screen.findByRole('dialog', { name: 'Register models' });
}

async function pickProvider(dialog: HTMLElement) {
  fireEvent.click(await within(dialog).findByRole('combobox', { name: /^provider/i }));
  fireEvent.click(await screen.findByRole('option', { name: /Llama pool/ }));
}

describe('Register models — From a provider', () => {
  it('is the first tab and opens on it', async () => {
    routes();
    const dialog = await open();
    const tabs = within(dialog).getAllByRole('tab');
    expect(tabs[0]?.textContent).toBe('From a provider');
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
  });

  it('lists only providers a model can be registered from, and none of the cloud vendors', async () => {
    routes();
    const dialog = await open();
    fireEvent.click(await within(dialog).findByRole('combobox', { name: /^provider/i }));
    expect(await screen.findByRole('option', { name: /Llama pool · Custom \(OpenAI-compatible\) · Self-hosted/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Azure OpenAI/ })).toBeNull();
  });

  it('lists every self-hosted provider that can be discovered (LM Studio, vLLM, Ollama, llama.cpp), not only openai-compatible (F-3)', async () => {
    routes({
      extraLlm: [
        providerRow({ id: 'c-lms', slug: 'lm-studio', provider: 'lm-studio', providerType: null, name: 'LM Studio' }),
        providerRow({ id: 'c-vllm', slug: 'vllm', provider: 'vllm', providerType: null, name: 'HOPE vLLM' }),
        providerRow({ id: 'c-builtin', slug: 'built-in', provider: 'built-in', providerType: null, name: 'Built-in' }),
      ],
    });
    const dialog = await open();
    fireEvent.click(await within(dialog).findByRole('combobox', { name: /^provider/i }));
    expect(await screen.findByRole('option', { name: /LM Studio · LM Studio · Self-hosted/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /HOPE vLLM · HOPE vLLM · Self-hosted/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /Built-in/ })).toBeNull();
    expect(screen.queryByRole('option', { name: /Azure OpenAI/ })).toBeNull();
  });

  it('reads the provider\'s models when it is picked: discovered are selectable, registered are locked', async () => {
    routes();
    const dialog = await open();
    await pickProvider(dialog);
    const list = await within(dialog).findByRole('list', { name: 'Models offered' });
    expect((within(list).getByRole('checkbox', { name: 'llama-3.3-70b-instruct' }) as HTMLInputElement).getAttribute('aria-checked')).toBe('false');
    const registered = within(list).getByRole('checkbox', { name: 'qwen3-8b' });
    expect(registered.getAttribute('data-disabled')).not.toBeNull();
    expect(within(list).getByText('Registered')).toBeTruthy();
    expect(within(list).getAllByText('Discovered')).toHaveLength(2);
  });

  it('registers the selected models with prefilled capabilities and the chosen plans', async () => {
    const calls = routes();
    const dialog = await open();
    await pickProvider(dialog);
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'llama-3.3-70b-instruct' }));
    const caps = await within(dialog).findByRole('group', { name: 'Capabilities of llama-3.3-70b-instruct' });
    expect((within(caps).getByLabelText('Display name') as HTMLInputElement).value).toBe('llama-3.3-70b-instruct');
    expect((within(caps).getByLabelText('Slug') as HTMLInputElement).value).toBe('llama-pool-llama-3.3-70b-instruct');
    expect(within(caps).getByRole('combobox', { name: /^capability/i }).textContent).toBe('LLM');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Only tenants on chosen plans' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Enterprise' }));

    fireEvent.click(screen.getByRole('button', { name: 'Register model' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    const post = calls.find((call) => call.method === 'POST');
    expect(post?.body).toMatchObject({
      connectionId: 'conn-pool',
      models: [{ wireModelId: 'llama-3.3-70b-instruct', taskType: 'TEXT_GENERATION', limitedToPlans: ['ENTERPRISE'] }],
    });
  });

  it('blocks a plan-limited registration with no plan ticked, and says why', async () => {
    routes();
    const dialog = await open();
    await pickProvider(dialog);
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'mistral-small-3.2' }));
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Only tenants on chosen plans' }));
    expect(within(dialog).getAllByText('Choose at least one plan, or choose All tenants.').length).toBeGreaterThan(0);
    expect((screen.getByRole('button', { name: 'Register model' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('requires a context length for Ollama and LM Studio, and sends it', async () => {
    const calls = routes({ provider: { providerType: 'ollama' }, discover: { ...DISCOVERED, providerType: 'ollama' } });
    const dialog = await open();
    await pickProvider(dialog);
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'mistral-small-3.2' }));
    const caps = await within(dialog).findByRole('group', { name: 'Capabilities of mistral-small-3.2' });
    const context = within(caps).getByLabelText(/^context length/i) as HTMLInputElement;
    expect(context.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Enter a context length for each selected model.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Register model' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(context, { target: { value: '32768' } });
    fireEvent.click(screen.getByRole('button', { name: 'Register model' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({ models: [{ wireModelId: 'mistral-small-3.2', contextLength: 32768 }] });
  });

  it('lists every clashing id of a 409 and registers nothing', async () => {
    routes({
      register: Response.json(
        {
          statusCode: 409,
          code: 'MODEL_ALREADY_REGISTERED',
          message: 'Some models are already registered.',
          conflicts: [
            { wireModelId: 'llama-3.3-70b-instruct', reason: 'slug-taken', suggestedSlug: 'llama-pool-llama-3-3-70b-instruct-2' },
            { wireModelId: 'mistral-small-3.2', reason: 'already-registered', modelId: 'm-4' },
          ],
        },
        { status: 409 },
      ),
    });
    const dialog = await open();
    await pickProvider(dialog);
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'llama-3.3-70b-instruct' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'mistral-small-3.2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Register 2 models' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('Nothing was registered');
    expect(alert.textContent).toContain('llama-pool-llama-3-3-70b-instruct-2');
    expect(alert.textContent).toContain('mistral-small-3.2 is already registered.');
  });

  it('lets the admin type model ids when the provider has no /v1/models', async () => {
    const calls = routes({ discover: { ...DISCOVERED, ok: false, message: 'GET /v1/models answered 404.', models: [] } });
    const dialog = await open();
    await pickProvider(dialog);
    expect((await within(dialog).findAllByRole('alert'))[0]?.textContent).toContain('type the model ids below');
    fireEvent.change(within(dialog).getByLabelText('Add a model id by hand'), { target: { value: 'phi-4' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add id' }));
    expect(await within(dialog).findByText('Typed by hand')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Register model' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({ models: [{ wireModelId: 'phi-4' }] });
  });

  it('says so when the provider cannot be read, and shows no model list', async () => {
    stubRoutes(({ url }) => {
      if (url.includes('/discover')) return Response.json({ message: 'unreachable' }, { status: 502 });
      if (url.includes('admin/providers/llm')) return Response.json([providerRow()]);
      if (url.includes('admin/providers/')) return Response.json([]);
      return undefined;
    });
    const dialog = await open();
    await pickProvider(dialog);
    expect((await within(dialog).findByRole('alert')).textContent).toContain('Could not read this provider');
    expect(within(dialog).queryByRole('list', { name: 'Models offered' })).toBeNull();
  });

  it('explains where other models register when no provider qualifies', async () => {
    stubRoutes(({ url }) => (url.includes('admin/providers/') ? Response.json([]) : undefined));
    const dialog = await open();
    expect(await within(dialog).findByText(/register on the Cloud provider tab/)).toBeTruthy();
  });

  it('has no axe violations with models selected', async () => {
    routes();
    const dialog = await open();
    await pickProvider(dialog);
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'llama-3.3-70b-instruct' }));
    await within(dialog).findByRole('group', { name: 'Capabilities of llama-3.3-70b-instruct' });
    expect(await axe(dialog)).toHaveNoViolations();
  });
});

describe('Register models — provider options that would repeat (N-5)', () => {
  it('adds the capability only to options whose name would otherwise repeat', async () => {
    stubRoutes(({ url }) => {
      if (url.includes('admin/providers/llm')) return Response.json([providerRow({ id: 'v-llm', slug: 'vllm', provider: 'vllm', providerType: null, name: 'HOPE vLLM', service: 'llm' }), providerRow()]);
      if (url.includes('admin/providers/stt')) return Response.json([providerRow({ id: 'v-stt', slug: 'vllm', provider: 'vllm', providerType: null, name: 'HOPE vLLM', service: 'stt' })]);
      if (url.includes('admin/providers/')) return Response.json([]);
      return undefined;
    });
    const dialog = await open();
    fireEvent.click(await within(dialog).findByRole('combobox', { name: /^provider/i }));
    const names = (await screen.findAllByRole('option')).map((option) => option.textContent);
    expect(names).toContain('HOPE vLLM · HOPE vLLM · Self-hosted · LLM');
    expect(names).toContain('HOPE vLLM · HOPE vLLM · Self-hosted · Speech-to-text');
    expect(names).toContain('Llama pool · Custom (OpenAI-compatible) · Self-hosted');
  });
});
