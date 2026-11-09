/**
 * TASK-1166 W5-C1-T — the tenant's own endpoint (board `AIProviders-Tenant-Suspended` and the tenant
 * detail it implies): details, raw-patient-data notice, health, HOPE's changes, the suspended state
 * (OD-10: the tenant edits but cannot turn it back on), settings and delete. A built-in opened from
 * the tenant view is a read-only summary with no address or key.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { YourEndpointDetail } from '../your-endpoint-detail';
import {
  NILAVU,
  NILAVU_ACTING_SCOPE,
  NILAVU_ENDPOINT_ROWS,
  NILAVU_TENANT_SCOPE,
  TENANT_SESSION,
  gatewayRefusal,
  nilavuTenantRows,
  providerRow,
  stubProviderFetch,
  type StubOptions,
} from '../../__tests__/provider-fixtures.task1166';
import type { ProviderConnection } from '../../../api/types';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/ai-providers/nilavu-gpu',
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

const GPU = NILAVU_ENDPOINT_ROWS[0]!;
const SUSPENDED_GPU: ProviderConnection = {
  ...GPU,
  governance: {
    state: 'SUSPENDED',
    action: 'SUSPEND',
    reason: 'Returning errors on 38% of attempts since 10:20, and clinical notes were waiting on retries.',
    actorName: 'Meera Iyer',
    at: '2026-11-08T05:35:00Z',
  },
  models: [{ id: 'm1', slug: 'nilavu-gpu-nilavu-med-14b', name: 'nilavu-med-14b', wireModelId: 'nilavu-med-14b', taskType: 'TEXT_GENERATION', capabilities: { contextLength: 32768 } }],
};

function stub(options: Partial<StubOptions> & { own?: ProviderConnection[] } = {}) {
  return stubProviderFetch({ session: TENANT_SESSION, rows: { [NILAVU]: nilavuTenantRows(options.own) }, ...options });
}

function openTab(name: string) {
  const tab = screen.getByRole('tab', { name });
  fireEvent.mouseDown(tab, { button: 0 });
  fireEvent.click(tab);
}

describe('YourEndpointDetail — overview', () => {
  it('shows the header, details, raw-patient-data notice, health and HOPE’s changes', async () => {
    stub({
      summary: { from: 'a', to: 'b', bucketSeconds: 3600, requests: 2000, attempts: 2104, failedRequests: 804, failurePct: 38.2, fallbackServedPct: 1, p95LatencyMs: 9800, buckets: [] },
      actions: [
        { id: 'a1', tenantId: NILAVU, connectionId: GPU.id, connectionSlug: 'nilavu-gpu', service: 'llm', action: 'EDIT', reason: 'Long clinical notes were timing out at 30 s.', actorName: 'Tom Bennett', changedFields: ['timeoutS'], createdAt: '2026-11-06T11:10:00Z' },
      ],
    });
    renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_TENANT_SCOPE} />);

    expect(await screen.findByRole('heading', { level: 1, name: /Nilavu GPU server/ })).toBeDefined();
    expect(screen.getByText('Your endpoint · Custom (OpenAI-compatible) · Self-hosted')).toBeDefined();
    expect(screen.getAllByText('Healthy').length).toBeGreaterThan(0);
    expect(screen.getByText('https://llm.nilavu-care.example/v1')).toBeDefined();
    expect(screen.getByText('This endpoint receives raw patient data')).toBeDefined();
    expect(await screen.findByText('2,104')).toBeDefined();
    expect(screen.getByText('38.2%')).toBeDefined();
    expect(screen.getByText('9.8 s')).toBeDefined();

    const changes = await screen.findByRole('table', { name: 'Changes made by HOPE' });
    expect(within(changes).getByText('Tom Bennett')).toBeDefined();
    expect(within(changes).getByText('Edited: timeoutS')).toBeDefined();
    expect(within(changes).getByText('Long clinical notes were timing out at 30 s.')).toBeDefined();
    expect(screen.queryByText('HOPE suspended this endpoint')).toBeNull();
  });

  it('Test connection probes the stored endpoint and says what happened', async () => {
    const calls = stub();
    renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_TENANT_SCOPE} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const test = calls.find((c) => c.path === '/api/hope/admin/providers/llm/nilavu-gpu/test')!;
    expect(test.method).toBe('POST');
    expect(test.body).toEqual({});
    expect(test.search.get('tenantId')).toBe(NILAVU);
  });

  it('shows a skeleton while loading, and an Empty with a way back when the id is unknown', async () => {
    stubProviderFetch({ session: TENANT_SESSION, override: () => new Promise<Response>(() => {}) });
    const { unmount } = renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_TENANT_SCOPE} />);
    expect(screen.getByTestId('endpoint-detail-skeleton')).toBeDefined();
    unmount();
    vi.unstubAllGlobals();

    stub();
    renderWithProviders(<YourEndpointDetail id="nope" scope={NILAVU_TENANT_SCOPE} />);
    expect(await screen.findByText('Endpoint not found')).toBeDefined();
    expect(screen.getByRole('link', { name: 'Back to Providers' }).getAttribute('href')).toBe('/ai-providers');
  });

  it('says so when the providers cannot be read', async () => {
    stub({ listStatus: 500 });
    renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_TENANT_SCOPE} />);
    expect(await screen.findByText('Couldn’t load this endpoint')).toBeDefined();
  });

  it('shows the “Acting on” banner when a platform admin works as the tenant', async () => {
    stubProviderFetch({ rows: { [NILAVU]: nilavuTenantRows() } });
    renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_ACTING_SCOPE} />);
    expect(await screen.findByText(/own provider connections/)).toBeDefined();
  });

  it('has no axe violations', async () => {
    stub();
    const { container } = renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_TENANT_SCOPE} />);
    await screen.findByRole('heading', { level: 1, name: /Nilavu GPU server/ });
    await screen.findByRole('table', { name: 'Changes made by HOPE' }).catch(() => undefined);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('YourEndpointDetail — suspended by HOPE (OD-10)', () => {
  it('shows who suspended it, when, why, what it means and what to do; the tenant cannot turn it back on', async () => {
    stub({ own: [SUSPENDED_GPU, NILAVU_ENDPOINT_ROWS[1]!] });
    renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_TENANT_SCOPE} />);

    const block = await screen.findByRole('region', { name: 'HOPE suspended this endpoint' });
    expect(within(block).getByText('Meera Iyer')).toBeDefined();
    expect(within(block).getByText(/Returning errors on 38% of attempts/)).toBeDefined();
    expect(within(block).getByText('What this means')).toBeDefined();
    expect(within(block).getByText('What to do')).toBeDefined();
    expect(within(block).getByText(/Contact HOPE support/)).toBeDefined();
    expect(screen.getAllByText('Suspended').length).toBeGreaterThan(0);

    openTab('Settings');
    const toggle = await screen.findByRole('switch', { name: 'Use this endpoint' });
    expect(toggle.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('Only HOPE can lift the suspension.')).toBeDefined();
    // Editing still works.
    expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a 409 CONNECTION_SUSPENDED on turning it on is said plainly', async () => {
    const off = { ...GPU, enabled: false };
    stub({
      own: [off],
      override: (call) =>
        call.method === 'PUT' && call.path === '/api/hope/admin/providers/llm/nilavu-gpu'
          ? gatewayRefusal(409, { code: 'CONNECTION_SUSPENDED', message: 'The platform suspended this endpoint.' })
          : undefined,
    });
    renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_TENANT_SCOPE} initialTab="settings" />);
    const toggle = await screen.findByRole('switch', { name: 'Use this endpoint' });
    fireEvent.click(toggle);
    expect(await screen.findByText('HOPE has suspended this endpoint, so it can’t be turned on. Only HOPE can lift the suspension.')).toBeDefined();
  });

  it('has no axe violations', async () => {
    stub({ own: [SUSPENDED_GPU] });
    const { container } = renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_TENANT_SCOPE} />);
    await screen.findByRole('region', { name: 'HOPE suspended this endpoint' });
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('YourEndpointDetail — models, activity, settings', () => {
  it('Models lists the declared models', async () => {
    stub({ own: [{ ...GPU, models: SUSPENDED_GPU.models }] });
    renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_TENANT_SCOPE} initialTab="models" />);
    expect((await screen.findAllByDisplayValue('nilavu-med-14b')).length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { level: 2, name: 'LLM' })).toBeDefined();
  });

  // TASK-1150 on the redesigned detail: "Derive from provider" fills from the ids the last
  // Test connection listed. Without the probe result the button stays disabled for good.
  it('Test connection hands its model listing to the Models tab, so Derive from provider works', async () => {
    stub({
      override: (call) =>
        call.method === 'POST' && call.path === '/api/hope/admin/providers/llm/nilavu-gpu/test'
          ? Response.json({ ok: true, message: 'Connected', probe: 'auth', source: 'request', discoveredModels: ['vendor/a', 'vendor/b', 'vendor/c'] })
          : undefined,
    });
    renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_TENANT_SCOPE} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    openTab('Models');
    expect(await screen.findByText('3 listed by provider')).toBeDefined();
    const derive = screen.getByRole('button', { name: 'Derive from provider for LLM' }) as HTMLButtonElement;
    expect(derive.disabled).toBe(false);
  });

  it('Activity links to Inference activity for this endpoint', async () => {
    stub();
    renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_TENANT_SCOPE} initialTab="activity" />);
    const link = await screen.findByRole('link', { name: 'Open Inference activity' });
    expect(link.getAttribute('href')).toBe('/ai-activity?provider=openai-compatible');
  });

  it('Edit opens Settings; saving sends the changes with the row’s version', async () => {
    const calls = stub();
    renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_TENANT_SCOPE} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const name = await screen.findByLabelText('Name');
    fireEvent.change(name, { target: { value: 'Nilavu GPU (ward)' } });
    fireEvent.change(screen.getByLabelText('Timeout (seconds)'), { target: { value: '90' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const put = calls.find((c) => c.method === 'PUT' && c.path === '/api/hope/admin/providers/llm/nilavu-gpu')!;
    expect(put.body).toEqual({ name: 'Nilavu GPU (ward)', baseUrl: 'https://llm.nilavu-care.example/v1', timeoutS: 90, expectedVersion: 1 });
  });

  it('replacing the key sends only the new key', async () => {
    const calls = stub();
    renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_TENANT_SCOPE} initialTab="settings" />);
    fireEvent.change(await screen.findByLabelText('New API key'), { target: { value: 'hope-rotated-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Replace key' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ apiKey: 'hope-rotated-key', expectedVersion: 1 });
  });

  it('delete asks for the typed name, states what is removed, then deletes every row', async () => {
    const calls = stub();
    renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_TENANT_SCOPE} initialTab="settings" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete endpoint' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/1 capability \(LLM\)/)).toBeDefined();
    const confirm = within(dialog).getByRole('button', { name: 'Delete' });
    expect(confirm.hasAttribute('disabled')).toBe(true);
    fireEvent.change(within(dialog).getByLabelText(/Type Nilavu GPU server to confirm/), { target: { value: 'Nilavu GPU server' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/ai-providers'));
    const del = calls.find((c) => c.method === 'DELETE')!;
    expect(del.path).toBe('/api/hope/admin/providers/llm/nilavu-gpu');
    expect(del.search.get('reason')).toBeNull();
    expect(toast.success).toHaveBeenCalled();
  });

  it('a platform admin acting as the tenant must give a reason to edit', async () => {
    const calls = stubProviderFetch({ rows: { [NILAVU]: nilavuTenantRows() } });
    renderWithProviders(<YourEndpointDetail id="nilavu-gpu" scope={NILAVU_ACTING_SCOPE} initialTab="settings" />);
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Nilavu GPU (ward)' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Write at least 10 characters.')).toBeDefined();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Renamed at the hospital’s request.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toMatchObject({ reason: 'Renamed at the hospital’s request.' }));
  });
});

describe('YourEndpointDetail — a built-in, read-only', () => {
  it('shows name, type, capabilities, status and models, with no address, key or edit control', async () => {
    stub();
    renderWithProviders(<YourEndpointDetail id="vllm" scope={NILAVU_TENANT_SCOPE} />);
    expect(await screen.findByRole('heading', { level: 1, name: /HOPE vLLM/ })).toBeDefined();
    expect(screen.getByText('Built-in · HOPE vLLM · Self-hosted')).toBeDefined();
    expect(screen.getByText('LLM, Speech-to-text')).toBeDefined();
    expect(document.body.textContent).not.toMatch(/hope\.example|Stored/);
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Settings' })).toBeNull();
  });

  it('has no axe violations', async () => {
    stub({ own: [providerRow({ tenantId: NILAVU, slug: 'x-1', name: 'X' })] });
    const { container } = renderWithProviders(<YourEndpointDetail id="vllm" scope={NILAVU_TENANT_SCOPE} />);
    await screen.findByRole('heading', { level: 1, name: /HOPE vLLM/ });
    expect(await axe(container)).toHaveNoViolations();
  });
});
