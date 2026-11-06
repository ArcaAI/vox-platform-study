/**
 * TASK-1162 AC-1: restoring a checkpoint after a wipe. The tenant's rows are gone, the seed has
 * written rows of its own, and the checkpoint is the only copy. This pins what an operator really
 * gets back, including what is deliberately NOT restored: password hashes, API keys, service
 * accounts, provider secrets and platform-admin assignments.
 *
 * OPT-IN, as `reconcile.integration.test.ts`:
 *   HOPE_INTEG_DB=1 npx dotenv -e .env.test -- npx vitest run \
 *     --config packages/applications/src/services/tenant-checkpoint/restore/__tests__/integration/vitest.restore.config.ts \
 *     packages/applications/src/services/tenant-checkpoint/restore/__tests__/integration/wipe-restore.integration.test.ts
 *
 * The suite does not depend on how the schema was built, so it can also run with DATABASE_URL set
 * to a throwaway database built by `prisma migrate deploy`, where the immutability triggers exist.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool, type PoolClient } from 'pg';

import { CHECKPOINT_REGISTRY, tableName } from '../../../registry/registry';
import { scopePredicate } from '../../../registry/scope';
import { CheckpointReconciler } from '../../reconciler';
import { checkpointOf, fingerprintRows } from './test-exporter';

const WIPED = '1162a000-0000-4000-8000-000000001162';
const NEIGHBOUR = '1162b000-0000-4000-8000-000000001162';
const ACTOR = '60000000-0000-0000-0000-000000000000';
const SYSTEM = '00000000-0000-0000-0000-000000000000';
const RESET_MARKER = '!checkpoint-restore:password-reset-required';

const enabled = process.env.HOPE_INTEG_DB === '1' && !!process.env.DATABASE_URL;
const CAPTURED = CHECKPOINT_REGISTRY.filter((d) => d.policy !== 'EXCLUDED').map((d) => d.model);

interface Seeded {
  dept: string;
  tmpl: string;
  agent: string;
  role: string;
  user: string;
  key: string;
  account: string;
  connection: string;
  bucket: string;
  consult: string;
  ctx: string;
  media: string;
  audit: string;
}

describe.skipIf(!enabled)('tenant checkpoint restore after a wipe (integration)', () => {
  let pool: Pool;
  let c: PoolClient;
  let modelId: string;
  let s: Seeded;
  const reconciler = new CheckpointReconciler();

  const run = (sql: string, params: unknown[] = []) => c.query(sql, params);
  const one = async <T = any>(sql: string, params: unknown[] = []): Promise<T> => (await c.query(sql, params)).rows[0] as T;
  const count = async (table: string, id: string) => (await one<{ n: number }>(`SELECT count(*)::int AS n FROM core."${table}" WHERE id = $1`, [id])).n;
  const rowOf = async (table: string, id: string) => (await one<{ row: string }>(`SELECT t::text AS row FROM core."${table}" t WHERE id = $1`, [id]))?.row;

  /** Deletes every captured row of the tenants, as dropping schema `core` would. */
  async function wipe(tenants: readonly string[]): Promise<void> {
    await run('BEGIN');
    await run(`SET LOCAL session_replication_role = 'replica'`);
    const byKind = (kind: string) => CHECKPOINT_REGISTRY.filter((d) => d.policy !== 'EXCLUDED' && d.scope.kind === kind);
    for (const t of tenants) {
      for (const kind of ['parent', 'tenantMembers', 'tenantColumn']) {
        for (const d of byKind(kind)) await run(`DELETE FROM ${tableName(d)} s WHERE ${scopePredicate(d, 's')}`, [t]);
      }
    }
    for (const t of tenants) {
      const owned = `t1162-${t.slice(0, 5)}-%`;
      await run(`DELETE FROM core."User" WHERE username LIKE $1`, [owned]);
      await run(`DELETE FROM core."Role" WHERE name LIKE $1`, [owned]);
    }
    await run('COMMIT');
  }

  async function seedTenant(t: string): Promise<Seeded> {
    const ids: Seeded = {
      dept: randomUUID(), tmpl: randomUUID(), agent: randomUUID(), role: randomUUID(), user: randomUUID(), key: randomUUID(),
      account: randomUUID(), connection: randomUUID(), bucket: randomUUID(), consult: randomUUID(), ctx: randomUUID(), media: randomUUID(), audit: randomUUID(),
    };
    const tag = t.slice(0, 5);
    await run(`INSERT INTO core."Department" (id, "tenantId", name, code, "updatedAt") VALUES ($1, $2, 'Cardiology', 'CARD', now())`, [ids.dept, t]);
    await run(`INSERT INTO core."PromptTemplate" (id, "tenantId", name, content, category, "updatedAt") VALUES ($1, $2, 'greeting', 'Hello', 'CUSTOM', now())`, [ids.tmpl, t]);
    await run(
      `INSERT INTO core."Agent" (id, "tenantId", slug, name, task, "versionNumber", status, "isActive", "modelId", instruction, "publishedAt", "updatedAt")
       VALUES ($1, $2, 'triage', 'Triage', 'TEXT_GENERATION', 1, 'PUBLISHED', true, $3, '{"v":1}', now(), now())`,
      [ids.agent, t, modelId],
    );
    await run(`INSERT INTO core."Role" (id, "tenantId", name, "updatedAt") VALUES ($1, $2, $3, now())`, [ids.role, t, `t1162-${tag}-clerk`]);
    await run(`INSERT INTO core."User" (id, username, password, "updatedAt") VALUES ($1, $2, 'hash-original', now())`, [ids.user, `t1162-${tag}-doctor`]);
    await run(`INSERT INTO core."UserRoleAssignment" (id, "tenantId", "userId", "roleId", "updatedAt") VALUES ($1, $2, $3, $4, now())`, [randomUUID(), t, ids.user, ids.role]);
    await run(`INSERT INTO core."UserProfile" (id, "userId", "updatedAt") VALUES ($1, $2, now())`, [randomUUID(), ids.user]);
    await run(`INSERT INTO core."ApiKey" (id, "tenantId", "keyName", "keyHash", "keyPrefix", "keyStatus", "updatedAt") VALUES ($1, $2, 'k', $3, 'hk_', 'ACTIVE', now())`, [ids.key, t, `t1162-${ids.key}`]);
    await run(
      `INSERT INTO core."AiProviderConnection" (id, "tenantId", provider, slug, name, "encryptedApiKey", "keyVersion", "updatedAt") VALUES ($1, $2, 'openai', 'k', 'byo', 'vault:v1:old', 1, now())`,
      [ids.connection, t],
    );
    await run(`INSERT INTO core."TenantBucket" (id, "tenantId", name, slug, "bucketType", "updatedAt") VALUES ($1, $2, $3, 'files', 'CUSTOM', now())`, [ids.bucket, t, `t1162-${tag}-files`]);
    await run(`INSERT INTO core."Consultation" (id, "tenantId", "patientId", "appointmentDate", "doctorId", "updatedAt") VALUES ($1, $2, 'P-1', '2026-10-01', $3, now())`, [ids.consult, t, ids.user]);
    await run(`INSERT INTO core."ContextItem" (id, "tenantId", "consultationId", type, "updatedAt") VALUES ($1, $2, $3, 'WORKNOTE', now())`, [ids.ctx, t, ids.consult]);
    await run(
      `INSERT INTO core."Media" (id, "tenantId", name, uri, extension, "mimeType", size, hash, "bucketId", "updatedAt") VALUES ($1, $2, 'a.wav', 'audio/a.wav', 'wav', 'audio/wav', 3, 'h', $3, now())`,
      [ids.media, t, ids.bucket],
    );
    await run(`INSERT INTO core."AuditLog" (id, "tenantId", "resourceType", action, data, "previousData", "updatedAt") VALUES ($1, $2, 'Department', 'UPDATE', '{}', '{}', now())`, [ids.audit, t]);
    return ids;
  }

  async function restoreAll(cp: Awaited<ReturnType<typeof checkpointOf>>) {
    const client = await pool.connect();
    try {
      return await reconciler.reconcile(client, {
        tenantId: WIPED,
        categories: ['CONFIG_CONTENT', 'USERS_ACCESS', 'CLINICAL'],
        reader: await cp.open(),
        actorId: ACTOR,
        restoreId: randomUUID(),
        platformAdmin: true,
      });
    } finally {
      client.release();
    }
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL!.split('?')[0], max: 4 });
    c = await pool.connect();
    modelId = (await one<{ id: string }>(`SELECT id FROM core."AiModel" WHERE "tenantId" = $1 ORDER BY id LIMIT 1`, [SYSTEM])).id;
  });

  afterAll(async () => {
    if (!c) return;
    await wipe([WIPED, NEIGHBOUR]);
    c.release();
    await pool.end();
  });

  beforeEach(async () => {
    await wipe([WIPED, NEIGHBOUR]);
    await run(`DELETE FROM core."TenantBucket" WHERE name = 't1162-fresh-files'`);
    s = await seedTenant(WIPED);
    await seedTenant(NEIGHBOUR);
  });

  it('brings back content, members and clinical rows byte-identical, and retires what the seed wrote', async () => {
    const cp = await checkpointOf(c, WIPED);
    const before = {
      Department: await rowOf('Department', s.dept),
      PromptTemplate: await rowOf('PromptTemplate', s.tmpl),
      Agent: await rowOf('Agent', s.agent),
      Consultation: await rowOf('Consultation', s.consult),
      ContextItem: await rowOf('ContextItem', s.ctx),
      Media: await rowOf('Media', s.media),
    };
    const neighbour = await fingerprintRows(c, NEIGHBOUR, CAPTURED);

    await wipe([WIPED]);
    const seeded = randomUUID();
    await run(`INSERT INTO core."PromptTemplate" (id, "tenantId", name, content, category, "updatedAt") VALUES ($1, $2, 'from-seed', 'x', 'CUSTOM', now())`, [seeded, WIPED]);

    await restoreAll(cp);

    for (const [table, row] of Object.entries(before)) {
      const id = { Department: s.dept, PromptTemplate: s.tmpl, Agent: s.agent, Consultation: s.consult, ContextItem: s.ctx, Media: s.media }[table] as string;
      expect(await rowOf(table, id), table).toEqual(row);
    }
    expect((await one(`SELECT "resourceStatus" FROM core."PromptTemplate" WHERE id = $1`, [seeded])).resourceStatus).toBe('DELETED');
    expect(await fingerprintRows(c, NEIGHBOUR, CAPTURED)).toEqual(neighbour);
  });

  it('returns members who must reset their password, with their role assignment', async () => {
    const cp = await checkpointOf(c, WIPED);
    await wipe([WIPED]);

    const res = await restoreAll(cp);

    expect((await one(`SELECT password FROM core."User" WHERE id = $1`, [s.user])).password).toBe(RESET_MARKER);
    expect(res.warnings).toContainEqual(expect.objectContaining({ code: 'USER_REQUIRES_PASSWORD_RESET', detail: { userIds: [s.user] } }));
    expect((await one(`SELECT count(*)::int AS n FROM core."UserRoleAssignment" WHERE "userId" = $1 AND "tenantId" = $2`, [s.user, WIPED])).n).toBe(1);
  });

  it('does not bring back credentials or audit history', async () => {
    const cp = await checkpointOf(c, WIPED);
    await wipe([WIPED]);

    const res = await restoreAll(cp);

    expect(await count('ApiKey', s.key)).toBe(0);
    expect(await count('AuditLog', s.audit)).toBe(0);
    const connection = await one(`SELECT "encryptedApiKey" AS k FROM core."AiProviderConnection" WHERE id = $1`, [s.connection]);
    expect(connection?.k ?? null).toBeNull();
    expect(res.warnings).toContainEqual(expect.objectContaining({ code: 'SECRET_REQUIRES_REENTRY' }));
  });

  describe('audit history (OD-3)', () => {
    const CHAIN = [{ prevHash: '0', hash: 't1162-h1' }, { prevHash: 't1162-h1', hash: 't1162-h2' }];
    const addChain = async (t: string) => {
      for (const link of CHAIN) {
        await run(`INSERT INTO core."HarnessAuditEvent" (id, "tenantId", action, "modelName", "modelVersion", "sensorScores", citations, "prevHash", hash) VALUES ($1, $2, 'GENERATE', 'm', '1', '{}', '[]', $3, $4)`, [randomUUID(), t, link.prevHash, `${link.hash}-${t.slice(0, 5)}`]);
      }
    };
    const chainOf = async (t: string) => (await run(`SELECT hash FROM core."HarnessAuditEvent" WHERE "tenantId" = $1 ORDER BY "createdAt", id`, [t])).rows.map((r) => r.hash);
    const withLogs = async (cp: Awaited<ReturnType<typeof checkpointOf>>) => {
      const client = await pool.connect();
      try {
        return await reconciler.reconcile(client, { tenantId: WIPED, categories: ['CONFIG_CONTENT', 'USERS_ACCESS', 'CLINICAL', 'LOGS'], reader: await cp.open(), actorId: ACTOR, restoreId: randomUUID(), platformAdmin: true });
      } finally {
        client.release();
      }
    };

    it('AC-16: audit rows come back unchanged, and rows written since are kept', async () => {
      const cp = await checkpointOf(c, WIPED);
      const row = await rowOf('AuditLog', s.audit);
      await wipe([WIPED]);
      const later = randomUUID();
      await run(`INSERT INTO core."AuditLog" (id, "tenantId", "resourceType", action, data, "previousData", "updatedAt") VALUES ($1, $2, 'Department', 'UPDATE', '{}', '{}', now())`, [later, WIPED]);

      const res = await withLogs(cp);

      expect(await rowOf('AuditLog', s.audit)).toEqual(row);
      expect(await count('AuditLog', later)).toBe(1);
      expect(res.counts).toContainEqual({ model: 'AuditLog', inserted: 1, updated: 0, retired: 0 });
    });

    it('AC-16: a second restore changes nothing', async () => {
      const cp = await checkpointOf(c, WIPED);
      const again = await checkpointOf(c, WIPED);
      await wipe([WIPED]);
      await withLogs(cp);
      const row = await rowOf('AuditLog', s.audit);

      await withLogs(again);

      expect(await rowOf('AuditLog', s.audit)).toEqual(row);
    });

    it('AC-16: the hash chain returns whole into a tenant that has none', async () => {
      await addChain(WIPED);
      const chain = await chainOf(WIPED);
      const cp = await checkpointOf(c, WIPED);
      await wipe([WIPED]);

      await withLogs(cp);

      expect(await chainOf(WIPED)).toEqual(chain);
    });

    it('AC-16: a live chain is never mixed with a restored one', async () => {
      await addChain(WIPED);
      const cp = await checkpointOf(c, WIPED);
      await wipe([WIPED]);
      await addChain(NEIGHBOUR);
      await run(`INSERT INTO core."HarnessAuditEvent" (id, "tenantId", action, "modelName", "modelVersion", "sensorScores", citations, "prevHash", hash) VALUES ($1, $2, 'GENERATE', 'm', '1', '{}', '[]', '0', 't1162-new')`, [randomUUID(), WIPED]);

      const res = await withLogs(cp);

      expect(await chainOf(WIPED)).toEqual(['t1162-new']);
      expect(res.warnings).toContainEqual(expect.objectContaining({ code: 'AUDIT_CHAIN_HELD' }));
    });

    it('never restores billing, telemetry or guardrail verdicts, which share the LOGS category', async () => {
      const hourly = randomUUID();
      await run(`INSERT INTO core."AiActivityRun" (id, "tenantId", "updatedAt") VALUES ($1, $2, now())`, [hourly, WIPED]).catch(() => undefined);
      const cp = await checkpointOf(c, WIPED);
      await wipe([WIPED]);

      const res = await withLogs(cp);

      expect(res.counts.map((x) => x.model)).not.toContain('AiActivityRun');
      expect(res.counts.map((x) => x.model)).not.toContain('BillingInvoice');
      expect(await count('AiActivityRun', hourly)).toBe(0);
    });
  });

  it('loses clinical media when a fresh bucket holds the slug, which is why recovery must not provision new buckets', async () => {
    const cp = await checkpointOf(c, WIPED);
    await wipe([WIPED]);
    await run(`INSERT INTO core."TenantBucket" (id, "tenantId", name, slug, "bucketType", "updatedAt") VALUES ($1, $2, $3, 'files', 'CUSTOM', now())`, [randomUUID(), WIPED, 't1162-fresh-files']);

    await restoreAll(cp);

    expect(await count('TenantBucket', s.bucket)).toBe(0);
    expect(await count('Media', s.media)).toBe(0);
  });
});
