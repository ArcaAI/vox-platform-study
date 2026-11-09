/** TASK-1166 browser pass 2 (N-1) — Tenant endpoints type labels and Kind filter use providerKindOf. */
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { BUILT_IN_ROWS, KAYAL, NILAVU, SYSTEM_TENANT, stubProviderFetch } from '../../__tests__/provider-fixtures.task1166';
import { endpointTypeLabel } from '../tenant-endpoints-tab';
import { PlatformProvidersView } from '../platform-providers-view';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const tenantRow = (provider: string, service: string, slug: string, name: string, tenantId: string, tenantName: string) => ({
  connectionId: `c-${slug}`, provider, service, slug, name, kind: 'tenant', tenantId, tenantName, attempts: 10, errors: 0, errorRatePct: 0, p95LatencyMs: 100,
});

describe('endpointTypeLabel (N-1)', () => {
  it.each([
    ['sarvam', 'Sarvam · Cloud'],
    ['azure-speech', 'Azure Speech · Cloud'],
    ['azure-foundry', 'Azure AI Foundry · Cloud'],
    ['openai', 'OpenAI · Cloud'],
    ['openai-compatible', 'Custom (OpenAI-compatible) · Self-hosted'],
  ])('%s reads %s', (provider, expected) => {
    expect(endpointTypeLabel(provider)).toBe(expected);
  });
});

describe('Tenant endpoints tab Kind filter (N-1)', () => {
  it('agrees with the label: a sarvam row is Cloud, a custom row is Self-hosted', async () => {
    stubProviderFetch({
      rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS },
      activity: [tenantRow('sarvam', 'stt', 'sarvam', 'Sarvam STT', KAYAL, 'Kayal Health Network'), tenantRow('openai-compatible', 'llm', 'gpu', 'GPU box', NILAVU, 'Nilavu Care Hospital')],
    });
    renderWithProviders(<PlatformProvidersView />, { searchParams: '?tab=tenant-endpoints' });
    const table = await screen.findByRole('table', { name: 'Tenant endpoints' });
    expect(within(within(table).getByRole('link', { name: 'Sarvam STT' }).closest('tr')!).getByText('Sarvam · Cloud')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'cloud' } });
    expect(within(table).queryByRole('link', { name: 'GPU box' })).toBeNull();
    expect(within(table).getByRole('link', { name: 'Sarvam STT' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'self-hosted' } });
    expect(within(table).queryByRole('link', { name: 'Sarvam STT' })).toBeNull();
    expect(within(table).getByRole('link', { name: 'GPU box' })).toBeTruthy();
  });
});
