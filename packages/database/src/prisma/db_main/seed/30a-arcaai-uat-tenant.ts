/**
 * TASK-1140 — the ArcaAI UAT tenant, its departments and its identities.
 *
 * Two phases, matching the seed order in `index.ts`:
 *  - `seedArcaaiUatTenant`     after `seedTenantBucket`, before bucket provisioning: tenant row, frontend
 *                              config, buckets, the 19 departments.
 *  - `seedArcaaiUatIdentities` after `seedServiceAccount` (roles and departments exist): `uat.admin`, one
 *                              clinician per ALaaS department, and the `alaasv3-arcaai-uat` service account.
 *
 * Every row is CREATE-ONLY: a re-seed never reverts an admin edit, never rewrites a rotated credential, and
 * never widens a scope set an admin narrowed. Excluded from `RUN_SEED=safe` (`seed-mode.ts`); the tenant is
 * deliberately NOT in `ALL_TENANTS`. All names and addresses are synthetic.
 */
import { randomBytes } from 'crypto';
import * as bcryptjs from 'bcryptjs';
import type { CorePrismaClient } from '../../../client';
import { TenantPlan } from '../../../generated/core-prisma-client/client.js';
import { getNodeEnv } from '../../../env';
import { SEED_CUSTOMER_TENANT_IDS, SYSTEM_TENANT_ID, SYSTEM_USER_ID } from './00-constants';
import { TENANT_FRONTEND_CONFIGS } from './05-tenant';
import { seedTenantBucket } from './05a-tenant-bucket';
import { ARCAAI_UAT_DEPARTMENTS, ARCAAI_UAT_TENANT } from './30-arcaai-uat-tenant.generated';
import { computeSecretVerifier, credentialsRefFor, shouldSeedServiceAccountSecrets } from './94-service-account';
import { resolveApiKeyPepper } from './api-key-pepper';

/** The live `uat.admin` user id. */
export const UAT_ADMIN_USER_ID = '01a19875-c403-7f18-a84b-633ec103b2e3';

/** ALaaS departments that get a resident clinician, in the order the users are created. */
export const ARCAAI_UAT_CLINICIAN_DEPARTMENT_CODES = [
  'GEN',
  'SURG',
  'RHEUM',
  'NEUR',
  'ORTH',
  'HEME',
  'BREN',
  'DERM',
  'DIET',
  'NEPH',
  'SONC',
] as const;

/** Static user ids, in the `70000000-…` users range, clear of `SEED_USER_IDS` (which ends at …0047). */
const UAT_CLINICIAN_ID_BASE = 101;
const uatClinicianId = (index: number): string => `70000000-0000-0000-0000-${String(UAT_CLINICIAN_ID_BASE + index).padStart(12, '0')}`;

/** Fixture secret, dev/test only — same style and gate as `SEED_SERVICE_ACCOUNT_DEV_SECRETS`. Never used elsewhere. */
export const UAT_SERVICE_ACCOUNT_DEV_SECRET = 'hope_svcsec_test_7c2e9a41d05b48f6a3e1b8d7094c6f25e0a1d39b84c7f6025e1a9d3b7c40e86f';

export const ARCAAI_UAT_SERVICE_ACCOUNT = {
  id: 'e0000000-0000-0000-0000-000000000002',
  clientId: 'alaasv3-arcaai-uat',
  displayName: 'ALaaS v3 ArcaAI UAT',
  description: 'Machine identity for the ALaaS v3 integration on the ArcaAI UAT tenant. Rotate to obtain a usable secret outside dev/test.',
  scopes: [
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
  ],
  tokenTtlSeconds: 900,
} as const;

export const seedArcaaiUatTenant = async (client: CorePrismaClient): Promise<void> => {
  console.log('Seeding ArcaAI UAT tenant...');
  const tenantId = ARCAAI_UAT_TENANT.id;

  // Tenant. CREATE-ONLY; by key as well as id because `key` is unique.
  const existingTenant = await client.tenant.findFirst({ where: { OR: [{ id: tenantId }, { key: ARCAAI_UAT_TENANT.key }] } });
  if (!existingTenant) {
    await client.tenant.create({
      data: {
        id: tenantId,
        name: ARCAAI_UAT_TENANT.name,
        key: ARCAAI_UAT_TENANT.key,
        description: ARCAAI_UAT_TENANT.description,
        plan: TenantPlan[ARCAAI_UAT_TENANT.plan as keyof typeof TenantPlan],
        createdBy: SYSTEM_USER_ID,
      },
    });
  }

  // Frontend config: the same values the ArcaAI customer tenant carries.
  const template = TENANT_FRONTEND_CONFIGS.find((c) => c.tenantId === SEED_CUSTOMER_TENANT_IDS.ARCAAI);
  if (!template) throw new Error('Cannot seed UAT frontend config: ArcaAI TENANT_FRONTEND_CONFIGS entry is missing.');
  const existingConfig = await client.tenantFrontendConfig.findFirst({ where: { tenantId } });
  if (!existingConfig) {
    await client.tenantFrontendConfig.create({ data: { ...template, tenantId } });
  }

  await seedTenantBucket(client, [{ id: tenantId, key: ARCAAI_UAT_TENANT.key }]);

  // Departments, keeping the live ids. `isRootDepartment` is a snapshot attribute with no column
  // (a root department is simply one with no `parentDepartmentId`), so it is not written.
  // No `promptConfig` carries an id: they hold only contextVariables / preferredSections / abbreviationDensity.
  let createdDepartments = 0;
  for (const dept of ARCAAI_UAT_DEPARTMENTS) {
    const existing = await client.department.findFirst({ where: { OR: [{ id: dept.id }, { tenantId, code: dept.code }] } });
    if (existing) continue;
    const { isRootDepartment: _isRoot, promptConfig, summaryTrigger, ...columns } = dept;
    await client.department.create({
      data: {
        ...columns,
        tenantId,
        summaryTrigger: summaryTrigger as never,
        ...(promptConfig ? { promptConfig } : {}),
        createdBy: SYSTEM_USER_ID,
      },
    });
    createdDepartments += 1;
  }
  console.log(`  ArcaAI UAT: ${createdDepartments} department(s) created (${ARCAAI_UAT_DEPARTMENTS.length - createdDepartments} already present)`);
};

const UAT_USERS = [
  {
    id: UAT_ADMIN_USER_ID,
    username: 'uat.admin',
    roleName: 'TENANT_ADMIN',
    departmentCode: 'GEN',
    profile: { firstName: 'UAT', lastName: 'Administrator', email: 'uat.admin@example.com' },
    staffId: undefined as string | undefined,
    tags: ['admin', 'tenant', 'arcaai-uat'],
  },
  ...ARCAAI_UAT_CLINICIAN_DEPARTMENT_CODES.map((code, index) => ({
    id: uatClinicianId(index),
    username: `uat.${code.toLowerCase()}.doctor`,
    roleName: 'DOCTOR',
    departmentCode: code as string,
    profile: { firstName: 'Test', lastName: `${code} Doctor`, email: `uat.${code.toLowerCase()}.doctor@example.com` },
    staffId: `UAT-DR-${code}` as string | undefined,
    tags: ['clinical', 'doctor', 'arcaai-uat'],
  })),
];

export const seedArcaaiUatIdentities = async (client: CorePrismaClient): Promise<void> => {
  console.log('Seeding ArcaAI UAT identities...');
  const tenantId = ARCAAI_UAT_TENANT.id;

  // Pinned, as in 03-role.ts: the seed client is unscoped and a customer may hold a role of the same name.
  const roles = await client.role.findMany({ where: { tenantId: SYSTEM_TENANT_ID, resourceStatus: { not: 'DELETED' } } });
  const roleMap = new Map(roles.map((r) => [r.name, r]));
  // Same password fallback as 91-user.ts: every seeded user starts on the documented demo password.
  const defaultPassword = await bcryptjs.hash('password123', 10);

  for (const u of UAT_USERS) {
    const existing = await client.user.findFirst({ where: { OR: [{ id: u.id }, { username: u.username }] } });
    const userId = u.id;
    // `username` is globally unique: reusing another user's row would grant that user this role here.
    if (existing && existing.id !== u.id) {
      throw new Error(`Username "${u.username}" is already held by user ${existing.id}; refusing to grant it a role in ${tenantId}.`);
    }
    if (!existing) {
      await client.user.create({
        data: { id: u.id, username: u.username, password: defaultPassword, isServiceAccount: false, tags: u.tags, createdBy: SYSTEM_USER_ID },
      });
      await client.userProfile.create({
        data: { userId: u.id, ...u.profile, ...(u.staffId ? { staffId: u.staffId } : {}) },
      });
    }

    const role = roleMap.get(u.roleName);
    if (!role) {
      console.warn(`  Warning: Role "${u.roleName}" not found for user "${u.username}"`);
    } else if (!(await client.userRoleAssignment.findFirst({ where: { userId, roleId: role.id, tenantId } }))) {
      await client.userRoleAssignment.create({ data: { userId, roleId: role.id, tenantId } });
    }

    const department = await client.department.findFirst({ where: { tenantId, code: u.departmentCode } });
    if (!department) {
      throw new Error(`Department "${u.departmentCode}" not found in tenant ${tenantId} for user "${u.username}"; run seedArcaaiUatTenant first.`);
    }
    if (!(await client.userDepartment.findFirst({ where: { userId, tenantId } }))) {
      await client.userDepartment.create({ data: { userId, departmentId: department.id, tenantId, isPrimary: true } });
    }
  }

  // Service account: authority is declared here, the credential follows the 94-service-account gate.
  const account = ARCAAI_UAT_SERVICE_ACCOUNT;
  const existingAccount = await client.serviceAccount.findFirst({ where: { OR: [{ id: account.id }, { clientId: account.clientId }] } });
  if (!existingAccount) {
    const devFixture = shouldSeedServiceAccountSecrets(getNodeEnv());
    const secretVerifier = devFixture
      ? computeSecretVerifier(UAT_SERVICE_ACCOUNT_DEV_SECRET, await resolveApiKeyPepper())
      : randomBytes(32).toString('hex'); // inert: no preimage exists
    await client.serviceAccount.create({
      data: {
        id: account.id,
        tenantId,
        clientId: account.clientId,
        displayName: account.displayName,
        description: account.description,
        scopes: [...account.scopes],
        superAdmin: false,
        tokenTtlSeconds: account.tokenTtlSeconds,
        credentialsRef: credentialsRefFor(account.clientId),
        secretVerifier,
      },
    });
    console.log(`  Created service account "${account.clientId}" (${devFixture ? 'dev/test fixture secret' : 'inert: rotate to obtain a secret'}).`);
  }
  console.log(`Seeded ArcaAI UAT identities (${UAT_USERS.length} users)`);
};
