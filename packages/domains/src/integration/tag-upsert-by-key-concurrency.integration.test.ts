/**
 * TASK-1103 (W2 review fix) — `TagRepository.upsertByKey` under concurrency, against a real
 * PostgreSQL database.
 *
 * With a tenant context registered, the tenant-scope extension merges `tenantId` into the upsert's
 * `where`, so Prisma cannot issue a native `INSERT … ON CONFLICT` and runs read-then-insert. Two
 * concurrent FIRST writers of one (tenant, resource, key) therefore race the insert; the loser hits
 * `Tag_tenantId_resource_key_unique` (P2002) and must be retried as an update. The property under
 * test — both writes succeed, exactly ONE row survives, exactly one caller reports `created` — is a
 * database property and cannot be proven with a mocked delegate.
 *
 * Prerequisites (same as its siblings in this folder):
 *   1. Start test infrastructure: pnpm infra:test:up
 *   2. Push schema: pnpm test:db:push
 *   3. Run tests: pnpm test:integration
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  getExtendedPrismaClient,
  // eslint-disable-next-line no-restricted-imports -- allow-list: integration test fixture; the arrange/assert reads bypass the tenant scope under test.
  getPlatformAdminPrismaClient_Unscoped,
  setTenantContextProvider,
  type CorePrismaClient,
} from '@arcaai/database';
import { TagRepository } from '../repositories/generated/core/TagRepository';

const TEST_TENANT_ID = '50000000-0000-0000-0000-000000000000';
const RESOURCE_TYPE = 'ContextItemVersion';
const TAG_KEY = 'external-sync:task1103-race';

/** Minimal UnitOfWork stub — the `repository-soft-delete` precedent in this folder. */
function createUnitOfWorkStub() {
  const extendedClient = getExtendedPrismaClient();
  return {
    getDatabaseService: () => extendedClient,
    startTransaction: async () => {},
    endTransaction: () => {},
  };
}

describe('TASK-1103 TagRepository.upsertByKey concurrency (integration)', () => {
  let repository: TagRepository;
  let basePrisma: CorePrismaClient;

  beforeAll(async () => {
    // A real tenant context, so the extension rewrites the upsert exactly as it does at runtime.
    setTenantContextProvider({ getTenantId: () => TEST_TENANT_ID, isSuperAdmin: () => false });
    repository = new TagRepository(createUnitOfWorkStub() as never);
    basePrisma = getPlatformAdminPrismaClient_Unscoped();
    await basePrisma.$connect();
  });

  afterAll(async () => {
    await basePrisma.$executeRaw`DELETE FROM core."Tag" WHERE "tenantId" = ${TEST_TENANT_ID} AND "tagKey" = ${TAG_KEY}`;
    setTenantContextProvider(null);
    await basePrisma.$disconnect();
  });

  beforeEach(async () => {
    await basePrisma.$executeRaw`DELETE FROM core."Tag" WHERE "tenantId" = ${TEST_TENANT_ID} AND "tagKey" = ${TAG_KEY}`;
  });

  it('two parallel first writes of one key both succeed and leave exactly one row', async () => {
    // Several rounds, each on a fresh resource id, so the race is actually exercised.
    for (let round = 0; round < 5; round += 1) {
      const key = { tenantId: TEST_TENANT_ID, resourceTypeName: RESOURCE_TYPE, resourceId: `race-${round}`, tagKey: TAG_KEY };
      const results = await Promise.all([
        repository.upsertByKey(key, { tagValue: 'COMMITTED', metaData: { writer: 'a' } }),
        repository.upsertByKey(key, { tagValue: 'COMMITTED', metaData: { writer: 'b' } }),
      ]);

      expect(results.filter((r) => r.created)).toHaveLength(1);
      expect(results.every((r) => r.record.tagValue === 'COMMITTED')).toBe(true);

      const rows = await basePrisma.tag.findMany({
        where: { tenantId: TEST_TENANT_ID, resourceTypeName: RESOURCE_TYPE, resourceId: key.resourceId, tagKey: TAG_KEY },
      });
      expect(rows).toHaveLength(1);
      // The loser's write landed as an update of the winner's row.
      expect(rows[0].version).toBe(2);
    }
  });
});
