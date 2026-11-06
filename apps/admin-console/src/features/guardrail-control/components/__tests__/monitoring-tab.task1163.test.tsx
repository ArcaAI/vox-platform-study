/**
 * TASK-1163 — the Monitoring tab as the platform admin's overview across tenants. Pins the decisions:
 *   * the per-tenant table names tenants, carries the flag rate, sorts by block count and narrows on a click;
 *   * a searchable name picker replaces the typed UUID, and every panel narrows to the chosen tenant;
 *   * the posture panel shows the checks in force, and an off check says so in exact words on both views;
 *   * totals, each check and each tenant show the change against the previous equal window, never a verdict;
 *   * the drill-down names tenants, and marks the authored-prompt screen as its own kind of activity.
 */

import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { GUARDRAIL_CHECK_MONITOR_ONLY_LABEL, GUARDRAIL_CHECK_OFF_LABEL } from '../guardrail-control-logic';
import { MonitoringTab } from '../monitoring-tab';

vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: React.ReactElement<{ width?: number; height?: number }> }) =>
      React.cloneElement(children, { width: 800, height: 300 }),
  };
});

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SYSTEM = '00000000-0000-0000-0000-000000000000';
const ACME = 'aaaaaaaa-0000-4000-8000-000000000001';
const BETA = 'bbbbbbbb-0000-4000-8000-000000000002';
const STRANGER = 'eeeeeeee-0000-4000-8000-000000000005';

const TENANTS = [
  { id: SYSTEM, name: 'SYSTEM', key: 'system' },
  { id: ACME, name: 'Acme Hospital', key: 'acme' },
  { id: BETA, name: 'Beta Clinic', key: 'beta' },
];

const ACTIVITY = {
  from: '2026-11-05T12:00:00.000Z',
  to: '2026-11-06T12:00:00.000Z',
  bucket: '1h',
  tenantId: null,
  totals: { evaluations: 1000, allow: 880, warn: 80, block: 20, unverified: 20, flagRate: 0.1, overrides: 2 },
  series: [{ bucketStart: '2026-11-06T11:00:00.000Z', direction: 'inbound', decision: 'allow', count: 880 }],
  checks: [{ checkId: 'prompt_safety', direction: 'inbound', verdict: 'flag', actionTaken: 'warn', count: 30 }],
  topCategories: [],
  perTenant: [
    { tenantId: ACME, evaluations: 800, warn: 60, block: 4, unverified: 10 },
    { tenantId: BETA, evaluations: 150, warn: 15, block: 15, unverified: 8 },
    { tenantId: STRANGER, evaluations: 50, warn: 5, block: 1, unverified: 2 },
  ],
  perModel: [],
};

const PREVIOUS = {
  ...ACTIVITY,
  from: '2026-11-04T12:00:00.000Z',
  to: '2026-11-05T12:00:00.000Z',
  totals: { evaluations: 900, allow: 810, warn: 60, block: 18, unverified: 12, flagRate: 0.0867, overrides: 2 },
  checks: [{ checkId: 'prompt_safety', direction: 'inbound', verdict: 'flag', actionTaken: 'warn', count: 12 }],
  perTenant: [{ tenantId: BETA, evaluations: 120, warn: 10, block: 9, unverified: 8 }],
};

const PERFORMANCE = {
  at: '2026-11-06T12:00:00.000Z',
  available: false,
  windowLatencyP50: [],
  windowLatencyP95: [],
  modelLatencyP50: [],
  modelLatencyP95: [],
  judgeCallsPerSecond: null,
  peerCallsPerSecond: [],
  queueDepth: [],
  admissionRejectionsPerSecond: [],
  circuitBreakers: [],
  peerFailuresPerSecond: [],
  windowCacheHitRatio: [],
  evaluationsMissing: null,
  outbox: [],
};

const HEALTH = { at: '2026-11-06T12:00:00.000Z', models: [], undeterminedRate: null, lastEvaluationAt: null, secondsSinceLastEvaluation: null };

const CHECKS = [
  {
    checkId: 'jailbreak_detection',
    label: 'Jailbreak / prompt injection',
    directions: ['inbound'],
    enabled: true,
    action: 'warn',
    dataRegionAction: 'ignore',
    locked: false,
    source: 'inherited',
  },
  {
    checkId: 'pii_leak',
    label: 'PII leak',
    directions: ['outbound'],
    enabled: false,
    action: 'block',
    dataRegionAction: null,
    locked: false,
    source: 'override',
  },
  {
    checkId: 'medical_validation',
    label: 'Medical-domain validation',
    directions: ['inbound', 'outbound'],
    enabled: true,
    action: 'block',
    dataRegionAction: null,
    locked: true,
    source: 'catalogue',
  },
];

const ALL_ON = { inbound: { enabled: true }, outbound: { enabled: true } };

const SUMMARY = { tenants: 5, tenantsWithOverrides: 2, checksOff: [{ checkId: 'pii_leak', label: 'PII leak', tenantsOff: 3 }] };

const EVALUATION = {
  id: 'ev-1',
  tenantId: ACME,
  at: '2026-11-06T11:30:00.000Z',
  direction: 'inbound',
  decision: 'warn',
  caller: 'governed_prompt',
  consultationId: null,
  runId: null,
  nodeId: null,
  agentSlug: null,
  exempt: null,
  policyVersion: 'pv',
  noticeIds: [],
  checks: [],
  hasWithheldContent: false,
};

interface Stub {
  previousStatus?: number;
  tenantsStatus?: number;
  items?: unknown[];
  hasMore?: boolean;
  directions?: typeof ALL_ON;
}

function stubFetch({
  previousStatus = 200,
  tenantsStatus = 200,
  items = [EVALUATION, { ...EVALUATION, id: 'ev-2', tenantId: STRANGER, caller: 'text.generate' }],
  hasMore = false,
  directions = ALL_ON,
}: Stub = {}) {
  const urls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://test.local');
      urls.push(url);
      const path = url.pathname.replace('/api/hope/', '');
      if (path === 'admin/tenants') {
        if (tenantsStatus !== 200) return Response.json({ message: 'nope' }, { status: tenantsStatus });
        return Response.json({ data: TENANTS, count: TENANTS.length, limit: 200, page: 0 });
      }
      if (path === 'admin/guardrail/metrics/activity') {
        const previous = new Date(url.searchParams.get('to') as string).getTime() < Date.now() - 3_600_000;
        if (!previous) return Response.json(ACTIVITY);
        return previousStatus === 200 ? Response.json(PREVIOUS) : Response.json({ message: 'nope' }, { status: previousStatus });
      }
      if (path === 'admin/guardrail/metrics/posture') {
        return Response.json({ at: PERFORMANCE.at, tenantId: url.searchParams.get('tenantId'), directions, summary: SUMMARY, checks: CHECKS });
      }
      if (path === 'admin/guardrail/metrics/performance') return Response.json(PERFORMANCE);
      if (path === 'admin/guardrail/metrics/health') return Response.json(HEALTH);
      if (path === 'admin/guardrail/metrics/evaluations') return Response.json({ items, nextCursor: hasMore ? 'next-page' : null, hasMore });
      return Response.json({ message: `unstubbed ${path}` }, { status: 500 });
    }),
  );
  return urls;
}

const lastTo = (urls: URL[], path: string) => urls.filter((url) => url.pathname.endsWith(path)).at(-1);
const cells = (row: HTMLElement) => within(row).getAllByRole('cell').map((cell) => cell.textContent);

async function perTenantRows() {
  const table = await screen.findByRole('table', { name: 'Per-tenant breakdown' });
  await within(table).findByText('Acme Hospital');
  return within(table).getAllByRole('row').slice(1);
}

async function chooseTenant(name: string) {
  await screen.findByRole('table', { name: 'Per-tenant breakdown' });
  fireEvent.click(screen.getByRole('combobox', { name: 'Tenant' }));
  fireEvent.change(await screen.findByPlaceholderText('Search tenants…'), { target: { value: name.slice(0, 4) } });
  fireEvent.click(await screen.findByRole('option', { name: new RegExp(name) }));
}

describe('per-tenant table (AC-1)', () => {
  it('names tenants, carries the flag rate, and sorts by block count', async () => {
    stubFetch();
    renderWithProviders(<MonitoringTab />);
    const rows = await perTenantRows();
    expect(rows.map((row) => within(row).getAllByRole('cell')[0]!.textContent)).toEqual(['Beta Clinic', 'Acme Hospital', 'eeeeeeee']);
    expect(within(screen.getByRole('table', { name: 'Per-tenant breakdown' })).getByRole('columnheader', { name: 'Flag rate' })).toBeTruthy();
    expect(cells(rows[0]!).at(-1)).toContain('20.0%');
  });

  it('falls back to short ids when the tenant list cannot be read', async () => {
    stubFetch({ tenantsStatus: 500 });
    renderWithProviders(<MonitoringTab />);
    const table = await screen.findByRole('table', { name: 'Per-tenant breakdown' });
    expect(await within(table).findByText('bbbbbbbb')).toBeTruthy();
    fireEvent.click(screen.getByRole('combobox', { name: 'Tenant' }));
    expect(await screen.findByText('Tenant names could not be loaded.')).toBeTruthy();
  });
});

describe('narrowing to a tenant (AC-2)', () => {
  it('offers no field to type a UUID into', async () => {
    stubFetch();
    renderWithProviders(<MonitoringTab />);
    await screen.findByRole('table', { name: 'Per-tenant breakdown' });
    expect(screen.queryByLabelText(/Tenant id/)).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Tenant' }).textContent).toContain('All tenants');
  });

  it('searches by name, hides the SYSTEM tier, and narrows every panel', async () => {
    const urls = stubFetch();
    renderWithProviders(<MonitoringTab />);
    await screen.findByRole('table', { name: 'Per-tenant breakdown' });
    fireEvent.click(screen.getByRole('combobox', { name: 'Tenant' }));
    await screen.findByPlaceholderText('Search tenants…');
    expect(await screen.findByRole('option', { name: /Acme Hospital/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /SYSTEM/ })).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('Search tenants…'), { target: { value: 'beta' } });
    await waitFor(() => expect(screen.queryByRole('option', { name: /Acme Hospital/ })).toBeNull());
    fireEvent.click(screen.getByRole('option', { name: /Beta Clinic/ }));

    await waitFor(() => expect(lastTo(urls, '/metrics/posture')?.searchParams.get('tenantId')).toBe(BETA));
    await waitFor(() => expect(lastTo(urls, '/metrics/activity')?.searchParams.get('tenantId')).toBe(BETA));
    await waitFor(() => expect(lastTo(urls, '/metrics/evaluations')?.searchParams.get('tenantId')).toBe(BETA));
    expect(screen.getByRole('combobox', { name: 'Tenant' }).textContent).toContain('Beta Clinic');
  });

  it('narrows on a table row click, and "All tenants" widens again', async () => {
    const urls = stubFetch();
    renderWithProviders(<MonitoringTab />);
    const rows = await perTenantRows();
    fireEvent.click(rows[1]!);
    await waitFor(() => expect(lastTo(urls, '/metrics/activity')?.searchParams.get('tenantId')).toBe(ACME));

    fireEvent.click(screen.getByRole('combobox', { name: 'Tenant' }));
    fireEvent.click(await screen.findByRole('option', { name: /All tenants/ }));
    await waitFor(() => expect(lastTo(urls, '/metrics/activity')?.searchParams.get('tenantId')).toBeNull());
  });

  it('narrows from the keyboard: the tenant name in a row is a button', async () => {
    const urls = stubFetch();
    renderWithProviders(<MonitoringTab />);
    await perTenantRows();
    fireEvent.click(screen.getByRole('button', { name: 'Show Acme Hospital only' }));
    await waitFor(() => expect(lastTo(urls, '/metrics/activity')?.searchParams.get('tenantId')).toBe(ACME));
  });
});

describe('narrowing and the drill-down pages', () => {
  it('a new tenant starts the drill-down again from the first page', async () => {
    const urls = stubFetch({ hasMore: true });
    renderWithProviders(<MonitoringTab />);
    await screen.findByRole('table', { name: /Guardrail evaluations/ });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(lastTo(urls, '/metrics/evaluations')?.searchParams.get('cursor')).toBe('next-page'));
    fireEvent.click(await screen.findByRole('button', { name: 'Show Acme Hospital only' }));
    await waitFor(() => expect(lastTo(urls, '/metrics/evaluations')?.searchParams.get('tenantId')).toBe(ACME));
    expect(lastTo(urls, '/metrics/evaluations')?.searchParams.get('cursor')).toBeNull();
  });
});

describe('posture (AC-3, AC-4, AC-5)', () => {
  it('platform view: the summary, the checks off and the platform default', async () => {
    stubFetch();
    renderWithProviders(<MonitoringTab />);
    expect(await screen.findByText('Tenants with overrides')).toBeTruthy();
    const off = await screen.findByRole('table', { name: 'Checks off across tenants' });
    expect(cells(within(off).getAllByRole('row')[1]!)).toEqual(['PII leak', '3 of 5', GUARDRAIL_CHECK_OFF_LABEL]);
    const checks = screen.getByRole('table', { name: 'Platform default checks' });
    expect(within(checks).getByText(GUARDRAIL_CHECK_OFF_LABEL)).toBeTruthy();
  });

  it('says so when no tenant has a check off', async () => {
    stubFetch();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(String(input), 'http://test.local');
        if (url.pathname.endsWith('/metrics/posture')) {
          return Response.json({ at: PERFORMANCE.at, tenantId: null, directions: ALL_ON, summary: { ...SUMMARY, checksOff: [] }, checks: CHECKS });
        }
        return Response.json({ message: 'nope' }, { status: 500 });
      }),
    );
    renderWithProviders(<MonitoringTab />);
    expect(await screen.findByText('Every check is on for every tenant.')).toBeTruthy();
  });

  it('tenant view: state, action, data-region action and source of each check, and no platform summary', async () => {
    stubFetch();
    renderWithProviders(<MonitoringTab />);
    await chooseTenant('Acme Hospital');
    const table = await screen.findByRole('table', { name: 'Checks in force for Acme Hospital' });
    const [inherited, overridden, locked] = within(table).getAllByRole('row').slice(1);
    expect(cells(inherited!)).toEqual(['Jailbreak / prompt injection', 'inbound', 'On', 'warn', 'ignore', 'Inherited']);
    expect(cells(overridden!)).toEqual(['PII leak', 'outbound', GUARDRAIL_CHECK_OFF_LABEL, 'block', '—', 'Overridden']);
    expect(cells(locked!)).toEqual(['Medical-domain validation', 'inbound, outbound', 'OnLocked', 'block', '—', 'Catalogue default']);
    expect(screen.queryByText('Tenants with overrides')).toBeNull();
  });

  it('shows no monitor-only notice while both directions act', async () => {
    stubFetch();
    renderWithProviders(<MonitoringTab />);
    await screen.findByRole('table', { name: 'Platform default checks' });
    expect(screen.queryByText(/monitor only/i)).toBeNull();
  });

  it('a monitor-only direction: its checks say so, a check with another direction stays on, a disabled one stays off', async () => {
    stubFetch({ directions: { inbound: { enabled: false }, outbound: { enabled: true } } });
    renderWithProviders(<MonitoringTab />);
    const table = await screen.findByRole('table', { name: 'Platform default checks' });
    const [jailbreak, pii, medical] = within(table).getAllByRole('row').slice(1);
    expect(cells(jailbreak!)[2]).toBe(GUARDRAIL_CHECK_MONITOR_ONLY_LABEL);
    expect(cells(pii!)[2]).toBe(GUARDRAIL_CHECK_OFF_LABEL);
    expect(cells(medical!)[2]).toBe('OnLocked');
    expect(within(screen.getByRole('region', { name: 'Posture' })).getByRole('alert').textContent).toContain('Inbound is monitor only: its checks');
  });

  it('both directions monitor only: "Off, not protecting" still wins for a disabled check', async () => {
    stubFetch({ directions: { inbound: { enabled: false }, outbound: { enabled: false } } });
    renderWithProviders(<MonitoringTab />);
    await chooseTenant('Acme Hospital');
    const table = await screen.findByRole('table', { name: 'Checks in force for Acme Hospital' });
    const [jailbreak, pii, medical] = within(table).getAllByRole('row').slice(1);
    expect(cells(jailbreak!)[2]).toBe(GUARDRAIL_CHECK_MONITOR_ONLY_LABEL);
    expect(cells(pii!)[2]).toBe(GUARDRAIL_CHECK_OFF_LABEL);
    expect(cells(medical!)[2]).toBe(`${GUARDRAIL_CHECK_MONITOR_ONLY_LABEL}Locked`);
    expect(within(screen.getByRole('region', { name: 'Posture' })).getByRole('alert').textContent).toContain('Inbound and outbound are monitor only: their checks');
  });

  it('a failed posture read offers a retry and leaves the activity standing', async () => {
    stubFetch();
    const realFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) =>
        String(input).includes('/metrics/posture') ? Response.json({ message: 'nope' }, { status: 500 }) : realFetch(input, init),
      ),
    );
    renderWithProviders(<MonitoringTab />);
    expect(await screen.findByRole('table', { name: 'Per-tenant breakdown' })).toBeTruthy();
    const section = screen.getByRole('region', { name: 'Posture' });
    expect(await within(section).findByRole('button', { name: /retry/i })).toBeTruthy();
  });
});

describe('change against the previous window (AC-6)', () => {
  it('asks for the previous equal window, with the same tenant filter', async () => {
    const urls = stubFetch();
    renderWithProviders(<MonitoringTab />);
    await perTenantRows();
    const activity = urls.filter((url) => url.pathname.endsWith('/metrics/activity'));
    expect(activity).toHaveLength(2);
    const [current, previous] = activity.sort((a, b) => (b.searchParams.get('to') as string).localeCompare(a.searchParams.get('to') as string));
    expect(previous!.searchParams.get('to')).toBe(current!.searchParams.get('from'));
    const span = (url: URL) => Date.parse(url.searchParams.get('to') as string) - Date.parse(url.searchParams.get('from') as string);
    expect(span(previous!)).toBe(span(current!));
  });

  it('shows the absolute number and the change on the totals, neutrally', async () => {
    stubFetch();
    const { container } = renderWithProviders(<MonitoringTab />);
    await waitFor(() => expect(screen.getByLabelText('Evaluations, 1,000, up 100 vs previous window')).toBeTruthy());
    expect(screen.getByLabelText('Flag rate, 10.0%, up 1.3 pts vs previous window')).toBeTruthy();
    const deltas = [...container.querySelectorAll('[data-slot="stat-card-delta"]')];
    expect(deltas.length).toBeGreaterThanOrEqual(6);
    for (const delta of deltas) expect(delta.className).toContain('text-muted-foreground');
  });

  it('shows the change on each tenant and each check', async () => {
    stubFetch();
    renderWithProviders(<MonitoringTab />);
    const table = await screen.findByRole('table', { name: 'Per-tenant breakdown' });
    await waitFor(() => expect(within(table).getByText('+6')).toBeTruthy());
    const beta = within(table).getByRole('button', { name: 'Show Beta Clinic only' }).closest('tr')!;
    expect(cells(beta)).toEqual(['Beta Clinic', '150+30', '15+5', '15+6', '80', '20.0%+4.2 pts']);
    const checks = screen.getByRole('table', { name: 'Per-check results' });
    expect(within(checks).getByText('+18')).toBeTruthy();
  });

  it('still shows the absolute numbers when the previous window cannot be read', async () => {
    stubFetch({ previousStatus: 500 });
    const { container } = renderWithProviders(<MonitoringTab />);
    await perTenantRows();
    expect(screen.getAllByText('1,000').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('[data-slot="stat-card-delta"]')).toHaveLength(0);
  });
});

describe('drill-down (AC-8)', () => {
  it('shows the tenant name, and a short id for an unknown tenant', async () => {
    stubFetch();
    renderWithProviders(<MonitoringTab />);
    const table = await screen.findByRole('table', { name: /Guardrail evaluations/ });
    expect(await within(table).findByText('Acme Hospital')).toBeTruthy();
    expect(within(table).getByText('eeeeeeee')).toBeTruthy();
  });

  it('marks the authored-prompt screen, and only that caller', async () => {
    stubFetch();
    renderWithProviders(<MonitoringTab />);
    const table = await screen.findByRole('table', { name: /Guardrail evaluations/ });
    expect(within(table).getAllByText('Authored prompt')).toHaveLength(1);
    expect(screen.getByText(/does not add an advisory at approval/)).toBeTruthy();
  });
});

describe('accessibility', () => {
  it('has no axe violations on either view', async () => {
    stubFetch();
    const { container } = renderWithProviders(<MonitoringTab />);
    await perTenantRows();
    await waitFor(() => expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBe(0));
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(screen.getByRole('button', { name: 'Show Acme Hospital only' }));
    await screen.findByRole('table', { name: 'Checks in force for Acme Hospital' });
    await waitFor(() => expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBe(0));
    expect(await axe(container)).toHaveNoViolations();
  });
});
