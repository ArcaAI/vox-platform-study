import { SYSTEM_TENANT_ID } from '../00-constants';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CorePrismaClient } from '../../../../client';

vi.mock('../05a-tenant-bucket', () => ({ seedTenantBucket: vi.fn(async () => undefined) }));
vi.mock('../api-key-pepper', () => ({ resolveApiKeyPepper: vi.fn(async () => 'test-pepper') }));

import { seedTenantBucket } from '../05a-tenant-bucket';
import { ARCAAI_UAT_DEPARTMENTS, ARCAAI_UAT_TENANT } from '../30-arcaai-uat-tenant.generated';
import {
  ARCAAI_UAT_CLINICIAN_DEPARTMENT_CODES,
  ARCAAI_UAT_SERVICE_ACCOUNT,
  UAT_ADMIN_USER_ID,
  UAT_SERVICE_ACCOUNT_DEV_SECRET,
  seedArcaaiUatIdentities,
  seedArcaaiUatTenant,
} from '../30a-arcaai-uat-tenant';
import { SEED_USER_IDS, SYSTEM_USER_ID } from '../00-constants';
import { computeSecretVerifier } from '../94-service-account';

type Row = Record<string, any>;

/** Minimal in-memory Prisma double: create-if-absent semantics are what is under test. */
const makeClient = () => {
  const tables = {
    tenant: [] as Row[],
    tenantFrontendConfig: [] as Row[],
    department: [] as Row[],
    user: [] as Row[],
    userProfile: [] as Row[],
    userRoleAssignment: [] as Row[],
    userDepartment: [] as Row[],
    serviceAccount: [] as Row[],
  };
  const writes = { create: 0, update: 0, upsert: 0 };
  const matches = (row: Row, where: Row | undefined): boolean => {
    if (!where) return true;
    if (Array.isArray(where.OR)) return where.OR.some((w: Row) => matches(row, w));
    return Object.entries(where).every(([k, v]) => row[k] === v);
  };
  const table = (name: keyof typeof tables) => ({
    findFirst: async ({ where }: { where?: Row } = {}) => tables[name].find((r) => matches(r, where)) ?? null,
    findUnique: async ({ where }: { where?: Row } = {}) => tables[name].find((r) => matches(r, where)) ?? null,
    create: async ({ data }: { data: Row }) => {
      writes.create += 1;
      tables[name].push({ ...data });
      return data;
    },
    update: async () => {
      writes.update += 1;
    },
    upsert: async () => {
      writes.upsert += 1;
    },
  });
  const roles = [
    { id: 'role-ta', name: 'TENANT_ADMIN', tenantId: SYSTEM_TENANT_ID },
    { id: 'role-doc', name: 'DOCTOR', tenantId: SYSTEM_TENANT_ID },
    // Another tenant's custom role with a built-in name, read last: it must never be the match.
    { id: 'role-customer-doc', name: 'DOCTOR', tenantId: 'customer-tenant' },
  ];
  const client = {
    tenant: table('tenant'),
    tenantFrontendConfig: table('tenantFrontendConfig'),
    department: table('department'),
    user: table('user'),
    userProfile: table('userProfile'),
    userRoleAssignment: table('userRoleAssignment'),
    userDepartment: table('userDepartment'),
    serviceAccount: table('serviceAccount'),
    role: {
      findMany: async (args?: { where?: { tenantId?: string } }) =>
        roles.filter((role) => !args?.where?.tenantId || role.tenantId === args.where.tenantId),
    },
  } as unknown as CorePrismaClient;
  return { client, tables, writes };
};

describe('TASK-1140 ArcaAI UAT tenant seed', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.mocked(seedTenantBucket).mockClear();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('seedArcaaiUatTenant', () => {
    it('creates the tenant with the live id, key and plan, plus a frontend config and buckets', async () => {
      const { client, tables } = makeClient();
      await seedArcaaiUatTenant(client);

      expect(tables.tenant).toHaveLength(1);
      expect(tables.tenant[0]).toMatchObject({ id: ARCAAI_UAT_TENANT.id, key: 'arcaai-uat', plan: 'ENTERPRISE', name: 'ArcaAI UAT' });
      expect(tables.tenantFrontendConfig).toHaveLength(1);
      expect(tables.tenantFrontendConfig[0]).toMatchObject({
        tenantId: ARCAAI_UAT_TENANT.id,
        transcriptionMode: 'BACKEND',
        transcriptionModeLocked: true,
        captureRawAudio: true,
      });
      expect(seedTenantBucket).toHaveBeenCalledWith(client, [expect.objectContaining({ id: ARCAAI_UAT_TENANT.id, key: 'arcaai-uat' })]);
    });

    it('creates all 19 departments keeping their ids, owned by the SYSTEM user', async () => {
      const { client, tables } = makeClient();
      await seedArcaaiUatTenant(client);

      expect(tables.department).toHaveLength(19);
      for (const dept of ARCAAI_UAT_DEPARTMENTS) {
        const row = tables.department.find((d) => d.code === dept.code);
        expect(row, dept.code).toBeDefined();
        expect(row!.id).toBe(dept.id);
        expect(row!.tenantId).toBe(ARCAAI_UAT_TENANT.id);
        expect(row!.createdBy).toBe(SYSTEM_USER_ID);
        expect(row).not.toHaveProperty('isRootDepartment');
      }
    });

    it('is create-only: a second run writes nothing new and never updates', async () => {
      const { client, writes } = makeClient();
      await seedArcaaiUatTenant(client);
      const afterFirst = { ...writes };
      await seedArcaaiUatTenant(client);

      expect(writes).toEqual(afterFirst);
      expect(writes.update).toBe(0);
      expect(writes.upsert).toBe(0);
    });
  });

  describe('seedArcaaiUatIdentities', () => {
    const seedBoth = async () => {
      const ctx = makeClient();
      await seedArcaaiUatTenant(ctx.client);
      await seedArcaaiUatIdentities(ctx.client);
      return ctx;
    };

    it('creates uat.admin as TENANT_ADMIN with the live id', async () => {
      vi.stubEnv('NODE_ENV', 'test');
      const { tables } = await seedBoth();
      const admin = tables.user.find((u) => u.username === 'uat.admin');
      expect(admin?.id).toBe('01a19875-c403-7f18-a84b-633ec103b2e3');
      expect(UAT_ADMIN_USER_ID).toBe(admin?.id);
      const assignment = tables.userRoleAssignment.find((a) => a.userId === admin!.id);
      expect(assignment).toMatchObject({ roleId: 'role-ta', tenantId: ARCAAI_UAT_TENANT.id });
      expect(admin!.password).toEqual(expect.any(String));
    });

    it('creates one DOCTOR per ALaaS department, each a member of its department', async () => {
      vi.stubEnv('NODE_ENV', 'test');
      const { tables } = await seedBoth();
      expect([...ARCAAI_UAT_CLINICIAN_DEPARTMENT_CODES].sort()).toEqual([
        'BREN',
        'DERM',
        'DIET',
        'GEN',
        'HEME',
        'NEPH',
        'NEUR',
        'ORTH',
        'RHEUM',
        'SONC',
        'SURG',
      ]);

      const doctors = tables.user.filter((u) => /^uat\..+\.doctor$/.test(u.username));
      expect(doctors).toHaveLength(11);
      const seedIds = new Set<string>(Object.values(SEED_USER_IDS));
      expect(new Set(tables.user.map((u) => u.id)).size).toBe(tables.user.length);

      for (const code of ARCAAI_UAT_CLINICIAN_DEPARTMENT_CODES) {
        const user = doctors.find((u) => u.username === `uat.${code.toLowerCase()}.doctor`);
        expect(user, code).toBeDefined();
        expect(seedIds.has(user!.id)).toBe(false);
        expect(user!.id).toMatch(/^70000000-0000-0000-0000-/);
        const profile = tables.userProfile.find((p) => p.userId === user!.id);
        expect(profile!.email).toMatch(/@example\.com$/);
        // The doctor id TASK-1118 sends at open, so find-or-provision reuses this user.
        expect(profile!.staffId).toBe(`UAT-DR-${code}`);
        expect(tables.userRoleAssignment.find((a) => a.userId === user!.id)).toMatchObject({ roleId: 'role-doc', tenantId: ARCAAI_UAT_TENANT.id });
        const dept = tables.department.find((d) => d.code === code && d.tenantId === ARCAAI_UAT_TENANT.id);
        expect(tables.userDepartment.find((m) => m.userId === user!.id)).toMatchObject({
          departmentId: dept!.id,
          tenantId: ARCAAI_UAT_TENANT.id,
          isPrimary: true,
        });
      }
    });

    it('refuses a username another user already holds, instead of granting that user TENANT_ADMIN here', async () => {
      vi.stubEnv('NODE_ENV', 'test');
      const { client, tables } = makeClient();
      await seedArcaaiUatTenant(client);
      tables.user.push({ id: 'someone-else', username: 'uat.admin' });

      await expect(seedArcaaiUatIdentities(client)).rejects.toThrow(/uat\.admin/);
      expect(tables.userRoleAssignment).toHaveLength(0);
    });

    it('creates the service account with EXACTLY the agreed scope set, bound to the UAT tenant', async () => {
      vi.stubEnv('NODE_ENV', 'test');
      const { tables } = await seedBoth();
      const expected = [
        'svc:admin:user:read',
        'svc:admin:user:write',
        'svc:consultation:session:read',
        'svc:consultation:session:write',
        'svc:consultation:report:read',
        'svc:consultation:report:write',
        'svc:stt:transcription:write',
        'svc:tenant:context-schema:read',
        'svc:workflows:execute',
        'svc:workflow:definition:read',
        'svc:workflow:run:read',
        'svc:workflow:run:write',
        'svc:agent:definition:read',
        'svc:agent:invocation:write',
        'svc:tenant:document-template:read',
        'svc:document-template:preference:read',
        'svc:document-template:preference:write',
        'svc:notification:inbox:read',
        'svc:notification:inbox:write',
        'svc:telemetry:write',
      ];
      const row = tables.serviceAccount.find((s) => s.clientId === 'alaasv3-arcaai-uat');
      expect(row).toBeDefined();
      expect(row!.tenantId).toBe(ARCAAI_UAT_TENANT.id);
      expect(row!.superAdmin).toBe(false);
      expect([...row!.scopes].sort()).toEqual([...expected].sort());
      expect(ARCAAI_UAT_SERVICE_ACCOUNT.scopes).toHaveLength(expected.length);
    });

    it('writes the fixture verifier in test', async () => {
      vi.stubEnv('NODE_ENV', 'test');
      const { tables } = await seedBoth();
      const row = tables.serviceAccount.find((s) => s.clientId === 'alaasv3-arcaai-uat');
      expect(row!.secretVerifier).toBe(computeSecretVerifier(UAT_SERVICE_ACCOUNT_DEV_SECRET, 'test-pepper'));
    });

    it('writes an inert verifier with no preimage when NODE_ENV=production', async () => {
      vi.stubEnv('NODE_ENV', 'production');
      const { tables } = await seedBoth();
      const row = tables.serviceAccount.find((s) => s.clientId === 'alaasv3-arcaai-uat');
      expect(row!.secretVerifier).toMatch(/^[0-9a-f]{64}$/);
      expect(row!.secretVerifier).not.toBe(computeSecretVerifier(UAT_SERVICE_ACCOUNT_DEV_SECRET, 'test-pepper'));
      expect(row!.secretVerifier).not.toBe(computeSecretVerifier(UAT_SERVICE_ACCOUNT_DEV_SECRET));
    });

    it('is create-only: a second run writes nothing', async () => {
      vi.stubEnv('NODE_ENV', 'test');
      const { client, writes } = await seedBoth();
      const afterFirst = { ...writes };
      await seedArcaaiUatIdentities(client);
      expect(writes).toEqual(afterFirst);
    });
  });
});
