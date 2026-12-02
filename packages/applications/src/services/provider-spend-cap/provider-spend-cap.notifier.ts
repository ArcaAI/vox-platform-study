/**
 * TASK-1188 H2 (P3-OD-3) — "your platform spend on <provider> reached 80 % / 100 % of its monthly cap",
 * to the capped tenant's admins, once per cap per threshold per month.
 *
 * WHERE IT RUNS: on the usage drain, not on the gate read. Spend only changes when the drainer appends
 * ledger rows, and the drainer announces exactly which tenants it appended for
 * (`USAGE_LEDGER_APPENDED_EVENT`, emitted after each batch, listener async). So the check runs once per
 * tenant per batch, right after its spend moved, on the worker tick — never on a request path. The
 * gate read stays a cached set lookup. The FRESH snapshot read here also refreshes this replica's cached
 * cap state, so the gate sees a newly reached cap at once on the draining replica.
 *
 * ONCE: `ProviderSpendCapRepository.claimNotice` is a single guarded UPDATE (record `pct` for the period
 * only if nothing at or above it is recorded), so of two racing drains exactly one sends. The inbox
 * write is idempotent too (dedupe key per cap, month and threshold). A jump past several thresholds
 * sends one notice, for the highest.
 *
 * CATEGORY: there is no spend-cap `NotificationCategory` (adding one is a schema change). The notice
 * reuses `PLATFORM_ALERT` — the category already reused for platform-originated notices that need an
 * admin's attention (the reference-set model flags) — with `data.kind = 'provider-spend-cap'`.
 *
 * AUDIENCE: the capped tenant's admins (every ENABLED `TENANT_ADMIN` assignment), as P3-OD-3 says.
 *
 * BEST EFFORT, always: a failure is logged by error NAME and swallowed, never thrown into the drain.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { OnEvent } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { NotificationCategory, ProviderSpendCapRepository, ResourceStatusType, UserRoleAssignmentRepository } from '@arcaai/domains';
import { createWorkerSession } from '../../common';
import { IActiveUserContext } from '../../interfaces';
import { INotificationInboxService } from '../notification/INotificationInboxService';
import { USAGE_LEDGER_APPENDED_EVENT, type UsageLedgerAppendedEvent } from '../usageLedger/usage-ledger.constants';
import { SPEND_CAP_NOTIFICATION_KIND } from './provider-spend-cap.constants';
import { ProviderSpendMeter, type CapSpend } from './provider-spend-meter';

const TENANT_ADMIN_ROLE_NAME = 'TENANT_ADMIN';

export const SPEND_CAP_NOTIFICATION_CATEGORY: Exclude<NotificationCategory, 'GENERAL'> = NotificationCategory.PLATFORM_ALERT;

/** `provider-spend-cap:<capId>:<YYYY-MM>:<pct>` — one notice per admin per cap, month and threshold. */
export function spendCapDedupeKey(capId: string, period: string, pct: number): string {
  return `${SPEND_CAP_NOTIFICATION_KIND}:${capId}:${period}:${pct}`;
}

/** The highest threshold `pct` has reached, or null. */
export function crossedThreshold(spend: Pick<CapSpend, 'pct'>, thresholds: readonly number[]): number | null {
  const crossed = thresholds.filter((threshold) => spend.pct >= threshold);
  return crossed.length > 0 ? Math.max(...crossed) : null;
}

@Injectable()
export class ProviderSpendCapNotifier {
  private readonly logger = new Logger(ProviderSpendCapNotifier.name);

  constructor(
    private readonly meter: ProviderSpendMeter,
    private readonly caps: ProviderSpendCapRepository,
    private readonly assignments: UserRoleAssignmentRepository,
    /** The inbox is resolved at call time (as the reference-set notices do), so this module stays a leaf. */
    private readonly moduleRef: ModuleRef,
    private readonly cls: ClsService<IActiveUserContext>,
  ) {}

  @OnEvent(USAGE_LEDGER_APPENDED_EVENT, { async: true })
  async onUsageAppended(event: UsageLedgerAppendedEvent): Promise<void> {
    for (const tenantId of new Set(event?.tenantIds ?? [])) {
      try {
        await this.cls.run(async () => {
          this.cls.set('tenantId', tenantId);
          this.cls.set('user', createWorkerSession({ tenantId, kind: 'provider-spend-cap-notice' }));
          await this.checkTenant(tenantId);
        });
      } catch (error) {
        this.logFailure(tenantId, error);
      }
    }
  }

  private async checkTenant(tenantId: string): Promise<void> {
    const snapshot = await this.meter.snapshot(tenantId, { fresh: true });
    for (const spend of snapshot.caps) {
      const threshold = crossedThreshold(spend, spend.cap.notifyAtPct);
      if (threshold === null) continue;
      // Cheap pre-check; the claim below is the real guard.
      if (spend.cap.lastNotifiedPeriod === snapshot.period && (spend.cap.lastNotifiedPct ?? 0) >= threshold) continue;
      if (!(await this.caps.claimNotice(spend.cap.id, snapshot.period, threshold))) continue;
      await this.notifyAdmins(tenantId, snapshot.period, threshold, spend);
    }
  }

  private async notifyAdmins(tenantId: string, period: string, threshold: number, spend: CapSpend): Promise<void> {
    const inbox = this.moduleRef.get<Pick<INotificationInboxService, 'createSystem'>>(INotificationInboxService as never, { strict: false });
    if (!inbox) return;
    const admins = await this.tenantAdminUserIds(tenantId);
    const { cap } = spend;
    const results = await Promise.allSettled(
      admins.map((targetUserId) =>
        inbox.createSystem({
          tenantId,
          targetUserId,
          category: SPEND_CAP_NOTIFICATION_CATEGORY,
          dedupeKey: spendCapDedupeKey(cap.id, period, threshold),
          subject: { type: 'ProviderSpendCap', id: cap.id },
          data: {
            kind: SPEND_CAP_NOTIFICATION_KIND,
            capId: cap.id,
            service: cap.service,
            provider: cap.provider,
            connectionId: cap.connectionId,
            period,
            thresholdPct: threshold,
            spentPct: spend.pct,
            spentMicros: spend.spentMicros.toString(),
            monthlyCapMicros: cap.monthlyCapMicros.toString(),
            reached: spend.reached,
          },
        }),
      ),
    );
    for (const result of results) if (result.status === 'rejected') this.logFailure(tenantId, result.reason);
  }

  private async tenantAdminUserIds(tenantId: string): Promise<string[]> {
    const assignments = await this.assignments.findAll({
      where: { tenantId, resourceStatus: ResourceStatusType.ENABLED, Role: { name: TENANT_ADMIN_ROLE_NAME } } as never,
    } as never);
    return [
      ...new Set(
        (assignments as Array<{ userId?: unknown }>).map((a) => a.userId).filter((id): id is string => typeof id === 'string' && id.length > 0),
      ),
    ];
  }

  private logFailure(tenantId: string, error: unknown): void {
    this.logger.warn({
      message: 'notification.producer_failed',
      producer: SPEND_CAP_NOTIFICATION_KIND,
      tenantId,
      error: error instanceof Error ? error.name : 'unknown',
    });
  }
}
