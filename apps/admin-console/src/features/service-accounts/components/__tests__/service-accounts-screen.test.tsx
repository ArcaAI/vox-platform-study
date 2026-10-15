/**
 * TASK-1070 — Service accounts screen: list, create + edit (If-Match), rotate,
 * revoke, and the one-time client-secret contract (shown once, gone on close).
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { ServiceAccount, ServiceAccountScope } from '../../api/types';
import { ServiceAccountsScreen } from '../service-accounts-screen';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function account(overrides: Partial<ServiceAccount> = {}): ServiceAccount {
  return {
    id: 'sa-1',
    tenantId: '00000000-0000-0000-0000-000000000000',
    clientId: 'hope_svc_abc123',
    displayName: 'Nightly reconciliation bot',
    description: null,
    scopes: ['svc:admin:department:manage'],
    allowedTenantIds: null,
    allowedIps: null,
    superAdmin: false,
    tokenTtlSeconds: 900,
    credentialsRef: 'secret/hope/service-accounts/sa-1',
    rotationOverlapActive: false,
    previousCredentialExpiresAt: null,
    rotatedAt: null,
    lastUsedAt: null,
    resourceStatus: 'ENABLED',
    version: 3,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-02T00:00:00.000Z',
    ...overrides,
  };
}

const ACCOUNTS = [account(), account({ id: 'sa-2', clientId: 'hope_svc_def456', displayName: 'ALaaS bridge', scopes: ['svc:consultation:session:read'] })];

const SCOPES: ServiceAccountScope[] = [
  { scope: 'svc:admin:department:manage', description: 'Manage departments', category: 'Admin' },
  { scope: 'svc:consultation:session:read', description: 'Read consultations', category: 'Consultation' },
];

const SECRET = 'x'.repeat(48);

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
  ifMatch: string | null;
}

function stubFetch(): RecordedCall[] {
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const call: RecordedCall = {
        url: String(input),
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        ifMatch: headers.get('if-match'),
      };
      calls.push(call);
      const base = '/api/hope/admin/service-accounts';
      if (call.url.includes('/users/me/settings')) return call.method === 'GET' ? Response.json([]) : Response.json({ ok: true });
      if (call.url === `${base}/scopes`) return Response.json(SCOPES);
      if (call.method === 'GET' && call.url === base) return Response.json(ACCOUNTS);
      if (call.method === 'GET' && call.url === `${base}/sa-1`) return Response.json(ACCOUNTS[0], { headers: { etag: '"3"' } });
      if (call.method === 'POST' && call.url === base)
        return Response.json({ ...account({ id: 'sa-9', clientId: 'hope_svc_new999', displayName: 'New bot' }), clientSecret: SECRET, provisionAt: 'secret/x' }, { status: 201 });
      if (call.method === 'POST' && call.url === `${base}/sa-1/rotate`) return Response.json({ ...ACCOUNTS[0], clientSecret: SECRET, provisionAt: 'secret/x' });
      if (call.method === 'PATCH' && call.url === `${base}/sa-1`) return Response.json({ ...ACCOUNTS[0], displayName: 'Renamed', version: 4 }, { headers: { etag: '"4"' } });
      if (call.method === 'DELETE' && call.url === `${base}/sa-1`) return new Response(null, { status: 204 });
      throw new Error(`Unhandled fetch: ${call.method} ${call.url}`);
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openDrawer() {
  fireEvent.click(await screen.findByRole('button', { name: 'Open Nightly reconciliation bot' }));
  return screen.findByRole('dialog');
}

describe('ServiceAccountsScreen', () => {
  it('lists machine identities with clientId, scopes and token TTL', async () => {
    stubFetch();
    renderWithProviders(<ServiceAccountsScreen />);
    expect(screen.getByRole('heading', { level: 1, name: 'Service accounts' })).toBeDefined();
    expect(await screen.findByText('hope_svc_abc123')).toBeDefined();
    expect(screen.getByText('ALaaS bridge')).toBeDefined();
    expect(screen.getAllByText('15 min').length).toBe(2);
    expect(screen.getByText(/2 accounts/)).toBeDefined();
  });

  it('creates an account and shows clientId + clientSecret exactly once', async () => {
    const calls = stubFetch();
    renderWithProviders(<ServiceAccountsScreen />);
    fireEvent.click(await screen.findByRole('button', { name: 'Create service account' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Display name/), { target: { value: 'New bot' } });
    fireEvent.click(await within(dialog).findByLabelText('svc:admin:department:manage'));
    fireEvent.change(within(dialog).getByLabelText(/Allowed IPs/), { target: { value: '10.0.0.1, 10.0.0.2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));

    const secretDialog = await screen.findByRole('dialog', { name: 'Service account created' });
    expect(within(secretDialog).getByText('hope_svc_new999')).toBeDefined();
    expect(within(secretDialog).getByText(SECRET)).toBeDefined();
    expect(within(secretDialog).getByText(/won.t be shown again/i)).toBeDefined();
    expect(within(secretDialog).getByRole('button', { name: 'Copy client ID' })).toBeDefined();
    expect(within(secretDialog).getByRole('button', { name: 'Copy client secret' })).toBeDefined();

    const post = calls.find((call) => call.method === 'POST' && call.url.endsWith('/service-accounts'));
    expect(post?.body).toEqual({ displayName: 'New bot', scopes: ['svc:admin:department:manage'], allowedIps: ['10.0.0.1', '10.0.0.2'], tokenTtlSeconds: 900 });

    // Esc must never forfeit the unrecoverable secret — only "Done" closes it.
    fireEvent.keyDown(secretDialog, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Service account created' })).toBeDefined();
    expect(within(secretDialog).queryByRole('button', { name: 'Close' })).toBeNull();

    const done = within(secretDialog).getByRole('button', { name: 'Done' });
    expect((done as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(secretDialog).getByLabelText(/I stored the client secret/));
    fireEvent.click(done);
    await waitFor(() => expect(screen.queryByText(SECRET)).toBeNull());
  });

  it('edits an account with If-Match from the read ETag', async () => {
    const calls = stubFetch();
    renderWithProviders(<ServiceAccountsScreen />);
    const drawer = await openDrawer();
    fireEvent.click(await within(drawer).findByRole('button', { name: 'Edit' }));
    const form = await screen.findByRole('dialog', { name: 'Edit service account' });
    fireEvent.change(within(form).getByLabelText(/Display name/), { target: { value: 'Renamed' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'PATCH')).toBe(true));
    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.ifMatch).toBe('"3"');
    expect(patch?.body).toMatchObject({ displayName: 'Renamed' });
  });

  it('rotates after confirmation and shows the new secret once', async () => {
    const calls = stubFetch();
    renderWithProviders(<ServiceAccountsScreen />);
    const drawer = await openDrawer();
    fireEvent.click(await within(drawer).findByRole('button', { name: 'Rotate secret' }));
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Rotate secret' }));
    const secretDialog = await screen.findByRole('dialog', { name: 'Client secret rotated' });
    expect(within(secretDialog).getByText(SECRET)).toBeDefined();
    expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/sa-1/rotate'))).toBe(true);
  });

  it('revokes after a destructive confirmation', async () => {
    const calls = stubFetch();
    renderWithProviders(<ServiceAccountsScreen />);
    const drawer = await openDrawer();
    fireEvent.click(await within(drawer).findByRole('button', { name: 'Revoke' }));
    const confirm = await screen.findByRole('alertdialog');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Revoke account' }));
    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE' && call.url.endsWith('/sa-1'))).toBe(true));
  });

  it('has no axe violations with rows rendered', async () => {
    stubFetch();
    const { container } = renderWithProviders(<ServiceAccountsScreen />);
    await screen.findByText('hope_svc_abc123');
    expect(await axe(container)).toHaveNoViolations();
  });
});
