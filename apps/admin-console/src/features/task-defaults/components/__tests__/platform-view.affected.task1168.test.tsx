/**
 * TASK-1168 AC-10 / OD-11 — the platform view's "Turned platform defaults off" column, fed by
 * `GET admin/routing-policies/platform-defaults-off`: a count per task, "—" when the read fails.
 */
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/render';

import { TaskDefaultsScreen } from '../task-defaults-screen';
import { stubFetch } from './fixtures';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const OFF = [
  { taskKey: 'text.generation', count: 2, tenants: [{ id: 'a', name: 'Alpha Clinic' }, { id: 'b', name: 'Beta Clinic' }] },
  { taskKey: 'stt.transcribe', count: 0, tenants: [] },
  { taskKey: 'tts.synthesize', count: 0, tenants: [] },
];

describe('TaskDefaultsScreen — platform view, tenants that turned platform defaults off (TASK-1168 AC-10)', () => {
  it('shows the count per task from the route', async () => {
    stubFetch({ platformDefaultsOff: OFF });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await screen.findByRole('table', { name: 'Platform task defaults' });
    expect(within(table).getByRole('columnheader', { name: 'Turned platform defaults off' })).toBeDefined();
    const text = within(table).getByRole('row', { name: /Text generation/ });
    expect(await within(text).findByText(/^2 of /)).toBeDefined();
    expect(within(text).queryByText('Not available')).toBeNull();
    // "Tenants overriding" can also read "0 of 3", so read the cell under this column's header.
    const offColumn = within(table)
      .getAllByRole('columnheader')
      .findIndex((header) => header.textContent === 'Turned platform defaults off');
    const sttCells = Array.from(within(table).getByRole('row', { name: /Speech-to-text/ }).querySelectorAll('th, td'));
    expect(sttCells[offColumn]?.textContent).toMatch(/^0 of /);
  });

  it('shows "—" when the read fails, without crashing', async () => {
    stubFetch({ platformDefaultsOff: 500 });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await screen.findByRole('table', { name: 'Platform task defaults' });
    const text = within(table).getByRole('row', { name: /Text generation/ });
    expect(await within(text).findByText('—')).toBeDefined();
  });

  it('lists the tenant names in the edit drawer', async () => {
    stubFetch({ platformDefaultsOff: OFF });
    renderWithProviders(<TaskDefaultsScreen />);
    await screen.findByRole('table', { name: 'Platform task defaults' });
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Text generation' }));
    const section = await screen.findByRole('region', { name: 'Who is affected' });
    expect(await within(section).findByText('Alpha Clinic, Beta Clinic')).toBeDefined();
  });
});
