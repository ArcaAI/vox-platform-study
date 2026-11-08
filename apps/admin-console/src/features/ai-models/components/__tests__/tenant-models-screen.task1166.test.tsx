/**
 * TASK-1166 W5-C2 (AC-C, D-3) — the tenant's "Models" view: built-in models with a per-model switch, "Not in your plan" shown
 * disabled with its reason, a provider-level switch-off that the model switch cannot undo, and embeddings that HOPE manages.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { PLATFORM_ADMIN_SESSION, TENANT_ADMIN_SESSION } from './fixtures.task1019';
import { HOPE_GROUP, catalogueModel, stubRoutes } from './fixtures.task1166';
import { TenantModelsScreen } from '../tenant-models-screen';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const MODELS = [
  catalogueModel('a', { name: 'medgemma-7b-q4' }),
  catalogueModel('b', { name: 'qwen3-32b-awq', usable: false, unusableReason: 'not-in-plan', notInPlan: true }),
  catalogueModel('c', { name: 'kokoro-82m', taskType: 'TEXT_TO_SPEECH', usable: false, unusableReason: 'model-opted-out', optedOut: true }),
  catalogueModel('d', { name: 'indic-parler-tts', taskType: 'TEXT_TO_SPEECH', usable: false, unusableReason: 'provider-opted-out', optedOut: true }),
  catalogueModel('e', { name: 'bge-m3', taskType: 'FEATURE_EXTRACTION' }),
  catalogueModel('f', { name: 'weights-pending', usable: false, unusableReason: 'weights-not-available' }),
];

function routes(session: unknown = TENANT_ADMIN_SESSION, models = MODELS) {
  return stubRoutes(({ url, method }) => {
    if (url === '/api/auth/session') return Response.json(session);
    if (url.includes('ai-models/catalogue')) return Response.json({ providers: [HOPE_GROUP], models });
    if (url.includes('ai-models/opt-outs') && method === 'GET') return Response.json([{ id: 'o-1', tenantId: 't-1', modelId: 'c', connectionId: null, optedOut: true, updatedAt: null }]);
    if (url.includes('ai-models/opt-outs') && method === 'PUT') return Response.json({ id: 'o-2', tenantId: 't-1', modelId: 'a', connectionId: null, optedOut: true, updatedAt: null });
    return undefined;
  });
}

async function table() {
  return within(await screen.findByRole('table', { name: 'Built-in models' }));
}

describe('TenantModelsScreen', () => {
  it('shows a skeleton, then the built-in models with a status badge that carries text', async () => {
    routes();
    renderWithProviders(<TenantModelsScreen />);
    expect(screen.getByRole('status', { name: 'Loading models' })).toBeTruthy();
    const t = await table();
    expect(t.getByText('medgemma-7b-q4')).toBeTruthy();
    expect(t.getAllByText('Available').length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { level: 1, name: 'Models' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Built-in models (6)' })).toBeTruthy();
  });

  it('shows "Not in your plan" with its reason, and its switch is disabled', async () => {
    routes();
    renderWithProviders(<TenantModelsScreen />);
    const t = await table();
    expect(t.getByText('Not in your plan', { selector: '[data-slot="badge"]' })).toBeTruthy();
    expect(t.getByText('Your plan does not include this model.')).toBeTruthy();
    const toggle = t.getByRole('switch', { name: 'Use qwen3-32b-awq for Nilavu Care Hospital' }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
  });

  it('switches a model off for this hospital: PUT { modelId, optedOut: true }, then says so', async () => {
    const calls = routes();
    renderWithProviders(<TenantModelsScreen />);
    const t = await table();
    const toggle = t.getByRole('switch', { name: 'Use medgemma-7b-q4 for Nilavu Care Hospital' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle);
    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
    const put = calls.find((call) => call.method === 'PUT');
    expect(put?.url).toContain('admin/ai-models/opt-outs');
    expect(put?.body).toEqual({ modelId: 'a', optedOut: true });
  });

  it('a switched-off model reads Off and can be switched back on', async () => {
    const calls = routes();
    renderWithProviders(<TenantModelsScreen />);
    const t = await table();
    const row = t.getByText('kokoro-82m').closest('tr') as HTMLElement;
    expect(within(row).getByText('Off', { selector: '[data-slot="badge"]' })).toBeTruthy();
    expect(within(row).getByText('Switched off for your hospital.')).toBeTruthy();
    fireEvent.click(within(row).getByRole('switch'));
    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ modelId: 'c', optedOut: false });
  });

  it('a model switched off with its provider cannot be switched on here, and says where to do it', async () => {
    routes();
    renderWithProviders(<TenantModelsScreen />);
    const t = await table();
    const row = t.getByText('indic-parler-tts').closest('tr') as HTMLElement;
    expect(within(row).getByText('Switched off with its provider.')).toBeTruthy();
    expect((within(row).getByRole('switch') as HTMLButtonElement).disabled).toBe(true);
    expect(within(row).getByText('Turn its provider back on in Providers')).toBeTruthy();
  });

  it('embeddings are always managed by HOPE: the switch is disabled with that reason', async () => {
    routes();
    renderWithProviders(<TenantModelsScreen />);
    const t = await table();
    const row = t.getByText('bge-m3').closest('tr') as HTMLElement;
    expect((within(row).getByRole('switch') as HTMLButtonElement).disabled).toBe(true);
    expect(within(row).getByText('Always managed by HOPE')).toBeTruthy();
  });

  it('names an unusable model\'s reason in words', async () => {
    routes();
    renderWithProviders(<TenantModelsScreen />);
    const t = await table();
    expect(t.getByText('Unavailable')).toBeTruthy();
    expect(t.getByText('Its files are not on the server yet.')).toBeTruthy();
  });

  it('a platform admin working as a tenant cannot switch models off on the tenant\'s behalf', async () => {
    routes({ ...PLATFORM_ADMIN_SESSION, workingTenantId: 't-1', workingTenantName: 'Nilavu Care Hospital', effectiveTenantId: 't-1' });
    renderWithProviders(<TenantModelsScreen />);
    const t = await table();
    const toggle = t.getByRole('switch', { name: /Use medgemma-7b-q4 for/ }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    expect(t.getAllByText('Only a tenant admin can switch models off for their hospital').length).toBeGreaterThan(0);
  });

  it('filters by search and capability, and offers a way back from an empty result', async () => {
    routes();
    renderWithProviders(<TenantModelsScreen />);
    await table();
    fireEvent.change(screen.getByLabelText('Search models'), { target: { value: 'zzz' } });
    expect(await screen.findByText('No models match your filters')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect((await table()).getByText('medgemma-7b-q4')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Capability'), { target: { value: 'TEXT_TO_SPEECH' } });
    await waitFor(async () => expect((await table()).queryByText('medgemma-7b-q4')).toBeNull());
    expect((await table()).getByText('kokoro-82m')).toBeTruthy();
  });

  it('says so when the catalogue cannot be read', async () => {
    stubRoutes(({ url }) => {
      if (url === '/api/auth/session') return Response.json(TENANT_ADMIN_SESSION);
      if (url.includes('ai-models/catalogue')) return Response.json({ message: 'nope' }, { status: 500 });
      return undefined;
    });
    renderWithProviders(<TenantModelsScreen />);
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('has no axe violations', async () => {
    routes();
    const { container } = renderWithProviders(<TenantModelsScreen />);
    await table();
    expect(await axe(container)).toHaveNoViolations();
  });
});
