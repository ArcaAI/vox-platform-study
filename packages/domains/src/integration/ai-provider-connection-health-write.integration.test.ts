/**
 * TASK-1166 (F-1) — the health write, against a real PostgreSQL database.
 *
 * `updatedAt` is a Prisma `@updatedAt` column, which the client stamps on every typed update; only
 * the database can show that the health write leaves it (and the admin `_version`) where it was.
 *
 * Prerequisites (same as its siblings in this folder): pnpm infra:test:up, pnpm test:db:push,
 * then pnpm test:integration.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
// eslint-disable-next-line no-restricted-imports -- allow-list: integration test fixture, tenant context not yet established
import { getPlatformAdminPrismaClient_Unscoped, getExtendedPrismaClient, CorePrismaClient } from '@arcaai/database';
import { AiProviderConnectionRepository } from '../repositories/generated/core/AiProviderConnectionRepository';
import { AiProviderConnectionFactory } from '../factories/generated/core/AiProviderConnectionFactory';

const TEST_TENANT_ID = '50000000-0000-0000-0000-000000000000';
const SYSTEM_USER_ID = '60000000-0000-0000-0000-000000000000';

describe('TASK-1166 F-1 AiProviderConnection health write (integration)', () => {
  let repository: AiProviderConnectionRepository;
  let basePrisma: CorePrismaClient;
  const created: string[] = [];

  beforeAll(async () => {
    const extendedClient = getExtendedPrismaClient();
    repository = new AiProviderConnectionRepository({ getDatabaseService: () => extendedClient } as never);
    basePrisma = getPlatformAdminPrismaClient_Unscoped();
    await basePrisma.$connect();
  });

  afterEach(async () => {
    for (const id of created.splice(0)) {
      await basePrisma.$executeRaw`DELETE FROM core."AiProviderConnection" WHERE "id" = ${id}`;
    }
  });

  afterAll(async () => {
    await basePrisma.$disconnect();
  });

  it('writes the three health columns and leaves `_version` and `updatedAt` untouched', async () => {
    const slug = `f1-health-${Date.now()}`;
    const row = await repository.create(
      AiProviderConnectionFactory.CreateAiProviderConnection({
        tenantId: TEST_TENANT_ID,
        service: 'llm',
        provider: 'openai-compatible',
        slug,
        defaultForProvider: null,
        baseUrl: 'https://api.example.com/v1',
        enabled: true,
        createdBy: SYSTEM_USER_ID,
      } as never),
    );
    created.push(row.id);
    const before = await basePrisma.aiProviderConnection.findUniqueOrThrow({ where: { id: row.id } });

    const checkedAt = new Date(before.updatedAt.getTime() + 60_000);
    const count = await repository.writeHealth(
      row.id,
      { healthStatus: 'UNREACHABLE', healthCheckedAt: checkedAt, healthDetail: { errorClass: 'Timeout', httpStatus: null } },
      basePrisma,
    );

    const after = await basePrisma.aiProviderConnection.findUniqueOrThrow({ where: { id: row.id } });
    expect(count).toBe(1);
    expect(after.healthStatus).toBe('UNREACHABLE');
    expect(after.healthCheckedAt?.toISOString()).toBe(checkedAt.toISOString());
    expect(after.healthDetail).toEqual({ errorClass: 'Timeout', httpStatus: null });
    expect(after.version).toBe(before.version);
    expect(after.updatedAt.toISOString()).toBe(before.updatedAt.toISOString());
  });
});
