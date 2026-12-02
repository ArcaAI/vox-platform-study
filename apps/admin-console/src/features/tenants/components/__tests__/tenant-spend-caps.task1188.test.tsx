/**
 * TASK-1188 C-4 / H2 — a platform admin sets a tenant's monthly spend cap per platform provider (or one platform
 * connection): list with month-to-date spend, create, edit with If-Match (412 explained), switch off, delete.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { TenantSpendCapsSection } from '../tenant-spend-caps-section';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SYSTEM = '00000000-0000-0000-0000-000000000000';
const ELEVATED = {
  user: { id: 'u-1', username: 'root', email: 'root@example.test', roles: ['SUPER_ADMIN'], tenantId: null },
  isElevated: true,
  workingTenantId: null,
  workingTenantName: null,
  impersonatingUserId: null,
  impersonatingUsername: null,
  effectiveUser: { id: 'u-1', username: 'root', email: 'root@example.test', roles: ['SUPER_ADMIN'], tenantId: null, departmentId: null },
  effectiveIsElevated: true,
  effectiveTenantId: null,
};
const TENANT_ADMIN = { ...ELEVATED, isElevated: false, effectiveIsElevated: false };

function cap(id: string, patch: Record<string, unknown> = {}) {
  return {
    id,
    tenantId: 't-1',
    service: 'llm',
    provider: 'azure',
    connectionId: null,
    monthlyCapMicros: 250_000_000,
    notifyAtPct: [80, 100],
    resourceStatus: 'ENABLED',
    period: '2026-11',
    spentMicros: 200_000_000,
    spentPct: 80,
    reached: false,
    lastNotifiedPct: 80,
    lastNotifiedPeriod: '2026-11',
    version: 3,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    ...patch,
  };
}

const CAPS = [
  cap('cap-1'),
  cap('cap-2', { service: 'stt', provider: 'vllm', connectionId: `${SYSTEM}:stt:vllm`, monthlyCapMicros: 50_000_000, spentMicros: 61_000_000, spentPct: 122, reached: true, version: 1 }),
  cap('cap-3', { service: 'tts', provider: 'azure', resourceStatus: 'DISABLED', spentMicros: null, spentPct: null, version: 2 }),
];

const SYSTEM_ROWS: Record<string, unknown[]> = {
  llm: [
    { id: `${SYSTEM}:llm:azure`, tenantId: SYSTEM, service: 'llm', slug: 'azure', provider: 'azure', name: 'Azure OpenAI', enabled: true },
    { id: `${SYSTEM}:llm:azure-eu`, tenantId: SYSTEM, service: 'llm', slug: 'azure-eu', provider: 'azure', name: 'Azure OpenAI (EU)', enabled: true },
  ],
  stt: [{ id: `${SYSTEM}:stt:vllm`, tenantId: SYSTEM, service: 'stt', slug: 'vllm', provider: 'vllm', name: 'HOPE vLLM', enabled: true }],
  tts: [{ id: `${SYSTEM}:tts:azure`, tenantId: SYSTEM, service: 'tts', slug: 'azure', provider: 'azure', name: 'Azure Speech', enabled: true }],
  embeddings: [],
};

interface Recorded {
  path: string;
  method: string;
  body: Record<string, unknown> | undefined;
  headers: Headers;
}

function stub({ session = ELEVATED, conflict = false }: { session?: typeof ELEVATED; conflict?: boolean } = {}) {
  const calls: Recorded[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), 'http://test.local');
      const method = init?.method ?? 'GET';
      calls.push({ path: url.pathname, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined, headers: new Headers(init?.headers) });
      if (url.pathname === '/api/auth/session') return Response.json(session);
      const provider = url.pathname.match(/^\/api\/hope\/admin\/providers\/(\w+)$/);
      if (provider) return Response.json(SYSTEM_ROWS[provider[1]!] ?? []);
      if (url.pathname === '/api/hope/admin/tenants/t-1/spend-caps' && method === 'GET') return Response.json(CAPS);
      if (url.pathname === '/api/hope/admin/tenants/t-1/spend-caps' && method === 'POST') return Response.json(cap('cap-9'), { status: 201 });
      if (url.pathname.startsWith('/api/hope/admin/tenants/t-1/spend-caps/') && method === 'PATCH') {
        return conflict ? Response.json({ message: 'stale' }, { status: 412 }) : Response.json(cap('cap-1', { version: 4 }));
      }
      if (url.pathname.startsWith('/api/hope/admin/tenants/t-1/spend-caps/') && method === 'DELETE') return new Response(null, { status: 204 });
      return Response.json({ message: `unhandled ${method} ${url.pathname}` }, { status: 500 });
    }),
  );
  return calls;
}

async function section() {
  renderWithProviders(<TenantSpendCapsSection tenantId="t-1" />);
  return screen.findByRole('table', { name: 'Monthly spend caps' });
}

describe('TenantSpendCapsSection (TASK-1188 C-4)', () => {
  it('lists each cap with this month’s spend against it, and says which are reached or off', async () => {
    stub();
    const table = await section();
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    await waitFor(() => expect(rows[0]!.textContent).toContain('Azure OpenAI'));
    expect(rows[0]!.textContent).toContain('LLM');
    expect(rows[0]!.textContent).toContain('All platform connections');
    expect(rows[0]!.textContent).toContain('$200.00 of $250.00');
    expect(within(rows[0]!).getByRole('progressbar', { name: 'LLM · Azure OpenAI: 80% of the monthly cap spent' })).toBeTruthy();
    expect(rows[1]!.textContent).toContain('HOPE vLLM');
    expect(rows[1]!.textContent).toContain('Reached');
    expect(rows[2]!.textContent).toContain('Off');
  });

  it('creates a provider-wide cap with the default 80 % and 100 % notices', async () => {
    const calls = stub();
    await section();
    fireEvent.click(screen.getByRole('button', { name: 'Add spend cap' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a monthly spend cap' });
    fireEvent.change(within(dialog).getByLabelText('Capability'), { target: { value: 'llm' } });
    await waitFor(() => expect(within(dialog).getByRole('option', { name: 'Azure OpenAI' })).toBeTruthy());
    fireEvent.change(within(dialog).getByLabelText('Provider'), { target: { value: 'azure' } });
    fireEvent.change(within(dialog).getByLabelText('Monthly cap (USD)'), { target: { value: '250' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add cap' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')!.body).toEqual({
      service: 'llm',
      provider: 'azure',
      connectionId: null,
      monthlyCapMicros: 250_000_000,
      notifyAtPct: [80, 100],
    });
  });

  it('can cap one platform connection on its own', async () => {
    const calls = stub();
    await section();
    fireEvent.click(screen.getByRole('button', { name: 'Add spend cap' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a monthly spend cap' });
    fireEvent.change(within(dialog).getByLabelText('Capability'), { target: { value: 'llm' } });
    await waitFor(() => expect(within(dialog).getByRole('option', { name: 'Azure OpenAI' })).toBeTruthy());
    fireEvent.change(within(dialog).getByLabelText('Provider'), { target: { value: 'azure' } });
    fireEvent.change(within(dialog).getByLabelText('Connection'), { target: { value: `${SYSTEM}:llm:azure-eu` } });
    fireEvent.change(within(dialog).getByLabelText('Monthly cap (USD)'), { target: { value: '12.5' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add cap' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true));
    expect(calls.find((call) => call.method === 'POST')!.body).toMatchObject({ connectionId: `${SYSTEM}:llm:azure-eu`, monthlyCapMicros: 12_500_000 });
  });

  it('edits the amount and thresholds with If-Match set to the version listed', async () => {
    const calls = stub();
    await section();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit the cap on LLM · Azure OpenAI' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit the cap on LLM · Azure OpenAI' });
    const amount = within(dialog).getByLabelText('Monthly cap (USD)') as HTMLInputElement;
    expect(amount.value).toBe('250');
    fireEvent.change(amount, { target: { value: '400' } });
    fireEvent.change(within(dialog).getByLabelText('Notify at (%)'), { target: { value: '50, 90, 100' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save cap' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    const patch = calls.find((call) => call.method === 'PATCH')!;
    expect(patch.path).toBe('/api/hope/admin/tenants/t-1/spend-caps/cap-1');
    expect(patch.body).toEqual({ monthlyCapMicros: 400_000_000, notifyAtPct: [50, 90, 100], resourceStatus: 'ENABLED', expectedVersion: 3 });
    expect(patch.headers.get('if-match')).toBe('"3"');
  });

  it('explains a 412 in the dialog and offers to reload', async () => {
    stub({ conflict: true });
    await section();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit the cap on LLM · Azure OpenAI' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit the cap on LLM · Azure OpenAI' });
    fireEvent.change(within(dialog).getByLabelText('Monthly cap (USD)'), { target: { value: '400' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save cap' }));
    expect(await within(dialog).findByText('This was changed by someone else after you opened it')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Reload latest' })).toBeTruthy();
  });

  it('refuses an amount that is not a positive number, with the reason beside the field', async () => {
    stub();
    await section();
    fireEvent.click(screen.getByRole('button', { name: 'Add spend cap' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a monthly spend cap' });
    fireEvent.change(within(dialog).getByLabelText('Monthly cap (USD)'), { target: { value: '-3' } });
    expect(within(dialog).getByText('Enter an amount above zero.')).toBeTruthy();
    expect((within(dialog).getByRole('button', { name: 'Add cap' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('deletes a cap after a confirm', async () => {
    const calls = stub();
    await section();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete the cap on LLM · Azure OpenAI' }));
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete cap' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE')).toBe(true));
    expect(calls.find((call) => call.method === 'DELETE')!.path).toBe('/api/hope/admin/tenants/t-1/spend-caps/cap-1');
  });

  it('offers no change controls outside a platform-admin session', async () => {
    stub({ session: TENANT_ADMIN });
    await section();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Add spend cap' })).toBeNull());
    expect(screen.queryByRole('button', { name: /^Edit the cap/ })).toBeNull();
  });

  it('has no axe violations with caps listed', async () => {
    stub();
    const table = await section();
    await waitFor(() => expect(table.textContent).toContain('Azure OpenAI'));
    expect(await axe(table.closest('section') as HTMLElement)).toHaveNoViolations();
  });
});
