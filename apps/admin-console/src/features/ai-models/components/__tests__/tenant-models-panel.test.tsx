/**
 * TASK-1150 (owner, 2026-11-05) — a model a tenant declares on its own connection MUST show in the
 * Model Registry. Both registry reads are pinned to the SYSTEM tier, so the panel reads the tenant
 * catalogue, the route the agent picker already uses: tenant scoped, and the only read holding both.
 */
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { TenantModelsPanel } from '../tenant-models-panel';

const PROVIDERS = [
  {
    id: 'byo:llm:openai',
    group: 'byo',
    name: 'OpenAI',
    providerClass: 'cloud-byo',
    connectionId: 'c-1',
    connectionSlug: 'openai',
    connectionName: null,
    usable: true,
    reason: null,
    modelCount: 1,
  },
  {
    id: 'byo:llm:lab',
    group: 'byo',
    name: 'OpenAI-compatible',
    providerClass: 'tenant-self-host',
    connectionId: 'c-2',
    connectionSlug: 'lab',
    connectionName: 'Radiology lab server',
    usable: false,
    reason: 'Endpoint disabled',
    modelCount: 1,
  },
  { id: 'hope', group: 'hope', name: 'Hope', providerClass: null, connectionId: null, usable: true, reason: null, modelCount: 1 },
];

function model(id: string, providerId: string, providerClass: string, usable = true, unusableReason: string | null = null) {
  return {
    id,
    slug: `slug-${id}`,
    name: `Name ${id}`,
    description: null,
    taskType: 'TEXT_GENERATION',
    providerId,
    provider: 'openai',
    providerModelId: `wire/${id}`,
    providerClass,
    readiness: 'ready',
    readinessCheckedAt: null,
    readinessDetail: null,
    usable,
    unusableReason,
  };
}

const CATALOGUE = {
  providers: PROVIDERS,
  models: [
    model('own-cloud', 'byo:llm:openai', 'cloud-byo'),
    model('own-lab', 'byo:llm:lab', 'tenant-self-host', false, 'Endpoint disabled'),
    model('platform', 'hope', 'engine-served'),
  ],
};

function stubCatalogue(body: unknown, status = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url === '/api/auth/session') return Response.json({ user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, isElevated: false });
      if (url.includes('ai-models/catalogue')) return Response.json(body, { status });
      throw new Error(`Unhandled fetch: ${url}`);
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TenantModelsPanel', () => {
  it('lists the tenant own models with their connection and counts them, and leaves the platform rows out', async () => {
    stubCatalogue(CATALOGUE);
    renderWithProviders(<TenantModelsPanel />);

    const section = await screen.findByRole('region', { name: /your tenant.s own models \(2\)/i });
    expect(within(section).getByText('Name own-cloud')).toBeTruthy();
    expect(within(section).getByText('wire/own-cloud')).toBeTruthy();
    expect(within(section).getByText('Name own-lab')).toBeTruthy();
    expect(within(section).getByText('Radiology lab server')).toBeTruthy();
    expect(within(section).getByText('Cloud')).toBeTruthy();
    expect(within(section).getByText('Self-hosted')).toBeTruthy();
    expect(within(section).queryByText('Name platform')).toBeNull();
  });

  it('says why a model cannot be used, in words as well as a badge', async () => {
    stubCatalogue(CATALOGUE);
    renderWithProviders(<TenantModelsPanel />);

    const section = await screen.findByRole('region', { name: /own models/i });
    expect(within(section).getByText('Usable')).toBeTruthy();
    expect(within(section).getByText('Endpoint disabled')).toBeTruthy();
  });

  it('links to where these models are edited', async () => {
    stubCatalogue(CATALOGUE);
    renderWithProviders(<TenantModelsPanel />);

    const link = (await screen.findByRole('link', { name: /manage on ai providers/i })) as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/ai-providers');
  });

  it('renders nothing when the catalogue holds no tenant model, as for a platform admin with no working tenant', async () => {
    stubCatalogue({ providers: [PROVIDERS[2]], models: [CATALOGUE.models[2]] });
    const { container } = renderWithProviders(<TenantModelsPanel />);

    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.queryByRole('region', { name: /own models/i })).toBeNull();
    expect(container.querySelector('table')).toBeNull();
  });

  it('says so when the read fails, rather than looking like the tenant has no models', async () => {
    stubCatalogue({ message: 'nope' }, 500);
    renderWithProviders(<TenantModelsPanel />);

    expect(await screen.findByText(/could not load your tenant.s own models/i)).toBeTruthy();
  });

  it('has no axe violations, with its scrolling list reachable by keyboard', async () => {
    stubCatalogue(CATALOGUE);
    const { container } = renderWithProviders(<TenantModelsPanel />);

    const section = await screen.findByRole('region', { name: /own models/i });
    expect(section.querySelector('[tabindex="0"]')).toBeTruthy();
    expect((await axe(container)).violations).toEqual([]);
  });
});
