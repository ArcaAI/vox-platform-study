import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AuditAction, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';
import { ModelResidencyHistoryService } from '../model-residency-history.service';

/**
 * TASK-1084 — `GET admin/model-residency/history`: the residency trail read back from the audit log
 * (rows the service itself wrote through `broadcastSysEvent`), keyset-paginated, newest first.
 */

interface Row {
  id: string;
  createdAt: Date;
  action: AuditAction;
  responsibleUserId?: string | null;
  responsibleServiceAccountId?: string | null;
  data: unknown;
  encryptedData?: Buffer | null;
}

const T0 = Date.parse('2026-10-21T10:00:00.000Z');
let n = 0;
function row(minutesAgo: number, action: AuditAction, data: unknown, extra: Partial<Row> = {}): Row {
  n += 1;
  return {
    id: `0199a000-0000-7000-8000-${String(n).padStart(12, '0')}`,
    createdAt: new Date(T0 - minutesAgo * 60_000),
    action,
    responsibleUserId: 'u-admin',
    responsibleServiceAccountId: null,
    data,
    ...extra,
  };
}
const UPDATE = AuditAction.UPDATE;

/** A findAll that evaluates the keyset predicate `buildCursorFindAllProps` produces, over rows sorted newest first. */
function fakeAuditRepo(all: Row[]) {
  const sorted = [...all].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1));
  const calls: Array<{ limit: number; where: Record<string, unknown> }> = [];
  const findAll = vi.fn(async (props: { limit: number; where: Record<string, any> }) => {
    calls.push({ limit: props.limit, where: props.where });
    let rows = sorted;
    const and = props.where.AND as Array<Record<string, any>> | undefined;
    if (and) {
      const keyset = and[1].OR;
      const k = (keyset[0].createdAt.lt as Date).getTime();
      const id = keyset[1].AND[1].id.lt as string;
      rows = rows.filter((r) => r.createdAt.getTime() < k || (r.createdAt.getTime() === k && r.id < id));
    }
    return rows.slice(0, props.limit);
  });
  return { findAll, calls };
}

function build(
  rows: Row[],
  opts: { roles?: string[]; tenantId?: string | null; users?: Array<Record<string, unknown>>; models?: Array<Record<string, unknown>> } = {},
) {
  const audit = fakeAuditRepo(rows);
  const users = { findAll: vi.fn(async () => opts.users ?? []) };
  const models = { findAll: vi.fn(async () => opts.models ?? []) };
  const cls = {
    get: vi.fn((key: string) =>
      key === 'user' ? { id: 'admin-1', roles: opts.roles ?? ['SUPER_ADMIN'] } : key === 'tenantId' ? (opts.tenantId ?? undefined) : undefined,
    ),
  };
  const encryption = {
    decryptIntoEntity: vi.fn(async (entity: Row) => {
      if (entity.encryptedData) entity.data = JSON.parse(entity.encryptedData.toString('utf8'));
    }),
  };
  const service = new ModelResidencyHistoryService(
    audit as never,
    users as never,
    models as never,
    { emit: vi.fn() } as never,
    cls as never,
    encryption as never,
  );
  return { service, audit, users, models, encryption };
}

describe('gate', () => {
  it('is platform-administrator only: a tenant admin is 403, and so is a super admin with a working tenant', async () => {
    await expect(build([], { roles: ['TENANT_ADMIN'] }).service.history({})).rejects.toBeInstanceOf(ForbiddenException);
    await expect(build([], { tenantId: 't-1' }).service.history({})).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('what is read', () => {
  it('asks for the platform tier ModelResidencyPolicy trail only, newest first, over-fetching one row to find hasMore', async () => {
    const h = build([row(1, UPDATE, { action: 'model-residency.unload' })]);
    await h.service.history({ limit: 5 });
    const first = h.audit.calls[0];
    expect(first.where).toMatchObject({ tenantId: SYSTEM_TENANT_ID, resourceType: 'ModelResidencyPolicy' });
    expect(first.where.action).toEqual({ in: [AuditAction.CREATE, AuditAction.UPDATE, AuditAction.DELETE] });
    expect(first.limit).toBeGreaterThan(5);
  });

  it('turns from / to into an inclusive createdAt window', async () => {
    const h = build([]);
    await h.service.history({ from: '2026-10-01T00:00:00Z', to: '2026-10-21T23:59:59Z' });
    expect(h.audit.calls[0].where.createdAt).toEqual({ gte: new Date('2026-10-01T00:00:00Z'), lte: new Date('2026-10-21T23:59:59Z') });
  });

  it('rejects a malformed cursor with 400', async () => {
    await expect(build([]).service.history({ cursor: 'not-a-cursor' })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('rows', () => {
  it('an unload: actor with a display name, the operator`s reason verbatim, the outcome, the model and service', async () => {
    const h = build(
      [
        row(5, UPDATE, {
          action: 'model-residency.unload',
          service: 'lm-studio',
          modelRef: 'gemma-4-e2b-it-qat',
          device: null,
          force: true,
          reason: 'Needed the card for a benchmark; back at 17:00',
          livePath: true,
          outcome: 'unloaded',
        }),
      ],
      { users: [{ id: 'u-admin', username: 'tap', UserProfile: { firstName: 'Tap', lastName: 'Huynh' } }] },
    );
    const page = await h.service.history({});
    expect(page.data).toHaveLength(1);
    expect(page.data[0]).toMatchObject({
      at: new Date(T0 - 5 * 60_000).toISOString(),
      actor: { kind: 'user', id: 'u-admin', displayName: 'Tap Huynh' },
      action: 'model-residency.unload',
      service: 'lm-studio',
      modelKey: 'gemma-4-e2b-it-qat',
      reason: 'Needed the card for a benchmark; back at 17:00',
      outcome: 'unloaded',
      durationMs: null,
      detail: null,
    });
  });

  it('an admitted load is `accepted`; its finished record carries the measured duration and joins on operationId', async () => {
    const h = build([
      row(10, UPDATE, {
        action: 'model-residency.load.succeeded',
        operationId: 'op-1',
        service: 'stt',
        modelRef: 'w',
        device: 'gpu0',
        bytes: 5,
        loadSeconds: 6.8,
      }),
      row(11, UPDATE, {
        action: 'model-residency.load',
        operationId: 'op-1',
        service: 'stt',
        modelRef: 'w',
        device: 'gpu0',
        force: false,
        reason: null,
      }),
    ]);
    const { data } = await h.service.history({});
    expect(data[0]).toMatchObject({
      action: 'model-residency.load.succeeded',
      outcome: 'succeeded',
      durationMs: 6800,
      operationId: 'op-1',
      device: 'gpu0',
    });
    expect(data[1]).toMatchObject({ action: 'model-residency.load', outcome: 'accepted', reason: null, durationMs: null, operationId: 'op-1' });
  });

  it('a failed load says why, in the engine`s words', async () => {
    const h = build([
      row(1, UPDATE, {
        action: 'model-residency.load.failed',
        operationId: 'op-2',
        service: 'nlp',
        modelRef: 'x',
        device: 'gpu1',
        error: { code: 'CUDA_OOM', message: 'out of memory on gpu1' },
        restored: false,
      }),
    ]);
    expect((await h.service.history({})).data[0]).toMatchObject({ outcome: 'failed', detail: 'out of memory on gpu1' });
  });

  it('pin / unpin / default-device / dismiss are `applied` / `dismissed` and name what they can', async () => {
    const h = build([
      row(1, UPDATE, { action: 'model-residency.pin', service: 'stt', modelRef: 'w', ttlSeconds: null }),
      row(2, UPDATE, { action: 'model-residency.unpin', service: 'stt', modelRef: 'w', ttlSeconds: null }),
      row(3, UPDATE, { action: 'model-residency.suggestion.dismiss', suggestionId: 's-1' }),
    ]);
    const { data } = await h.service.history({});
    expect(data.map((d) => [d.action, d.outcome, d.service, d.modelKey])).toEqual([
      ['model-residency.pin', 'applied', 'stt', 'w'],
      ['model-residency.unpin', 'applied', 'stt', 'w'],
      ['model-residency.suggestion.dismiss', 'dismissed', null, null],
    ]);
  });

  it('the controller`s own policy actions have no administrator: actor is `system`', async () => {
    const h = build([row(1, UPDATE, { action: 'model-residency.policy.pin', service: 'lm-studio', modelRef: 'g' }, { responsibleUserId: null })]);
    expect((await h.service.history({})).data[0].actor).toEqual({ kind: 'system', id: null, displayName: null });
  });

  it('a service-account actor is named as such, never as a user', async () => {
    const h = build([
      row(
        1,
        UPDATE,
        { action: 'model-residency.pin', service: 'stt', modelRef: 'w' },
        { responsibleUserId: null, responsibleServiceAccountId: 'sa-1' },
      ),
    ]);
    expect((await h.service.history({})).data[0].actor).toEqual({ kind: 'service_account', id: 'sa-1', displayName: null });
  });

  it('policy writes: create / update / delete, with the model resolved from aiModelId', async () => {
    const h = build(
      [
        row(1, AuditAction.DELETE, { aiModelId: 'm-1', service: 'stt' }),
        row(2, UPDATE, { class: 'WARM', previousVersion: 1, newVersion: 2, aiModelId: 'm-1', service: 'stt' }),
        row(3, AuditAction.CREATE, { aiModelId: 'm-1', service: 'stt', class: 'PINNED' }),
      ],
      { models: [{ id: 'm-1', slug: 'whisper-ml-en', sourceUri: 's3://w', wireModelId: null, metaData: {} }] },
    );
    const { data } = await h.service.history({});
    expect(data.map((d) => [d.action, d.outcome, d.modelKey, d.service])).toEqual([
      ['model-residency.policy.delete', 'applied', 'whisper-ml-en', 'stt'],
      ['model-residency.policy.update', 'applied', 'whisper-ml-en', 'stt'],
      ['model-residency.policy.create', 'applied', 'whisper-ml-en', 'stt'],
    ]);
  });

  it('a link names the model by its catalogue key (not the engine key the instance reported)', async () => {
    const h = build(
      [row(1, UPDATE, { action: 'model-residency.link', aiModelId: 'm-2', service: 'lm-studio', runtimeKey: 'gemma@q4_0', alreadyLinked: false })],
      {
        models: [{ id: 'm-2', slug: 'lms-gemma', sourceUri: 'gemma', wireModelId: 'gemma-4-e2b-it-qat', metaData: {} }],
      },
    );
    expect((await h.service.history({})).data[0]).toMatchObject({ outcome: 'linked', modelKey: 'gemma-4-e2b-it-qat', service: 'lm-studio' });
  });

  it('skips an audit row on this resource that is not a residency action', async () => {
    const h = build([row(1, UPDATE, { action: 'something.else' }), row(2, UPDATE, { action: 'model-residency.pin', service: 'stt', modelRef: 'w' })]);
    expect((await h.service.history({})).data.map((d) => d.action)).toEqual(['model-residency.pin']);
  });

  it('reads the encrypted payload when the row has one', async () => {
    const payload = Buffer.from(JSON.stringify({ action: 'model-residency.unpin', service: 'nlp', modelRef: 'ner' }), 'utf8');
    const h = build([row(1, UPDATE, {}, { encryptedData: payload })]);
    const { data } = await h.service.history({});
    expect(h.encryption.decryptIntoEntity).toHaveBeenCalledTimes(1);
    expect(data[0]).toMatchObject({ action: 'model-residency.unpin', service: 'nlp', modelKey: 'ner' });
  });
});

describe('filters and paging', () => {
  const trail = () => [
    row(1, UPDATE, { action: 'model-residency.pin', service: 'stt', modelRef: 'a' }),
    row(2, UPDATE, { action: 'model-residency.unload', service: 'nlp', modelRef: 'b', outcome: 'unloaded' }),
    row(3, UPDATE, { action: 'model-residency.pin', service: 'stt', modelRef: 'b' }),
    row(4, UPDATE, { action: 'model-residency.unpin', service: 'stt', modelRef: 'a' }),
    row(5, UPDATE, { action: 'model-residency.pin', service: 'stt', modelRef: 'a' }),
  ];

  it('modelKey and service narrow the trail', async () => {
    const h = build(trail());
    expect((await h.service.history({ modelKey: 'a' })).data.map((d) => d.action)).toEqual([
      'model-residency.pin',
      'model-residency.unpin',
      'model-residency.pin',
    ]);
    expect((await h.service.history({ modelKey: 'b', service: 'stt' })).data).toHaveLength(1);
  });

  it('TASK-1178 w3: service vllm + device narrow the trail to one pool', async () => {
    const h = build([
      row(1, UPDATE, { action: 'vllm.pool.upsert', service: 'vllm', pool: 'asr' }),
      row(2, UPDATE, { action: 'vllm.pool.upsert', service: 'vllm', pool: 'llm' }),
      row(3, UPDATE, { action: 'model-residency.pin', service: 'stt', modelRef: 'a', device: 'asr' }),
      row(4, UPDATE, { action: 'vllm.pool.delete', service: 'vllm', pool: 'asr' }),
    ]);
    const page = await h.service.history({ service: 'vllm', device: 'asr' });
    expect(page.data.map((d) => d.action)).toEqual(['model-residency.vllm.pool.upsert', 'model-residency.vllm.pool.delete']);
  });

  it('pages by keyset: a full page yields a cursor that continues exactly where it stopped, then ends', async () => {
    const h = build(trail());
    const p1 = await h.service.history({ limit: 2 });
    expect(p1).toMatchObject({ hasMore: true, limit: 2 });
    expect(p1.data).toHaveLength(2);
    expect(p1.nextCursor).toEqual(expect.any(String));
    const p2 = await h.service.history({ limit: 2, cursor: p1.nextCursor! });
    const p3 = await h.service.history({ limit: 2, cursor: p2.nextCursor! });
    expect(new Set([...p1.data, ...p2.data, ...p3.data].map((d) => d.id)).size).toBe(5);
    expect(p3).toMatchObject({ hasMore: false, nextCursor: null });
    expect(p3.data).toHaveLength(1);
  });

  it('pages a FILTERED trail without losing or repeating rows, even when matches are sparse', async () => {
    const rows = Array.from({ length: 30 }, (_, i) =>
      row(i + 1, UPDATE, { action: 'model-residency.pin', service: 'stt', modelRef: i % 10 === 0 ? 'rare' : 'common' }),
    );
    const h = build(rows);
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10; i += 1) {
      const page = await h.service.history({ modelKey: 'rare', limit: 2, cursor });
      seen.push(...page.data.map((d) => d.id));
      if (!page.hasMore) break;
      cursor = page.nextCursor!;
    }
    expect(seen).toHaveLength(3);
    expect(new Set(seen).size).toBe(3);
  });
});
