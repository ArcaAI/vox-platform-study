/**
 * TASK-1166 W5-C1-T — Add endpoint (boards `AIProviders-Tenant-Add`, `AIProviders-Tenant-AddDiscover`,
 * `AIProviders-Tenant-Errors`): Connect · Test and choose models, and every problem the gateway can
 * answer on the way.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { AddEndpointWizard } from '../add-endpoint-wizard';
import {
  NILAVU,
  NILAVU_ACTING_SCOPE,
  NILAVU_TENANT_SCOPE,
  TENANT_SESSION,
  gatewayRefusal,
  nilavuTenantRows,
  stubProviderFetch,
  type RecordedCall,
  type StubOptions,
} from '../../__tests__/provider-fixtures.task1166';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/ai-providers/new',
  useSearchParams: () => new URLSearchParams(),
}));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const TEST_PATH = '/api/hope/admin/providers/llm/ward-ollama/test';

function probe(result: Record<string, unknown>): StubOptions['override'] {
  return (call) => (call.path === TEST_PATH ? Response.json(result) : undefined);
}

function stub(override?: StubOptions['override']): RecordedCall[] {
  return stubProviderFetch({ session: TENANT_SESSION, rows: { [NILAVU]: nilavuTenantRows() }, override });
}

function type(label: string | RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

/** Step 1 for the board's "Ward Ollama server". */
async function fillSelfHosted({ address = 'https://ollama.nilavu-care.example/v1' } = {}) {
  await screen.findByRole('heading', { level: 1, name: 'Add provider' });
  fireEvent.change(screen.getByLabelText('Server software'), { target: { value: 'ollama' } });
  type('Name', 'Ward Ollama server');
  type('Address', address);
  type('API key', 'hope-test-key');
}

async function goToStep2() {
  fireEvent.click(screen.getByRole('button', { name: 'Next: test connection' }));
  await screen.findByRole('heading', { level: 2, name: 'Test and choose models' });
}

describe('AddEndpointWizard — step 1, Connect', () => {
  it('offers self-hosted or cloud, the server types, the raw-patient-data notice and the three capabilities', async () => {
    stub();
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);

    await screen.findByRole('heading', { level: 1, name: 'Add provider' });
    expect(screen.getByRole('radio', { name: /Your own model server/ })).toBeDefined();
    expect(screen.getByRole('radio', { name: /Your own cloud account/ })).toBeDefined();
    const software = screen.getByLabelText('Server software') as HTMLSelectElement;
    expect([...software.options].map((o) => o.text)).toEqual(['Custom (OpenAI-compatible)', 'Ollama', 'LM Studio']);
    expect(screen.getByText('This endpoint will receive raw patient data')).toBeDefined();
    expect((screen.getByRole('checkbox', { name: /^LLM/ }) as HTMLButtonElement).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('checkbox', { name: /^Speech-to-text/ })).toBeDefined();
    expect(screen.getByRole('checkbox', { name: /^Text-to-speech/ })).toBeDefined();
    const embeddings = screen.getByRole('checkbox', { name: /^Embeddings/ });
    expect(embeddings.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('Provided by HOPE, so it can’t be added here')).toBeDefined();
  });

  it('derives the id from the name, and lets you change it', async () => {
    stub();
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await fillSelfHosted();
    expect((screen.getByLabelText('Endpoint id') as HTMLInputElement).value).toBe('ward-ollama-server');
    type('Endpoint id', 'ward-ollama');
    type('Name', 'Ward Ollama');
    expect((screen.getByLabelText('Endpoint id') as HTMLInputElement).value).toBe('ward-ollama');
  });

  it('refuses an http:// address before testing, and says how to fix it', async () => {
    const calls = stub();
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await fillSelfHosted({ address: 'http://ollama.nilavu-care.example/v1' });
    fireEvent.click(screen.getByRole('button', { name: 'Next: test connection' }));

    const problem = await screen.findByRole('alert');
    expect(within(problem).getByText('Address starts with http://')).toBeDefined();
    expect(within(problem).getByText(/Change the start of the address to https:\/\//)).toBeDefined();
    expect(screen.queryByRole('heading', { level: 2, name: 'Test and choose models' })).toBeNull();
    expect(calls.some((c) => c.path.endsWith('/test'))).toBe(false);
  });

  it('refuses an id already used by another of your endpoints', async () => {
    stub();
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await fillSelfHosted();
    type('Endpoint id', 'nilavu-gpu');
    fireEvent.click(screen.getByRole('button', { name: 'Next: test connection' }));
    expect(await screen.findByText('Your hospital already has an endpoint with the id “nilavu-gpu”.')).toBeDefined();
  });

  it('shows the “Acting on” banner when a platform admin works as the tenant', async () => {
    stubProviderFetch({ rows: { [NILAVU]: nilavuTenantRows() } });
    renderWithProviders(<AddEndpointWizard scope={NILAVU_ACTING_SCOPE} />);
    expect(await screen.findByText(/own provider connections/)).toBeDefined();
  });

  it('has no axe violations', async () => {
    stub();
    const { container } = renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await screen.findByRole('heading', { level: 1, name: 'Add provider' });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('its two Cancel links have distinct accessible names, each containing "Cancel" (WCAG 2.5.3)', async () => {
    stub();
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await screen.findByRole('heading', { level: 1, name: 'Add provider' });
    const names = screen.getAllByRole('link', { name: /^Cancel/ }).map((link) => link.getAttribute('aria-label') ?? link.textContent);
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
  });
});

describe('AddEndpointWizard — step 2, Test and choose models', () => {
  const DISCOVERED = { ok: true, message: 'Connected — key accepted', probe: 'auth', source: 'request', discoveredModels: ['llama3.1:8b', 'mistral-nemo:12b'] };

  it('tests the address ephemerally, lists the models, asks for the context length, and saves the endpoint then its models', async () => {
    const calls = stub(probe(DISCOVERED));
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await fillSelfHosted();
    type('Endpoint id', 'ward-ollama');
    await goToStep2();

    await screen.findByText('Connected');
    const test = calls.find((c) => c.path === TEST_PATH)!;
    expect(test.method).toBe('POST');
    expect(test.search.get('tenantId')).toBe(NILAVU);
    expect(test.body).toEqual({ provider: 'openai-compatible', baseUrl: 'https://ollama.nilavu-care.example/v1', authMode: 'bearer', apiKey: 'hope-test-key' });
    expect(screen.getByText('2 models found at /v1/models')).toBeDefined();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Use mistral-nemo:12b' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));
    const fixes = await screen.findByRole('alert');
    expect(within(fixes).getByText('Enter the context length for mistral-nemo:12b')).toBeDefined();
    expect(within(fixes).getByText('Confirm this server may receive raw patient data')).toBeDefined();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);

    type('Context length for mistral-nemo:12b (tokens)', '128000');
    fireEvent.click(screen.getByRole('checkbox', { name: /I confirm this server is controlled by Nilavu Care Hospital/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/ai-providers/ward-ollama'));
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts.map((c) => c.path)).toEqual(['/api/hope/admin/providers/llm/ward-ollama', '/api/hope/admin/providers/llm/ward-ollama/models']);
    expect(puts[0]!.body).toMatchObject({
      provider: 'openai-compatible',
      providerType: 'ollama',
      name: 'Ward Ollama server',
      baseUrl: 'https://ollama.nilavu-care.example/v1',
      apiKey: 'hope-test-key',
      extraJson: { authMode: 'bearer' },
      enabled: true,
      expectedVersion: 0,
    });
    expect(puts[1]!.body).toEqual({
      models: [{ wireModelId: 'mistral-nemo:12b', name: 'mistral-nemo:12b', taskType: 'TEXT_GENERATION', capabilities: { contextLength: 128000 } }],
    });
    expect(toast.success).toHaveBeenCalled();
  });

  it('F-12b: a platform admin acting for the tenant must give a reason, and it is sent on the connection write', async () => {
    const calls = stub(probe(DISCOVERED));
    renderWithProviders(<AddEndpointWizard scope={NILAVU_ACTING_SCOPE} />);
    await fillSelfHosted();
    type('Endpoint id', 'ward-ollama');
    await goToStep2();
    await screen.findByText('Connected');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Use mistral-nemo:12b' }));
    type('Context length for mistral-nemo:12b (tokens)', '128000');
    fireEvent.click(screen.getByRole('checkbox', { name: /I confirm this server is controlled by Nilavu Care Hospital/ }));

    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));
    const fixes = await screen.findByRole('alert');
    expect(within(fixes).getByText('Write a reason of at least 10 characters')).toBeDefined();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);

    type(/^Reason/, 'Onboarding the ward GPU at the hospital request');
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/ai-providers/ward-ollama'));
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts[0]!.body).toMatchObject({ reason: 'Onboarding the ward GPU at the hospital request' });
  });

  it('F-12b: a tenant admin acting for their own tenant sees no reason field', async () => {
    stub(probe(DISCOVERED));
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await fillSelfHosted();
    type('Endpoint id', 'ward-ollama');
    await goToStep2();
    await screen.findByRole('checkbox', { name: 'Use mistral-nemo:12b' });
    expect(screen.queryByLabelText(/^Reason/)).toBeNull();
  });

  it('keeps every entry when going Back', async () => {
    stub(probe(DISCOVERED));
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await fillSelfHosted();
    await goToStep2();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await screen.findByRole('heading', { level: 2, name: 'Connect' });
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Ward Ollama server');
    expect((screen.getByLabelText('Address') as HTMLInputElement).value).toBe('https://ollama.nilavu-care.example/v1');
    expect((screen.getByLabelText('Server software') as HTMLSelectElement).value).toBe('ollama');
  });

  it('unreachable: says what was tried and offers Edit address and Test again', async () => {
    stub(probe({ ok: false, message: 'Could not reach endpoint: connect ETIMEDOUT', probe: 'reachability', source: 'request' }));
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await fillSelfHosted();
    type('Endpoint id', 'ward-ollama');
    await goToStep2();
    expect(await screen.findByText('Couldn’t reach the server')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Edit address' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Test again' })).toBeDefined();
  });

  it('401: the server rejected the API key', async () => {
    stub(probe({ ok: false, message: 'Rejected — invalid key', probe: 'auth', source: 'request' }));
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await fillSelfHosted();
    type('Endpoint id', 'ward-ollama');
    await goToStep2();
    expect(await screen.findByText('The server rejected the API key')).toBeDefined();
    expect(screen.getByText(/If the server needs no key, choose None under Authentication/)).toBeDefined();
  });

  it('redirect: HOPE never follows redirects', async () => {
    stub(probe({ ok: false, message: 'Could not reach endpoint: the endpoint answered with a redirect (302), which is not followed', probe: 'reachability', source: 'request' }));
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await fillSelfHosted();
    type('Endpoint id', 'ward-ollama');
    await goToStep2();
    expect(await screen.findByText('The server sent HOPE to a different address')).toBeDefined();
  });

  it('private host: the gateway refuses the address, and only HOPE can allow it', async () => {
    stub((call) =>
      call.path === TEST_PATH
        ? gatewayRefusal(400, { message: "Host 'gpu.nilavu-care.example' resolves to an address in a restricted range (private, loopback, link-local/metadata, or multicast). Endpoints must be publicly reachable." })
        : undefined,
    );
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await fillSelfHosted({ address: 'https://gpu.nilavu-care.example/v1' });
    type('Endpoint id', 'ward-ollama');
    await goToStep2();
    expect(await screen.findByText('Address points to a private network')).toBeDefined();
    expect(screen.getByText(/Only HOPE can allow private addresses/)).toBeDefined();
  });

  it('no model list: type each model id by hand, and it is declared on save', async () => {
    const calls = stub(probe({ ok: true, message: 'Endpoint reachable, but it lists no models in the standard form.', probe: 'reachability', source: 'request' }));
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await fillSelfHosted();
    type('Endpoint id', 'ward-ollama');
    await goToStep2();
    expect(await screen.findByText('Connected, but no model list')).toBeDefined();
    type('Model id 1', 'ward-med-7b');
    type('Context length for model 1 (tokens)', '8192');
    fireEvent.click(screen.getByRole('checkbox', { name: /I confirm this server is controlled by Nilavu Care Hospital/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    const models = calls.find((c) => c.method === 'PUT' && c.path.endsWith('/models'))!;
    expect(models.body).toEqual({ models: [{ wireModelId: 'ward-med-7b', name: 'ward-med-7b', taskType: 'TEXT_GENERATION', capabilities: { contextLength: 8192 } }] });
  });

  it('vendor host: asks to acknowledge that exact host, then saves with the acknowledgement', async () => {
    let first = true;
    const calls = stub((call) => {
      if (call.path === '/api/hope/admin/providers/llm/ward-ollama/test') return Response.json(DISCOVERED);
      if (call.method === 'PUT' && call.path === '/api/hope/admin/providers/llm/ward-ollama' && first) {
        first = false;
        return gatewayRefusal(400, { code: 'CONNECTION_CLOUD_VENDOR_HOST', message: "'nilavu-care.openai.azure.com' is a cloud vendor.", host: 'nilavu-care.openai.azure.com' });
      }
      return undefined;
    });
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await fillSelfHosted({ address: 'https://nilavu-care.openai.azure.com/v1' });
    type('Endpoint id', 'ward-ollama');
    await goToStep2();
    await screen.findByText('Connected');
    fireEvent.click(screen.getByRole('checkbox', { name: /I confirm this server is controlled by Nilavu Care Hospital/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('This address belongs to Azure OpenAI')).toBeDefined();
    const save = within(dialog).getByRole('button', { name: 'Save as self-hosted' });
    expect(save.hasAttribute('disabled')).toBe(true);
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'I confirm nilavu-care.openai.azure.com is approved by Nilavu Care Hospital to receive raw patient data.' }));
    fireEvent.click(save);

    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/ai-providers/ward-ollama'));
    const rowPuts = calls.filter((c) => c.method === 'PUT' && c.path === '/api/hope/admin/providers/llm/ward-ollama');
    expect(rowPuts).toHaveLength(2);
    expect(rowPuts[1]!.body).toMatchObject({ extraJson: { authMode: 'bearer', acknowledgedCloudVendorHost: 'nilavu-care.openai.azure.com' } });
  });

  it('vendor host: “Add as cloud account” goes back to step 1 as a cloud account of that vendor', async () => {
    stub((call) => {
      if (call.path === TEST_PATH) return Response.json(DISCOVERED);
      if (call.method === 'PUT') return gatewayRefusal(400, { code: 'CONNECTION_CLOUD_VENDOR_HOST', message: 'cloud vendor', host: 'nilavu-care.openai.azure.com' });
      return undefined;
    });
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await fillSelfHosted({ address: 'https://nilavu-care.openai.azure.com/v1' });
    type('Endpoint id', 'ward-ollama');
    await goToStep2();
    await screen.findByText('Connected');
    fireEvent.click(screen.getByRole('checkbox', { name: /I confirm this server is controlled by Nilavu Care Hospital/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add as cloud account' }));

    await screen.findByRole('heading', { level: 2, name: 'Connect' });
    expect(screen.getByRole('radio', { name: /Your own cloud account/ }).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText('Cloud vendor') as HTMLSelectElement).value).toBe('azure');
  });

  it('slug clash: a model name already used offers the suggested name, and a retry declares only the models', async () => {
    let clashed = false;
    const calls = stub((call) => {
      if (call.path === TEST_PATH) return Response.json({ ...DISCOVERED, discoveredModels: ['nilavu-med-14b'] });
      if (call.method === 'PUT' && call.path.endsWith('/models') && !clashed) {
        clashed = true;
        return gatewayRefusal(409, {
          code: 'BYO_SLUG_TAKEN',
          message: 'taken',
          slug: 'ward-ollama-nilavu-med-14b',
          otherConnectionSlug: 'nilavu-gpu',
          suggestedSlug: 'nilavu-med-14b-ward',
        });
      }
      return undefined;
    });
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    fireEvent.change(await screen.findByLabelText('Server software'), { target: { value: 'custom' } });
    type('Name', 'Ward Ollama server');
    type('Endpoint id', 'ward-ollama');
    type('Address', 'https://ollama.nilavu-care.example/v1');
    type('API key', 'hope-test-key');
    await goToStep2();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Use nilavu-med-14b' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /I confirm this server is controlled by Nilavu Care Hospital/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));

    expect(await screen.findByText(/Already used by a model on nilavu-gpu/)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Use nilavu-med-14b-ward' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/ai-providers/ward-ollama'));
    expect(calls.filter((c) => c.method === 'PUT' && c.path === '/api/hope/admin/providers/llm/ward-ollama')).toHaveLength(1);
    const modelPuts = calls.filter((c) => c.method === 'PUT' && c.path.endsWith('/models'));
    expect(modelPuts).toHaveLength(2);
    expect(modelPuts[1]!.body).toEqual({ models: [{ wireModelId: 'nilavu-med-14b', name: 'nilavu-med-14b', taskType: 'TEXT_GENERATION', slug: 'nilavu-med-14b-ward' }] });
  });

  it('over 100 listed models: search filters the list, and no more than 100 can be chosen, with the reason shown', async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `model-${String(i).padStart(3, '0')}`);
    stub(probe({ ...DISCOVERED, discoveredModels: ids }));
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await fillSelfHosted();
    type('Endpoint id', 'ward-ollama');
    await goToStep2();
    await screen.findByText('150 models found at /v1/models');

    type('Search models', 'model-14');
    expect(screen.getAllByRole('checkbox', { name: /^Use model-/ }).map((box) => box.getAttribute('aria-label'))).toEqual(
      Array.from({ length: 10 }, (_, i) => `Use model-14${i}`),
    );
    type('Search models', 'no-such-model');
    expect(screen.getByText('No listed model matches this search.')).toBeDefined();
    type('Search models', '');

    for (const id of ids.slice(0, 100)) fireEvent.click(screen.getByRole('checkbox', { name: `Use ${id}` }));
    expect(screen.getByText('100 of 100 chosen')).toBeDefined();
    expect(screen.getByText(/An endpoint can declare at most 100 models/)).toBeDefined();
    const unchosen = screen.getByRole('checkbox', { name: 'Use model-100' });
    expect(unchosen.hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('checkbox', { name: 'Use model-000' }).hasAttribute('disabled')).toBe(false);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Use model-000' }));
    expect(screen.getByText('99 of 100 chosen')).toBeDefined();
    expect(screen.getByRole('checkbox', { name: 'Use model-100' }).hasAttribute('disabled')).toBe(false);
  }, 15_000); // 100 checkbox clicks: ~2.5 s alone, past the 5 s default under the full suite's load.

  it('has no axe violations', async () => {
    stub(probe(DISCOVERED));
    const { container } = renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await fillSelfHosted();
    type('Endpoint id', 'ward-ollama');
    await goToStep2();
    await screen.findByText('Connected');
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('AddEndpointWizard — a cloud account', () => {
  it('tests and saves a vendor account with its fields, as the vendor’s first account', async () => {
    const calls = stubProviderFetch({
      session: TENANT_SESSION,
      rows: { [NILAVU]: nilavuTenantRows([]) },
      override: (call) =>
        call.path === '/api/hope/admin/providers/llm/openai/test' ? Response.json({ ok: true, message: 'Connected', probe: 'auth', source: 'request', discoveredModels: ['gpt-4.1'] }) : undefined,
    });
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await screen.findByRole('heading', { level: 1, name: 'Add provider' });
    fireEvent.click(screen.getByRole('radio', { name: /Your own cloud account/ }));
    fireEvent.change(screen.getByLabelText('Cloud vendor'), { target: { value: 'openai' } });
    expect(screen.queryByText('This endpoint will receive raw patient data')).toBeNull();
    type('Name', 'Nilavu OpenAI');
    type('API key', 'hope-test-key');
    await goToStep2();
    await screen.findByText('Connected');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Use gpt-4.1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/ai-providers/openai'));
    const test = calls.find((c) => c.path === '/api/hope/admin/providers/llm/openai/test')!;
    expect(test.body).toMatchObject({ provider: 'openai', apiKey: 'hope-test-key' });
    const row = calls.find((c) => c.method === 'PUT' && c.path === '/api/hope/admin/providers/llm/openai')!;
    expect(row.body).toMatchObject({ provider: 'openai', name: 'Nilavu OpenAI', apiKey: 'hope-test-key', enabled: true });
    expect((row.body as Record<string, unknown>).providerType).toBeUndefined();
  });
});

describe('AddEndpointWizard — a speech cloud vendor (TASK-1185)', () => {
  it('offers Sarvam, Azure Speech and Azure AI Foundry as cloud vendors', async () => {
    stubProviderFetch({ session: TENANT_SESSION, rows: { [NILAVU]: nilavuTenantRows([]) } });
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await screen.findByRole('heading', { level: 1, name: 'Add provider' });
    fireEvent.click(screen.getByRole('radio', { name: /Your own cloud account/ }));
    const vendors = within(screen.getByLabelText('Cloud vendor')).getAllByRole('option').map((option) => (option as HTMLOptionElement).value);
    expect(vendors).toEqual(expect.arrayContaining(['sarvam', 'azure-speech', 'azure-foundry']));
  });

  it('Sarvam offers speech-to-text and text-to-speech only, and saves one sarvam row for each', async () => {
    const calls = stubProviderFetch({
      session: TENANT_SESSION,
      rows: { [NILAVU]: nilavuTenantRows([]) },
      override: (call) =>
        call.path === '/api/hope/admin/providers/stt/sarvam/test' ? Response.json({ ok: true, message: 'Connected', probe: 'auth', source: 'request', discoveredModels: ['saarika:v2.5'] }) : undefined,
    });
    renderWithProviders(<AddEndpointWizard scope={NILAVU_TENANT_SCOPE} />);
    await screen.findByRole('heading', { level: 1, name: 'Add provider' });
    fireEvent.click(screen.getByRole('radio', { name: /Your own cloud account/ }));
    fireEvent.change(screen.getByLabelText('Cloud vendor'), { target: { value: 'sarvam' } });

    const llm = screen.getByRole('checkbox', { name: 'LLM' });
    const stt = screen.getByRole('checkbox', { name: 'Speech-to-text' });
    const tts = screen.getByRole('checkbox', { name: 'Text-to-speech' });
    expect(llm.hasAttribute('disabled')).toBe(true);
    expect(stt.getAttribute('aria-checked') ?? stt.getAttribute('data-state')).toMatch(/true|checked/);
    expect(tts.hasAttribute('disabled')).toBe(false);
    fireEvent.click(tts);

    type('Name', 'BCMCH Sarvam');
    type('Base URL', 'https://sarvam.bcmch.example');
    type('API key', 'hope-test-key');
    await goToStep2();
    await screen.findByText('Connected');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Use saarika:v2.5' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/ai-providers/sarvam'));
    for (const service of ['stt', 'tts']) {
      const row = calls.find((c) => c.method === 'PUT' && c.path === `/api/hope/admin/providers/${service}/sarvam`);
      expect(row?.body).toMatchObject({ provider: 'sarvam', name: 'BCMCH Sarvam', baseUrl: 'https://sarvam.bcmch.example', apiKey: 'hope-test-key', enabled: true });
    }
  });
});
