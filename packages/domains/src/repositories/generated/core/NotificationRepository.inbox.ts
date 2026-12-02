// TASK-1104 — the clinician notification INBOX: owner-scoped reads and writes over `Notification`.
//
// Sibling file mirroring `NotificationRepository.encryption.ts` (module augmentation + prototype
// assignment), so the generated repository stays untouched. Every method takes the TENANT and the
// OWNER explicitly and puts both in the WHERE: the inbox is a self-service surface, and a row that
// belongs to a colleague or to another tenant must be indistinguishable from a row that does not exist.
//
// Reads return rows with the ciphertext columns as stored; decrypting the body is the caller's job
// (`decryptFieldsFromEntity`). Soft-deleted rows (`resourceStatus = DELETED`) are never served.

import { ArgumentInvalidException } from '@arcaai/exceptions';

import { NotificationRepository } from './NotificationRepository';
import { NotificationEntity } from '../../../entities';
import { NotificationEntityMapper } from '../../../mappers';
import { NotificationCategory, ResourceStatusType } from '../../../enums';
import { removeNullValues } from '../../../common/removeNullValues';

/** `Notification.subjectType` of a pointer at a consultation. */
export const NOTIFICATION_SUBJECT_CONSULTATION = 'Consultation';

export const NOTIFICATION_INBOX_DEFAULT_LIMIT = 20;
export const NOTIFICATION_INBOX_MAX_LIMIT = 100;

/** Keyset position: the LAST row of the previous page. */
export interface NotificationInboxCursor {
  createdAt: Date;
  id: string;
}

export interface NotificationInboxQuery {
  tenantId: string;
  /** The inbox owner (`Notification.targetUserId`). */
  targetUserId: string;
  read?: boolean;
  category?: NotificationCategory;
  /** Inclusive lower bound on `createdAt` (a reconnecting client passes its last-seen timestamp). */
  since?: Date;
  consultationId?: string;
  cursor?: NotificationInboxCursor | null;
  /** 1..100, default 20. */
  limit?: number;
}

export interface NotificationInboxPage {
  items: NotificationEntity[];
  /** The cursor for the next page; `null` when `hasMore` is false. */
  nextCursor: NotificationInboxCursor | null;
  hasMore: boolean;
}

export interface NotificationMarkAllReadQuery {
  tenantId: string;
  targetUserId: string;
  /** Only rows created at or before this instant. */
  before?: Date;
  category?: NotificationCategory;
  consultationId?: string;
}

declare module './NotificationRepository' {
  interface NotificationRepository {
    /** One page of the owner's inbox, newest first (`createdAt desc, id desc`), keyset-paged. */
    findInbox(this: NotificationRepository, query: NotificationInboxQuery): Promise<NotificationInboxPage>;

    /** Count of the owner's unread, non-deleted notifications. */
    countUnread(this: NotificationRepository, tenantId: string, targetUserId: string): Promise<number>;

    /**
     * Set the read flag of ONE of the owner's notifications. `changed` is false when the row was already in
     * the requested state (idempotent re-mark: the caller must emit no event). `null` when the id is not the
     * owner's in this tenant (the caller answers 404).
     */
    markRead(
      this: NotificationRepository,
      id: string,
      tenantId: string,
      targetUserId: string,
      read: boolean,
    ): Promise<{ entity: NotificationEntity; changed: boolean } | null>;

    /** Mark the owner's unread notifications read in ONE `updateMany`; returns the number flipped. */
    markAllRead(this: NotificationRepository, query: NotificationMarkAllReadQuery): Promise<number>;

    /**
     * Insert a notification unless one with the same `(tenantId, targetUserId, dedupeKey)` exists.
     * `INSERT … ON CONFLICT DO NOTHING` (Prisma `createMany({ skipDuplicates })`), so a concurrent duplicate is a
     * clean no-op even inside a caller transaction (a thrown P2002 would abort it). `created` is false when the
     * key already existed, in which case `entity` is the existing row. `dedupeKey` is REQUIRED: a NULL key never
     * conflicts and would not be idempotent.
     */
    createIfAbsent(this: NotificationRepository, entity: NotificationEntity, tx?: unknown): Promise<{ entity: NotificationEntity; created: boolean }>;

    /**
     * TASK-1188 G1 — the owner's non-deleted row carrying `dedupeKey`, or `null`. The same triple
     * `createIfAbsent` dedupes on, so a producer that later updates its own row (a resolved alert) finds it.
     */
    findByDedupeKey(this: NotificationRepository, tenantId: string, targetUserId: string, dedupeKey: string): Promise<NotificationEntity | null>;
  }
}

function assertScope(tenantId: string, targetUserId: string): void {
  if (!tenantId) throw new ArgumentInvalidException('tenantId is required for an inbox operation.');
  if (!targetUserId) throw new ArgumentInvalidException('targetUserId is required for an inbox operation.');
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return NOTIFICATION_INBOX_DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(limit), 1), NOTIFICATION_INBOX_MAX_LIMIT);
}

/** The filters shared by the list and the read-all. */
function baseWhere(q: { tenantId: string; targetUserId: string; category?: NotificationCategory; consultationId?: string }): Record<string, unknown> {
  const where: Record<string, unknown> = {
    tenantId: q.tenantId,
    targetUserId: q.targetUserId,
    resourceStatus: { not: ResourceStatusType.DELETED },
  };
  if (q.category !== undefined) where.category = q.category;
  if (q.consultationId !== undefined) {
    where.subjectType = NOTIFICATION_SUBJECT_CONSULTATION;
    where.subjectId = q.consultationId;
  }
  return where;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the raw delegate shape isn't exposed through DomainModel typings.
const delegateOf = (repo: NotificationRepository, tx?: unknown): any => (tx ? (tx as Record<string, any>)['notification'] : (repo as any).db);

NotificationRepository.prototype.findInbox = async function (this: NotificationRepository, query: NotificationInboxQuery): Promise<NotificationInboxPage> {
  assertScope(query.tenantId, query.targetUserId);
  const limit = clampLimit(query.limit);

  const where = baseWhere(query);
  if (query.read !== undefined) where.read = query.read;
  const and: Record<string, unknown>[] = [];
  if (query.since) and.push({ createdAt: { gte: query.since } });
  if (query.cursor) {
    const { createdAt, id } = query.cursor;
    and.push({ OR: [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: id } }] });
  }
  if (and.length > 0) where.AND = and;

  const rows: Array<{ tenantId: string }> | null = await delegateOf(this).findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });
  const mapper = NotificationEntityMapper.getInstance();
  const live = (rows ?? []).filter((r) => r.tenantId === query.tenantId);
  const hasMore = live.length > limit;
  const items = live.slice(0, limit).map((r) => mapper.toDomainEntity(r as never));
  const last = items[items.length - 1];
  return { items, hasMore, nextCursor: hasMore && last ? { createdAt: last.createdAt, id: last.id } : null };
};

NotificationRepository.prototype.countUnread = async function (this: NotificationRepository, tenantId: string, targetUserId: string): Promise<number> {
  assertScope(tenantId, targetUserId);
  return delegateOf(this).count({ where: { ...baseWhere({ tenantId, targetUserId }), read: false } });
};

NotificationRepository.prototype.markRead = async function (
  this: NotificationRepository,
  id: string,
  tenantId: string,
  targetUserId: string,
  read: boolean,
): Promise<{ entity: NotificationEntity; changed: boolean } | null> {
  assertScope(tenantId, targetUserId);
  const delegate = delegateOf(this);
  const owned = { ...baseWhere({ tenantId, targetUserId }), id };
  // The `read: !read` predicate makes the flip atomic and tells us whether anything changed.
  const { count } = await delegate.updateMany({
    where: { ...owned, read: !read },
    data: { read, readAt: read ? new Date() : null },
  });
  const row = await delegate.findFirst({ where: owned });
  if (!row || row.tenantId !== tenantId) return null;
  return { entity: NotificationEntityMapper.getInstance().toDomainEntity(row), changed: count > 0 };
};

NotificationRepository.prototype.markAllRead = async function (this: NotificationRepository, query: NotificationMarkAllReadQuery): Promise<number> {
  assertScope(query.tenantId, query.targetUserId);
  const where: Record<string, unknown> = { ...baseWhere(query), read: false };
  if (query.before) where.createdAt = { lte: query.before };
  const { count } = await delegateOf(this).updateMany({ where, data: { read: true, readAt: new Date() } });
  return count;
};

NotificationRepository.prototype.createIfAbsent = async function (
  this: NotificationRepository,
  entity: NotificationEntity,
  tx?: unknown,
): Promise<{ entity: NotificationEntity; created: boolean }> {
  if (!entity.dedupeKey) throw new ArgumentInvalidException('createIfAbsent requires a dedupeKey.');
  const mapper = NotificationEntityMapper.getInstance();
  const delegate = delegateOf(this, tx);
  const { count } = await delegate.createMany({ data: [removeNullValues(mapper.toPersistence(entity))], skipDuplicates: true });
  if (count > 0) return { entity, created: true };

  const existing = await delegate.findFirst({ where: { tenantId: entity.tenantId, targetUserId: entity.targetUserId, dedupeKey: entity.dedupeKey } });
  if (!existing) {
    // The conflicting row vanished between the insert and the read (retention soft-delete keeps it, a hard
    // delete would not): surface it rather than pretend either outcome.
    throw new ArgumentInvalidException('createIfAbsent: the dedupeKey conflicted but the existing notification could not be read.');
  }
  return { entity: mapper.toDomainEntity(existing), created: false };
};

NotificationRepository.prototype.findByDedupeKey = async function (
  this: NotificationRepository,
  tenantId: string,
  targetUserId: string,
  dedupeKey: string,
): Promise<NotificationEntity | null> {
  assertScope(tenantId, targetUserId);
  if (!dedupeKey) throw new ArgumentInvalidException('findByDedupeKey requires a dedupeKey.');
  const found = await delegateOf(this).findFirst({
    where: { tenantId, targetUserId, dedupeKey, resourceStatus: { not: ResourceStatusType.DELETED } },
  });
  return found ? NotificationEntityMapper.getInstance().toDomainEntity(found) : null;
};
