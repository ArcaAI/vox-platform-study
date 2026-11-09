/**
 * TASK-1166 (D-1) — the Runtime tab of a provider detail page.
 *
 * LM Studio's serving controls moved here from the retired `/ai-services/lm-studio` screen. The
 * existing serving plane is LM Studio-only, so Ollama, HOPE vLLM and HOPE llama.cpp get an honest
 * "not available yet" state rather than controls with nothing behind them.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import type { ProviderTypeId } from '@arcaai/types';
import { renderWithProviders } from '@/test/render';
import type { ProviderGroup } from '../../../model/provider-catalogue';
import { RuntimeTab } from '../runtime-tab';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function group(providerType: ProviderTypeId, typeLabel: string, provider: string): ProviderGroup {
  return {
    id: provider,
    slug: provider,
    capabilityDetail: null,
    name: `${typeLabel} (lab)`,
    provider,
    providerType,
    typeLabel,
    kind: 'self-hosted',
    capabilities: ['llm'],
    rows: [],
    status: 'healthy',
    healthCheckedAt: null,
    baseUrl: 'https://runtime.hope.example/v1',
    hasKey: false,
    keyVersion: null,
    enabled: true,
    modelCount: null,
    tenantId: '00000000-0000-0000-0000-000000000000',
  };
}

const LM_STUDIO = group('lm-studio', 'LM Studio', 'lmstudio');

const RUNTIME = {
  engine: { reachable: true, version: '0.3.31' },
  devices: [{ index: 0, name: 'NVIDIA RTX 2000 Ada', totalMib: 16_380, usedMib: 2_668, freeMib: 13_712 }],
  loaded: [
    {
      identifier: 'gemma-4-e2b-it-qat',
      modelKey: 'gemma-4-e2b-it-qat',
      weightsBytes: 3_350_000_000,
      status: 'IDLE',
      effective: { contextLength: 8_192 },
      kvCacheEstimateBytes: 500_000_000,
    },
  ],
  platformDefault: { contextLength: 32_768 },
};

type Handler = (url: URL) => Response | Promise<Response>;

function stubFetch(runtime: Handler = () => Response.json(RUNTIME)) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://test');
      calls.push(url.pathname);
      if (url.pathname === '/api/hope/admin/inference-engines/lm-studio/runtime') return runtime(url);
      if (url.pathname === '/api/hope/admin/ai-models/discovery') return Response.json({ entries: [], probes: [], probedAt: '2026-11-08T08:00:00.000Z' });
      if (url.pathname === '/api/hope/storage/buckets/hope-models/files') return Response.json([]);
      throw new Error(`Unhandled fetch: ${url.pathname}`);
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('RuntimeTab', () => {
  it('always says which providers have a Runtime tab', async () => {
    stubFetch();
    renderWithProviders(<RuntimeTab group={LM_STUDIO} />);

    expect(screen.getByText('Only LM Studio, Ollama and HOPE engines have a Runtime tab.')).toBeDefined();
    await screen.findByText('gemma-4-e2b-it-qat');
  });

  it('shows skeletons shaped like the tables while the runtime loads — never a spinner or "Loading…"', () => {
    stubFetch(() => new Promise<Response>(() => {}));
    const { container } = renderWithProviders(<RuntimeTab group={LM_STUDIO} />);

    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    expect(container.querySelector('[data-slot="runtime-skeleton"]')).not.toBeNull();
    expect(screen.queryByText(/^Loading/i)).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('renders the LM Studio runtime once loaded: models with their load state', async () => {
    stubFetch();
    renderWithProviders(<RuntimeTab group={LM_STUDIO} />);

    const table = await screen.findByRole('table', { name: /Models on the runtime/i });
    expect(within(table).getByText('gemma-4-e2b-it-qat')).toBeDefined();
    expect(within(table).getByText('Loaded')).toBeDefined();
  });

  it('shows an inline error with Try again when the runtime read fails, and retries', async () => {
    let attempt = 0;
    const calls = stubFetch(() => {
      attempt += 1;
      return attempt === 1 ? Response.json({ message: 'gateway down' }, { status: 502 }) : Response.json(RUNTIME);
    });
    renderWithProviders(<RuntimeTab group={LM_STUDIO} />);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/Couldn.t read the LM Studio runtime/i)).toBeDefined();
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));

    await screen.findByRole('table', { name: /Models on the runtime/i });
    await waitFor(() => expect(calls.filter((path) => path.endsWith('/lm-studio/runtime'))).toHaveLength(2));
  });

  it.each([
    ['ollama', 'Ollama', 'ollama'],
    ['hope-vllm', 'HOPE vLLM', 'vllm'],
    ['hope-llama-cpp', 'HOPE llama.cpp', 'llama-cpp'],
  ] as const)('renders an honest empty state for %s and reads nothing', (type, label, provider) => {
    const calls = stubFetch();
    renderWithProviders(<RuntimeTab group={group(type, label, provider)} />);

    expect(screen.getByText(`Runtime controls for ${label} are not available yet`)).toBeDefined();
    expect(screen.getByText('Only LM Studio, Ollama and HOPE engines have a Runtime tab.')).toBeDefined();
    expect(screen.queryByRole('button')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('has no axe violations, loaded or unsupported', async () => {
    stubFetch();
    const { container, unmount } = renderWithProviders(<RuntimeTab group={LM_STUDIO} />);
    await screen.findByRole('table', { name: /Models on the runtime/i });
    expect(await axe(container)).toHaveNoViolations();
    unmount();

    const unsupported = renderWithProviders(<RuntimeTab group={group('ollama', 'Ollama', 'ollama')} />);
    expect(await axe(unsupported.container)).toHaveNoViolations();
  });
});
