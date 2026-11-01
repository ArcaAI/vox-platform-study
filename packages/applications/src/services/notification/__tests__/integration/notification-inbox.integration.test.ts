/**
 * TASK-1104 — the notification inbox against the REAL test database.
 *
 * What only a database can prove: the `(tenantId, targetUserId, dedupeKey)` unique key makes
 * CONCURRENT producer writes of one event a single row (`createIfAbsent` = INSERT … ON CONFLICT DO
 * NOTHING), the owner-scoped reads never see a colleague's row, and the retention sweep's soft delete
 * takes a row out of every inbox read.
 *
 * Prerequisites: `pnpm infra:test:up` + a migrated test DB (the orchestrator's `pnpm test:integration`).
 * Membership is stubbed (the `UserRoleAssignment` / `UserDepartment` graph is not what is under test);
 * the user row is the seeded system user, which satisfies the `targetUserId` FK.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getExtendedPrismaClient,
  // eslint-disable-next-line no-restricted-imports -- allow-list: integration test fixture; arrange/cleanup must see every tenant's rows.
  getPlatformAdminPrismaClient_Unscoped,
  type CorePrismaClient,
} from '@arcaai/database';
import { NotificationCategory, NotificationRepository, ResourceStatusType, setPhiReadSecrets } from '@arcaai/domains';
import { SecretsService, VaultSecretsProvider } from '../../../baseServices/_meta/secrets';
import { NotificationInboxService } from '../../notification-inbox.service';

const TENANT = '50000000-0000-0000-0000-000000001104';
const SYSTEM_USER_ID = '60000000-0000-0000-0000-000000000000';
const CONSULTATION = '0199c0de-0000-7000-8000-000000001104';

function unitOfWork() {
  const client = getExtendedPrismaClient();
  return { getDatabaseService: () => client, startTransaction: async () => {}, endTransaction: () => {} };
}

/**
 * The integration suite runs with SECRETS_PROVIDER=vault, so the PHI encrypt-on-write guard is
 * fail-closed: a real Transit-backed SecretsService is required (built as SecretsModule does, from
 * the test Vault in .env.test) — never a mock, never SECRETS_PROVIDER=env.
 */
async function bootVaultSecrets(): Promise<SecretsService> {
  const env = (key: string) => {
    const v = process.env[key];
    if (!v) throw new Error(`${key} is required for the Vault-backed SecretsService (.env.test)`);
    return v;
  };
  const provider = new VaultSecretsProvider({
    addr: env('VAULT_ADDR'),
    roleId: env('VAULT_ROLE_ID'),
    secretId: env('VAULT_SECRET_ID'),
    namespace: process.env.VAULT_NAMESPACE || undefined,
    kvMount: process.env.VAULT_KV_MOUNT ?? 'secret',
    kvPrefix: process.env.VAULT_KV_PREFIX ?? 'hope',
    transitMount: process.env.VAULT_TRANSIT_MOUNT ?? 'transit',
    transitKey: process.env.VAULT_TRANSIT_KEY ?? 'hope-globalsetting',
    transitKeyPhi: process.env.VAULT_TRANSIT_KEY_PHI ?? 'hope-phi',
    requestTimeoutMs: Number(process.env.VAULT_REQUEST_TIMEOUT_MS ?? 5000),
  });
  const secrets = new SecretsService(provider, {});
  await secrets.boot();
  setPhiReadSecrets(secrets);
  return secrets;
}

function inboxService(repository: NotificationRepository, secrets: SecretsService) {
  const member = { findFirst: vi.fn(async () => ({ id: 'm', tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED })) };
  const userRepository = { findFirst: vi.fn(async () => ({ id: SYSTEM_USER_ID, isServiceAccount: false })) };
  const fanout = { publishCreated: vi.fn(), publishRead: vi.fn(), publishReadAll: vi.fn() };
  const cls = { get: (key: string) => (key === 'tenantId' ? TENANT : undefined), set: vi.fn() };
  return new NotificationInboxService(
    repository,
    member as never,
    member as never,
    userRepository as never,
    fanout as never,
    { emit: vi.fn() } as never,
    cls as never,
    secrets,
  );
}

describe('notification inbox (integration, TASK-1104)', () => {
  let base: CorePrismaClient;
  let repository: NotificationRepository;
  let secrets: SecretsService;

  beforeAll(async () => {
    base = getPlatformAdminPrismaClient_Unscoped();
    await base.$connect();
    secrets = await bootVaultSecrets();
    repository = new NotificationRepository(unitOfWork() as never);
  });

  afterAll(async () => {
    await base.$executeRaw`DELETE FROM core."Notification" WHERE "tenantId" = ${TENANT}`;
    await base.$executeRaw`DELETE FROM core."User" WHERE "id" = ${SYSTEM_USER_ID} AND "username" = 'task-1104-inbox-owner'`;
    await base.$disconnect();
  });

  beforeEach(async () => {
    // The integration setup truncates every table before each test, so the seeded system user the
    // `targetUserId` FK points at is gone; re-create the minimal row (idempotent).
    await base.$executeRaw`INSERT INTO core."User" ("id", "username", "password", "updatedAt")
      VALUES (${SYSTEM_USER_ID}, 'task-1104-inbox-owner', 'x', NOW()) ON CONFLICT ("id") DO NOTHING`;
    await base.$executeRaw`DELETE FROM core."Notification" WHERE "tenantId" = ${TENANT}`;
  });

  const input = {
    tenantId: TENANT,
    targetUserId: SYSTEM_USER_ID,
    category: NotificationCategory.NOTE_READY as const,
    dedupeKey: `note:${CONSULTATION}:v14:NOTE_READY`,
    subject: { type: 'Consultation', id: CONSULTATION },
    data: { consultationId: CONSULTATION, encounterSeq: 1, lifecycleVersion: 14 },
  };

  it('concurrent writes of one event leave exactly one row (unique dedupe key)', async () => {
    const service = inboxService(repository, secrets);

    const outcomes = await Promise.all(Array.from({ length: 5 }, () => service.createSystem(input)));

    expect(outcomes.filter((o) => o.created)).toHaveLength(1);
    expect(new Set(outcomes.map((o) => o.id)).size).toBe(1);
    const rows = await base.notification.findMany({ where: { tenantId: TENANT, dedupeKey: input.dedupeKey } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.category).toBe('NOTE_READY');
    expect(rows[0]!.resourceSubscriptionId).toBeNull();
  });

  it('the owner reads it; a colleague id in the same tenant reads nothing and cannot mark it', async () => {
    const service = inboxService(repository, secrets);
    const { id } = await service.createSystem(input);

    const own = await service.list({ caller: { credentialClass: 'jwt', principalId: SYSTEM_USER_ID } }, {});
    expect(own.data.map((item) => item.id)).toEqual([id]);
    await expect(service.unreadCount({ caller: { credentialClass: 'jwt', principalId: SYSTEM_USER_ID } })).resolves.toEqual({ unread: 1 });

    const colleague = '70000000-0000-0000-0000-000000001104';
    await expect(repository.findInbox({ tenantId: TENANT, targetUserId: colleague })).resolves.toEqual({
      items: [],
      nextCursor: null,
      hasMore: false,
    });
    await expect(repository.markRead(id, TENANT, colleague, true)).resolves.toBeNull();
  });

  it('a soft-deleted (retention-swept) row leaves every inbox read', async () => {
    const service = inboxService(repository, secrets);
    const { id } = await service.createSystem(input);

    await repository.softDelete(id);

    await expect(repository.countUnread(TENANT, SYSTEM_USER_ID)).resolves.toBe(0);
    await expect(repository.findInbox({ tenantId: TENANT, targetUserId: SYSTEM_USER_ID })).resolves.toEqual(expect.objectContaining({ items: [] }));
  });
});
