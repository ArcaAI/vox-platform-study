/**
 * TASK-1166 (D-2, AC-E1…E5) — a platform admin opens a tenant's endpoint: board
 * `AIProviders-TenantEndpoint`, with the confirms from `AIProviders-Confirms`.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { NILAVU, NILAVU_ENDPOINT_ROWS, providerRow, stubProviderFetch } from '../../__tests__/provider-fixtures.task1166';
import { TenantEndpointDetail } from '../tenant-endpoint-detail';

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

const ACTIONS = [
  {
    id: 'a-1',
    tenantId: NILAVU,
    connectionId: 'c',
    connectionSlug: 'nilavu-gpu',
    service: 'llm',
    action: 'EDIT',
    reason: 'Long clinical notes were timing out.',
    actorName: 'Meera Iyer',
    changedFields: ['timeoutS'],
    createdAt: '2026-10-21T04:42:00Z',
  },
];

describe('TenantEndpointDetail (board AIProviders-TenantEndpoint)', () => {
  it('shows a skeleton while loading', async () => {
    stubProviderFetch({ override: (call) => (call.path.startsWith('/api/hope/admin/providers/') ? new Promise<Response>(() => {}) : undefined) });
    renderWithProviders(<TenantEndpointDetail id="nilavu-gpu" tenantId={NILAVU} />);
    expect(await screen.findByTestId('provider-detail-skeleton')).toBeTruthy();
  });

  it('says so when the tenant holds no such endpoint', async () => {
    stubProviderFetch({ rows: { [NILAVU]: NILAVU_ENDPOINT_ROWS } });
    renderWithProviders(<TenantEndpointDetail id="nope" tenantId={NILAVU} />);
    expect(await screen.findByText('Provider not found')).toBeTruthy();
  });

  it('acts on the tenant visibly: Acting-on banner, raw-patient-data notice, endpoint and platform actions', async () => {
    stubProviderFetch({ rows: { [NILAVU]: NILAVU_ENDPOINT_ROWS }, actions: ACTIONS });
    const { container } = renderWithProviders(<TenantEndpointDetail id="nilavu-gpu" tenantId={NILAVU} />);
    expect(await screen.findByRole('heading', { level: 1, name: /Nilavu GPU server/ })).toBeTruthy();
    const banner = await screen.findByRole('note', { name: 'Acting on Nilavu Care Hospital' });
    expect(banner.textContent).toMatch(/Every change needs a reason/);
    expect(within(banner).getByRole('link', { name: 'Back to all tenant providers' }).getAttribute('href')).toBe('/ai-providers?tab=tenant-endpoints');
    expect(screen.getByText(/This endpoint receives raw patient data with no pseudonymization/)).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Endpoint' })).getByText('https://llm.nilavu-care.example/v1')).toBeTruthy();
    const history = await screen.findByRole('region', { name: 'Platform actions on this endpoint' });
    expect(within(history).getByText(/Long clinical notes were timing out/)).toBeTruthy();
    expect(within(history).getByText(/Meera Iyer/)).toBeTruthy();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('suspends with a reason, for the endpoint’s tenant', async () => {
    const calls = stubProviderFetch({ rows: { [NILAVU]: NILAVU_ENDPOINT_ROWS } });
    renderWithProviders(<TenantEndpointDetail id="nilavu-gpu" tenantId={NILAVU} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Suspend…' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.change(within(dialog).getByLabelText('Reason (required)'), { target: { value: 'Errors on 38% of attempts since 10:20' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Suspend endpoint' }));
    await waitFor(() => expect(calls.some((call) => call.path.endsWith('/nilavu-gpu/suspend'))).toBe(true));
    expect(calls.find((call) => call.path.endsWith('/suspend'))?.search.get('tenantId')).toBe(NILAVU);
  });

  it('edits with a required reason and sends it with the change', async () => {
    const calls = stubProviderFetch({ rows: { [NILAVU]: NILAVU_ENDPOINT_ROWS } });
    renderWithProviders(<TenantEndpointDetail id="nilavu-gpu" tenantId={NILAVU} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit…' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('Acting on: Nilavu Care Hospital')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Base URL'), { target: { value: 'https://llm2.nilavu-care.example/v1' } });
    const save = within(dialog).getByRole('button', { name: 'Save changes' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Reason (required)'), { target: { value: 'Tenant moved the server to a new host' } });
    fireEvent.click(save);
    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
    const put = calls.find((call) => call.method === 'PUT')!;
    expect(put.path).toBe('/api/hope/admin/providers/llm/nilavu-gpu');
    expect(put.search.get('tenantId')).toBe(NILAVU);
    expect(put.body).toMatchObject({ baseUrl: 'https://llm2.nilavu-care.example/v1', reason: 'Tenant moved the server to a new host', expectedVersion: 1 });
  });

  it('offers Restore instead of Suspend on a suspended endpoint', async () => {
    const suspended = providerRow({
      ...NILAVU_ENDPOINT_ROWS[0]!,
      enabled: false,
      governance: { state: 'SUSPENDED', action: 'SUSPEND', reason: 'Errors on 38% of attempts', actorName: 'Meera Iyer', at: '2026-11-08T05:35:00Z' },
    });
    const calls = stubProviderFetch({ rows: { [NILAVU]: [suspended] } });
    renderWithProviders(<TenantEndpointDetail id="nilavu-gpu" tenantId={NILAVU} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore…' }));
    expect(screen.queryByRole('button', { name: 'Suspend…' })).toBeNull();
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.change(within(dialog).getByLabelText('Reason (required)'), { target: { value: 'The tenant fixed the server' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore endpoint' }));
    await waitFor(() => expect(calls.some((call) => call.path.endsWith('/nilavu-gpu/restore'))).toBe(true));
  });
});
