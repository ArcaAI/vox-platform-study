/**
 * TASK-1166 (AC-F5, D-1) — one built-in provider: boards `AIProviders-Detail`, `-Detail-Models`,
 * `-Detail-Settings`, `-Confirms` (turn off, delete, rotate key). The Runtime tab is lane R's.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { BUILT_IN_ROWS, NILAVU, SYSTEM_TENANT, stubProviderFetch } from '../../__tests__/provider-fixtures.task1166';
import { BuiltInProviderDetail } from '../built-in-provider-detail';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const push = vi.hoisted(() => vi.fn());
const replace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push, replace }) }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
  toast.success.mockReset();
});

const rows = { [SYSTEM_TENANT]: BUILT_IN_ROWS };

describe('header, tabs and Overview (board AIProviders-Detail)', () => {
  it('shows a skeleton while loading', async () => {
    stubProviderFetch({ override: (call) => (call.path.startsWith('/api/hope/admin/providers/') ? new Promise<Response>(() => {}) : undefined) });
    renderWithProviders(<BuiltInProviderDetail id="lmstudio" />);
    expect(await screen.findByTestId('provider-detail-skeleton')).toBeTruthy();
  });

  it('says so when the provider does not exist', async () => {
    stubProviderFetch({ rows });
    renderWithProviders(<BuiltInProviderDetail id="nope" />);
    expect(await screen.findByText('Provider not found')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to Providers' }).getAttribute('href')).toBe('/ai-providers');
  });

  it('opens a built-in by its connection id', async () => {
    stubProviderFetch({ rows });
    renderWithProviders(<BuiltInProviderDetail id={`${SYSTEM_TENANT}:stt:vllm`} />);
    expect(await screen.findByRole('heading', { level: 1, name: /HOPE vLLM/ })).toBeTruthy();
  });

  it('sends a tenant endpoint’s connection id on to that endpoint, with its tenant', async () => {
    stubProviderFetch({
      rows,
      activity: [{ connectionId: 'c-gpu', provider: 'openai-compatible', service: 'llm', slug: 'nilavu-gpu', name: 'Nilavu GPU server', kind: 'tenant', tenantId: NILAVU, tenantName: 'Nilavu Care Hospital', attempts: 3, errors: 0, errorRatePct: 0, p95LatencyMs: 10 }],
    });
    renderWithProviders(<BuiltInProviderDetail id="c-gpu" />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith(`/ai-providers/nilavu-gpu?tenantId=${NILAVU}`));
  });

  it('resolves a legacy engine id and shows the Runtime tab only for types that have one', async () => {
    stubProviderFetch({ rows });
    renderWithProviders(<BuiltInProviderDetail id="lm-studio" />);
    expect(await screen.findByRole('heading', { level: 1, name: /LM Studio \(lab\)/ })).toBeTruthy();
    // TASK-1188 C-3: these fixture rows carry no `limitedToTenants`, so who it is published to is unknown and the
    // header no longer claims "Built-in for all tenants" (asserted with the field in connection-availability.task1188).
    expect(screen.getByText(/LM Studio · Self-hosted/)).toBeTruthy();
    expect(screen.queryByText(/Built-in for all tenants/)).toBeNull();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Overview', 'Models', 'Runtime', 'Activity', 'Settings']);
    cleanup();
    renderWithProviders(<BuiltInProviderDetail id="speech-pool" />);
    await screen.findByRole('heading', { level: 1, name: /Speech pool/ });
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Overview', 'Models', 'Activity', 'Settings']);
  });

  it('shows the connection: address, masked key, capabilities and the raw-patient-data note', async () => {
    stubProviderFetch({ rows });
    const { container } = renderWithProviders(<BuiltInProviderDetail id="lmstudio" />);
    const card = await screen.findByRole('region', { name: 'Connection' });
    expect(within(card).getByText('https://lmstudio.hope.example:1234/v1')).toBeTruthy();
    expect(within(card).getByText('Stored · version 3')).toBeTruthy();
    expect(within(card).getByText(/requests carry raw patient data/)).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Provider alert' }).textContent).toMatch(/Degraded/);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Models tab (board AIProviders-Detail-Models)', () => {
  it('lists registered, missing and discovered models and registers the selected ones', async () => {
    const calls = stubProviderFetch({
      rows,
      discover: {
        ok: true,
        message: 'Connected',
        connectionId: `${SYSTEM_TENANT}:llm:ollama-gpu-2`,
        service: 'llm',
        slug: 'ollama-gpu-2',
        provider: 'openai-compatible',
        providerType: 'ollama',
        models: [
          { id: 'medgemma-7b-q4', status: 'registered', listed: true, modelId: 'm-1' },
          { id: 'bge-old', status: 'registered', listed: false, modelId: 'm-2' },
          { id: 'phi-4', status: 'discovered', listed: true },
        ],
      },
    });
    renderWithProviders(<BuiltInProviderDetail id="ollama-gpu-2" initialTab="models" />);
    const table = await screen.findByRole('table', { name: 'Models on this provider' });
    const row = (id: string) => within(table).getByText(id).closest('tr')!;
    expect(within(row('medgemma-7b-q4')).getByText('Available')).toBeTruthy();
    expect(within(row('bge-old')).getByText('Missing on provider')).toBeTruthy();
    expect(within(row('phi-4')).getByText('Discovered')).toBeTruthy();

    fireEvent.click(within(row('phi-4')).getByRole('checkbox', { name: 'Select phi-4' }));
    const register = screen.getByRole('button', { name: 'Register 1 model' });
    expect((register as HTMLButtonElement).disabled).toBe(true); // Ollama needs a typed context length
    fireEvent.change(within(row('phi-4')).getByLabelText('Context length for phi-4'), { target: { value: '16384' } });
    fireEvent.click(register);
    await waitFor(() => expect(calls.some((call) => call.path.endsWith('/register-from-provider'))).toBe(true));
    expect(calls.find((call) => call.path.endsWith('/register-from-provider'))?.body).toEqual({
      connectionId: `${SYSTEM_TENANT}:llm:ollama-gpu-2`,
      models: [{ wireModelId: 'phi-4', taskType: 'TEXT_GENERATION', contextLength: 16384 }],
    });
  });
});

describe('Models tab — registered context length (F-9)', () => {
  it('shows the context length stored on a registered model', async () => {
    stubProviderFetch({
      rows,
      override: (call) =>
        call.path === '/api/hope/admin/ai-models/catalogue'
          ? Response.json({ providers: [], models: [{ id: 'm-1', capabilities: { contextLength: 32768 } }, { id: 'm-2', capabilities: {} }] })
          : undefined,
      discover: {
        ok: true,
        message: 'Connected',
        connectionId: `${SYSTEM_TENANT}:llm:ollama-gpu-2`,
        service: 'llm',
        slug: 'ollama-gpu-2',
        provider: 'openai-compatible',
        providerType: 'ollama',
        models: [
          { id: 'medgemma-7b-q4', status: 'registered', listed: true, modelId: 'm-1' },
          { id: 'bge-old', status: 'registered', listed: false, modelId: 'm-2' },
        ],
      },
    });
    renderWithProviders(<BuiltInProviderDetail id="ollama-gpu-2" initialTab="models" />);
    const table = await screen.findByRole('table', { name: 'Models on this provider' });
    const row = (id: string) => within(table).getByText(id).closest('tr')!;
    await waitFor(() => expect(within(row('medgemma-7b-q4')).getByText('32,768')).toBeTruthy());
    expect(within(row('bge-old')).queryByText(/\d/)).toBeNull();
  });
});

describe('Settings tab (boards AIProviders-Detail-Settings, AIProviders-Confirms)', () => {
  it('saves edits to every capability row with its version', async () => {
    const calls = stubProviderFetch({ rows });
    renderWithProviders(<BuiltInProviderDetail id="vllm" initialTab="settings" />);
    const name = await screen.findByLabelText('Name');
    expect((screen.getByLabelText('Slug') as HTMLInputElement).readOnly).toBe(true);
    fireEvent.change(name, { target: { value: 'HOPE vLLM (A100)' } });
    fireEvent.change(screen.getByLabelText('Timeout (s)'), { target: { value: '90' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(2));
    const puts = calls.filter((call) => call.method === 'PUT');
    expect(puts.map((call) => call.path)).toEqual(['/api/hope/admin/providers/llm/vllm', '/api/hope/admin/providers/stt/vllm']);
    expect(puts[0]!.body).toMatchObject({ name: 'HOPE vLLM (A100)', timeoutS: 90, expectedVersion: 1 });
    expect(puts[0]!.search.get('tenantId')).toBe(SYSTEM_TENANT);
  });

  it('turns the provider off after a confirm that states the impact', async () => {
    const calls = stubProviderFetch({ rows, activity: [{ connectionId: `${SYSTEM_TENANT}:llm:vllm`, provider: 'vllm', service: 'llm', slug: 'vllm', name: 'HOPE vLLM', kind: 'built-in', tenantId: SYSTEM_TENANT, tenantName: null, attempts: 18442, errors: 3, errorRatePct: 0, p95LatencyMs: 900 }] });
    renderWithProviders(<BuiltInProviderDetail id="vllm" initialTab="settings" />);
    fireEvent.click(await screen.findByRole('switch', { name: 'Serving requests' }));
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(within(dialog).getByText(/18,442 attempts in the last 24 h/)).toBeTruthy());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(2));
    expect(calls.find((call) => call.method === 'PUT')?.body).toMatchObject({ enabled: false });
  });

  it('deletes only after the slug is typed', async () => {
    const calls = stubProviderFetch({ rows });
    renderWithProviders(<BuiltInProviderDetail id="speech-pool" initialTab="settings" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete provider…' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: 'Delete provider' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText(/to confirm/), { target: { value: 'speech-pool' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE')).toBe(true));
    expect(calls.find((call) => call.method === 'DELETE')?.path).toBe('/api/hope/admin/providers/tts/speech-pool');
    await waitFor(() => expect(push).toHaveBeenCalledWith('/ai-providers'));
  });

  it('rotates the key: tests the new key first, then saves it', async () => {
    const calls = stubProviderFetch({ rows });
    renderWithProviders(<BuiltInProviderDetail id="azure" initialTab="settings" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Rotate key…' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('New API key'), { target: { value: 'sk-new' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Test and rotate' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
    const testIndex = calls.findIndex((call) => call.path.endsWith('/azure/test'));
    const putIndex = calls.findIndex((call) => call.method === 'PUT');
    expect(testIndex).toBeGreaterThan(-1);
    expect(testIndex).toBeLessThan(putIndex);
    expect(calls[putIndex]!.body).toMatchObject({ apiKey: 'sk-new' });
  });
});
