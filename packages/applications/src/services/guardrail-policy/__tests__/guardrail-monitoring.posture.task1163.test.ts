/**
 * TASK-1163 — `GET admin/guardrail/metrics/posture`: each check's state in force, for one tenant or the platform
 * default, and how many tenants are unprotected. Resolution is the availability resolver's; this pins what the
 * route adds on top: the gate, one batched read, the attribution of each check, and the platform summary.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { ForbiddenException } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';
import { effectiveGuardrailPolicy } from '../../guardrail-availability/policy-v2';
import { GuardrailMonitoringService } from '../guardrail-monitoring.service';

const NOW = new Date('2026-11-06T12:00:00Z');
const ACME = 'aaaaaaaa-0000-4000-8000-000000000001';
const BETA = 'bbbbbbbb-0000-4000-8000-000000000002';
const GAMMA = 'cccccccc-0000-4000-8000-000000000003';
const UNKNOWN = 'dddddddd-0000-4000-8000-000000000004';

const SYSTEM_POLICIES = { directions: {}, checks: { pii_leak: { enabled: false, setBy: 'platform_admin' }, jailbreak_detection: { action: 'block', setBy: 'platform_admin' } } };
const ACME_POLICIES = { directions: {}, checks: { pii_leak: { enabled: true, setBy: 'platform_admin' }, prompt_safety: { enabled: false, setBy: 'tenant_admin' } } };

function makeService(
  opts: {
    roles?: string[];
    clsTenantId?: string | null;
    rows?: Array<{ tenantId: string; policies: unknown }>;
    tenants?: string[];
  } = {},
) {
  const store = new Map<string, unknown>([
    ['user', { id: 'admin-1', roles: opts.roles ?? ['SUPER_ADMIN'] }],
    ['tenantId', opts.clsTenantId ?? null],
  ]);
  const cls = {
    get: vi.fn((key: string) => store.get(key)),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    run: vi.fn(async (work: () => Promise<unknown>) => {
      const saved = new Map(store);
      try {
        return await work();
      } finally {
        store.clear();
        for (const [key, value] of saved) store.set(key, value);
      }
    }),
  };
  const readTenants: unknown[] = [];
  const rows = opts.rows ?? [
    { tenantId: SYSTEM_TENANT_ID, policies: SYSTEM_POLICIES },
    { tenantId: ACME, policies: ACME_POLICIES },
  ];
  const policyRows = {
    findAll: vi.fn(async () => {
      readTenants.push(store.get('tenantId'));
      return rows;
    }),
    findByTenantId: vi.fn(),
  };
  const tenantRows = {
    findActiveTenants: vi.fn(async () => {
      readTenants.push(store.get('tenantId'));
      return [SYSTEM_TENANT_ID, ...(opts.tenants ?? [ACME, BETA, GAMMA])].map((id) => ({ id }));
    }),
  };
  const evaluations = new Proxy({}, { get: () => vi.fn(() => { throw new Error('posture reads no evaluation row'); }) });
  const service = new GuardrailMonitoringService(
    evaluations as any,
    policyRows as any,
    tenantRows as any,
    {} as any,
    {} as any,
    { emit: vi.fn() } as any,
    cls as any,
    undefined,
  );
  service.now = () => NOW;
  return { service, policyRows, tenantRows, readTenants, store };
}

const byId = (checks: Array<{ checkId: string }>, id: string) => checks.find((check) => check.checkId === id) as any;

describe('posture — the gate (AC-10)', () => {
  it('a tenant admin is 403 and nothing is read', async () => {
    const { service, policyRows, tenantRows } = makeService({ roles: ['TENANT_ADMIN'] });
    await expect(service.posture({})).rejects.toBeInstanceOf(ForbiddenException);
    expect(policyRows.findAll).not.toHaveBeenCalled();
    expect(tenantRows.findActiveTenants).not.toHaveBeenCalled();
  });

  it('a super admin with a customer working tenant is 403', async () => {
    const { service, policyRows } = makeService({ clsTenantId: ACME });
    await expect(service.posture({ tenantId: ACME })).rejects.toBeInstanceOf(ForbiddenException);
    expect(policyRows.findAll).not.toHaveBeenCalled();
  });
});

describe('posture — reads', () => {
  it('reads every policy row in one batched query, whatever the tenant count', async () => {
    const { service, policyRows, tenantRows } = makeService({ tenants: Array.from({ length: 40 }, (_, index) => `tenant-${index}`) });
    await service.posture({});
    expect(policyRows.findAll).toHaveBeenCalledTimes(1);
    expect(tenantRows.findActiveTenants).toHaveBeenCalledTimes(1);
    expect(policyRows.findByTenantId).not.toHaveBeenCalled();
  });

  it('reads across tenants even from the SYSTEM context, and restores the context afterwards', async () => {
    const { service, readTenants, store } = makeService({ clsTenantId: SYSTEM_TENANT_ID });
    await service.posture({});
    expect(readTenants).toEqual([undefined, undefined]);
    expect(store.get('tenantId')).toBe(SYSTEM_TENANT_ID);
  });
});

describe('posture — checks (AC-3, AC-4)', () => {
  it('a chosen tenant gets exactly what the availability resolver puts in force', async () => {
    const response = await makeService().service.posture({ tenantId: ACME });
    const resolved = effectiveGuardrailPolicy(SYSTEM_POLICIES, ACME_POLICIES, 'platform_admin').checks;
    expect(response.tenantId).toBe(ACME);
    expect(response.checks.map(({ checkId, enabled, action, locked }) => ({ checkId, enabled, action, locked }))).toEqual(
      resolved.map(({ checkId, enabled, action, locked }) => ({ checkId, enabled, action, locked })),
    );
  });

  it('no tenant, and the SYSTEM id, both answer the platform default', async () => {
    const resolved = effectiveGuardrailPolicy(SYSTEM_POLICIES, null, 'platform_admin').checks;
    for (const query of [{}, { tenantId: SYSTEM_TENANT_ID }]) {
      const response = await makeService().service.posture(query);
      expect(response.checks.map(({ checkId, enabled }) => ({ checkId, enabled }))).toEqual(resolved.map(({ checkId, enabled }) => ({ checkId, enabled })));
    }
    expect((await makeService().service.posture({})).tenantId).toBeNull();
  });

  it('attributes each check: the tenant stated it, it follows SYSTEM, or no tier stated it', async () => {
    const { checks } = await makeService().service.posture({ tenantId: ACME });
    expect(byId(checks, 'pii_leak')).toMatchObject({ enabled: true, source: 'override' });
    expect(byId(checks, 'prompt_safety')).toMatchObject({ enabled: false, source: 'override' });
    expect(byId(checks, 'jailbreak_detection')).toMatchObject({ action: 'block', source: 'inherited' });
    expect(byId(checks, 'prompt_toxicity')).toMatchObject({ source: 'catalogue' });
  });

  it('on the platform default a SYSTEM statement is the override of the catalogue', async () => {
    const { checks } = await makeService().service.posture({});
    expect(byId(checks, 'pii_leak')).toMatchObject({ enabled: false, source: 'override' });
    expect(byId(checks, 'prompt_safety')).toMatchObject({ source: 'catalogue' });
  });

  it('the catalogue-locked check reads as catalogue, locked, whatever a row claims', async () => {
    const { checks } = await makeService({
      rows: [{ tenantId: ACME, policies: { directions: {}, checks: { medical_validation: { enabled: false } } } }],
    }).service.posture({ tenantId: ACME });
    expect(byId(checks, 'medical_validation')).toMatchObject({ enabled: true, action: 'block', locked: true, source: 'catalogue' });
  });

  it('carries the directions and a data-region action, and null where a check has none', async () => {
    const { checks } = await makeService().service.posture({ tenantId: ACME });
    expect(byId(checks, 'jailbreak_detection')).toMatchObject({ directions: ['inbound'], dataRegionAction: 'ignore', label: 'Jailbreak / prompt injection' });
    expect(byId(checks, 'medical_validation').dataRegionAction).toBeNull();
  });

  it('an unknown tenant answers like a tenant with no row, as the sibling routes do (no 404)', async () => {
    const response = await makeService().service.posture({ tenantId: UNKNOWN });
    expect(response.tenantId).toBe(UNKNOWN);
    expect(byId(response.checks, 'pii_leak')).toMatchObject({ enabled: false, source: 'inherited' });
  });
});

describe('posture — direction state', () => {
  const rows = [
    { tenantId: SYSTEM_TENANT_ID, policies: { directions: { outbound: { enabled: false } }, checks: {} } },
    { tenantId: ACME, policies: { directions: { inbound: { enabled: false }, outbound: { enabled: true } }, checks: {} } },
  ];

  it('the platform default answers the directions SYSTEM puts in force', async () => {
    const { directions } = await makeService({ rows }).service.posture({});
    expect(directions).toEqual({ inbound: { enabled: true }, outbound: { enabled: false } });
  });

  it("a chosen tenant answers its own, and the resolver's cascade decides each direction", async () => {
    const { service } = makeService({ rows });
    expect((await service.posture({ tenantId: ACME })).directions).toEqual({ inbound: { enabled: false }, outbound: { enabled: true } });
    expect((await service.posture({ tenantId: BETA })).directions).toEqual({ inbound: { enabled: true }, outbound: { enabled: false } });
  });

  it('a direction left unstated by every tier is on', async () => {
    const { directions } = await makeService().service.posture({ tenantId: ACME });
    expect(directions).toEqual({ inbound: { enabled: true }, outbound: { enabled: true } });
  });
});

describe('posture — platform summary (AC-5)', () => {
  it('counts customer tenants, never SYSTEM, and the tenants whose row states anything', async () => {
    const { summary } = await makeService().service.posture({});
    expect(summary.tenants).toBe(3);
    expect(summary.tenantsWithOverrides).toBe(1);
  });

  it('a tenant with no row counts as off when it inherits off, and an override back on does not', async () => {
    const { summary } = await makeService().service.posture({});
    // pii_leak: off on SYSTEM. BETA and GAMMA inherit it; ACME switched it back on.
    expect(summary.checksOff.find((check) => check.checkId === 'pii_leak')).toEqual({ checkId: 'pii_leak', label: expect.any(String), tenantsOff: 2 });
    // prompt_safety: on everywhere but ACME.
    expect(summary.checksOff.find((check) => check.checkId === 'prompt_safety')?.tenantsOff).toBe(1);
  });

  it('leaves out a check no tenant has off', async () => {
    const { summary } = await makeService().service.posture({});
    expect(summary.checksOff.find((check) => check.checkId === 'jailbreak_detection')).toBeUndefined();
    expect(summary.checksOff.find((check) => check.checkId === 'medical_validation')).toBeUndefined();
  });

  it('ignores the row of a tenant that is no longer active', async () => {
    const { summary } = await makeService({ tenants: [BETA] }).service.posture({});
    expect(summary).toMatchObject({ tenants: 1, tenantsWithOverrides: 0 });
    expect(summary.checksOff.find((check) => check.checkId === 'prompt_safety')).toBeUndefined();
  });

  it('stays platform-wide when a tenant is chosen', async () => {
    const platform = await makeService().service.posture({});
    const chosen = await makeService().service.posture({ tenantId: BETA });
    expect(chosen.summary).toEqual(platform.summary);
  });
});

describe('posture — content-free (AC-9)', () => {
  it('answers the frozen shape and nothing else, and touches no evaluation row', async () => {
    const response = await makeService().service.posture({ tenantId: ACME });
    expect(Object.keys(response).sort()).toEqual(['at', 'checks', 'directions', 'summary', 'tenantId']);
    expect(response.at).toBe(NOW.toISOString());
    expect(Object.keys(response.summary).sort()).toEqual(['checksOff', 'tenants', 'tenantsWithOverrides']);
    expect(Object.keys(response.checks[0]!).sort()).toEqual(
      ['action', 'checkId', 'dataRegionAction', 'directions', 'enabled', 'label', 'locked', 'source'].sort(),
    );
  });
});
