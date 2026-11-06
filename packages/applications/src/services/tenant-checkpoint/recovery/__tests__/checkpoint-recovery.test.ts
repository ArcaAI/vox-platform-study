import { describe, expect, it, vi } from 'vitest';

import { fakeSealing, TENANT_A, TENANT_B } from '../../archive/__tests__/helpers';
import { CheckpointExportRunner } from '../../export/export-runner';
import { FakeCheckpointRepo, FakeDb, FakeStore, fakeBlobs, fakeCls, fakeEvents, fakeSettings } from '../../export/__tests__/fakes';
import { CheckpointRecoveryService } from '../checkpoint-recovery.service';

const SYSTEM = '00000000-0000-0000-0000-000000000000';
const ACTOR = '60000000-0000-0000-0000-000000000099';
const SNAPSHOT = { id: TENANT_A, key: 'ACME', name: 'Acme Hospital', plan: 'PRO', resourceStatus: 'ENABLED' };

class RecoveryRepo extends FakeCheckpointRepo {
  async findHeldObjects() {
    return [...this.rows.values()]
      .filter((r) => r.objectKey && r.resourceStatus !== 'DELETED')
      .map((r) => ({ objectKey: r.objectKey as string, status: r.status as string, failureReason: (r.failureReason ?? null) as string | null }));
  }
  async findByIdAnyTenant(id: string) {
    const row = this.rows.get(id);
    return row ? this.findById(id) : null;
  }
  async create(entity: any) {
    this.add({ id: entity.id, tenantId: entity.tenantId, label: entity.label, kind: entity.kind, origin: entity.origin, status: entity.status, objectKey: entity.objectKey, metaData: entity.metaData } as never);
    return this.findById(entity.id);
  }
}

class RecoveryStore extends FakeStore {
  async listArchives() {
    return [...this.objects.entries()].map(([key, b]) => ({ key, sizeBytes: b.length }));
  }
}

/** A real sealed archive, as the export runner writes it, in the store and with no row. */
async function strandedArchive(store: FakeStore, tenantId: string) {
  const sealing = fakeSealing();
  const { platformWrapped } = await sealing.generateDataKey();
  const repo = new FakeCheckpointRepo();
  const row = repo.add({ tenantId, includesMedia: false, keyEnvelope: { platform: platformWrapped } });
  const runner = new CheckpointExportRunner(repo as any, new FakeDb({ tenantRow: { ...SNAPSHOT, id: tenantId } }), sealing, store, fakeBlobs({}).factory, fakeSettings(), fakeEvents().emitter, fakeCls());
  await runner.run(row.id);
  expect(repo.get(row.id).status).toBe('READY');
  return { key: `${tenantId}/${row.id}.hcp`, checkpointId: row.id, keyEnvelope: repo.get(row.id).keyEnvelope };
}

function setup(opts: { tenants?: string[]; passwordOk?: boolean; platformAdmin?: boolean; liveKeys?: string[]; deletedTenants?: string[] } = {}) {
  const repo = new RecoveryRepo();
  const store = new RecoveryStore();
  const events = fakeEvents();
  const queue = { add: vi.fn(async () => undefined) };
  const statements: { sql: string; params: readonly unknown[] }[] = [];
  const known = new Set([...(opts.tenants ?? []), ...(opts.deletedTenants ?? [])]);
  const query = vi.fn(async (sql: string, params: readonly unknown[] = []) => {
    statements.push({ sql, params });
    if (sql.includes('information_schema.columns')) return ['id', 'key', 'name', 'plan', 'resourceStatus'].map((column_name) => ({ column_name }));
    if (sql.includes('FROM core."Tenant"')) {
      const [id, key] = params as string[];
      const rows = [];
      if (known.has(id)) rows.push({ id });
      if ((opts.liveKeys ?? []).includes(key)) rows.push({ id: 'someone-else' });
      return rows;
    }
    return [];
  });
  const tenants = { findByIdOrNull: vi.fn(async (id: string) => ((opts.tenants ?? []).includes(id) ? { id, name: 'live', isDeleted: false } : null)) };
  const users = { findById: vi.fn(async () => ({ password: 'hash' })) };
  const crypto = { verify: vi.fn(async () => opts.passwordOk !== false) };
  const service = new CheckpointRecoveryService(
    repo as never, tenants as never, users as never, crypto as never, fakeSealing() as never, store as never,
    { baseClient: { $queryRawUnsafe: (sql: string, ...params: unknown[]) => query(sql, params) } } as never,
    queue as never, events.emitter, fakeCls(),
  );
  Object.defineProperty(service, 'requestUserId', { get: () => ACTOR });
  return { repo, store, events, queue, service, statements, query };
}

const inserts = (s: ReturnType<typeof setup>) => s.statements.filter((x) => x.sql.startsWith('INSERT INTO core."Tenant"'));

describe('CheckpointRecoveryService.listArchives', () => {
  it('lists bucket archives no row holds, and says whether their tenant exists', async () => {
    const s = setup({ tenants: [TENANT_B] });
    const lost = await strandedArchive(s.store, TENANT_A);
    const other = await strandedArchive(s.store, TENANT_B);
    const held = await strandedArchive(s.store, TENANT_B);
    s.repo.add({ tenantId: TENANT_B, status: 'READY' as never, objectKey: held.key });

    const list = await s.service.listArchives();

    expect(list.map((a) => a.objectKey).sort()).toEqual([lost.key, other.key].sort());
    expect(list.find((a) => a.objectKey === lost.key)).toMatchObject({ tenantId: TENANT_A, tenantKey: expect.any(String), tenantExists: false, readable: true });
    expect(list.find((a) => a.objectKey === other.key)).toMatchObject({ tenantId: TENANT_B, tenantExists: true });
  });

  it('keeps a held archive listed, with its status, while its tenant is missing: a reload must not lose the way to recovery', async () => {
    const s = setup();
    const a = await strandedArchive(s.store, TENANT_A);
    s.repo.add({ id: a.checkpointId, tenantId: TENANT_A, status: 'READY' as never, objectKey: a.key } as never);
    expect(await s.service.listArchives()).toEqual([expect.objectContaining({ objectKey: a.key, checkpointStatus: 'READY', tenantExists: false })]);
  });

  it('keeps a refused adoption listed, with the reason, so it can be retried', async () => {
    const s = setup({ tenants: [TENANT_A] });
    const a = await strandedArchive(s.store, TENANT_A);
    s.repo.add({ id: a.checkpointId, tenantId: TENANT_A, status: 'FAILED' as never, objectKey: a.key, failureReason: 'SIGNATURE_INVALID' } as never);
    expect(await s.service.listArchives()).toEqual([expect.objectContaining({ checkpointStatus: 'FAILED', failureReason: 'SIGNATURE_INVALID' })]);
  });

  it('keeps an archive listed while it is verifying', async () => {
    const s = setup({ tenants: [TENANT_A] });
    const a = await strandedArchive(s.store, TENANT_A);
    s.repo.add({ id: a.checkpointId, tenantId: TENANT_A, status: 'RUNNING' as never, objectKey: a.key } as never);
    expect(await s.service.listArchives()).toEqual([expect.objectContaining({ checkpointStatus: 'RUNNING' })]);
  });

  it('drops an archive once there is nothing left to do: verified, and its tenant exists', async () => {
    const s = setup({ tenants: [TENANT_A] });
    const a = await strandedArchive(s.store, TENANT_A);
    s.repo.add({ id: a.checkpointId, tenantId: TENANT_A, status: 'READY' as never, objectKey: a.key } as never);
    expect(await s.service.listArchives()).toEqual([]);
  });

  it('reports an archive with no record as having no status', async () => {
    const s = setup();
    await strandedArchive(s.store, TENANT_A);
    expect(await s.service.listArchives()).toEqual([expect.objectContaining({ checkpointStatus: null, failureReason: null })]);
  });

  it('reports an unreadable object instead of failing the whole list', async () => {
    const s = setup();
    s.store.objects.set(`${TENANT_A}/01900000-0000-7000-8000-00000000dead.hcp`, Buffer.from('not an archive'));
    expect(await s.service.listArchives()).toEqual([expect.objectContaining({ readable: false })]);
  });
});

describe('CheckpointRecoveryService.adopt', () => {
  it('AC-9: creates a row for the archive and queues the same verification as an upload', async () => {
    const s = setup({ tenants: [TENANT_A] });
    const a = await strandedArchive(s.store, TENANT_A);

    const row = await s.service.adopt(a.key);

    expect(row).toMatchObject({ id: a.checkpointId, tenantId: TENANT_A, status: 'PENDING', origin: 'UPLOADED', objectKey: a.key });
    expect(s.repo.get(a.checkpointId).metaData).toMatchObject({ adopted: true });
    expect(s.queue.add).toHaveBeenCalledWith(expect.anything(), { kind: 'verify-upload', checkpointId: a.checkpointId, tenantId: TENANT_A }, expect.anything());
  });

  it('AC-11: adopting a held archive makes no duplicate', async () => {
    const s = setup({ tenants: [TENANT_A] });
    const a = await strandedArchive(s.store, TENANT_A);
    s.repo.add({ id: a.checkpointId, tenantId: TENANT_A, status: 'READY' as never, objectKey: a.key } as never);

    const row = await s.service.adopt(a.key);

    expect(row.status).toBe('READY');
    expect(s.repo.rows.size).toBe(1);
    expect(s.queue.add).not.toHaveBeenCalled();
  });

  it('a refused adoption can be tried again once the cause is fixed', async () => {
    const s = setup({ tenants: [TENANT_A] });
    const a = await strandedArchive(s.store, TENANT_A);
    s.repo.add({ id: a.checkpointId, tenantId: TENANT_A, status: 'FAILED' as never, objectKey: a.key, failureReason: 'SIGNATURE_INVALID', metaData: { adopted: true } } as never);

    await s.service.adopt(a.key);

    expect(s.repo.get(a.checkpointId)).toMatchObject({ status: 'PENDING', failureReason: null });
    expect(s.queue.add).toHaveBeenCalledTimes(1);
  });

  it('never reuses a job id: a wipe keeps Redis, and BullMQ silently ignores an id it already holds', async () => {
    const s = setup({ tenants: [TENANT_A] });
    const a = await strandedArchive(s.store, TENANT_A);
    await s.service.adopt(a.key);
    s.repo.rows.clear(); // the wipe: the row is gone, the finished job is not
    await s.service.adopt(a.key);

    const ids = s.queue.add.mock.calls.map((call: unknown[]) => (call[2] as { jobId: string }).jobId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it('re-queues an adoption stuck in PENDING, so a lost job is never a dead end', async () => {
    const s = setup({ tenants: [TENANT_A] });
    const a = await strandedArchive(s.store, TENANT_A);
    s.repo.add({ id: a.checkpointId, tenantId: TENANT_A, status: 'PENDING' as never, objectKey: a.key, metaData: { adopted: true } } as never);

    await s.service.adopt(a.key);

    expect(s.queue.add).toHaveBeenCalledTimes(1);
  });

  it('leaves an adoption alone while it is verifying', async () => {
    const s = setup({ tenants: [TENANT_A] });
    const a = await strandedArchive(s.store, TENANT_A);
    s.repo.add({ id: a.checkpointId, tenantId: TENANT_A, status: 'RUNNING' as never, objectKey: a.key, metaData: { adopted: true } } as never);

    await s.service.adopt(a.key);

    expect(s.queue.add).not.toHaveBeenCalled();
  });

  it('refuses a key outside the archive layout, and the SYSTEM tenant', async () => {
    const s = setup();
    await expect(s.service.adopt('../../etc/passwd')).rejects.toMatchObject({ status: 400 });
    await expect(s.service.adopt(`${SYSTEM}/01900000-0000-7000-8000-00000000c0de.hcp`)).rejects.toMatchObject({ status: 400 });
  });

  it('answers 404 for an object that is not there', async () => {
    await expect(setup().service.adopt(`${TENANT_A}/01900000-0000-7000-8000-00000000c0de.hcp`)).rejects.toMatchObject({ status: 404 });
  });

  it('AC-17: writes a forced audit row', async () => {
    const s = setup({ tenants: [TENANT_A] });
    const a = await strandedArchive(s.store, TENANT_A);
    await s.service.adopt(a.key);
    expect(s.events.emitted.map((e) => e.payload)).toContainEqual(expect.objectContaining({ forceAuditLog: true, responsibleEntityId: ACTOR, tenantId: TENANT_A, data: expect.objectContaining({ action: 'TENANT_CHECKPOINT_ADOPTED' }) }));
  });
});

describe('CheckpointRecoveryService.recoverTenant', () => {
  async function ready(s: ReturnType<typeof setup>, status = 'READY') {
    const a = await strandedArchive(s.store, TENANT_A);
    s.repo.add({ id: a.checkpointId, tenantId: TENANT_A, status: status as never, objectKey: a.key, keyEnvelope: a.keyEnvelope } as never);
    return a;
  }
  const creds = { password: 'secret-password', confirmationName: SNAPSHOT.key };

  it('AC-12: brings the tenant back with its original id and key, and says what is not restored', async () => {
    const s = setup();
    const a = await ready(s);

    const result = await s.service.recoverTenant(a.checkpointId, creds);

    expect(inserts(s)).toHaveLength(1);
    expect(JSON.parse(inserts(s)[0].params[0] as string)).toMatchObject({ id: TENANT_A, key: 'ACME', name: 'Acme Hospital' });
    expect(result).toMatchObject({ tenantId: TENANT_A, tenantKey: 'ACME', tenantName: 'Acme Hospital' });
    expect(result.notRestored).toEqual(expect.arrayContaining(['Tenant entitlements']));
  });

  it('AC-15: does not provision fresh buckets, which would hold the slugs the checkpoint needs', async () => {
    const s = setup();
    const a = await ready(s);
    await s.service.recoverTenant(a.checkpointId, creds);
    expect(s.statements.some((x) => x.sql.includes('TenantBucket'))).toBe(false);
  });

  it('copies only columns the live table still has', async () => {
    const s = setup();
    const a = await ready(s);
    await s.service.recoverTenant(a.checkpointId, creds);
    expect(inserts(s)[0].sql).toContain('"id", "key", "name", "plan", "resourceStatus"');
  });

  it.each(['FAILED', 'RUNNING', 'PENDING'])('AC-13: a %s checkpoint creates no tenant', async (status) => {
    const s = setup();
    const a = await ready(s, status);
    await expect(s.service.recoverTenant(a.checkpointId, creds)).rejects.toMatchObject({ status: 409 });
    expect(inserts(s)).toHaveLength(0);
  });

  it('AC-14: refuses when the tenant id exists, even soft-deleted', async () => {
    const s = setup({ deletedTenants: [TENANT_A] });
    const a = await ready(s);
    await expect(s.service.recoverTenant(a.checkpointId, creds)).rejects.toMatchObject({ status: 409 });
    expect(inserts(s)).toHaveLength(0);
  });

  it('AC-14: refuses when another tenant holds the key', async () => {
    const s = setup({ liveKeys: ['ACME'] });
    const a = await ready(s);
    await expect(s.service.recoverTenant(a.checkpointId, creds)).rejects.toMatchObject({ status: 409 });
    expect(inserts(s)).toHaveLength(0);
  });

  it('needs break-glass: the password and the tenant key', async () => {
    const wrong = setup({ passwordOk: false });
    const a = await ready(wrong);
    await expect(wrong.service.recoverTenant(a.checkpointId, creds)).rejects.toMatchObject({ status: 401 });
    expect(inserts(wrong)).toHaveLength(0);

    const typo = setup();
    const b = await ready(typo);
    await expect(typo.service.recoverTenant(b.checkpointId, { ...creds, confirmationName: 'WRONG' })).rejects.toMatchObject({ status: 400 });
    expect(inserts(typo)).toHaveLength(0);

    const none = setup();
    const c = await ready(none);
    await expect(none.service.recoverTenant(c.checkpointId, {})).rejects.toMatchObject({ status: 428 });
  });

  it('AC-17: the audit row holds no password', async () => {
    const s = setup();
    const a = await ready(s);
    await s.service.recoverTenant(a.checkpointId, creds);
    const audit = s.events.emitted.map((e) => e.payload).find((p) => p.data?.action === 'TENANT_RECOVERED_FROM_CHECKPOINT');
    expect(audit).toMatchObject({ forceAuditLog: true, responsibleEntityId: ACTOR, tenantId: TENANT_A });
    expect(JSON.stringify(audit)).not.toContain(creds.password);
  });
});
