/**
 * TASK-1170 AC-17, AC-18 — the HOPE services group shows a reported version and worker queue
 * figures (including 0 jobs waiting) instead of "Not reported", and still says "Not reported" for null.
 */
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { BUILT_IN_ROWS, HOPE_SERVICES, SYSTEM_TENANT, stubProviderFetch } from '../../__tests__/provider-fixtures.task1166';
import { ProvidersScreen } from '../../providers-screen';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function withQueue(depth: number | null, oldestAgeMs: number | null) {
  return {
    ...HOPE_SERVICES,
    services: HOPE_SERVICES.services.map((service) =>
      service.id === 'stt-worker' ? { ...service, version: '2.3.5', queue: { name: 'stt_batch', depth, oldestAgeMs } } : service,
    ),
  };
}

async function workerRow(hopeServices: unknown) {
  stubProviderFetch({ rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS }, hopeServices });
  renderWithProviders(<ProvidersScreen />);
  const table = await screen.findByRole('table', { name: 'HOPE services' });
  return within(table).getAllByRole('row')[2]!;
}

describe('HOPE services group, reported values (TASK-1170 AC-17)', () => {
  it('shows the worker version and the stt_batch queue depth instead of Not reported', async () => {
    const row = await workerRow(withQueue(3, 42_000));
    expect(within(row).getByText('2.3.5')).toBeDefined();
    expect(within(row).getByText(/stt_batch/)).toBeDefined();
    expect(within(row).getByText(/Queue.*: 3$/)).toBeDefined();
    expect(within(row).queryByText(/Not reported/)).toBeNull();
  });

  it('shows 0 jobs waiting as 0, not Not reported', async () => {
    const row = await workerRow(withQueue(0, null));
    expect(within(row).getByText(/Queue.*: 0$/)).toBeDefined();
    expect(within(row).queryByText(/Not reported/)).toBeNull();
  });
});

describe('HOPE services group, null values (TASK-1170 AC-18)', () => {
  it('still shows Not reported for a null version and a null depth', async () => {
    stubProviderFetch({
      rows: { [SYSTEM_TENANT]: BUILT_IN_ROWS },
      hopeServices: {
        ...HOPE_SERVICES,
        services: HOPE_SERVICES.services.map((s) => (s.id === 'stt-worker' ? { ...s, version: null, queue: { name: 'stt_batch', depth: null, oldestAgeMs: null } } : s)),
      },
    });
    renderWithProviders(<ProvidersScreen />);
    const table = await screen.findByRole('table', { name: 'HOPE services' });
    const row = within(table).getAllByRole('row')[2]!;
    expect(within(row).getAllByText(/Not reported/).length).toBe(2);
  });
});
