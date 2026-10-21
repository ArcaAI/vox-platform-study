import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { formatDateTime } from '@/shared/format';
import { renderWithProviders } from '@/test/render';
import type { ResidencyHistoryEntry, ResidencyHistoryPage } from '../../api/types';

const getJson = vi.fn();
vi.mock('@/shared/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shared/api')>()),
  getJson: (...args: unknown[]) => getJson(...args),
}));

import { ResidencyHistoryTab } from '../residency-history-tab';

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

function entry(overrides: Partial<ResidencyHistoryEntry> = {}): ResidencyHistoryEntry {
  return {
    id: `e-${Math.random().toString(16).slice(2)}`,
    at: minutesAgo(5),
    actor: { kind: 'user', id: 'u-1', displayName: 'Tap Huynh' },
    action: 'model-residency.unload',
    service: 'lm-studio',
    modelKey: 'gemma-4-e2b-it-qat',
    device: null,
    reason: 'Needed the card for a benchmark; back at 17:00',
    outcome: 'unloaded',
    detail: null,
    durationMs: null,
    operationId: null,
    ...overrides,
  };
}
const page = (data: ResidencyHistoryEntry[], more?: string): ResidencyHistoryPage => ({
  data,
  nextCursor: more ?? null,
  hasMore: more !== undefined,
  limit: 25,
});

function renderTab() {
  return renderWithProviders(<ResidencyHistoryTab service="lm-studio" modelKey="gemma-4-e2b-it-qat" />);
}

beforeEach(() => {
  getJson.mockReset();
});
afterEach(cleanup);

describe('ResidencyHistoryTab', () => {
  it('asks for this model on this service, newest first, 25 at a time', async () => {
    getJson.mockResolvedValue(page([entry()]));
    renderTab();
    await screen.findByRole('table');
    expect(getJson).toHaveBeenCalledWith('admin/model-residency/history', {
      service: 'lm-studio',
      modelKey: 'gemma-4-e2b-it-qat',
      limit: 25,
      cursor: undefined,
    });
  });

  it('shows skeleton rows while loading, never a spinner or text', () => {
    getJson.mockReturnValue(new Promise(() => undefined));
    const { container } = renderTab();
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    expect(screen.queryByText(/loading/i)).toBeNull();
  });

  it('lists each action with who, when, the reason verbatim and how it ended', async () => {
    getJson.mockResolvedValue(
      page([
        entry({
          action: 'model-residency.load.succeeded',
          outcome: 'succeeded',
          durationMs: 6800,
          reason: null,
          device: 'gpu0',
          operationId: 'op-1',
        }),
        entry({ action: 'model-residency.unload', reason: 'Needed the card — "benchmark"\nback at 17:00' }),
        entry({
          action: 'model-residency.load.failed',
          outcome: 'failed',
          detail: 'out of memory on gpu1',
          reason: null,
          actor: { kind: 'system', id: null, displayName: null },
        }),
      ]),
    );
    renderTab();
    const table = await screen.findByRole('table', { name: /history/i });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toMatch(/Load finished/);
    expect(rows[0].textContent).toMatch(/6\.8 s/);
    expect(rows[0].textContent).toMatch(/GPU 0|gpu0/);
    expect(rows[1].textContent).toMatch(/Unloaded/);
    expect(rows[1].textContent).toMatch(/Tap Huynh/);
    expect(within(rows[1]).getByText(/Needed the card/).textContent).toBe('Needed the card — "benchmark"\nback at 17:00');
    expect(rows[2].textContent).toMatch(/Load failed/);
    expect(rows[2].textContent).toMatch(/out of memory on gpu1/);
    expect(rows[2].textContent).toMatch(/Residency controller/);
    expect(within(rows[2]).getByText('Failed')).toBeTruthy();
  });

  it('shows a recent time relative with the local absolute time beside it, an older one as a date', async () => {
    const recent = minutesAgo(5);
    const old = new Date(Date.now() - 20 * 24 * 3_600_000).toISOString();
    getJson.mockResolvedValue(page([entry({ at: recent }), entry({ at: old })]));
    renderTab();
    const table = await screen.findByRole('table');
    const times = table.querySelectorAll('time');
    expect(times[0].getAttribute('datetime')).toBe(recent);
    expect(times[0].textContent).toMatch(/5 min ago/);
    expect(within(table).getByText(formatDateTime(recent))).toBeTruthy();
    expect(times[1].getAttribute('datetime')).toBe(old);
    expect(times[1].textContent).toBe(formatDateTime(old, 'date'));
  });

  it('has an empty state, not a blank area', async () => {
    getJson.mockResolvedValue(page([]));
    renderTab();
    expect(await screen.findByText('No history yet')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('a failed read is an alert with Retry', async () => {
    getJson.mockRejectedValueOnce(new Error('gateway down')).mockResolvedValueOnce(page([entry()]));
    renderTab();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/gateway down/);
    fireEvent.click(within(alert).getByRole('button', { name: /retry/i }));
    expect(await screen.findByRole('table')).toBeTruthy();
  });

  it('Load more follows the cursor and appends; it goes away on the last page', async () => {
    getJson
      .mockResolvedValueOnce(page([entry({ id: 'a', reason: 'first' })], 'cursor-1'))
      .mockResolvedValueOnce(page([entry({ id: 'b', reason: 'second' })]));
    renderTab();
    await screen.findByText('first');
    fireEvent.click(screen.getByRole('button', { name: /load more/i }));
    await screen.findByText('second');
    expect(getJson).toHaveBeenLastCalledWith('admin/model-residency/history', expect.objectContaining({ cursor: 'cursor-1' }));
    expect(screen.getByText('first')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: /load more/i })).toBeNull());
  });

  it('counts the entries it shows', async () => {
    getJson.mockResolvedValue(page([entry(), entry()], 'c'));
    renderTab();
    expect(await screen.findByText(/2 entries/)).toBeTruthy();
  });

  it('has no axe violations', async () => {
    getJson.mockResolvedValue(page([entry(), entry({ action: 'model-residency.pin', outcome: 'applied', reason: null })]));
    const { container } = renderTab();
    await screen.findByRole('table');
    expect(await axe(container)).toHaveNoViolations();
  });
});
