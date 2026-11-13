import { BadRequestException, ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  AiModelRepository,
  AuditAction,
  AuditLogEntity,
  AuditLogRepository,
  ResourceType,
  SYSTEM_TENANT_ID,
  UserRepository,
  type UserEntity,
} from '@arcaai/domains';
import { ClsService } from 'nestjs-cls';
import { BaseService } from '../../common/base.service';
import { buildCursorFindAllProps, clampCursorLimit, decodeCursor, encodeCursor } from '../../common/cursorPagination';
import { isSuperAdmin } from '../../common/tenant-guards';
import type { IActiveUserContext } from '../../interfaces';
import { AuditLogEncryptionService } from '../auditLog/auditLog-encryption.service';
import { ModelResidencyHistoryActor, ModelResidencyHistoryEntry, type ModelResidencyHistoryQuery, ModelResidencyHistoryResponse } from './dto';
import type { IModelResidencyHistoryService } from './IModelResidencyHistoryService';
import { refFor } from './model-residency.types';
import { type ResidencyHistoryRow, describeResidencyAudit } from './residency-history';

/** Audit rows read per round trip while filtering, and how many round trips one page may take. */
const SCAN_BATCH = 100;
const MAX_SCAN_BATCHES = 5;

/**
 * TASK-1084 — the residency trail, read from the audit log (no new store: every residency command and policy write
 * is already an audit record on `ResourceType.ModelResidencyPolicy`, written by `ModelResidencyService`).
 *
 * Paging is a keyset over the audit rows' `(createdAt, id)`. `modelKey` / `service` live inside the (envelope-
 * encrypted) payload, so they are applied after decryption: a page scans up to {@link MAX_SCAN_BATCHES} batches of
 * {@link SCAN_BATCH} rows to find `limit` matches, and the cursor is the last row it CONSUMED — never skipping or
 * repeating one. A page may therefore come back short with `hasMore: true` when matches are sparse.
 */
@Injectable()
export class ModelResidencyHistoryService extends BaseService implements IModelResidencyHistoryService {
  constructor(
    private readonly auditLogs: AuditLogRepository,
    private readonly users: UserRepository,
    private readonly aiModels: AiModelRepository,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    @Optional() private readonly auditLogEncryption?: AuditLogEncryptionService,
  ) {
    super(eventEmitter, clsService, ResourceType.ModelResidencyPolicy);
  }

  async history(query: ModelResidencyHistoryQuery): Promise<ModelResidencyHistoryResponse> {
    this.assertPlatformAdmin();
    let cursor = query.cursor ? decodeCursor(query.cursor) : null;
    if (query.cursor && !cursor) throw new BadRequestException('Invalid cursor');
    const limit = clampCursorLimit(query.limit);

    const where: Record<string, unknown> = {
      tenantId: SYSTEM_TENANT_ID,
      resourceType: ResourceType.ModelResidencyPolicy,
      action: { in: [AuditAction.CREATE, AuditAction.UPDATE, AuditAction.DELETE] },
    };
    if (query.from || query.to) {
      where.createdAt = { ...(query.from ? { gte: new Date(query.from) } : {}), ...(query.to ? { lte: new Date(query.to) } : {}) };
    }

    const matched: ResidencyHistoryRow[] = [];
    let resumeAfter: AuditLogEntity | null = null;
    let more = false;
    for (let scan = 0; scan < MAX_SCAN_BATCHES && !more; scan += 1) {
      const rows = await this.auditLogs.findAll(buildCursorFindAllProps(cursor, SCAN_BATCH, { where: where as never }));
      const batch = rows.slice(0, SCAN_BATCH);
      const dbHasMore = rows.length > SCAN_BATCH;
      const described = await this.describeAll(batch);
      const modelKeys = await this.resolveModelKeys(described.map((d) => d.row));

      for (let i = 0; i < batch.length; i += 1) {
        resumeAfter = batch[i];
        const row = described[i].row;
        if (row) {
          const resolved = { ...row, modelKey: row.modelKey ?? (row.aiModelId ? (modelKeys.get(`${row.service}::${row.aiModelId}`) ?? null) : null) };
          if (this.matches(resolved, query)) matched.push(resolved);
        }
        if (matched.length === limit) {
          more = i < batch.length - 1 || dbHasMore;
          break;
        }
      }
      if (matched.length === limit) break;
      if (!dbHasMore) {
        more = false;
        break;
      }
      // Scan budget spent (or about to be): carry on from the last row consumed.
      cursor = { k: toIso(batch[batch.length - 1].createdAt), id: batch[batch.length - 1].id };
      more = scan === MAX_SCAN_BATCHES - 1;
    }

    const actors = await this.resolveUsers(matched.map((r) => r.actorUserId));
    const data = matched.map((row) => toEntry(row, actors));
    const nextCursor = more && resumeAfter ? encodeCursor({ k: toIso(resumeAfter.createdAt), id: resumeAfter.id }) : null;
    return new ModelResidencyHistoryResponse({ data, nextCursor, hasMore: more, limit });
  }

  private matches(row: ResidencyHistoryRow, query: ModelResidencyHistoryQuery): boolean {
    if (query.modelKey && row.modelKey !== query.modelKey) return false;
    if (query.service && row.service !== query.service) return false;
    if (query.device && row.device !== query.device) return false;
    return true;
  }

  /** Decrypt (when the row has an envelope) and describe each audit row, in order; `row: null` = not a residency action. */
  private async describeAll(batch: readonly AuditLogEntity[]): Promise<Array<{ row: ResidencyHistoryRow | null }>> {
    const out: Array<{ row: ResidencyHistoryRow | null }> = [];
    for (const entity of batch) {
      await this.auditLogEncryption?.decryptIntoEntity(entity);
      out.push({ row: describeResidencyAudit(entity) });
    }
    return out;
  }

  /** `service::aiModelId` -> the key that service holds the catalogue model under, for rows that name only the catalogue row. */
  private async resolveModelKeys(rows: ReadonlyArray<ResidencyHistoryRow | null>): Promise<Map<string, string | null>> {
    const wanted = rows.filter((r): r is ResidencyHistoryRow => r !== null && r.modelKey === null && r.aiModelId !== null && r.service !== null);
    const ids = [...new Set(wanted.map((r) => r.aiModelId!))];
    const keys = new Map<string, string | null>();
    if (ids.length === 0) return keys;
    const models = await this.aiModels.findAll({ where: { id: { in: ids } } as never, page: 1, limit: ids.length });
    const byId = new Map(models.map((m) => [m.id, m]));
    for (const r of wanted) keys.set(`${r.service}::${r.aiModelId}`, refFor(r.service!, byId.get(r.aiModelId!)));
    return keys;
  }

  /** `userId` -> display label (profile name, else username), in ONE query. User is a global model. */
  private async resolveUsers(userIds: ReadonlyArray<string | null>): Promise<Map<string, string | null>> {
    const ids = [...new Set(userIds.filter((id): id is string => Boolean(id)))];
    const names = new Map<string, string | null>();
    if (ids.length === 0) return names;
    const users = await this.users.findAll({ where: { id: { in: ids } } as never, page: 1, limit: ids.length });
    for (const user of users) names.set(user.id, displayName(user));
    return names;
  }

  /** Row-independent, so it runs first (see `ModelResidencyService.assertPlatformAdmin`): residency is platform administration. */
  private assertPlatformAdmin(): void {
    if (!isSuperAdmin(this.requestUser)) throw new ForbiddenException('Only platform administrators may read the model residency history.');
    if (this.tenantId) throw new ForbiddenException('Model residency is platform-wide; clear the working tenant to read its history.');
  }
}

const toIso = (value: Date | string): string => (value instanceof Date ? value : new Date(value)).toISOString();

function displayName(user: UserEntity): string | null {
  const profile = user.UserProfile;
  const full = [profile?.firstName, profile?.lastName].filter(Boolean).join(' ').trim();
  return full || user.username || null;
}

function toEntry(row: ResidencyHistoryRow, names: ReadonlyMap<string, string | null>): ModelResidencyHistoryEntry {
  const actor: ModelResidencyHistoryActor = row.actorServiceAccountId
    ? { kind: 'service_account', id: row.actorServiceAccountId, displayName: null }
    : row.actorUserId
      ? { kind: 'user', id: row.actorUserId, displayName: names.get(row.actorUserId) ?? null }
      : { kind: 'system', id: null, displayName: null };
  return {
    id: row.id,
    at: row.at,
    actor,
    action: row.action,
    service: row.service,
    modelKey: row.modelKey,
    device: row.device,
    reason: row.reason,
    outcome: row.outcome,
    detail: row.detail,
    durationMs: row.durationMs,
    operationId: row.operationId,
  };
}
