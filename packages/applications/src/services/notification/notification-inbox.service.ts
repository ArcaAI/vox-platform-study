// TASK-1104 — the clinician notification INBOX: list, unread count, mark read, read all, the live
// streams, and the producer-side write.
//
// Self-service by construction: every read and write names the TENANT (the request's working tenant)
// and the OWNER (`resolveInboxOwner`) explicitly, and the repository puts both in the WHERE — a row that
// belongs to a colleague or to another tenant is indistinguishable from one that does not exist (404).
//
// PHI posture (AC-11): the `title` and the body are fixed catalogue copy; the optional patient display
// name lives ONLY in the Vault-encrypted `messageContent`, is decrypted for the owner's response, and
// never reaches a sys-event, a stream frame or a log line. `data` carries ids only.
import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional, type MessageEvent } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import type { Observable } from 'rxjs';
import {
  NotificationCategory,
  NotificationEntity,
  NotificationFactory,
  NotificationRepository,
  ResourceStatusType,
  ResourceType,
  SYSTEM_TENANT_ID,
  SysEventType,
  UserDepartmentRepository,
  UserRepository,
  UserRoleAssignmentRepository,
  type NotificationInboxCursor,
  type NotificationPlaintext,
} from '@arcaai/domains';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import { BaseService, decodeCursor, encodeCursor, encryptPhiFields } from '../../common';
import { assertUserBelongsToTenant } from '../../common/tenant-guards';
import { IActiveUserContext } from '../../interfaces';
import { SecretsService } from '../baseServices/_meta/secrets';
import type { ClinicalCaller } from '../consultation/summary/clinician-attribution';
import {
  NotificationInboxItemResponse,
  NotificationInboxPageResponse,
  NotificationInboxQueryRequest,
  NotificationReadAllResponse,
  NotificationUnreadCountResponse,
  ReadAllNotificationsRequest,
} from './dto';
import { resolveInboxOwner, resolveStreamOwner } from './inbox-owner';
import {
  INotificationInboxService,
  type InboxOwnerRequest,
  type SupersedeNoteFailuresInput,
  type SystemNotificationInput,
  type UpdateSystemNotificationDataInput,
} from './INotificationInboxService';
import { notificationCatalogueEntry } from './notification-catalogue';
import { NotificationInboxDtoMapper, notificationDataOf } from './notification-inbox.dto.mapper';
import { NotificationFanoutPublisher } from './notification-fanout';

/** The most NOTE_FAILED rows one NOTE_READY supersedes (one encounter's failures; far more than real). */
const SUPERSEDE_SCAN_LIMIT = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseInstant(value: string | undefined, field: string): Date | undefined {
  if (value === undefined) return undefined;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) throw new BadRequestException(`${field} must be an ISO-8601 instant`);
  return at;
}

@Injectable()
export class NotificationInboxService extends BaseService implements INotificationInboxService {
  private readonly logger = new Logger(NotificationInboxService.name);

  constructor(
    private readonly notificationRepository: NotificationRepository,
    private readonly userRoleAssignmentRepository: UserRoleAssignmentRepository,
    private readonly userDepartmentRepository: UserDepartmentRepository,
    private readonly userRepository: UserRepository,
    private readonly fanout: NotificationFanoutPublisher,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    // Vault-Transit field encryption of the body. Optional: absent (dev/test env mode), the body is
    // left in its transient plaintext fields — the shared guard fails CLOSED in staging/prod.
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
  ) {
    super(eventEmitter, clsService, ResourceType.Notification);
  }

  async list(owner: InboxOwnerRequest, query: NotificationInboxQueryRequest): Promise<NotificationInboxPageResponse> {
    const { tenantId, userId } = await this.ownerOf(owner);
    const page = await this.notificationRepository.findInbox({
      tenantId,
      targetUserId: userId,
      read: query.read,
      category: query.category,
      consultationId: query.consultationId,
      since: parseInstant(query.since, 'since'),
      cursor: this.decodeInboxCursor(query.cursor),
      limit: query.limit,
    });

    // At most NOTIFICATION_INBOX_MAX_LIMIT rows, decrypted concurrently.
    const data = await Promise.all(page.items.map((entity) => this.toItem(entity)));

    this.broadcastSysEvent(SysEventType.ResourceViewed, { data: { items: page.items.map((entity) => entity.id) } });

    const next = page.hasMore ? page.nextCursor : null;
    return {
      data,
      nextCursor: next ? encodeCursor({ k: new Date(next.createdAt).toISOString(), id: next.id }) : null,
      hasMore: page.hasMore,
    };
  }

  async unreadCount(owner: InboxOwnerRequest): Promise<NotificationUnreadCountResponse> {
    const { tenantId, userId } = await this.ownerOf(owner);
    return { unread: await this.notificationRepository.countUnread(tenantId, userId) };
  }

  async markRead(owner: InboxOwnerRequest, id: string, read: boolean): Promise<NotificationInboxItemResponse> {
    const { tenantId, userId } = await this.ownerOf(owner);
    const result = await this.notificationRepository.markRead(id, tenantId, userId, read);
    if (!result) throw new NotFoundException(`Notification ${id} not found`);

    if (result.changed) {
      this.broadcastSysEvent(SysEventType.ResourceUpdated, {
        resourceId: result.entity.id,
        data: { read: result.entity.read, readAt: result.entity.readAt ?? null },
      });
      await this.fanout.publishRead(result.entity);
    }
    return this.toItem(result.entity);
  }

  async markAllRead(owner: InboxOwnerRequest, request: ReadAllNotificationsRequest): Promise<NotificationReadAllResponse> {
    const { tenantId, userId } = await this.ownerOf(owner);
    const updated = await this.notificationRepository.markAllRead({
      tenantId,
      targetUserId: userId,
      before: parseInstant(request.before, 'before'),
      category: request.category,
      consultationId: request.consultationId,
    });

    if (updated > 0) {
      this.broadcastSysEvent(SysEventType.ResourceUpdated, { data: { action: 'read_all', targetUserId: userId, updated } });
      await this.fanout.publishReadAll(tenantId, userId);
    }
    return { updated };
  }

  streamForUser(caller: ClinicalCaller, userIdParam: string): Observable<MessageEvent> {
    const tenantId = this.requireTenant();
    return this.fanout.subscribeUser(tenantId, resolveStreamOwner(caller, userIdParam));
  }

  streamForTenant(caller: ClinicalCaller): Observable<MessageEvent> {
    // Defence in depth: the route is service-account-only by decorator; a human or a key gets nothing here either.
    if (caller.credentialClass !== 'service-account') throw new NotFoundException('Resource not found');
    return this.fanout.subscribeTenant(this.requireTenant());
  }

  async createSystem(input: SystemNotificationInput): Promise<{ id: string; created: boolean }> {
    if (this.tenantId !== input.tenantId) {
      // The sys-event is stamped with the CLS tenant; writing under another one would mis-attribute it.
      throw new ArgumentInvalidException('createSystem must run in a CLS context for the notification tenant.');
    }
    await this.assertTarget(input.targetUserId, input.tenantId);

    const copy = notificationCatalogueEntry(input.category);
    if (!copy) throw new ArgumentInvalidException(`No catalogue copy for notification category ${input.category}.`);
    const displayName = input.patientDisplayName?.trim() || null;

    const entity = NotificationFactory.CreateNotification({
      tenantId: input.tenantId,
      targetUserId: input.targetUserId,
      title: copy.title,
      messageText: copy.body,
      ...(displayName ? { messageContent: { patient: { displayName } } } : {}),
      type: copy.type,
      read: false,
      category: input.category,
      dedupeKey: input.dedupeKey,
      subjectType: input.subject?.type ?? null,
      subjectId: input.subject?.id ?? null,
      metaData: { data: input.data },
    });
    // The factory defaults an absent subscription to '' (an FK no row satisfies); absent is NULL.
    entity.resourceSubscriptionId = null;

    await encryptPhiFields(
      this.secretsService,
      'Notification message',
      () => this.notificationRepository.encryptFieldsIntoEntity(entity, this.secretsService!),
      this.logger,
    );

    const { entity: saved, created } = await this.notificationRepository.createIfAbsent(entity);
    if (created) {
      // Ids and the category only — the body, the name and `data` (which carries `patientId`) stay out.
      this.broadcastSysEvent(SysEventType.ResourceCreated, {
        resourceId: saved.id,
        createdAt: saved.createdAt,
        data: {
          category: saved.category,
          type: saved.type,
          targetUserId: saved.targetUserId,
          subjectType: saved.subjectType ?? null,
          subjectId: saved.subjectId ?? null,
        },
      });
      await this.fanout.publishCreated(saved);
    }
    return { id: saved.id, created };
  }

  async updateSystemData(input: UpdateSystemNotificationDataInput): Promise<{ id: string; updated: boolean } | null> {
    if (this.tenantId !== input.tenantId) {
      throw new ArgumentInvalidException('updateSystemData must run in a CLS context for the notification tenant.');
    }
    const entity = await this.notificationRepository.findByDedupeKey(input.tenantId, input.targetUserId, input.dedupeKey);
    if (!entity) return null;

    const meta = isRecord(entity.metaData) ? entity.metaData : {};
    const current = isRecord(meta.data) ? meta.data : {};
    const changed = Object.entries(input.data).some(([key, value]) => JSON.stringify(current[key]) !== JSON.stringify(value));
    if (!changed) return { id: entity.id, updated: false };

    const previousVersion = entity.version;
    entity.metaData = { ...meta, data: { ...current, ...input.data } };
    const saved = await this.notificationRepository.updateWithVersion(entity.id, entity, previousVersion);
    // Ids and field NAMES only — the values stay in the row.
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: entity.id,
      data: { category: entity.category, fields: Object.keys(input.data), previousVersion, newVersion: saved?.version ?? previousVersion + 1 },
    });
    return { id: entity.id, updated: true };
  }

  async supersedeNoteFailures(input: SupersedeNoteFailuresInput): Promise<number> {
    const page = await this.notificationRepository.findInbox({
      tenantId: input.tenantId,
      targetUserId: input.targetUserId,
      read: false,
      category: NotificationCategory.NOTE_FAILED,
      consultationId: input.consultationId,
      limit: SUPERSEDE_SCAN_LIMIT,
    });
    const stale = page.items.filter((entity) => notificationDataOf(entity)?.encounterSeq === input.encounterSeq);

    const outcomes = await Promise.all(stale.map((entity) => this.supersede(entity, input.supersededBy)));
    return outcomes.filter(Boolean).length;
  }

  /** One stale failure → read, pointing at the note that superseded it. A concurrent change wins. */
  private async supersede(entity: NotificationEntity, supersededBy: string): Promise<boolean> {
    entity.read = true;
    entity.readAt = new Date();
    entity.metaData = { ...(isRecord(entity.metaData) ? entity.metaData : {}), supersededBy };
    try {
      const updated = await this.notificationRepository.updateWithVersion(entity.id, entity, entity.version);
      this.broadcastSysEvent(SysEventType.ResourceUpdated, { resourceId: entity.id, data: { read: true, supersededBy } });
      await this.fanout.publishRead(updated ?? entity);
      return true;
    } catch (error) {
      this.logger.warn({
        message: 'A superseded note-failure notification was not marked read (changed meanwhile)',
        notificationId: entity.id,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return false;
    }
  }

  /**
   * The target must be a member of the notification tenant. The SYSTEM tier has no departments by design
   * (platform users are seeded without one), so there the proof is an ENABLED role assignment in SYSTEM;
   * every customer tenant keeps the full role + department check.
   */
  private async assertTarget(targetUserId: string, tenantId: string): Promise<void> {
    if (tenantId !== SYSTEM_TENANT_ID) {
      await assertUserBelongsToTenant(this.userRoleAssignmentRepository, this.userDepartmentRepository, this.userRepository, targetUserId, tenantId);
      return;
    }
    const assignment = await this.userRoleAssignmentRepository.findFirst({
      where: { userId: targetUserId, tenantId: SYSTEM_TENANT_ID, resourceStatus: ResourceStatusType.ENABLED },
    });
    if (!assignment) throw new NotFoundException('Resource not found');
  }

  private requireTenant(): string {
    const tenantId = this.tenantId;
    if (!tenantId) throw new NotFoundException('Notification scope unavailable');
    return tenantId;
  }

  private async ownerOf(owner: InboxOwnerRequest): Promise<{ tenantId: string; userId: string }> {
    const tenantId = this.requireTenant();
    const userId = await resolveInboxOwner({
      named: owner.clinicianUserId,
      caller: owner.caller,
      tenantId,
      repositories: {
        userRoleAssignmentRepository: this.userRoleAssignmentRepository,
        userDepartmentRepository: this.userDepartmentRepository,
        userRepository: this.userRepository,
      },
    });
    return { tenantId, userId };
  }

  private decodeInboxCursor(token: string | undefined): NotificationInboxCursor | null {
    if (token === undefined || token === '') return null;
    const payload = decodeCursor(token);
    const createdAt = payload ? new Date(payload.k) : null;
    if (!payload || !createdAt || Number.isNaN(createdAt.getTime())) throw new BadRequestException('cursor is not a valid inbox cursor');
    return { createdAt, id: payload.id };
  }

  private async toItem(entity: NotificationEntity): Promise<NotificationInboxItemResponse> {
    return NotificationInboxDtoMapper.toItem(entity, await this.plaintextOf(entity));
  }

  /**
   * The body as plaintext. The process-wide decrypt-on-read wrap has usually populated the transient
   * fields already; otherwise decrypt here. A body that will not decrypt is served without its
   * optional parts — never an error (the ids are what the inbox is for).
   */
  private async plaintextOf(entity: NotificationEntity): Promise<Pick<NotificationPlaintext, 'messageText' | 'messageContent'> | null> {
    const hasTransient = entity.messageContent !== undefined && entity.messageContent !== null;
    const needsDecrypt = !hasTransient && Boolean(entity.encryptedMessageContent || (!entity.messageText && entity.encryptedMessageText));
    if (!needsDecrypt || !this.secretsService) {
      return { messageText: entity.messageText ?? null, messageContent: entity.messageContent ?? null };
    }
    try {
      return await this.notificationRepository.decryptFieldsFromEntity(entity, this.secretsService);
    } catch {
      // PHI-safe: nothing about the failure is logged beyond the row id.
      this.logger.warn({ message: 'Notification body could not be decrypted — served without it', notificationId: entity.id });
      return null;
    }
  }
}
