/**
 * TASK-1168 AC-12, AC-14, AC-17 — the HOPE services group on Providers › Built-in (platform only),
 * the "Tenant providers" tab, and the Platform services tab gone to `/platform-credentials`.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { BUILT_IN_ROWS, HOPE_SERVICES, SYSTEM_TENANT, TENANT_SESSION, nilavuTenantRows, NILAVU, stubProviderFetch } from '../../__tests__/provider-fixtures.task1166';
import { ProvidersScreen } from '../../providers-screen';

const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  router.replace.mockReset();
  window.location.hash = '';
});

describe('HOPE services group (TASK-1168 AC-12)', () => {
  it('lists the five services above the provider table with status, version, models, route and last check', async () => {
    stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS }, hopeServices: HOPE_SERVICES });
    renderWithProviders(<ProvidersScreen />);
    const group = await screen.findByRole('region', { name: 'HOPE services' });
    const table = await within(group).findByRole('table', { name: 'HOPE services' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('link')[0]!.textContent)).toEqual(['Speech-to-text', 'Speech-to-text worker', 'NLP', 'Guardrail', 'Text-to-speech']);

    const stt = rows[0]!;
    expect(within(stt).getByText('Healthy')).toBeDefined();
    expect(within(stt).getByText('2.3.4')).toBeDefined();
    expect(within(stt).getByText('whisper-large-v3')).toBeDefined();
    expect(within(stt).getByText('HOPE vLLM')).toBeDefined();
    expect(within(stt).getByRole('link', { name: 'Speech-to-text' }).getAttribute('href')).toBe('/ai-providers/hope/stt');

    // The worker opens the Speech-to-text page (it has no page of its own) and its queue is not reported.
    expect(within(rows[1]!).getByRole('link', { name: 'Speech-to-text worker' }).getAttribute('href')).toBe('/ai-providers/hope/stt');
    expect(within(rows[1]!).getByText(/stt-batch/)).toBeDefined();
    expect(within(rows[1]!).getByText(/Not reported/)).toBeDefined();

    expect(within(rows[3]!).getByText('Degraded')).toBeDefined();
    expect(within(rows[3]!).getByText('Injection checks slower than usual since 13:40')).toBeDefined();
    expect(within(rows[2]!).getByText('HOPE only')).toBeDefined();

    const tts = rows[4]!;
    expect(within(tts).getByText('Not tested')).toBeDefined();
    expect(within(tts).getByText('Not reported')).toBeDefined();
    expect(within(tts).getByText('Never')).toBeDefined();

    // Above the provider table.
    const providers = screen.getByRole('table', { name: 'Built-in providers' });
    expect(group.compareDocumentPosition(providers) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows a skeleton while the services load and an error with Try again when they fail', async () => {
    stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS }, override: (call) => (call.path.endsWith('/hope-services') ? new Promise<Response>(() => {}) : undefined) });
    renderWithProviders(<ProvidersScreen />);
    expect(await screen.findByRole('status', { name: 'Loading HOPE services' })).toBeDefined();
    cleanup();
    vi.unstubAllGlobals();

    stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS }, hopeServices: 500 });
    renderWithProviders(<ProvidersScreen />);
    const group = await screen.findByRole('region', { name: 'HOPE services' });
    expect(await within(group).findByText('HOPE services didn’t load')).toBeDefined();
    expect(within(group).getByRole('button', { name: 'Try again' })).toBeDefined();
  });

  it('names the tabs Built-in and Tenant providers, with no Platform services tab (AC-16, AC-17)', async () => {
    stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS }, hopeServices: HOPE_SERVICES });
    renderWithProviders(<ProvidersScreen />);
    await screen.findByRole('table', { name: 'Built-in providers' });
    expect(screen.getByRole('tab', { name: /^Tenant providers/ })).toBeDefined();
    expect(screen.queryByRole('tab', { name: /Platform services/ })).toBeNull();
    expect(screen.queryByRole('tab', { name: /Tenant endpoints/ })).toBeNull();
  });

  it('sends the old #deployment-repository anchor to Platform credentials (AC-17)', async () => {
    window.location.hash = '#deployment-repository';
    stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS }, hopeServices: HOPE_SERVICES });
    renderWithProviders(<ProvidersScreen />);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/platform-credentials#deployment-repository'));
  });

  it('has no axe violations with the group', async () => {
    stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS }, hopeServices: HOPE_SERVICES });
    const { container } = renderWithProviders(<ProvidersScreen />);
    await screen.findByRole('table', { name: 'HOPE services' });
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('HOPE services for a tenant admin (TASK-1168 AC-14)', () => {
  it('neither shows the group nor reads the services', async () => {
    const calls = stubProviderFetch({ session: TENANT_SESSION, rows: { [NILAVU]: nilavuTenantRows() }, hopeServices: HOPE_SERVICES });
    renderWithProviders(<ProvidersScreen />);
    await screen.findByRole('tab', { name: /^Your providers/ });
    expect(screen.queryByRole('region', { name: 'HOPE services' })).toBeNull();
    expect(calls.some((call) => call.path.endsWith('/hope-services'))).toBe(false);
  });
});
