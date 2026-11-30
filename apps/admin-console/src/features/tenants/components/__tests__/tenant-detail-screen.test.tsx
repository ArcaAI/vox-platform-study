/**
 * Frame 12.1 — Tenant detail screen: header + lifecycle actions, URL-synced
 * tabs, per-tab data states, and the OCC (412) handling on writes. fetch is
 * stubbed with URL/method branching across the tenant sub-resources.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useBreadcrumbStore } from '@/shared/navigation/breadcrumb-store';
import { renderWithProviders } from '@/test/render';
import type { Tenant, TenantConfig, TenantFrontendConfig, TenantUsage } from '../../api/types';
import { TenantDetailScreen } from '../tenant-detail-screen';

const push = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const DETAIL: Tenant = {
  id: 't-1',
  projectId: null,
  createdAt: '2025-03-02T10:00:00.000Z',
  updatedAt: '2025-06-28T10:00:00.000Z',
  resourceStatus: 'ENABLED',
  resourceStatusUpdatedAt: null,
  resourceStatusUpdatedBy: null,
  createdBy: null,
  updatedBy: null,
  version: 7,
  name: 'Sunrise Medical Group',
  key: 'tnt_9f2ka7',
  description: 'Flagship clinic network',
  plan: 'ENTERPRISE',
  tags: ['pilot', 'emea'],
};

const USAGE: TenantUsage = {
  totalUsers: 142,
  totalDepartments: 12,
  totalPromptTemplates: 34,
  storageUsedBytes: 612 * 1024 ** 3,
  storageQuotaBytes: 1024 ** 4,
  transcriptionMinutes: 5231,
  summaries24h: 87,
  totalConsultations: 20411,
};

/** TASK-959 — `GET admin/usage/summary?tenantId=t-1`, narrowed to the `storage` field the usage tab's breakdown row reads. */
const STORAGE_BREAKDOWN = {
  storage: { mediaGb: '1.500000', textGb: '0.250000', claimCheckGb: '0.010000', totalGb: '1.760000', asOf: '2026-08-30T23:59:59.999Z' },
};

const CONFIG: TenantConfig = {
  id: 'cfg-1',
  projectId: null,
  createdAt: '2025-03-02T10:00:00.000Z',
  updatedAt: '2025-06-28T10:00:00.000Z',
  resourceStatus: 'ENABLED',
  resourceStatusUpdatedAt: null,
  resourceStatusUpdatedBy: null,
  createdBy: null,
  updatedBy: null,
  name: 'ASR model',
  description: 'Default speech model',
  key: 'asr.model',
  defaultValue: 'base',
  value: 'large-v3',
  dataType: 'string',
  namespace: 'stt',
  tenantId: 't-1',
  tenantCode: 'tnt_9f2ka7',
  locked: false,
  version: 3,
};

const FRONTEND: TenantFrontendConfig = {
  id: 'fc-1',
  tenantId: 't-1',
  captureRawAudio: false,
  platformRawCaptureCapable: true,
  transcriptionMode: 'BACKEND',
  transcriptionModeLocked: false,
  captureMode: null,
  configJson: { theme: 'calm' },
  resourceStatus: 'ENABLED',
  createdAt: '2025-03-02T10:00:00.000Z',
  updatedAt: '2025-06-28T10:00:00.000Z',
  version: 2,
};

interface RecordedCall {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response | undefined): RecordedCall[] {
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({
        url,
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      const response = handler(url, init);
      if (!response) throw new Error(`Unhandled fetch: ${init?.method ?? 'GET'} ${url}`);
      return response;
    }),
  );
  return calls;
}

/**
 * TASK-986 W2 — the BFF session projection. `plan` is a SUPER_ADMIN-only field
 * on the gateway, so the detail screen reads `effectiveIsElevated` to decide
 * whether to offer the editor at all.
 */
const ELEVATED_SESSION = {
  user: { id: 'u-1', username: 'root', email: 'root@example.test', roles: ['SUPER_ADMIN'], tenantId: null },
  isElevated: true,
  workingTenantId: 't-1',
  workingTenantName: 'Sunrise Medical Group',
  impersonatingUserId: null,
  impersonatingUsername: null,
  effectiveUser: { id: 'u-1', username: 'root', email: 'root@example.test', roles: ['SUPER_ADMIN'], tenantId: null, departmentId: null },
  effectiveIsElevated: true,
  effectiveTenantId: 't-1',
};

const TENANT_ADMIN_SESSION = {
  ...ELEVATED_SESSION,
  user: { id: 'u-2', username: 'admin', email: 'admin@example.test', roles: ['TENANT_ADMIN'], tenantId: 't-1' },
  isElevated: false,
  effectiveUser: { id: 'u-2', username: 'admin', email: 'admin@example.test', roles: ['TENANT_ADMIN'], tenantId: 't-1', departmentId: null },
  effectiveIsElevated: false,
};

const PROVIDER_LATENCY = {
  from: '2026-11-16T00:00:00.000Z',
  to: '2026-11-23T00:00:00.000Z',
  rows: [{ tenantId: 't-1', provider: 'anthropic', attempts: 77, errors: 1, errorRatePct: 1.3, p50LatencyMs: 820, p95LatencyMs: 2100, p50TtftMs: null, p95TtftMs: null }],
  limit: 50,
  offset: 0,
  hasMore: false,
};

/** TASK-1188 C-4 — one provider-wide cap, 80 % spent. */
const SPEND_CAPS = [
  {
    id: 'cap-1',
    tenantId: 't-1',
    service: 'llm',
    provider: 'azure',
    connectionId: null,
    monthlyCapMicros: 250000000,
    notifyAtPct: [80, 100],
    resourceStatus: 'ENABLED',
    period: '2026-11',
    spentMicros: 200000000,
    spentPct: 80,
    reached: false,
    lastNotifiedPct: 80,
    lastNotifiedPeriod: '2026-11',
    version: 3,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
  },
];

/** Happy-path handlers for every tenant sub-resource; overrides win. */
function stubDetailFetch(overrides?: (url: string, init?: RequestInit) => Response | undefined): RecordedCall[] {
  return stubFetch((url, init) => {
    const method = init?.method ?? 'GET';
    const custom = overrides?.(url, init);
    if (custom) return custom;
    if (method === 'GET' && url === '/api/auth/session') return Response.json(ELEVATED_SESSION);
    if (method === 'GET' && url === '/api/hope/admin/tenants/t-1') return Response.json(DETAIL, { headers: { etag: '"7"' } });
    if (method === 'GET' && url === '/api/hope/admin/tenants/t-1/usage') return Response.json(USAGE);
    if (method === 'GET' && url.startsWith('/api/hope/admin/usage/summary')) return Response.json(STORAGE_BREAKDOWN);
    // TASK-1188 G3 / H6 — the Usage tab's latency per provider and BYO calls for THIS tenant.
    if (method === 'GET' && url.startsWith('/api/hope/admin/usage/provider-latency')) return Response.json(PROVIDER_LATENCY);
    if (method === 'GET' && url === '/api/hope/admin/tenants/t-1/spend-caps') return Response.json(SPEND_CAPS);
    if (method === 'GET' && url.startsWith('/api/hope/admin/providers/')) return Response.json([]);
    if (method === 'GET' && url.startsWith('/api/hope/admin/usage/byo-activity')) {
      return Response.json({ from: PROVIDER_LATENCY.from, to: PROVIDER_LATENCY.to, data: [], nextCursor: null, hasMore: false, limit: 25 });
    }
    if (method === 'GET' && url === '/api/hope/admin/tenants/t-1/tags') return Response.json({ tags: ['pilot', 'emea'] });
    if (method === 'GET' && url.startsWith('/api/hope/admin/tenants/configs/t-1')) {
      return Response.json({ data: [CONFIG], count: 1, limit: 100, page: 0 });
    }
    if (method === 'PATCH' && url === '/api/hope/admin/tenants/configs/t-1') return Response.json([{ ...CONFIG, version: 4 }]);
    if (method === 'GET' && url.startsWith('/api/hope/admin/tenant-frontend-config')) {
      return Response.json(FRONTEND, { headers: { etag: '"2"' } });
    }
    if (method === 'PUT' && url.startsWith('/api/hope/admin/tenant-frontend-config')) {
      return Response.json({ ...FRONTEND, version: 3 }, { headers: { etag: '"3"' } });
    }
    if (method === 'POST' && url === '/api/hope/admin/tenants/t-1/suspend') return Response.json({ ...DETAIL, resourceStatus: 'SUSPENDED' });
    if (method === 'PUT' && url === '/api/hope/admin/tenants/t-1/tags') return Response.json(DETAIL);
    if (method === 'DELETE' && url === '/api/hope/admin/tenants/t-1') return Response.json(DETAIL);
    return undefined;
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  push.mockClear();
  cleanup();
});

describe('TenantDetailScreen', () => {
  it('renders the tenant header, tabs and overview facts', async () => {
    stubDetailFetch();
    renderWithProviders(<TenantDetailScreen id="t-1" />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Sunrise Medical Group' })).toBeDefined();
    expect(screen.getAllByText('tnt_9f2ka7').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Active').length).toBeGreaterThan(0);
    for (const tab of ['Overview', 'Usage', 'Configs', 'Tags', 'Frontend config']) {
      expect(screen.getByRole('tab', { name: tab })).toBeDefined();
    }
    expect(screen.getByText('Flagship clinic network')).toBeDefined();
    // Detail screens publish their display name for the topbar breadcrumb.
    await waitFor(() => expect(useBreadcrumbStore.getState().trailing).toBe('Sunrise Medical Group'));
  });

  it('renders the 404-over-403 not-found state instead of crashing', async () => {
    stubFetch(() => Response.json({ message: 'Not Found' }, { status: 404 }));
    renderWithProviders(<TenantDetailScreen id="t-missing" />);

    expect(await screen.findByText(/tenant not found/i)).toBeDefined();
    expect(screen.getByText(/may not exist or you may not have access/i)).toBeDefined();
  });

  it('runs the suspend lifecycle action through its confirm dialog', async () => {
    const calls = stubDetailFetch();
    renderWithProviders(<TenantDetailScreen id="t-1" />);

    fireEvent.click(await screen.findByRole('button', { name: /^suspend$/i }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^suspend$/i }));

    await waitFor(() => expect(calls.some((call) => call.method === 'POST' && call.url === '/api/hope/admin/tenants/t-1/suspend')).toBe(true));
  });

  it('requires typing the tenant name to arm delete, then navigates back to the list', async () => {
    const calls = stubDetailFetch();
    renderWithProviders(<TenantDetailScreen id="t-1" />);

    fireEvent.click(await screen.findByRole('button', { name: /^delete$/i }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: /delete tenant/i }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    fireEvent.change(within(dialog).getByLabelText(/to confirm/i), { target: { value: 'Sunrise Medical Group' } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);

    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE' && call.url === '/api/hope/admin/tenants/t-1')).toBe(true));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/tenants'));
  });

  it('does not render a pipeline-resync action — AsrPipeline is retired (TASK-1006)', async () => {
    stubDetailFetch();
    renderWithProviders(<TenantDetailScreen id="t-1" />);

    await screen.findByRole('heading', { level: 1, name: 'Sunrise Medical Group' });
    expect(screen.queryByRole('button', { name: /resync pipeline templates/i })).toBeNull();
  });

  it('shows no Pipelines tile — the usage response carries no pipeline count (TASK-1006)', async () => {
    stubDetailFetch();
    renderWithProviders(<TenantDetailScreen id="t-1" />, { searchParams: '?tab=usage' });

    expect(await screen.findByText('Prompts')).toBeDefined();
    expect(screen.queryByText('Pipelines')).toBeNull();
  });

  it('shows usage stat tiles with formatted numbers and bytes', async () => {
    stubDetailFetch();
    renderWithProviders(<TenantDetailScreen id="t-1" />, { searchParams: '?tab=usage' });

    expect(await screen.findByText('142')).toBeDefined();
    expect(screen.getByText('20,411')).toBeDefined();
    expect(screen.getByText('612 GB')).toBeDefined();
    expect(screen.getByText(/of 1 TB/i)).toBeDefined();
  });

  it('shows the per-class storage breakdown beside the live storage-used figure (TASK-959)', async () => {
    stubDetailFetch();
    renderWithProviders(<TenantDetailScreen id="t-1" />, { searchParams: '?tab=usage' });

    // The existing live Media.size figure is unchanged.
    expect(await screen.findByText('612 GB')).toBeDefined();
    // The new per-class breakdown, read from the usage summary's storage block.
    expect(await screen.findByText('Media 1.50 GB')).toBeDefined();
    expect(screen.getByText('Text 0.2500 GB')).toBeDefined();
    expect(screen.getByText('Claim-check 0.0100 GB')).toBeDefined();
  });

  it('renders no breakdown row when the storage summary carries no snapshot', async () => {
    const calls = stubDetailFetch((url, init) => {
      if ((init?.method ?? 'GET') === 'GET' && url.startsWith('/api/hope/admin/usage/summary')) {
        return Response.json({ storage: null });
      }
      return undefined;
    });
    renderWithProviders(<TenantDetailScreen id="t-1" />, { searchParams: '?tab=usage' });

    expect(await screen.findByText('612 GB')).toBeDefined();
    expect(screen.queryByText(/^Media /)).toBeNull();
    await waitFor(() => expect(calls.some((call) => call.url.startsWith('/api/hope/admin/usage/summary'))).toBe(true));
  });

  it('removes a tag through its chip and PUTs the remaining set', async () => {
    const calls = stubDetailFetch();
    renderWithProviders(<TenantDetailScreen id="t-1" />, { searchParams: '?tab=tags' });

    fireEvent.click(await screen.findByRole('button', { name: /remove tag pilot/i }));
    await waitFor(() => {
      const put = calls.find((call) => call.method === 'PUT' && call.url === '/api/hope/admin/tenants/t-1/tags');
      expect(put?.body).toEqual({ tags: ['emea'] });
    });
  });

  it('adds a tag through the input and PUTs the extended set', async () => {
    const calls = stubDetailFetch();
    renderWithProviders(<TenantDetailScreen id="t-1" />, { searchParams: '?tab=tags' });

    fireEvent.change(await screen.findByLabelText(/new tag/i), { target: { value: 'apac' } });
    fireEvent.click(screen.getByRole('button', { name: /add tag/i }));
    await waitFor(() => {
      const put = calls.find((call) => call.method === 'PUT' && call.url === '/api/hope/admin/tenants/t-1/tags');
      expect(put?.body).toEqual({ tags: ['pilot', 'emea', 'apac'] });
    });
  });

  it('saves an edited config row with its per-row expectedVersion', async () => {
    const calls = stubDetailFetch();
    renderWithProviders(<TenantDetailScreen id="t-1" />, { searchParams: '?tab=configs' });

    const input = await screen.findByLabelText('Value for asr.model');
    fireEvent.change(input, { target: { value: 'medium' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save asr.model' }));

    await waitFor(() => {
      const patch = calls.find((call) => call.method === 'PATCH' && call.url === '/api/hope/admin/tenants/configs/t-1');
      expect(patch?.body).toEqual([{ id: 'cfg-1', value: 'medium', expectedVersion: 3 }]);
    });
  });

  it('saves the frontend config JSON with If-Match and the body expectedVersion', async () => {
    const calls = stubDetailFetch();
    renderWithProviders(<TenantDetailScreen id="t-1" />, { searchParams: '?tab=frontend-config' });

    const editor = await screen.findByLabelText(/frontend config json/i);
    fireEvent.change(editor, { target: { value: '{"captureRawAudio": true}' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    await waitFor(() => {
      const put = calls.find((call) => call.method === 'PUT' && call.url.startsWith('/api/hope/admin/tenant-frontend-config'));
      expect(put?.body).toEqual({ captureRawAudio: true, expectedVersion: 2 });
      expect(put?.headers.get('if-match')).toBe('"2"');
      expect(new URL(put?.url ?? '', 'http://test.local').searchParams.get('tenantId')).toBe('t-1');
    });
  });

  it('blocks saving syntactically invalid frontend-config JSON client-side', async () => {
    const calls = stubDetailFetch();
    renderWithProviders(<TenantDetailScreen id="t-1" />, { searchParams: '?tab=frontend-config' });

    const editor = await screen.findByLabelText(/frontend config json/i);
    fireEvent.change(editor, { target: { value: '{ not json' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByText(/not valid json/i)).toBeDefined();
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  it('renders the OCC conflict alert when the frontend-config save hits 412', async () => {
    stubDetailFetch((url, init) => {
      if (init?.method === 'PUT' && url.startsWith('/api/hope/admin/tenant-frontend-config')) {
        return Response.json({ message: 'Precondition failed' }, { status: 412 });
      }
      return undefined;
    });
    renderWithProviders(<TenantDetailScreen id="t-1" />, { searchParams: '?tab=frontend-config' });

    const editor = await screen.findByLabelText(/frontend config json/i);
    fireEvent.change(editor, { target: { value: '{"captureRawAudio": true}' } });
    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));

    expect(await screen.findByText(/changed by someone else/i)).toBeDefined();
    expect(screen.getByRole('button', { name: /reload latest/i })).toBeDefined();
  });
});

/**
 * TASK-986 W1 (owner ruling D-5) + W2 (R1 / owner decision D-1).
 *
 * The gateway now refuses EVERY PATCH — and every lifecycle transition — on the
 * two reserved rows with a 403, and `plan` is a SUPER_ADMIN-only field. The
 * console must not offer a control that can only fail, and must say why
 * (rule 11 §7).
 */
describe('TenantDetailScreen — reserved tenants and the plan editor (TASK-986)', () => {
  const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';

  it('offers the plan editor to an elevated caller and PATCHes `plan` with If-Match', async () => {
    const calls = stubDetailFetch((url, init) => {
      if ((init?.method ?? 'GET') === 'PATCH' && url === '/api/hope/admin/tenants/t-1') {
        return Response.json({ ...DETAIL, plan: 'PRO', version: 8 }, { headers: { etag: '"8"' } });
      }
      return undefined;
    });
    renderWithProviders(<TenantDetailScreen id="t-1" />);

    fireEvent.click(await screen.findByRole('button', { name: /change plan/i }));
    const dialog = await screen.findByRole('dialog');
    // TASK-1167 — TRIAL is no longer a plan.
    expect(within(dialog).queryByLabelText(/trial/i)).toBeNull();
    fireEvent.click(within(dialog).getByLabelText(/pro/i));
    fireEvent.click(within(dialog).getByRole('button', { name: /save plan/i }));

    await waitFor(() => {
      const patch = calls.find((call) => call.method === 'PATCH' && call.url === '/api/hope/admin/tenants/t-1');
      expect(patch?.body).toEqual({ plan: 'PRO', expectedVersion: 7 });
      expect(patch?.headers.get('if-match')).toBe('"7"');
    });
  });

  it('does not offer the plan editor to a tenant admin (the gateway would 403)', async () => {
    stubDetailFetch((url, init) => {
      if ((init?.method ?? 'GET') === 'GET' && url === '/api/auth/session') return Response.json(TENANT_ADMIN_SESSION);
      return undefined;
    });
    renderWithProviders(<TenantDetailScreen id="t-1" />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Sunrise Medical Group' })).toBeDefined();
    await waitFor(() => expect(screen.queryByRole('button', { name: /change plan/i })).toBeNull());
  });

  it('offers a platform admin the reference-set sync (TASK-1188 J4), and a tenant admin nothing', async () => {
    stubDetailFetch();
    renderWithProviders(<TenantDetailScreen id="t-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sync platform content' }));
    expect(await screen.findByRole('dialog', { name: 'Sync platform content into Sunrise Medical Group' })).toBeDefined();
    cleanup();
    stubDetailFetch((url, init) => ((init?.method ?? 'GET') === 'GET' && url === '/api/auth/session' ? Response.json(TENANT_ADMIN_SESSION) : undefined));
    renderWithProviders(<TenantDetailScreen id="t-1" />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Sunrise Medical Group' })).toBeDefined();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Sync platform content' })).toBeNull());
  });

  it('shows this tenant’s latency per provider and its BYO calls on the Usage tab (TASK-1188 G3 / H6)', async () => {
    const calls = stubDetailFetch();
    renderWithProviders(<TenantDetailScreen id="t-1" />, { searchParams: '?tab=usage' });
    const latency = await screen.findByRole('table', { name: 'Latency and errors by provider' });
    expect(within(latency).getByText('anthropic')).toBeDefined();
    expect(await screen.findByText('No calls on the tenant’s own providers in the last 7 days.')).toBeDefined();
    const reads = calls.filter((call) => call.url.includes('/admin/usage/provider-latency') || call.url.includes('/admin/usage/byo-activity'));
    expect(reads.length).toBeGreaterThanOrEqual(2);
    expect(reads.every((call) => new URL(call.url, 'http://x').searchParams.get('tenantId') === 't-1')).toBe(true);
  });

  it('shows the tenant’s spend caps on the Usage tab, with the add control for a platform admin (TASK-1188 C-4)', async () => {
    stubDetailFetch();
    renderWithProviders(<TenantDetailScreen id="t-1" />, { searchParams: '?tab=usage' });
    const caps = await screen.findByRole('region', { name: 'Spend caps' });
    expect(await within(caps).findByText('$200.00 of $250.00', { exact: false })).toBeDefined();
    expect(within(caps).getByRole('button', { name: 'Add spend cap' })).toBeDefined();
  });

  it('withholds every mutating action on a RESERVED tenant and states the reason', async () => {
    stubFetch((url, init) => {
      const method = init?.method ?? 'GET';
      if (method === 'GET' && url === '/api/auth/session') return Response.json(ELEVATED_SESSION);
      if (method === 'GET' && url === `/api/hope/admin/tenants/${SYSTEM_TENANT_ID}`) {
        return Response.json({ ...DETAIL, id: SYSTEM_TENANT_ID, key: '__SYSTEM__', name: 'System' }, { headers: { etag: '"1"' } });
      }
      return undefined;
    });
    renderWithProviders(<TenantDetailScreen id={SYSTEM_TENANT_ID} />);

    expect(await screen.findByRole('heading', { level: 1, name: 'System' })).toBeDefined();
    expect(screen.getByText(/protected platform tenant/i)).toBeDefined();
    for (const action of [/^suspend$/i, /^archive$/i, /^delete$/i, /change plan/i]) {
      expect(screen.queryByRole('button', { name: action })).toBeNull();
    }
  });
});
