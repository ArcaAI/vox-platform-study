/**
 * TASK-1166 AC-F1, AC-F2 — the Task defaults screen: platform view (one row per task, ordered
 * fallbacks, retry panel, tenants overriding, edit drawer) and tenant view (own default or the
 * inherited platform default, the four-stage order, agents with fallback off).
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { renderWithProviders } from '@/test/render';

import { TaskDefaultsScreen } from '../task-defaults-screen';
import { NILAVU, PLATFORM_ROWS, PLATFORM_SESSION, SYSTEM, TENANT_SESSION, TIER_VERSION, routingRow, stubFetch } from './fixtures';

const requestedUrls = (mock: ReturnType<typeof stubFetch>) => mock.mock.calls.map(([input]) => new URL(String(input), 'http://localhost'));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TaskDefaultsScreen — platform view', () => {
  it('lists one row per task with the default, its ordered fallbacks and the retry budget', async () => {
    const fetchMock = stubFetch({ rows: { [SYSTEM]: PLATFORM_ROWS, [NILAVU]: [routingRow({ id: 'n1', tenantId: NILAVU, modelId: 'm-nilavu', isDefault: true })] } });
    renderWithProviders(<TaskDefaultsScreen />);

    expect(screen.getByRole('heading', { level: 1, name: 'Task defaults' })).toBeDefined();
    const table = await screen.findByRole('table', { name: 'Platform task defaults' });
    const text = within(table).getByRole('row', { name: /Text generation/ });
    expect(within(text).getByText('medgemma-7b-q4')).toBeDefined();
    expect(within(text).getByText('gpt-4.1')).toBeDefined();
    expect(within(table).getByRole('row', { name: /Speech-to-text/ })).toBeDefined();
    expect(within(table).getByRole('row', { name: /Text-to-speech/ })).toBeDefined();

    // Retry panel: live and batch, from inference.retry.*.
    const retries = await screen.findByRole('region', { name: 'Retries' });
    expect(within(retries).getByText(/1 retry per candidate · 4 s per request/)).toBeDefined();
    expect(within(retries).getByText(/3 retries per candidate · 60 s per request/)).toBeDefined();

    // One tenant of the three customer tenants has its own text default, from the count endpoint.
    await waitFor(() => expect(within(text).getByText('1 of 3')).toBeDefined());
    const urls = requestedUrls(fetchMock);
    expect(urls.some((u) => u.pathname === '/api/hope/admin/routing-policies/tenant-overrides')).toBe(true);
    // No per-tenant reads of routing rows any more: one request for the count, not one per tenant.
    expect(urls.some((u) => u.pathname === '/api/hope/admin/routing-policies' && u.searchParams.get('tenantId') === NILAVU)).toBe(false);
  });

  it('shows Embeddings as a platform-only row with no Edit action', async () => {
    stubFetch();
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await screen.findByRole('table', { name: 'Platform task defaults' });
    const embeddings = within(table).getByRole('row', { name: /Embeddings/ });
    expect(within(embeddings).getByText('Platform only')).toBeDefined();
    expect(within(embeddings).queryByRole('button', { name: /Edit/ })).toBeNull();
  });

  it('keeps the platform table inside 1280 px: cells wrap and the Edit column never clips (F-11)', async () => {
    stubFetch();
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await screen.findByRole('table', { name: 'Platform task defaults' });
    expect(table.className).toContain('[&_td:not(:last-child)]:whitespace-normal');
    expect(table.className).toContain('[&_th]:whitespace-normal');
    expect(within(table).getByRole('button', { name: 'Edit Text generation' }).closest('td')!.className).toContain('whitespace-nowrap');
  });

  it('shows skeletons while the rows load', () => {
    stubFetch();
    renderWithProviders(<TaskDefaultsScreen />);
    expect(screen.getByRole('status', { name: 'Loading task defaults' })).toBeDefined();
  });

  it('shows an error state with Retry when the rows cannot be read', async () => {
    stubFetch({ fail: ['/admin/routing-policies'] });
    renderWithProviders(<TaskDefaultsScreen />);
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.getByRole('button', { name: /Retry/ })).toBeDefined();
  });

  it('says a task has no default yet when it has no rows', async () => {
    stubFetch({ rows: { [SYSTEM]: [] } });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await screen.findByRole('table', { name: 'Platform task defaults' });
    expect(within(within(table).getByRole('row', { name: /Text generation/ })).getByText('Not set')).toBeDefined();
  });

  it('is axe-clean', async () => {
    stubFetch();
    const { container } = renderWithProviders(<TaskDefaultsScreen />);
    await screen.findByRole('table', { name: 'Platform task defaults' });
    expect((await axe(container)).violations).toEqual([]);
  });
});

describe('TaskDefaultsScreen — edit drawer (single-pointer reordering)', () => {
  async function openTextEditor(options: { replaceStatus?: number } = {}) {
    const writes: { method: string; url: string; body: unknown; ifMatch?: string | null }[] = [];
    stubFetch({ writes, ...options });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await screen.findByRole('table', { name: 'Platform task defaults' });
    fireEvent.click(within(within(table).getByRole('row', { name: /Text generation/ })).getByRole('button', { name: /Edit Text generation/ }));
    // The drawer reads the tier (rows and version) before it shows the form.
    await screen.findByLabelText('Model');
    const drawer = screen.getByRole('dialog');
    return { drawer, writes };
  }

  it('offers Move up and Move down for each fallback and announces the move', async () => {
    const { drawer } = await openTextEditor();
    expect(within(drawer).getByLabelText('Model')).toBeDefined();
    const list = within(drawer).getByRole('list', { name: 'Fallbacks, in order' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    // Add a second fallback, then move it up above the first.
    fireEvent.change(within(drawer).getByLabelText('Add a fallback'), { target: { value: 'm-nilavu|conn-nilavu' } });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Add' }));
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByRole('button', { name: /Move up/ }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(within(items[1]!).getByRole('button', { name: /Move up/ }));
    expect(within(within(drawer).getByRole('list', { name: 'Fallbacks, in order' }).querySelectorAll('li')[0] as HTMLElement).getByText(/nilavu-med-14b/)).toBeDefined();
    expect(within(drawer).getByRole('status').textContent).toMatch(/moved to position 1 of 2/);
  });

  it('stops adding fallbacks at three models in the tier', async () => {
    const { drawer } = await openTextEditor();
    fireEvent.change(within(drawer).getByLabelText('Add a fallback'), { target: { value: 'm-nilavu|conn-nilavu' } });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Add' }));
    expect(within(drawer).queryByLabelText('Add a fallback')).toBeNull();
    expect(within(drawer).getByText(/up to three models/i)).toBeDefined();
  });

  it('saves the whole order in ONE atomic replace carrying the tier version as If-Match', async () => {
    const { drawer, writes } = await openTextEditor();
    fireEvent.change(within(drawer).getByLabelText('Model'), { target: { value: 'm-gpt|conn-azure' } });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes).toHaveLength(1));
    const [put] = writes;
    expect(put).toMatchObject({ method: 'PUT', url: '/api/hope/admin/routing-policies/tasks/text.generation/defaults', ifMatch: `"${TIER_VERSION}"` });
    expect(put?.body).toMatchObject({ tier: 'system', candidates: [{ modelId: 'm-gpt', providerConnectionId: 'conn-azure' }] });
    expect((put?.body as { candidates: unknown[] }).candidates).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('says the default changed elsewhere when the replace is refused for a stale version, and nothing was half-saved', async () => {
    const { drawer } = await openTextEditor({ replaceStatus: 412 });
    fireEvent.change(within(drawer).getByLabelText('Model'), { target: { value: 'm-gpt|conn-azure' } });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Save' }));
    const alert = await within(drawer).findByRole('alert');
    expect(alert.textContent).toMatch(/changed since you opened it/);
    expect(alert.textContent).toMatch(/Nothing was saved/);
    expect(alert.textContent).not.toMatch(/not activated|old row|primary was not changed/);
  });
});

describe('TaskDefaultsScreen — tenant view', () => {
  const agents = {
    TEXT_GENERATION: [
      { id: 'ag-1', slug: 'clinical-note-writer', name: 'Clinical Note Writer', task: 'TEXT_GENERATION', status: 'PUBLISHED', parameters: { fallback: { autoSwitch: false } } },
      { id: 'ag-2', slug: 'live-summary', name: 'Live Summary Agent', task: 'TEXT_GENERATION', status: 'PUBLISHED', parameters: null },
    ],
  };

  it('shows "Platform default (inherited)" when the tenant has no default of its own', async () => {
    stubFetch({ session: TENANT_SESSION, rows: { [SYSTEM]: PLATFORM_ROWS, [NILAVU]: [] }, agents });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await screen.findByRole('table', { name: 'Your task defaults' });
    const stt = within(table).getByRole('row', { name: /Speech-to-text/ });
    expect(within(stt).getByText('Platform default (inherited)')).toBeDefined();
  });

  it('keeps the tenant table inside 1280 px and words the Embeddings row as a sentence (F-11, F-12)', async () => {
    stubFetch({ session: TENANT_SESSION, rows: { [SYSTEM]: PLATFORM_ROWS, [NILAVU]: [] }, agents });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await screen.findByRole('table', { name: 'Your task defaults' });
    expect(table.className).toContain('[&_td:not(:last-child)]:whitespace-normal');
    const embeddings = within(table).getByRole('row', { name: /Embeddings/ });
    expect(embeddings.textContent).not.toMatch(/HOPE is chosen and run by HOPE/);
    expect(embeddings.textContent).toMatch(/HOPE chooses and runs the model that powers search in your Knowledge Base( \(currently [^)]+\))?\. You can.t change it\./);
    expect(embeddings.querySelector('td[colspan]')!.className).toContain('whitespace-normal');
  });

  it("shows step 4's real platform model and provider from the read-only projection, never reading SYSTEM rows", async () => {
    const fetchMock = stubFetch({ session: TENANT_SESSION, rows: { [NILAVU]: [] }, agents });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await screen.findByRole('table', { name: 'Your task defaults' });
    const text = within(table).getByRole('row', { name: /Text generation/ });
    expect(await within(text).findByText('medgemma-7b-q4')).toBeDefined();
    expect(within(text).getByText('HOPE llama.cpp')).toBeDefined();
    expect(within(text).getByText(/then gpt-4\.1/)).toBeDefined();
    expect(within(text).queryByText('Set by HOPE')).toBeNull();
    const urls = requestedUrls(fetchMock);
    expect(urls.some((u) => u.pathname === '/api/hope/admin/routing-policies' && u.searchParams.get('tenantId') === SYSTEM)).toBe(false);

    fireEvent.click(within(text).getByRole('button', { name: /Show order/ }));
    const order = await screen.findByRole('region', { name: 'Text generation: the full order' });
    expect(within(order).getByText(/medgemma-7b-q4 · HOPE llama\.cpp, then gpt-4\.1 · Azure OpenAI/)).toBeDefined();
  });

  it("shows the tenant's own default and the agents whose fallback is off, with a link", async () => {
    stubFetch({
      session: TENANT_SESSION,
      rows: { [SYSTEM]: PLATFORM_ROWS, [NILAVU]: [routingRow({ id: 'n1', tenantId: NILAVU, modelId: 'm-nilavu', providerConnectionId: 'conn-nilavu', isDefault: true })] },
      agents,
    });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await screen.findByRole('table', { name: 'Your task defaults' });
    const text = within(table).getByRole('row', { name: /Text generation/ });
    expect(within(text).getByText('nilavu-med-14b')).toBeDefined();
    const link = await within(text).findByRole('link', { name: /1 agent/ });
    expect(link.getAttribute('href')).toBe('/agents/ag-1/studio');
  });

  // TASK-1168 OD-1: the four stages keep their order but carry names, not step numbers.
  it('opens the full four-stage order for a task', async () => {
    stubFetch({ session: TENANT_SESSION, rows: { [SYSTEM]: PLATFORM_ROWS, [NILAVU]: [] }, agents });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await screen.findByRole('table', { name: 'Your task defaults' });
    fireEvent.click(within(within(table).getByRole('row', { name: /Text generation/ })).getByRole('button', { name: /Show order/ }));
    const order = await screen.findByRole('region', { name: 'Text generation: the full order' });
    expect(within(order).getByText('The agent’s model')).toBeDefined();
    expect(within(order).getByText('Platform default (inherited)')).toBeDefined();
    expect(within(order).getByText(/Skipped/)).toBeDefined();
  });

  it('is axe-clean', async () => {
    stubFetch({ session: TENANT_SESSION, rows: { [SYSTEM]: PLATFORM_ROWS, [NILAVU]: [] }, agents });
    const { container } = renderWithProviders(<TaskDefaultsScreen />);
    await screen.findByRole('table', { name: 'Your task defaults' });
    expect((await axe(container)).violations).toEqual([]);
  });
});

describe('TaskDefaultsScreen — retries and unreadable platform rows', () => {
  it('saves edited retries at the platform scope', async () => {
    const writes: { method: string; url: string; body: unknown }[] = [];
    stubFetch({ writes });
    renderWithProviders(<TaskDefaultsScreen />);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Edit retries' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Edit retries' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Live retries'), { target: { value: '2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes.some((w) => w.method === 'PUT' && w.url.includes('inference.retry.live.maxRetries'))).toBe(true));
    const put = writes.find((w) => w.url.includes('inference.retry.live.maxRetries'));
    expect(put?.body).toEqual({ value: 2, scope: 'system' });
  });

  it('rejects an out-of-range retry count before saving', async () => {
    stubFetch();
    renderWithProviders(<TaskDefaultsScreen />);
    await waitFor(() => expect((screen.getByRole('button', { name: 'Edit retries' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Edit retries' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Batch retries'), { target: { value: '9' } });
    expect(within(dialog).getByText(/must be a whole number from 0 to 3/)).toBeDefined();
    expect(within(dialog).getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true);
  });

  it('says the platform default is set by HOPE when the platform defaults cannot be read', async () => {
    stubFetch({ session: TENANT_SESSION, rows: { [NILAVU]: [] }, platformDefaults: 403 });
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await screen.findByRole('table', { name: 'Your task defaults' });
    expect(await within(within(table).getByRole('row', { name: /Speech-to-text/ })).findByText('Set by HOPE')).toBeDefined();
  });
});

void PLATFORM_SESSION;
