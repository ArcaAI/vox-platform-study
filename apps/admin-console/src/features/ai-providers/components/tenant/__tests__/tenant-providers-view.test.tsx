/**
 * TASK-1166 W5-C1-T — the tenant admin's Providers list (boards `AIProviders-Tenant`,
 * `AIProviders-Tenant-Endpoints`): Built-in · Your providers, the per-tenant "Use for" switch on a
 * built-in self-hosted provider (OD-11), and no address or key for any built-in.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { TenantProvidersView } from '../tenant-providers-view';
import {
  NILAVU,
  NILAVU_ACTING_SCOPE,
  NILAVU_TENANT_SCOPE,
  TENANT_SESSION,
  nilavuTenantRows,
  stubProviderFetch,
} from '../../__tests__/provider-fixtures.task1166';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/ai-providers',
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

function openTab(name: RegExp) {
  const tab = screen.getByRole('tab', { name });
  fireEvent.mouseDown(tab, { button: 0 });
  fireEvent.click(tab);
}

describe('TenantProvidersView — header and tabs', () => {
  it('shows the title, the two actions and both tabs with counts', async () => {
    stubProviderFetch({ session: TENANT_SESSION, rows: { [NILAVU]: nilavuTenantRows() } });
    renderWithProviders(<TenantProvidersView scope={NILAVU_TENANT_SCOPE} />);

    expect(screen.getByRole('heading', { level: 1, name: 'Providers' })).toBeDefined();
    expect(screen.getByRole('link', { name: 'Task defaults' }).getAttribute('href')).toBe('/task-defaults');
    expect(screen.getByRole('link', { name: 'Add provider' }).getAttribute('href')).toBe('/ai-providers/new');
    await waitFor(() => expect(screen.getByRole('tab', { name: /Built-in\s*6/ })).toBeDefined());
    expect(screen.getByRole('tab', { name: /Your providers\s*2/ })).toBeDefined();
    // No "Acting on" banner for the tenant's own admin.
    expect(screen.queryByText(/Acting on/)).toBeNull();
  });

  it('shows a skeleton shaped like the table while loading', () => {
    stubProviderFetch({ session: TENANT_SESSION, override: () => new Promise<Response>(() => {}) });
    renderWithProviders(<TenantProvidersView scope={NILAVU_TENANT_SCOPE} />);
    expect(screen.getByTestId('tenant-providers-skeleton')).toBeDefined();
  });

  it('says so, with a retry, when the providers cannot be read', async () => {
    stubProviderFetch({ session: TENANT_SESSION, rows: { [NILAVU]: nilavuTenantRows() }, listStatus: 500 });
    renderWithProviders(<TenantProvidersView scope={NILAVU_TENANT_SCOPE} />);
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('Couldn’t load your providers')).toBeDefined();
    expect(within(alert).getByRole('button', { name: /Retry/ })).toBeDefined();
  });

  it('shows the “Acting on” banner when a platform admin works as the tenant', async () => {
    stubProviderFetch({ rows: { [NILAVU]: nilavuTenantRows() } });
    renderWithProviders(<TenantProvidersView scope={NILAVU_ACTING_SCOPE} />);
    expect(await screen.findByText(/own provider connections/)).toBeDefined();
    expect(screen.getByText('«Nilavu Care Hospital»')).toBeDefined();
  });
});

describe('TenantProvidersView — Built-in tab', () => {
  it('lists built-ins by name, type, kind, capabilities, status and models, never an address or key', async () => {
    stubProviderFetch({ session: TENANT_SESSION, rows: { [NILAVU]: nilavuTenantRows() } });
    renderWithProviders(<TenantProvidersView scope={NILAVU_TENANT_SCOPE} />);

    const table = await screen.findByRole('table', { name: 'Built-in providers' });
    const vllm = within(table).getByText('HOPE vLLM', { selector: 'p' }).closest('tr') as HTMLElement;
    expect(within(vllm).getByText('HOPE vLLM · Self-hosted')).toBeDefined();
    expect(within(vllm).getByText('LLM, Speech-to-text')).toBeDefined();
    expect(within(vllm).getByText('Healthy')).toBeDefined();

    const ollama = within(table).getByText('Ollama (GPU-2)').closest('tr') as HTMLElement;
    expect(within(ollama).getByText('Unreachable')).toBeDefined();
    expect(within(ollama).getByText('2 models')).toBeDefined();

    expect(table.textContent).not.toMatch(/hope\.example|https?:\/\//);
    expect(within(table).queryByText(/Stored|key/i)).toBeNull();
    expect(screen.getByText('Included for your hospital')).toBeDefined();
    expect(screen.getByText('Self-hosted built-in')).toBeDefined();
    expect(screen.getByText('Cloud built-in')).toBeDefined();
  });

  it('shows a built-in whose capabilities disagree as Degraded per capability, with no host (N-2)', async () => {
    const rows = nilavuTenantRows().map((r) => (r.provider === 'vllm' && r.service === 'llm' ? { ...r, healthStatus: 'UNREACHABLE' as const } : r));
    stubProviderFetch({ session: TENANT_SESSION, rows: { [NILAVU]: rows } });
    renderWithProviders(<TenantProvidersView scope={NILAVU_TENANT_SCOPE} />);

    const table = await screen.findByRole('table', { name: 'Built-in providers' });
    const vllm = within(table).getByText('HOPE vLLM', { selector: 'p' }).closest('tr') as HTMLElement;
    expect(within(vllm).getByText('Degraded')).toBeDefined();
    expect(within(vllm).queryByText('Unreachable')).toBeNull();
    expect(within(vllm).getByText('LLM unreachable, Speech-to-text healthy')).toBeDefined();
    expect(table.textContent).not.toMatch(/hope\.example|https?:\/\//);
  });

  it('a cloud built-in the tenant replaced says so and links to the tenant’s own endpoint', async () => {
    stubProviderFetch({ session: TENANT_SESSION, rows: { [NILAVU]: nilavuTenantRows() } });
    renderWithProviders(<TenantProvidersView scope={NILAVU_TENANT_SCOPE} />);

    const table = await screen.findByRole('table', { name: 'Built-in providers' });
    const azure = within(table).getByText('Azure OpenAI', { selector: 'p' }).closest('tr') as HTMLElement;
    expect(within(azure).getByText(/Replaced by your provider/)).toBeDefined();
    expect(within(azure).getByRole('link', { name: 'Nilavu Azure' }).getAttribute('href')).toBe('/ai-providers/azure');
    expect(within(azure).queryByRole('switch')).toBeNull();
  });

  it('a cloud built-in the tenant has no row for shows its platform-default resolution', async () => {
    stubProviderFetch({
      session: TENANT_SESSION,
      rows: { [NILAVU]: nilavuTenantRows() },
      override: (call) =>
        call.path === '/api/hope/admin/providers/llm/platform-defaults'
          ? Response.json({ service: 'llm', tenantId: NILAVU, entitled: false, connections: [{ provider: 'anthropic', resolution: 'not-entitled' }] })
          : undefined,
    });
    renderWithProviders(<TenantProvidersView scope={NILAVU_TENANT_SCOPE} />);

    const table = await screen.findByRole('table', { name: 'Built-in providers' });
    const anthropic = within(table).getByText('Anthropic', { selector: 'p' }).closest('tr') as HTMLElement;
    await waitFor(() => expect(within(anthropic).getByText('Not enabled for your hospital')).toBeDefined());
  });

  it('turning a built-in self-hosted provider off asks first, states the impact, then calls the opt-out API for each capability', async () => {
    const calls = stubProviderFetch({ session: TENANT_SESSION, rows: { [NILAVU]: nilavuTenantRows() } });
    renderWithProviders(<TenantProvidersView scope={NILAVU_TENANT_SCOPE} />);

    const toggle = await screen.findByRole('switch', { name: 'Use HOPE vLLM for Nilavu Care Hospital' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(false));
    fireEvent.click(toggle);

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Turn off HOPE vLLM for Nilavu Care Hospital?')).toBeDefined();
    expect(within(dialog).getByText(/2 capabilities \(LLM, Speech-to-text\)/)).toBeDefined();
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'PUT' && c.path === '/api/hope/admin/ai-models/opt-outs')).toHaveLength(2));
    const bodies = calls.filter((c) => c.method === 'PUT').map((c) => c.body);
    expect(bodies).toEqual(
      expect.arrayContaining([
        { connectionId: '00000000-0000-0000-0000-000000000000:llm:vllm', optedOut: true },
        { connectionId: '00000000-0000-0000-0000-000000000000:stt:vllm', optedOut: true },
      ]),
    );
    expect(calls.find((c) => c.method === 'PUT')!.search.get('tenantId')).toBe(NILAVU);
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('an opted-out provider shows Off and turns back on without a confirm', async () => {
    const calls = stubProviderFetch({
      session: TENANT_SESSION,
      rows: { [NILAVU]: nilavuTenantRows() },
      optOuts: [{ connectionId: '00000000-0000-0000-0000-000000000000:llm:ollama-gpu-2' }],
    });
    renderWithProviders(<TenantProvidersView scope={NILAVU_TENANT_SCOPE} />);

    const toggle = await screen.findByRole('switch', { name: 'Use Ollama (GPU-2) for Nilavu Care Hospital' });
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(false));
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ connectionId: '00000000-0000-0000-0000-000000000000:llm:ollama-gpu-2', optedOut: false }),
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('locks the switch for a platform admin acting as the tenant, and says who can switch it (W2 answers 403)', async () => {
    const calls = stubProviderFetch({ rows: { [NILAVU]: nilavuTenantRows() } });
    renderWithProviders(<TenantProvidersView scope={NILAVU_ACTING_SCOPE} />);
    const toggle = await screen.findByRole('switch', { name: 'Use HOPE vLLM for Nilavu Care Hospital' });
    expect(toggle.hasAttribute('disabled')).toBe(true);
    expect(screen.getAllByText('Only Nilavu Care Hospital’s admins can switch this').length).toBeGreaterThan(0);
    // F-11: the helper wraps under the switch instead of clipping at a narrow width.
    expect(screen.getAllByText('Only Nilavu Care Hospital’s admins can switch this')[0]!.parentElement!.className).toContain('flex-wrap');
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('has no axe violations', async () => {
    stubProviderFetch({ session: TENANT_SESSION, rows: { [NILAVU]: nilavuTenantRows() } });
    const { container } = renderWithProviders(<TenantProvidersView scope={NILAVU_TENANT_SCOPE} />);
    await screen.findByRole('table', { name: 'Built-in providers' });
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('TenantProvidersView — Your providers tab', () => {
  it('lists the tenant’s endpoints with host or masked key, patient data, status and the last 24 h', async () => {
    stubProviderFetch({
      session: TENANT_SESSION,
      rows: { [NILAVU]: nilavuTenantRows() },
      activity: [
        { connectionId: `${NILAVU}:llm:nilavu-gpu`, provider: 'openai-compatible', service: 'llm', slug: 'nilavu-gpu', name: 'Nilavu GPU server', kind: 'tenant', tenantId: NILAVU, tenantName: null, attempts: 4812, errors: 29, errorRatePct: 0.6, p95LatencyMs: 1200 },
      ],
    });
    renderWithProviders(<TenantProvidersView scope={NILAVU_TENANT_SCOPE} />);
    await screen.findByRole('tab', { name: /Your providers\s*2/ });
    openTab(/Your providers/);

    expect(await screen.findByText('Self-hosted endpoints receive raw patient data')).toBeDefined();
    const table = screen.getByRole('table', { name: 'Your providers' });
    const gpu = within(table).getByText('Nilavu GPU server').closest('tr') as HTMLElement;
    expect(within(gpu).getByText('llm.nilavu-care.example')).toBeDefined();
    expect(within(gpu).getByText('Raw')).toBeDefined();
    expect(within(gpu).getByText('not pseudonymized')).toBeDefined();
    await waitFor(() => expect(within(gpu).getByText('4,812 attempts')).toBeDefined());
    expect(within(gpu).getByText('0.6% failed')).toBeDefined();
    expect(within(gpu).getByRole('link', { name: 'Open Nilavu GPU server' }).getAttribute('href')).toBe('/ai-providers/nilavu-gpu');

    const azure = within(table).getByText('Nilavu Azure').closest('tr') as HTMLElement;
    expect(within(azure).getByText('Key: Stored · version 2')).toBeDefined();
    expect(within(azure).getByText('Pseudonymized')).toBeDefined();
    expect(within(azure).getByText('No attempts')).toBeDefined();
  });

  it('shows the empty state with the two ways to add an endpoint', async () => {
    stubProviderFetch({ session: TENANT_SESSION, rows: { [NILAVU]: nilavuTenantRows([]) } });
    renderWithProviders(<TenantProvidersView scope={NILAVU_TENANT_SCOPE} />);
    await screen.findByRole('tab', { name: /Your providers\s*0/ });
    openTab(/Your providers/);

    expect(await screen.findByText('No providers yet')).toBeDefined();
    expect(screen.getByText('Your own model server')).toBeDefined();
    expect(screen.getByText('Your own cloud account')).toBeDefined();
    expect(screen.queryByRole('table', { name: 'Your providers' })).toBeNull();
  });

  it('has no axe violations', async () => {
    stubProviderFetch({ session: TENANT_SESSION, rows: { [NILAVU]: nilavuTenantRows() } });
    const { container } = renderWithProviders(<TenantProvidersView scope={NILAVU_TENANT_SCOPE} />);
    await screen.findByRole('tab', { name: /Your providers\s*2/ });
    openTab(/Your providers/);
    await screen.findByRole('table', { name: 'Your providers' });
    expect(await axe(container)).toHaveNoViolations();
  });
});
