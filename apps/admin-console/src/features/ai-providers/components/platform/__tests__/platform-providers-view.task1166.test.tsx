/**
 * TASK-1166 (D-1, D-2, AC-F5/F6) — the platform Providers list: boards `AIProviders` (Built-in tab)
 * and `AIProviders-TenantEndpoints`.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { BUILT_IN_ROWS, KAYAL, NILAVU, SYSTEM_TENANT, stubProviderFetch } from '../../__tests__/provider-fixtures.task1166';
import { PlatformProvidersView } from '../platform-providers-view';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  toast.success.mockReset();
  toast.error.mockReset();
});

const TENANT_ACTIVITY = [
  { connectionId: 'c-gpu', provider: 'openai-compatible', service: 'llm', slug: 'nilavu-gpu', name: 'Nilavu GPU server', kind: 'tenant', tenantId: NILAVU, tenantName: 'Nilavu Care Hospital', attempts: 4812, errors: 29, errorRatePct: 0.6, p95LatencyMs: 1900 },
  { connectionId: 'c-kayal', provider: 'openai-compatible', service: 'llm', slug: 'kayal-ollama', name: 'Kayal Ollama', kind: 'tenant', tenantId: KAYAL, tenantName: 'Kayal Health Network', attempts: 2306, errors: 180, errorRatePct: 7.8, p95LatencyMs: 6100 },
  { connectionId: 'c-vllm', provider: 'vllm', service: 'llm', slug: 'vllm', name: 'HOPE vLLM', kind: 'built-in', tenantId: SYSTEM_TENANT, tenantName: null, attempts: 18442, errors: 12, errorRatePct: 0.1, p95LatencyMs: 900 },
];

function renderView(search = '') {
  return renderWithProviders(<PlatformProvidersView />, { searchParams: search });
}

describe('Built-in tab (board AIProviders)', () => {
  it('shows a table-shaped skeleton while the providers load', async () => {
    stubProviderFetch({ override: (call) => (call.path.startsWith('/api/hope/admin/providers/') ? new Promise<Response>(() => {}) : undefined) });
    renderView();
    expect(await screen.findAllByTestId('provider-row-skeleton')).not.toHaveLength(0);
  });

  it('lists one row per provider, grouped across capabilities, with type, kind, host and status', async () => {
    stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS }, activity: TENANT_ACTIVITY });
    renderView();
    const table = await screen.findByRole('table', { name: 'Built-in providers' });
    const vllm = within(table).getByRole('link', { name: 'HOPE vLLM' }).closest('tr')!;
    expect(within(vllm).getByText('HOPE vLLM · Self-hosted')).toBeTruthy();
    expect(within(vllm).getByText('LLM')).toBeTruthy();
    expect(within(vllm).getByText('Speech-to-text')).toBeTruthy();
    expect(within(vllm).getByText('vllm.hope.example')).toBeTruthy();
    expect(within(vllm).getByText('Healthy')).toBeTruthy();
    expect(within(vllm).getByText('18,442')).toBeTruthy();
    expect(within(table).getByRole('link', { name: 'HOPE vLLM' }).getAttribute('href')).toBe('/ai-providers/vllm');

    const lmStudio = within(table).getByRole('link', { name: 'LM Studio (lab)' }).closest('tr')!;
    expect(within(lmStudio).getByText('LM Studio · Self-hosted')).toBeTruthy();
    expect(within(lmStudio).getByText('Degraded')).toBeTruthy();

    const azure = within(table).getByRole('link', { name: 'Azure OpenAI' }).closest('tr')!;
    expect(within(azure).getByText('Azure OpenAI · Cloud')).toBeTruthy();
    expect(within(azure).getByText('Vendor endpoint')).toBeTruthy();

    expect(screen.getByText('6 of 6')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Built-in/ }).textContent).toContain('6');
  });

  it('names an unreachable provider in the status banner and links to it', async () => {
    stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS } });
    renderView();
    const banner = await screen.findByRole('status', { name: 'Provider alert' });
    expect(within(banner).getByText(/Ollama \(GPU-2\) is not answering/)).toBeTruthy();
    expect(within(banner).getByRole('link', { name: 'Open Ollama (GPU-2)' }).getAttribute('href')).toBe('/ai-providers/ollama-gpu-2');
  });

  it('filters by search text and by kind', async () => {
    stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS } });
    renderView();
    const table = await screen.findByRole('table', { name: 'Built-in providers' });
    fireEvent.change(screen.getByLabelText('Search providers'), { target: { value: 'lab' } });
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(1);
    expect(screen.getByText('1 of 6')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Search providers'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'cloud' } });
    expect(within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('link')[0]!.textContent)).toEqual(['Azure OpenAI', 'Anthropic']);
  });

  it('says so when a filter matches nothing', async () => {
    stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS } });
    renderView();
    await screen.findByRole('table', { name: 'Built-in providers' });
    fireEvent.change(screen.getByLabelText('Search providers'), { target: { value: 'zzz' } });
    expect(screen.getByText('No provider matches these filters')).toBeTruthy();
  });

  it('shows the empty state with Register provider when nothing is registered', async () => {
    stubProviderFetch({ rows: { [SYSTEM_TENANT]: [] } });
    renderView();
    expect(await screen.findByText('No built-in providers yet')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Register provider' })[0]!.getAttribute('href')).toBe('/ai-providers/new');
  });

  it('shows an error with Try again when the list fails', async () => {
    stubProviderFetch({ listStatus: 500 });
    renderView();
    expect(await screen.findByText('Providers didn’t load')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('has no axe violations', async () => {
    stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS } });
    const { container } = renderView();
    await screen.findByRole('table', { name: 'Built-in providers' });
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Tenant endpoints tab (board AIProviders-TenantEndpoints, D-2)', () => {
  it('lists every tenant endpoint with its tenant, figures and a link carrying the tenant', async () => {
    stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS }, activity: TENANT_ACTIVITY });
    renderView('?tab=tenant-endpoints');
    const table = await screen.findByRole('table', { name: 'Tenant endpoints' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    const nilavu = within(table).getByRole('link', { name: 'Nilavu GPU server' }).closest('tr')!;
    expect(within(nilavu).getByText('Nilavu Care Hospital')).toBeTruthy();
    expect(within(nilavu).getByText('4,812')).toBeTruthy();
    expect(within(nilavu).getByText('0.6%')).toBeTruthy();
    expect(within(table).getByRole('link', { name: 'Nilavu GPU server' }).getAttribute('href')).toBe(`/ai-providers/nilavu-gpu?tenantId=${NILAVU}`);
    expect(screen.getByText(/You act on the tenant’s behalf/)).toBeTruthy();
  });

  it('F-13: has a Status column, and the footnote does not claim every listed endpoint served requests', async () => {
    const idle = { connectionId: 'c-idle', provider: 'openai-compatible', service: 'llm', slug: 'idle-gpu', name: 'Idle GPU', kind: 'tenant', tenantId: KAYAL, tenantName: 'Kayal Health Network', attempts: 0, errors: 0, errorRatePct: 0, p95LatencyMs: null };
    stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS }, activity: [...TENANT_ACTIVITY, idle] });
    renderView('?tab=tenant-endpoints');
    const table = await screen.findByRole('table', { name: 'Tenant endpoints' });
    expect(within(table).getByRole('columnheader', { name: 'Status' })).toBeTruthy();
    expect(within(within(table).getByRole('link', { name: 'Nilavu GPU server' }).closest('tr')!).getByText('Serving')).toBeTruthy();
    expect(within(within(table).getByRole('link', { name: 'Idle GPU' }).closest('tr')!).getByText('No requests in 24 h')).toBeTruthy();
    expect(screen.queryByText(/served requests in the last 7 days/)).toBeNull();
    expect(screen.getByText(/seen in the last 7 days/)).toBeTruthy();
  });

  it('suspends with a required reason, naming the impact in numbers', async () => {
    const calls = stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS }, activity: TENANT_ACTIVITY });
    renderView('?tab=tenant-endpoints');
    const table = await screen.findByRole('table', { name: 'Tenant endpoints' });
    const kayal = within(table).getByRole('link', { name: 'Kayal Ollama' }).closest('tr')!;
    fireEvent.click(within(kayal).getByRole('button', { name: 'Suspend Kayal Ollama' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Acting on: Kayal Health Network')).toBeTruthy();
    expect(within(dialog).getByText(/2,306 attempts in the last 24 h/)).toBeTruthy();
    const confirm = within(dialog).getByRole('button', { name: 'Suspend endpoint' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(within(dialog).getByText('Enter a reason to suspend')).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText('Reason (required)'), { target: { value: 'short' } });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Reason (required)'), { target: { value: 'Timeouts on 8% of attempts since 11:40' } });
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(confirm);

    await waitFor(() => expect(calls.some((call) => call.method === 'POST' && call.path.endsWith('/kayal-ollama/suspend'))).toBe(true));
    const post = calls.find((call) => call.path.endsWith('/kayal-ollama/suspend'))!;
    expect(post.path).toBe('/api/hope/admin/providers/llm/kayal-ollama/suspend');
    expect(post.search.get('tenantId')).toBe(KAYAL);
    expect(post.body).toEqual({ reason: 'Timeouts on 8% of attempts since 11:40' });
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
  });

  it('deletes only after a reason and the typed endpoint name', async () => {
    const calls = stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS }, activity: TENANT_ACTIVITY });
    renderView('?tab=tenant-endpoints');
    const table = await screen.findByRole('table', { name: 'Tenant endpoints' });
    const nilavu = within(table).getByRole('link', { name: 'Nilavu GPU server' }).closest('tr')!;
    fireEvent.click(within(nilavu).getByRole('button', { name: 'Delete Nilavu GPU server' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.change(within(dialog).getByLabelText('Reason (required)'), { target: { value: 'Tenant asked us to remove it' } });
    const confirm = within(dialog).getByRole('button', { name: 'Delete endpoint' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText(/to confirm/), { target: { value: 'Nilavu GPU server' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE')).toBe(true));
    const del = calls.find((call) => call.method === 'DELETE')!;
    expect(del.path).toBe('/api/hope/admin/providers/llm/nilavu-gpu');
    expect(del.search.get('tenantId')).toBe(NILAVU);
    expect(del.search.get('reason')).toBe('Tenant asked us to remove it');
  });

  it('shows the empty state when no tenant endpoint served requests', async () => {
    stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS }, activity: [] });
    renderView('?tab=tenant-endpoints');
    expect(await screen.findByText('No tenant endpoints in the last 7 days')).toBeTruthy();
  });
});
