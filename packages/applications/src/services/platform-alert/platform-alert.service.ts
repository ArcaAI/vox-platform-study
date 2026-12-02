// TASK-1188 G1 (P1-OD-3, P1-OD-4) — Alertmanager → the platform-admin inbox.
//
// AUDIENCE. Every platform admin: an ENABLED assignment of the BUILT-IN `SUPER_ADMIN` role (a SYSTEM-tier
// role row) in the SYSTEM tenant, which is where the seed puts platform-wide assignments. The items are
// written in the SYSTEM tier, one per admin.
//
// SEVERITY. `page` and `ticket` are delivered; `info` and anything else create nothing.
//
// GROUPING. `dedupeKey = alertmanager:<fingerprint>:<startsAt>`. The fingerprint is Alertmanager's hash of
// the label set, and `startsAt` is stable for as long as one firing episode lasts, so every repeat of a
// long outage maps to the SAME key and `createIfAbsent` writes nothing. A re-fire after resolution starts a
// new episode (new `startsAt`) and is a new item; a fingerprint-only key would have silenced it forever.
// `resolved` (which carries the episode's `startsAt`) updates that episode's item to `status: resolved`
// and never creates one.
//
// CONTENT. Alert text is operational data. Only alertname / severity / summary / namespace / service are
// forwarded (plus status, fingerprint and the episode times); every other label and annotation is dropped,
// because nothing guarantees a rule author kept them free of PHI.
//
// FAILURE. Every admin is attempted; if any write fails the delivery fails with 503 so Alertmanager
// retries it. Retrying is safe: both writes are idempotent on the dedupe key.
import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { NotificationCategory, ResourceStatusType, ResourceType, SYSTEM_TENANT_ID, UserRoleAssignmentRepository } from '@arcaai/domains';
import { BaseService, createWorkerSession } from '../../common';
import { IActiveUserContext } from '../../interfaces';
import { INotificationInboxService } from '../notification/INotificationInboxService';
import { AlertmanagerAlert, AlertmanagerWebhookRequest, PlatformAlertIngestResponse } from './dto';
import { IPlatformAlertService } from './IPlatformAlertService';

/** The built-in platform-admin role, matched by name on the SYSTEM-tier role row. */
const PLATFORM_ADMIN_ROLE_NAME = 'SUPER_ADMIN';

/** Severities that reach a platform admin (P1-OD-4). */
const DELIVERED_SEVERITIES: ReadonlySet<string> = new Set(['page', 'ticket']);

/** `Notification.subjectType` of an alert item; the subject id is the fingerprint. */
export const PLATFORM_ALERT_SUBJECT_TYPE = 'AlertmanagerAlert';

/** Longest forwarded label/annotation value; a runaway summary must not bloat every admin's row. */
const MAX_VALUE_LENGTH = 256;

/** One dedupe key per firing episode of one alert. */
export function platformAlertDedupeKey(fingerprint: string, startsAt: string): string {
  return `alertmanager:${fingerprint}:${startsAt}`;
}

type Outcome = 'created' | 'resolved' | 'none';

function clip(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, MAX_VALUE_LENGTH) : undefined;
}

@Injectable()
export class PlatformAlertService extends BaseService implements IPlatformAlertService {
  private readonly logger = new Logger(PlatformAlertService.name);

  constructor(
    private readonly assignmentRepository: UserRoleAssignmentRepository,
    @Inject(INotificationInboxService) private readonly inbox: Pick<INotificationInboxService, 'createSystem' | 'updateSystemData'>,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.Notification);
  }

  async ingestAlertmanager(payload: AlertmanagerWebhookRequest): Promise<PlatformAlertIngestResponse> {
    const alerts = payload.alerts ?? [];
    const result: PlatformAlertIngestResponse = { received: alerts.length, created: 0, resolved: 0, ignored: 0 };
    const delivered = alerts.filter((alert) => {
      const keep = this.isDelivered(alert);
      if (!keep) result.ignored += 1;
      return keep;
    });
    if (delivered.length === 0) return result;

    let failed = 0;
    // `createSystem` requires the CLS tenant to BE the notification tenant: pin the SYSTEM tier.
    await this.clsService.run(async () => {
      this.clsService.set('tenantId', SYSTEM_TENANT_ID);
      this.clsService.set('user', createWorkerSession({ tenantId: SYSTEM_TENANT_ID, kind: 'platform-alert' }) as never);

      const admins = await this.platformAdminUserIds();
      for (const alert of delivered) {
        const outcomes = await Promise.allSettled(admins.map((targetUserId) => this.deliver(alert, targetUserId)));
        for (const outcome of outcomes) {
          if (outcome.status === 'rejected') {
            failed += 1;
            this.logger.warn({
              message: 'notification.producer_failed',
              producer: 'platform-alert',
              fingerprint: alert.fingerprint,
              error: outcome.reason instanceof Error ? outcome.reason.name : 'unknown',
            });
          } else if (outcome.value === 'created') result.created += 1;
          else if (outcome.value === 'resolved') result.resolved += 1;
        }
      }
    });

    if (failed > 0) {
      throw new ServiceUnavailableException(`${failed} platform-alert notification write(s) failed; retry the delivery.`);
    }
    return result;
  }

  private isDelivered(alert: AlertmanagerAlert): boolean {
    const severity = clip(alert.labels?.severity)?.toLowerCase();
    return !!severity && DELIVERED_SEVERITIES.has(severity) && !!clip(alert.fingerprint) && !!clip(alert.startsAt);
  }

  private async deliver(alert: AlertmanagerAlert, targetUserId: string): Promise<Outcome> {
    const fingerprint = clip(alert.fingerprint)!;
    const startsAt = clip(alert.startsAt)!;
    const dedupeKey = platformAlertDedupeKey(fingerprint, startsAt);

    if (alert.status === 'resolved') {
      const endsAt = clip(alert.endsAt);
      const updated = await this.inbox.updateSystemData({
        tenantId: SYSTEM_TENANT_ID,
        targetUserId,
        dedupeKey,
        data: { status: 'resolved', ...(endsAt ? { endsAt } : {}) },
      });
      return updated?.updated ? 'resolved' : 'none';
    }

    const { created } = await this.inbox.createSystem({
      tenantId: SYSTEM_TENANT_ID,
      targetUserId,
      category: NotificationCategory.PLATFORM_ALERT,
      dedupeKey,
      subject: { type: PLATFORM_ALERT_SUBJECT_TYPE, id: fingerprint },
      data: this.dataOf(alert, fingerprint, startsAt),
    });
    return created ? 'created' : 'none';
  }

  /** The forwarded fields — and nothing else from the payload. */
  private dataOf(alert: AlertmanagerAlert, fingerprint: string, startsAt: string): Record<string, unknown> {
    const fields: Record<string, string | undefined> = {
      alertname: clip(alert.labels?.alertname),
      severity: clip(alert.labels?.severity)?.toLowerCase(),
      summary: clip(alert.annotations?.summary),
      namespace: clip(alert.labels?.namespace),
      service: clip(alert.labels?.service),
      status: 'firing',
      fingerprint,
      startsAt,
    };
    return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
  }

  private async platformAdminUserIds(): Promise<string[]> {
    const assignments = await this.assignmentRepository.findAll({
      where: {
        tenantId: SYSTEM_TENANT_ID,
        resourceStatus: ResourceStatusType.ENABLED,
        Role: { name: PLATFORM_ADMIN_ROLE_NAME, tenantId: SYSTEM_TENANT_ID },
      },
    } as never);
    return [...new Set(assignments.map((assignment) => assignment.userId).filter((id): id is string => typeof id === 'string' && id.length > 0))];
  }
}
