/**
 * TASK-1168 AC-9, AC-11 — the tenant view's "Follow platform defaults" switch and the per-task
 * "Uses platform default" choice (`inference.platformDefaults.*`, read and written like the retry
 * budget: tenant scope, If-Match from the read's ETag). Stage names carry no step numbers.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { renderWithProviders } from '@/test/render';

import { TaskDefaultsScreen } from '../task-defaults-screen';
import { ELEVATED_TENANT_SESSION, NILAVU, PLATFORM_ROWS, SYSTEM, TENANT_SESSION, stubFetch } from './fixtures';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const rows = { [SYSTEM]: PLATFORM_ROWS, [NILAVU]: [] };

async function tenantTable() {
  return screen.findByRole('table', { name: 'Your task defaults' });
}

describe('TaskDefaultsScreen — tenant view, Follow platform defaults (TASK-1168)', () => {
  it('shows the switch on, a per-task choice, and column names without step numbers (AC-9)', async () => {
    stubFetch({ session: TENANT_SESSION, rows });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await tenantTable();

    const toggle = await screen.findByRole('switch', { name: 'Use platform defaults when your own choices fail' });
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(within(table).getByRole('columnheader', { name: 'Your default' })).toBeDefined();
    expect(within(table).getByRole('columnheader', { name: 'Platform default' })).toBeDefined();
    expect(within(table).getByRole('columnheader', { name: 'Uses platform default' })).toBeDefined();
    expect(table.textContent).not.toMatch(/step \d/i);

    const choice = (await within(within(table).getByRole('row', { name: /Speech-to-text/ })).findByLabelText('Uses platform default for Speech-to-text')) as HTMLSelectElement;
    expect(choice.value).toBe('inherit');
    expect([...choice.options].map((option) => option.textContent)).toEqual(['Hospital setting (On)', 'On', 'Off']);
  });

  it('shows "Not used" for a task whose override is off, and only for that task (AC-9)', async () => {
    stubFetch({ session: TENANT_SESSION, rows, settings: { 'inference.platformDefaults.followTextToSpeech': { value: 'off', sourceScope: 'tenant' } } });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await tenantTable();
    const tts = within(table).getByRole('row', { name: /Text-to-speech/ });
    expect(await within(tts).findByText('Not used')).toBeDefined();
    expect(within(tts).getByText('Platform defaults are off for Text-to-speech')).toBeDefined();
    expect(within(within(table).getByRole('row', { name: /Speech-to-text/ })).queryByText('Not used')).toBeNull();
  });

  it('says platform defaults are off for the hospital when the tenant-wide switch is off and a task inherits it', async () => {
    stubFetch({
      session: TENANT_SESSION,
      rows,
      settings: {
        'inference.platformDefaults.follow': { value: false, sourceScope: 'tenant' },
        'inference.platformDefaults.followSpeechToText': { value: 'on', sourceScope: 'tenant' },
      },
    });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await tenantTable();
    const text = within(table).getByRole('row', { name: /Text generation/ });
    expect(await within(text).findByText('Not used')).toBeDefined();
    expect(within(text).getByText('Platform defaults are off for your hospital')).toBeDefined();
    const choice = within(text).getByLabelText('Uses platform default for Text generation') as HTMLSelectElement;
    expect(choice.options[0]!.textContent).toBe('Hospital setting (Off)');
    // The Speech-to-text override is On, so its platform default still runs.
    expect(within(within(table).getByRole('row', { name: /Speech-to-text/ })).queryByText('Not used')).toBeNull();
  });

  it('writes the tenant-wide switch at tenant scope with the read ETag as If-Match', async () => {
    const writes: { method: string; url: string; body: unknown; ifMatch?: string | null }[] = [];
    stubFetch({ session: TENANT_SESSION, rows, writes });
    renderWithProviders(<TaskDefaultsScreen />);
    const toggle = await screen.findByRole('switch', { name: 'Use platform defaults when your own choices fail' });
    await waitFor(() => expect(toggle.hasAttribute('disabled')).toBe(false));
    fireEvent.click(toggle);
    await waitFor(() => expect(writes.some((w) => w.url.includes('inference.platformDefaults.follow'))).toBe(true));
    const put = writes.find((w) => w.url.includes('inference.platformDefaults.follow'))!;
    expect(put).toMatchObject({ method: 'PUT', url: '/api/hope/admin/settings/registry/inference.platformDefaults.follow', ifMatch: '"1"' });
    expect(put.body).toEqual({ value: false, scope: 'tenant' });
  });

  it('writes a per-task override as on, off or inherit', async () => {
    const writes: { method: string; url: string; body: unknown; ifMatch?: string | null }[] = [];
    stubFetch({ session: TENANT_SESSION, rows, writes });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await tenantTable();
    const choice = await within(within(table).getByRole('row', { name: /Text-to-speech/ })).findByLabelText('Uses platform default for Text-to-speech');
    await waitFor(() => expect(choice.hasAttribute('disabled')).toBe(false));
    fireEvent.change(choice, { target: { value: 'off' } });
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ method: 'PUT', url: '/api/hope/admin/settings/registry/inference.platformDefaults.followTextToSpeech' });
    expect(writes[0]!.body).toEqual({ value: 'off', scope: 'tenant' });
  });

  it('is read-only for a platform admin working as the tenant, with the reason (AC-11)', async () => {
    const writes: { method: string; url: string; body: unknown }[] = [];
    stubFetch({ session: ELEVATED_TENANT_SESSION, rows, writes });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await tenantTable();
    const toggle = await screen.findByRole('switch', { name: 'Use platform defaults when your own choices fail' });
    expect(toggle.hasAttribute('disabled')).toBe(true);
    expect(screen.getAllByText('Only a tenant admin can change this for their hospital').length).toBeGreaterThan(0);
    for (const label of ['Text generation', 'Speech-to-text', 'Text-to-speech']) {
      expect(within(table).getByLabelText(`Uses platform default for ${label}`).hasAttribute('disabled')).toBe(true);
    }
    expect(writes).toHaveLength(0);
  });

  it('names the stages without step numbers in the full order and says fallback off holds on every model (OD-1, OD-3)', async () => {
    stubFetch({ session: TENANT_SESSION, rows, settings: { 'inference.platformDefaults.followTextGeneration': { value: 'off', sourceScope: 'tenant' } } });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await tenantTable();
    fireEvent.click(within(within(table).getByRole('row', { name: /Text generation/ })).getByRole('button', { name: /Show order/ }));
    const order = await screen.findByRole('region', { name: 'Text generation: the full order' });
    expect(order.textContent).not.toMatch(/Step \d/);
    expect(within(order).getByText('The agent’s model')).toBeDefined();
    expect(within(order).getByText('The agent’s fallback models')).toBeDefined();
    expect(within(order).getByText('Your default')).toBeDefined();
    expect(within(order).getByText('Platform default (inherited)')).toBeDefined();
    expect(await within(order).findByText('Not used')).toBeDefined();

    const fallback = screen.getByRole('region', { name: 'Fallback is set on each agent' });
    expect(fallback.textContent).toMatch(/holds on every model, built-in ones included/);
    expect(fallback.textContent).not.toMatch(/always fall back/);
  });

  it('is axe-clean with the switch and choices', async () => {
    stubFetch({ session: TENANT_SESSION, rows });
    const { container } = renderWithProviders(<TaskDefaultsScreen />);
    await tenantTable();
    await screen.findByRole('switch', { name: 'Use platform defaults when your own choices fail' });
    expect((await axe(container)).violations).toEqual([]);
  });
});
