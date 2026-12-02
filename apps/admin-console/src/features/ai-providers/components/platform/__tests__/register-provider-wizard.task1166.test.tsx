/**
 * TASK-1166 (AC-A1, AC-A2, AC-B1…B4) — the Register provider wizard: boards `AIProviders-Register`,
 * `-Register-Connect`, `-Register-Discover`, `-Register-Errors`, `-Register-Done`.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { ENGINES, SYSTEM_TENANT, stubProviderFetch, type RecordedCall } from '../../__tests__/provider-fixtures.task1166';
import { RegisterProviderWizard } from '../register-provider-wizard';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push }) }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
});

const testResult = (over: Record<string, unknown>) => Response.json({ probe: 'auth', source: 'request', ...over });

function stub(probe: () => Response, more: (call: RecordedCall) => Response | undefined = () => undefined) {
  return stubProviderFetch({
    override: (call) => {
      if (call.path.endsWith('/test')) return probe();
      return more(call);
    },
  });
}

/** The self-hosted types arrive with the registered-engine list (TASK-1188), so wait for the radio. */
async function chooseType(label: RegExp) {
  fireEvent.click(await screen.findByRole('radio', { name: label }));
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
}

function fillConnect() {
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'LM Studio (GPU-3)' } });
  fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://lmstudio-gpu3.hope.example:1234/v1' } });
  fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'sk-test' } });
}

describe('Step 1 · Type', () => {
  it('offers every self-hosted type and cloud vendor, and asks for a choice first', async () => {
    stub(() => testResult({ ok: true, message: 'ok' }));
    const { container } = renderWithProviders(<RegisterProviderWizard />);
    const selfHosted = await screen.findByRole('radiogroup', { name: 'Self-hosted' });
    expect(within(selfHosted).getAllByRole('radio').map((radio) => radio.getAttribute('aria-label') ?? radio.textContent)).toHaveLength(5);
    expect(within(selfHosted).getByRole('radio', { name: /LM Studio/ })).toBeTruthy();
    expect(within(selfHosted).getByRole('radio', { name: /Custom \(OpenAI-compatible\)/ })).toBeTruthy();
    const cloud = screen.getByRole('radiogroup', { name: 'Cloud' });
    expect(within(cloud).getAllByRole('radio')).toHaveLength(8);
    // TASK-1185: the speech-only vendors are offered again.
    for (const vendor of [/^Sarvam/, /^Azure Speech/, /^Azure AI Foundry/]) expect(within(cloud).getByRole('radio', { name: vendor })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Choose a type to continue')).toBeTruthy();
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Step 1 · Type — only registered engines (TASK-1188 OD-7)', () => {
  const engine = (engineType: string) => ENGINES.find((entry) => entry.engineType === engineType)!;

  it('offers a self-hosted type only when an engine of that type is registered; cloud vendors are unchanged', async () => {
    stubProviderFetch({ engines: [engine('lmstudio'), engine('vllm')] });
    renderWithProviders(<RegisterProviderWizard />);
    const selfHosted = await screen.findByRole('radiogroup', { name: 'Self-hosted' });
    expect(within(selfHosted).getAllByRole('radio')).toHaveLength(2);
    expect(within(selfHosted).getByRole('radio', { name: /LM Studio/ })).toBeTruthy();
    expect(within(selfHosted).getByRole('radio', { name: /HOPE vLLM/ })).toBeTruthy();
    expect(within(selfHosted).queryByRole('radio', { name: /Ollama/ })).toBeNull();
    expect(within(selfHosted).queryByRole('radio', { name: /llama\.cpp/ })).toBeNull();
    expect(within(selfHosted).queryByRole('radio', { name: /Custom/ })).toBeNull();
    expect(within(screen.getByRole('radiogroup', { name: 'Cloud' })).getAllByRole('radio')).toHaveLength(8);
  });

  it('says so when no engine is registered, instead of listing the static types', async () => {
    stubProviderFetch({ engines: [] });
    renderWithProviders(<RegisterProviderWizard />);
    expect(await screen.findByText('No inference engines are registered.')).toBeTruthy();
    expect(screen.queryByRole('radiogroup', { name: 'Self-hosted' })).toBeNull();
    expect(within(screen.getByRole('radiogroup', { name: 'Cloud' })).getAllByRole('radio')).toHaveLength(8);
  });
});

describe('Self-hosted happy path', () => {
  it('connects, tests, discovers, and registers the provider and the picked models', async () => {
    const calls = stub(() => testResult({ ok: true, message: 'Connected — key accepted', discoveredModels: ['llama-3.3-70b-instruct', 'mistral-small-3.2'], discoveredCapabilities: { 'mistral-small-3.2': { contextLength: 32768 } } }));
    renderWithProviders(<RegisterProviderWizard />);
    await chooseType(/LM Studio/);

    expect(screen.getByRole('heading', { name: 'Connect to LM Studio' })).toBeTruthy();
    expect(screen.getByText(/Self-hosted: patient data is sent as is/)).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: /Embeddings/ }) as HTMLButtonElement).disabled).toBe(true);
    fillConnect();
    expect((screen.getByLabelText('Slug') as HTMLInputElement).value).toBe('lm-studio-gpu-3');
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));

    const table = await screen.findByRole('table', { name: 'Models to register' });
    const test = calls.find((call) => call.path.endsWith('/test'))!;
    expect(test.path).toBe('/api/hope/admin/providers/llm/lm-studio-gpu-3/test');
    expect(test.search.get('tenantId')).toBe(SYSTEM_TENANT);
    expect(test.body).toEqual({ provider: 'openai-compatible', baseUrl: 'https://lmstudio-gpu3.hope.example:1234/v1', apiKey: 'sk-test', authMode: 'bearer' });

    expect(within(table).getByText('llama-3.3-70b-instruct')).toBeTruthy();
    // Nothing is pre-selected (F-8): the admin picks what to register.
    expect(screen.getByRole('button', { name: 'Register provider only' })).toBeTruthy();
    fireEvent.click(within(table).getByRole('checkbox', { name: 'Register llama-3.3-70b-instruct' }));
    fireEvent.click(within(table).getByRole('checkbox', { name: 'Register mistral-small-3.2' }));
    // LM Studio does not report a context length: the one the engine reported is prefilled, the other must be typed.
    expect((within(table).getByLabelText('Context length for mistral-small-3.2') as HTMLInputElement).value).toBe('32768');
    const register = screen.getByRole('button', { name: 'Register provider and 2 models' });
    expect((register as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Type the context length for llama-3.3-70b-instruct/)).toBeTruthy();
    fireEvent.change(within(table).getByLabelText('Context length for llama-3.3-70b-instruct'), { target: { value: '131072' } });

    fireEvent.click(screen.getByRole('radio', { name: /Only tenants on chosen plans/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Clinical Pro' }));
    fireEvent.click(screen.getByRole('button', { name: 'Register provider and 2 models' }));

    await screen.findByRole('heading', { name: 'LM Studio (GPU-3) is registered' });
    const put = calls.find((call) => call.method === 'PUT')!;
    expect(put.path).toBe('/api/hope/admin/providers/llm/lm-studio-gpu-3');
    expect(put.body).toMatchObject({ provider: 'openai-compatible', providerType: 'lm-studio', name: 'LM Studio (GPU-3)', apiKey: 'sk-test', enabled: true, expectedVersion: 0 });
    const register2 = calls.find((call) => call.path.endsWith('/register-from-provider'))!;
    expect(register2.body).toEqual({
      connectionId: `${SYSTEM_TENANT}:llm:lm-studio-gpu-3`,
      models: [
        { wireModelId: 'llama-3.3-70b-instruct', taskType: 'TEXT_GENERATION', contextLength: 131072, limitedToPlans: ['PRO'] },
        { wireModelId: 'mistral-small-3.2', taskType: 'TEXT_GENERATION', contextLength: 32768, limitedToPlans: ['PRO'] },
      ],
    });
    expect(screen.getByRole('link', { name: 'Set task defaults' }).getAttribute('href')).toBe('/task-defaults');
    expect(screen.getByRole('link', { name: 'Open LM Studio (GPU-3)' }).getAttribute('href')).toBe('/ai-providers/lm-studio-gpu-3');
  });
});

describe('Choose models — F-8', () => {
  it('starts with nothing selected, treats embedding ids as embeddings, and hides malformed ids', async () => {
    stub(() => testResult({ ok: true, message: 'ok', discoveredModels: ['qwen2.5-7b', 'text-embedding-nomic-embed-text-v1.5', 'gemma-4-e4b-it-qat@?'] }));
    renderWithProviders(<RegisterProviderWizard />);
    await chooseType(/LM Studio/);
    fillConnect();
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    const table = await screen.findByRole('table', { name: 'Models to register' });
    for (const box of within(table).getAllByRole('checkbox')) expect(box.getAttribute('aria-checked')).toBe('false');
    expect(within(table).queryByText('gemma-4-e4b-it-qat@?')).toBeNull();
    expect(screen.getByText(/1 id hidden/)).toBeTruthy();
    const embedding = within(table).getByText('text-embedding-nomic-embed-text-v1.5').closest('tr')!;
    expect(within(embedding).getByText('Embeddings')).toBeTruthy();
    expect(within(embedding).queryByRole('combobox')).toBeNull();
    expect(within(embedding).getByRole('checkbox').hasAttribute('disabled')).toBe(true);
    const llm = within(table).getByText('qwen2.5-7b').closest('tr')!;
    expect((within(llm).getByRole('combobox') as HTMLSelectElement).value).toBe('llm');
  });

  it('keeps the admin’s choices when the connection is tested again', async () => {
    stub(() => testResult({ ok: true, message: 'ok', discoveredModels: ['a-model', 'b-model'] }));
    renderWithProviders(<RegisterProviderWizard />);
    await chooseType(/HOPE vLLM/);
    fillConnect();
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    const table = await screen.findByRole('table', { name: 'Models to register' });
    fireEvent.click(within(table).getByRole('checkbox', { name: 'Register b-model' }));
    fireEvent.click(screen.getByRole('button', { name: 'Test again' }));
    const again = await screen.findByRole('table', { name: 'Models to register' });
    await waitFor(() => expect(within(again).getByRole('checkbox', { name: 'Register b-model' }).getAttribute('aria-checked')).toBe('true'));
    expect(within(again).getByRole('checkbox', { name: 'Register a-model' }).getAttribute('aria-checked')).toBe('false');
  });
});

describe('Done page footer — F-7', () => {
  it('does not say entries are kept when going back once the provider is registered', async () => {
    stub(() => testResult({ ok: true, message: 'ok' }));
    renderWithProviders(<RegisterProviderWizard />);
    await chooseType(/Ollama/);
    fillConnect();
    expect(screen.getByText('Entries are kept when you go back')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save without testing' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Save untested' }));
    await screen.findByRole('heading', { name: 'LM Studio (GPU-3) is registered' });
    expect(screen.queryByText('Entries are kept when you go back')).toBeNull();
  });
});

describe('Test errors (board AIProviders-Register-Errors)', () => {
  it('unreachable: says so, offers Try again, Edit details and Save without testing', async () => {
    stub(() => testResult({ ok: false, message: 'Could not reach endpoint: timeout after 10 s', probe: 'reachability' }));
    renderWithProviders(<RegisterProviderWizard />);
    await chooseType(/LM Studio/);
    fillConnect();
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText('HOPE can’t reach this address.')).toBeTruthy();
    expect(screen.getByText(/timeout after 10 s/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit details' }));
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('LM Studio (GPU-3)');
  });

  it('key rejected: asks for the key again and re-tests', async () => {
    let attempt = 0;
    const calls = stub(() => (++attempt === 1 ? testResult({ ok: false, message: 'Rejected — invalid key' }) : testResult({ ok: true, message: 'ok', discoveredModels: ['a'] })));
    renderWithProviders(<RegisterProviderWizard />);
    await chooseType(/HOPE vLLM/);
    fillConnect();
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText('The provider rejected the API key.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'sk-right' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test again' }));
    await screen.findByRole('table', { name: 'Models to register' });
    expect(calls.filter((call) => call.path.endsWith('/test')).at(-1)?.body).toMatchObject({ apiKey: 'sk-right' });
  });

  it('no model list: lets the admin type model ids by hand', async () => {
    stub(() => testResult({ ok: true, message: 'Endpoint reachable, but it lists no models in the standard form.', probe: 'reachability' }));
    renderWithProviders(<RegisterProviderWizard />);
    await chooseType(/Custom \(OpenAI-compatible\)/);
    fillConnect();
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText('The provider doesn’t list its models.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Model id'), { target: { value: 'mistral-small-3.2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue with 1 model' }));
    const table = await screen.findByRole('table', { name: 'Models to register' });
    expect(within(table).getByText('mistral-small-3.2')).toBeTruthy();
  });

  it('slug already used (409): returns to Connect with the suggested slug', async () => {
    stub(
      () => testResult({ ok: true, message: 'ok', discoveredModels: ['a'] }),
      (call) =>
        call.method === 'PUT'
          ? Response.json({ code: 'CONNECTION_SLUG_TAKEN', message: 'taken', slug: 'lm-studio-gpu-3', suggestedSlug: 'lm-studio-gpu-3-2' }, { status: 409 })
          : undefined,
    );
    renderWithProviders(<RegisterProviderWizard />);
    await chooseType(/HOPE vLLM/);
    fillConnect();
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    await screen.findByRole('table', { name: 'Models to register' });
    fireEvent.click(screen.getByRole('button', { name: 'Register provider only' }));
    expect(await screen.findByText('lm-studio-gpu-3 is already used.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use lm-studio-gpu-3-2' }));
    expect((screen.getByLabelText('Slug') as HTMLInputElement).value).toBe('lm-studio-gpu-3-2');
    expect((screen.getByLabelText('Base URL') as HTMLInputElement).value).toBe('https://lmstudio-gpu3.hope.example:1234/v1');
  });

  it('save without testing: confirms, saves as Not tested, registers no models', async () => {
    const calls = stub(() => testResult({ ok: true, message: 'ok' }));
    renderWithProviders(<RegisterProviderWizard />);
    await chooseType(/Ollama/);
    fillConnect();
    fireEvent.click(screen.getByRole('button', { name: 'Save without testing' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/saved as Not tested/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save untested' }));
    await screen.findByRole('heading', { name: 'LM Studio (GPU-3) is registered' });
    expect(calls.some((call) => call.path.endsWith('/test'))).toBe(false);
    expect(calls.some((call) => call.path.endsWith('/register-from-provider'))).toBe(false);
    expect(calls.find((call) => call.method === 'PUT')?.body).toMatchObject({ providerType: 'ollama' });
  });
});

describe('Cloud vendor', () => {
  it('saves one row per capability under the vendor id and registers no models here', async () => {
    const calls = stub(() => testResult({ ok: true, message: 'Connected — key accepted', discoveredModels: ['claude-sonnet-5-5'] }));
    renderWithProviders(<RegisterProviderWizard />);
    await chooseType(/Anthropic/);
    expect(screen.getByRole('heading', { name: 'Connect to Anthropic' })).toBeTruthy();
    expect(screen.getByText(/Cloud: patient data is pseudonymized/)).toBeTruthy();
    expect((screen.getByLabelText('Slug') as HTMLInputElement).readOnly).toBe(true);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Anthropic' } });
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'sk-ant' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }));
    await screen.findByText(/Cloud models are registered in Model registry/);
    fireEvent.click(screen.getByRole('button', { name: 'Register provider only' }));
    await screen.findByRole('heading', { name: 'Anthropic is registered' });
    const put = calls.find((call) => call.method === 'PUT')!;
    expect(put.path).toBe('/api/hope/admin/providers/llm/anthropic');
    expect(put.body).toMatchObject({ provider: 'anthropic', apiKey: 'sk-ant' });
    await waitFor(() => expect(calls.some((call) => call.path.endsWith('/register-from-provider'))).toBe(false));
  });
});
