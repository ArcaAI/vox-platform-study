/**
 * TASK-1170 AC-17, AC-18 — the Speech-to-text detail page shows the reported version, the worker
 * heartbeat version, "Jobs waiting" (including 0) and "Oldest job" as an age; null stays "Not reported".
 */
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { HOPE_SERVICES, stubProviderFetch } from '../../__tests__/provider-fixtures.task1166';
import { HopeServiceDetail } from '../hope-service-detail';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function worker(over: Record<string, unknown>) {
  return { ...HOPE_SERVICES, services: HOPE_SERVICES.services.map((s) => (s.id === 'stt-worker' ? { ...s, ...over } : s)) };
}

describe('HopeServiceDetail reported values (TASK-1170 AC-17)', () => {
  it('shows the worker version, jobs waiting and the oldest job age', async () => {
    stubProviderFetch({ hopeServices: worker({ version: '2.3.5', queue: { name: 'stt_batch', depth: 3, oldestAgeMs: 125_000 } }) });
    renderWithProviders(<HopeServiceDetail id="stt" />);
    const region = await screen.findByRole('region', { name: 'Worker' });
    expect(within(region).getByText('2.3.5')).toBeDefined();
    expect(within(region).getByText('stt_batch')).toBeDefined();
    expect(within(region).getByText('3')).toBeDefined();
    expect(within(region).getByText('2 min')).toBeDefined();
    expect(within(region).queryByText('Not reported')).toBeNull();
  });

  it('shows 0 jobs waiting as 0 while the oldest job age is Not reported', async () => {
    stubProviderFetch({ hopeServices: worker({ queue: { name: 'stt_batch', depth: 0, oldestAgeMs: null } }) });
    renderWithProviders(<HopeServiceDetail id="stt" />);
    const region = await screen.findByRole('region', { name: 'Worker' });
    expect(within(region).getByText('0')).toBeDefined();
    expect(within(region).getAllByText('Not reported')).toHaveLength(1);
  });
});

describe('HopeServiceDetail null values (TASK-1170 AC-18)', () => {
  it('shows Not reported for a null version, depth and age', async () => {
    stubProviderFetch({ hopeServices: worker({ version: null, queue: { name: 'stt_batch', depth: null, oldestAgeMs: null } }) });
    renderWithProviders(<HopeServiceDetail id="stt" />);
    const region = await screen.findByRole('region', { name: 'Worker' });
    expect(within(region).getAllByText('Not reported')).toHaveLength(3);
  });
});
