// TASK-1104 AC-13 / OD-4 — the daily inbox retention sweep.
//
// Per tenant, every notification older than that tenant's `notifications.inbox.retentionDays`
// (tenant → SYSTEM → 90) is SOFT deleted (`resourceStatus = DELETED`, the base repository's
// `softDelete`); a hard delete needs an explicit owner decision (rule 02). Inbox reads already exclude
// DELETED rows, so a swept row disappears from every surface at once.
//
// One run at a time across replicas: a `SET NX EX` lock (exemplar `workflow-run-result-retention`),
// released at the end and bounded by its TTL if a replica dies mid-run. Per-tenant queries use the
// `(tenantId, …)` indexes; pages and per-tenant passes are bounded so a backlog drains over a few days
// rather than in one unbounded run.
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { NotificationRepository, ResourceStatusType, TenantRepository } from '@arcaai/domains';
import { IRedisCacheService } from '../../baseServices/redis/redis-cache.service';
import {
  NOTIFICATIONS_INBOX_RETENTION_DAYS_KEY,
  resolveNotificationRetentionDays,
} from '../../settings-registry/descriptors/notifications.descriptors';
import { TenantSettingsService } from '../../settings-registry/tenant-settings.service';

export const NOTIFICATION_RETENTION_LOCK_KEY = 'notifications:inbox:retention:lock';
const LOCK_TTL_SECONDS = 60 * 60;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const TENANT_PAGE = 200;
const MAX_TENANT_PAGES = 50;
const ROW_PAGE = 500;
const MAX_ROW_PAGES_PER_TENANT = 20;
/** Soft deletes in flight at once (keeps the connection pool free for live traffic). */
const DELETE_CONCURRENCY = 25;

@Injectable()
export class NotificationRetentionService {
  private readonly logger = new Logger(NotificationRetentionService.name);
  now: () => Date = () => new Date();

  constructor(
    private readonly notificationRepository: NotificationRepository,
    private readonly tenantRepository: TenantRepository,
    @Optional() private readonly settings?: Pick<TenantSettingsService, 'resolve'>,
    @Optional() @Inject(IRedisCacheService) private readonly redis?: Pick<IRedisCacheService, 'eval' | 'del'>,
  ) {}

  @Cron('30 3 * * *', { name: 'notification-inbox-retention' })
  async retention(): Promise<void> {
    await this.purgeExpired().catch((error) =>
      this.logger.error({ message: 'Notification inbox retention sweep failed', error: error instanceof Error ? error.name : 'unknown' }),
    );
  }

  async purgeExpired(): Promise<{ tenants: number; deleted: number }> {
    if (!(await this.acquireLock())) return { tenants: 0, deleted: 0 };
    try {
      const now = this.now();
      let tenants = 0;
      let deleted = 0;
      for (let page = 1; page <= MAX_TENANT_PAGES; page++) {
        const rows = (await this.tenantRepository.findAll({ sort: [{ id: 'asc' }], limit: TENANT_PAGE, page })) as Array<{ id: string }>;
        for (const tenant of rows) {
          tenants += 1;
          deleted += await this.purgeTenant(tenant.id, now);
        }
        if (rows.length < TENANT_PAGE) break;
      }
      if (deleted > 0) this.logger.log({ message: 'Notification inbox retention: rows soft-deleted', tenants, deleted });
      return { tenants, deleted };
    } finally {
      await this.releaseLock();
    }
  }

  private async purgeTenant(tenantId: string, now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - this.retentionDays(tenantId) * MS_PER_DAY);
    let deleted = 0;
    for (let pass = 0; pass < MAX_ROW_PAGES_PER_TENANT; pass++) {
      // Deleted rows drop out of the WHERE, so every pass reads the next oldest page — no cursor needed.
      const rows = (await this.notificationRepository.findAll({
        where: { tenantId, createdAt: { lt: cutoff }, resourceStatus: { not: ResourceStatusType.DELETED } } as never,
        sort: [{ createdAt: 'asc' }, { id: 'asc' }],
        limit: ROW_PAGE,
      })) as Array<{ id: string }>;
      if (rows.length === 0) break;

      let removed = 0;
      for (let i = 0; i < rows.length; i += DELETE_CONCURRENCY) {
        const outcomes = await Promise.all(rows.slice(i, i + DELETE_CONCURRENCY).map((row) => this.softDelete(row.id, tenantId)));
        removed += outcomes.filter(Boolean).length;
      }
      deleted += removed;
      // A short page is the last one; a page where nothing would delete would only repeat itself.
      if (rows.length < ROW_PAGE || removed === 0) break;
    }
    return deleted;
  }

  private async softDelete(id: string, tenantId: string): Promise<boolean> {
    try {
      await this.notificationRepository.softDelete(id);
      return true;
    } catch (error) {
      this.logger.warn({
        message: 'Expired notification could not be soft-deleted — the next sweep retries',
        notificationId: id,
        tenantId,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return false;
    }
  }

  private retentionDays(tenantId: string): number {
    try {
      return resolveNotificationRetentionDays(this.settings?.resolve(NOTIFICATIONS_INBOX_RETENTION_DAYS_KEY, tenantId).value);
    } catch {
      return resolveNotificationRetentionDays(undefined);
    }
  }

  private async acquireLock(): Promise<boolean> {
    if (!this.redis) return true;
    try {
      const reply = await this.redis.eval(
        "return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', ARGV[2])",
        1,
        NOTIFICATION_RETENTION_LOCK_KEY,
        'held',
        LOCK_TTL_SECONDS,
      );
      return reply === 'OK';
    } catch {
      // Same posture as the exemplar: an unreachable Redis does not stop the sweep (soft delete is idempotent).
      return true;
    }
  }

  private async releaseLock(): Promise<void> {
    if (!this.redis) return;
    // swallow-ok: the lock carries a TTL; a failed release only delays the next run until it lapses.
    await this.redis.del(NOTIFICATION_RETENTION_LOCK_KEY).catch(() => undefined);
  }
}
