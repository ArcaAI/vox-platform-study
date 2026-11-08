// TASK-1166 AC-E4 (D-2, OD-9) — "The platform suspended / restored / edited / deleted your endpoint".
//
// Called by `AiProviderConnectionGovernanceService` after a platform action on a TENANT's own endpoint
// has committed. In-app only (OD-9).
//
// AUDIENCE (A-4, verified). The inbox is per USER: `Notification.targetUserId`, read by the owner only
// (`inbox-owner.ts`). There is no tenant-wide inbox a clinician could read, so no audience field is
// needed: this producer addresses every ENABLED `TENANT_ADMIN` assignment of the endpoint's tenant, one
// row per admin. (A service account bound to the tenant may name any member's inbox and receives the
// tenant SSE stream — that is the existing TASK-933 machine posture, unchanged here.)
//
// IDEMPOTENT per action: `dedupeKey = ai-endpoint-governance:<actionId>`, unique per (tenant, user),
// so a re-delivery writes nothing.
//
// CONTENT. Title and body are fixed catalogue copy (`notification-catalogue.ts`, plaintext title, never
// operator text). The endpoint, action, reason and actor travel in `metaData.data`, which the inbox
// returns as `data`. The reason is operator-written, non-PHI text already stored in plaintext on the
// action row.
//
// BEST EFFORT, always: any failure is logged by error NAME and swallowed, never thrown into the action.
//
// INTEGRATION (orchestrator, needs schema + catalogue): `NotificationCategory` has no AI-provider value
// yet. Until `AI_PROVIDER` is added to the enum (enums.prisma + migration) and to
// `NOTIFICATION_CATALOGUE`, `createSystem` rejects the category and this producer logs and skips.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { AiProviderConnectionActionEntity, NotificationCategory, ResourceStatusType, UserRoleAssignmentRepository } from '@arcaai/domains';
import { createWorkerSession } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { INotificationInboxService } from '../INotificationInboxService';

/** The built-in admin role addressed. Matched by name, as `UserRoleAssignmentRepository` does for admin checks. */
const TENANT_ADMIN_ROLE_NAME = 'TENANT_ADMIN';

/** Pointer type for `Notification.subjectType`; matches `AI_PROVIDER_CONNECTION_SUBJECT`. */
const SUBJECT_TYPE = 'AiProviderConnection';

/**
 * The "AI provider" category of AC-E4. NOT YET A MEMBER of the Prisma enum — see the INTEGRATION note
 * above. The double cast is deliberate and greppable; delete it when the enum value lands.
 */
export const AI_ENDPOINT_GOVERNANCE_NOTIFICATION_CATEGORY = 'AI_PROVIDER' as unknown as Exclude<NotificationCategory, 'GENERAL'>;

/** `ai-endpoint-governance:<actionId>` — one notification per action per admin, ever. */
export function aiEndpointGovernanceDedupeKey(actionId: string): string {
  return `ai-endpoint-governance:${actionId}`;
}

export interface AiEndpointGovernanceNotifyOutcome {
  /** Notifications written by this call. */
  created: number;
  /** Admins skipped: already notified for this action, or a failed write. */
  skipped: number;
}

@Injectable()
export class AiEndpointGovernanceNotifier {
  private readonly logger = new Logger(AiEndpointGovernanceNotifier.name);

  constructor(
    private readonly assignmentRepository: UserRoleAssignmentRepository,
    @Inject(INotificationInboxService) private readonly inbox: Pick<INotificationInboxService, 'createSystem'>,
    private readonly cls: ClsService<IActiveUserContext>,
  ) {}

  async notify(action: AiProviderConnectionActionEntity): Promise<AiEndpointGovernanceNotifyOutcome> {
    const outcome: AiEndpointGovernanceNotifyOutcome = { created: 0, skipped: 0 };
    const tenantId = action.tenantId;
    try {
      // `createSystem` requires the CLS tenant to BE the notification tenant; the platform admin's request
      // runs under their working tenant, so the write runs in its own session pinned to the endpoint's.
      await this.cls.run(async () => {
        this.cls.set('tenantId', tenantId);
        // Attributed to the platform admin who acted. `WorkerSessionKind` is a closed set outside this
        // lane; `audit` is the nearest label (integration: add `ai-endpoint-governance`).
        this.cls.set('user', createWorkerSession({ userId: action.actorUserId, tenantId, kind: 'audit' }));

        const admins = await this.tenantAdminUserIds(tenantId);
        const results = await Promise.allSettled(admins.map((targetUserId) => this.inbox.createSystem(this.input(action, targetUserId))));
        for (const result of results) {
          if (result.status === 'fulfilled' && result.value.created) outcome.created += 1;
          else {
            outcome.skipped += 1;
            if (result.status === 'rejected') this.logFailure(action, result.reason);
          }
        }
      });
    } catch (error) {
      this.logFailure(action, error);
    }
    return outcome;
  }

  private async tenantAdminUserIds(tenantId: string): Promise<string[]> {
    const assignments = await this.assignmentRepository.findAll({
      where: { tenantId, resourceStatus: ResourceStatusType.ENABLED, Role: { name: TENANT_ADMIN_ROLE_NAME } } as never,
    });
    return [...new Set(assignments.map((assignment) => assignment.userId).filter((id): id is string => typeof id === 'string' && id.length > 0))];
  }

  private input(action: AiProviderConnectionActionEntity, targetUserId: string) {
    return {
      tenantId: action.tenantId,
      targetUserId,
      category: AI_ENDPOINT_GOVERNANCE_NOTIFICATION_CATEGORY,
      dedupeKey: aiEndpointGovernanceDedupeKey(action.id),
      subject: { type: SUBJECT_TYPE, id: action.connectionId },
      data: {
        actionId: action.id,
        connectionId: action.connectionId,
        connectionSlug: action.connectionSlug,
        service: action.service,
        action: action.action,
        reason: action.reason,
        actorName: action.actorName,
      },
    };
  }

  private logFailure(action: AiProviderConnectionActionEntity, error: unknown): void {
    this.logger.warn({
      message: 'notification.producer_failed',
      producer: 'ai-endpoint-governance',
      actionId: action.id,
      error: error instanceof Error ? error.name : 'unknown',
    });
  }
}
