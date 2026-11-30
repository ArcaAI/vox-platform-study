/**
 * TASK-954 — the Tenant Dashboard a non-elevated session gets at `/dashboard`.
 *
 * Every region reads something the gateway already serves a tenant admin,
 * scoped to its own tenant; nothing on it reads the `manage:PlatformMetrics`
 * platform-wide routes. The audit card carries no "Audit Logs" link, because
 * `/audit-logs` is a tier-10-19 screen a tenant admin cannot open.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { TenantDashboard } from '../tenant-dashboard';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const TENANT_ID = 'tnt-1';

/** A tenant admin: never a working tenant, always its own tenant as the effective scope. */
const TENANT_SESSION = {
  user: { id: 'u-1', username: 'tenant_admin', email: 'admin@arca.ai', roles: ['TENANT_ADMIN'], tenantId: TENANT_ID },
  isElevated: false,
  workingTenantId: null,
  workingTenantName: null,
  impersonatingUserId: null,
  impersonatingUsername: null,
  effectiveUser: { id: 'u-1', username: 'tenant_admin', email: 'admin@arca.ai', roles: ['TENANT_ADMIN'], tenantId: TENANT_ID, departmentId: null },
  effectiveIsElevated: false,
  effectiveTenantId: TENANT_ID,
};

const USAGE = {
  totalUsers: 21,
  totalDepartments: 8,
  totalPromptTemplates: 37,
  storageUsedBytes: 14_000_000,
  storageQuotaBytes: 5_000_000_000,
  transcriptionMinutes: 9.58,
  summaries24h: 3,
  totalConsultations: 9,
};

const HEALTH = {
  status: 'degraded',
  timestamp: new Date().toISOString(),
  services: {
    text: { status: 'healthy', service: 'Text', duration_ms: 42 },
    harness: { status: 'down', service: 'Clinical Documentation Harness', error: 'ECONNREFUSED' },
  },
};

const AUDIT = {
  data: [
    {
      id: 'al_1',
      createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      action: 'UPDATE',
      eventType: 'department.update',
      resourceType: 'DEPARTMENT',
      resourceId: 'dept_gen',
      responsibleUser: { id: 'u-1', displayName: 'ArcaAI Administrator', email: 'admin@arca.ai' },
    },
  ],
  count: 1,
  limit: 10,
  page: 0,
};

type RouteOverrides = Partial<Record<'usage' | 'health' | 'audit' | 'tenants', () => Response>>;

/** TASK-1188 G3 / H6 — the tenant's own latency per provider and BYO calls (`tenants/me/*`). */
const LATENCY = {
  from: '2026-11-16T00:00:00.000Z',
  to: '2026-11-23T00:00:00.000Z',
  rows: [{ tenantId: TENANT_ID, provider: 'openai', attempts: 120, errors: 3, errorRatePct: 2.5, p50LatencyMs: 640, p95LatencyMs: 3400, p50TtftMs: null, p95TtftMs: null }],
  limit: 50,
  offset: 0,
  hasMore: false,
};
/** TASK-1188 C-4 — the tenant's own caps: one reached. */
const MY_CAPS = [
  {
    id: 'cap-1',
    tenantId: TENANT_ID,
    service: 'llm',
    provider: 'azure',
    connectionId: null,
    monthlyCapMicros: 100000000,
    notifyAtPct: [80, 100],
    resourceStatus: 'ENABLED',
    period: '2026-11',
    spentMicros: 104000000,
    spentPct: 104,
    reached: true,
    lastNotifiedPct: 100,
    lastNotifiedPeriod: '2026-11',
    version: 2,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
  },
];
const BYO = {
  from: LATENCY.from,
  to: LATENCY.to,
  data: [
    {
      id: 'att-1',
      requestId: 'req-1',
      startedAt: '2026-11-22T10:15:00.000Z',
      service: 'text',
      operation: 'summarize',
      provider: 'openai-compatible',
      connectionId: 'c-1',
      model: 'llama-3.1-70b',
      agentSlug: 'discharge-summary',
      deployment: 'BYOK',
      locality: 'local',
      status: 'ok',
      errorClass: null,
      totalMs: 1830,
      ttftMs: null,
      inputTokens: 900,
      outputTokens: 300,
      requestBytes: 4096,
      responseBytes: 2048,
      cpuSeconds: 0.12,
      inboundDecision: 'ALLOW',
      outboundDecision: 'WARN',
      evaluationIds: ['ev-1'],
    },
  ],
  nextCursor: null,
  hasMore: false,
  limit: 25,
};

function installFetch(overrides: RouteOverrides = {}) {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url === '/api/auth/session') return Response.json(TENANT_SESSION);
    if (url.includes(`admin/tenants/${TENANT_ID}/usage`)) return (overrides.usage ?? (() => Response.json(USAGE)))();
    if (url.includes('admin/tenants')) {
      return (overrides.tenants ?? (() => Response.json({ data: [{ id: TENANT_ID, name: 'ArcaAI', key: 'ARCAAI' }], count: 1, limit: 500, page: 0 })))();
    }
    if (url.includes('admin/health/services')) return (overrides.health ?? (() => Response.json(HEALTH)))();
    if (url.includes('admin/audit-logs')) return (overrides.audit ?? (() => Response.json(AUDIT)))();
    if (url.includes('tenants/me/usage-latency')) return Response.json(LATENCY);
    if (url.includes('tenants/me/spend-caps')) return Response.json(MY_CAPS);
    if (url.includes('admin/providers/')) return Response.json([]);
    if (url.includes('tenants/me/byo-activity')) return Response.json(BYO);
    throw new Error(`Unexpected fetch in test: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function callsTo(fetchMock: ReturnType<typeof installFetch>, fragment: string): number {
  return fetchMock.mock.calls.filter(([input]) => String(input).includes(fragment)).length;
}

describe('TenantDashboard', () => {
  it('renders the tenant usage tiles, named after the caller’s own tenant', async () => {
    const fetchMock = installFetch();
    renderWithProviders(<TenantDashboard />);

    expect(screen.getByRole('heading', { level: 1, name: 'Tenant Dashboard' })).toBeDefined();
    expect(await screen.findByText('ArcaAI')).toBeDefined();

    const stats = await screen.findByRole('region', { name: /key metrics/i });
    expect(await within(stats).findByText('9')).toBeDefined();
    expect(within(stats).getByText('Consultations')).toBeDefined();
    expect(within(stats).getByText('9.58')).toBeDefined();
    expect(within(stats).getByText('Transcription minutes')).toBeDefined();
    expect(within(stats).getByText('3')).toBeDefined();
    expect(within(stats).getByText('Summaries (24h)')).toBeDefined();
    expect(within(stats).getByText('Storage used')).toBeDefined();
    // The quota rides along as the tile hint ("of <quota>"), never as a bare number.
    expect(within(stats).getByText(/^of /)).toBeDefined();

    // The usage read is the caller's OWN tenant, and nothing platform-wide is ever requested.
    await waitFor(() => expect(callsTo(fetchMock, `admin/tenants/${TENANT_ID}/usage`)).toBeGreaterThan(0));
    expect(callsTo(fetchMock, 'admin/platform/')).toBe(0);
  });

  it('renders the footprint card, the services strip and the recent activity without an audit-logs link', async () => {
    installFetch();
    renderWithProviders(<TenantDashboard />);

    const heading = await screen.findByRole('heading', { name: 'Tenant footprint' });
    const footprint = heading.closest('[data-slot="card"]') as HTMLElement;
    expect(await within(footprint).findByText('Users')).toBeDefined();
    expect(within(footprint).getByText('21')).toBeDefined();
    expect(within(footprint).getByText('Departments')).toBeDefined();
    expect(within(footprint).getByText('8')).toBeDefined();
    expect(within(footprint).getByText('Prompts')).toBeDefined();
    expect(within(footprint).getByText('37')).toBeDefined();

    expect((await screen.findAllByText('Text')).length).toBeGreaterThan(0);
    expect(screen.getByText('(down · ECONNREFUSED)')).toBeDefined();

    expect(await screen.findByText('department.update')).toBeDefined();
    expect(screen.getByText('admin@arca.ai')).toBeDefined();
    // `/audit-logs` is tier 10-19 — a tenant admin gets no link into a 404.
    expect(screen.queryByRole('link', { name: /audit logs/i })).toBeNull();
  });

  it('surfaces a block error with retry when the usage read fails', async () => {
    let attempts = 0;
    installFetch({
      usage: () => {
        attempts += 1;
        return attempts === 1 ? Response.json({ message: 'usage unavailable' }, { status: 503 }) : Response.json(USAGE);
      },
    });
    renderWithProviders(<TenantDashboard />);

    const stats = await screen.findByRole('region', { name: /key metrics/i });
    expect(await within(stats).findByText('usage unavailable')).toBeDefined();
  });

  it('shows the tenant’s own latency per provider and its BYO calls with their safety checks (TASK-1188 G3 / H6)', async () => {
    const fetchMock = installFetch();
    renderWithProviders(<TenantDashboard />);

    const latency = await screen.findByRole('table', { name: 'Latency and errors by provider' });
    expect(within(latency).getByText('openai')).toBeDefined();
    expect(within(latency).getByText('3.4 s')).toBeDefined();
    const byo = await screen.findByRole('table', { name: 'Calls on the tenant’s own providers' });
    expect(within(byo).getByText('Allowed')).toBeDefined();
    expect(within(byo).getByText('Warned')).toBeDefined();
    // Its own tenant only: never the admin cross-tenant reads.
    expect(callsTo(fetchMock, 'admin/usage/')).toBe(0);
  });

  it('lists the tenant’s own spend caps with their progress, read-only (TASK-1188 C-4 / H4)', async () => {
    const fetchMock = installFetch();
    renderWithProviders(<TenantDashboard />);

    const caps = await screen.findByRole('table', { name: 'Monthly spend caps' });
    expect(within(caps).getByText('Reached')).toBeDefined();
    expect(within(caps).getByText(/\$104\.00 of \$100\.00/)).toBeDefined();
    expect(within(caps).getByRole('progressbar', { name: /104% of the monthly cap spent/ })).toBeDefined();
    expect(screen.queryByRole('button', { name: /Edit the cap|Add spend cap/ })).toBeNull();
    expect(callsTo(fetchMock, 'admin/tenants/') - callsTo(fetchMock, `admin/tenants/${TENANT_ID}/usage`)).toBe(0);
  });

  it('has no axe violations', async () => {
    installFetch();
    const { container } = renderWithProviders(<TenantDashboard />);
    await screen.findByText('department.update');
    await screen.findByText('21');
    expect(await axe(container)).toHaveNoViolations();
  });
});
