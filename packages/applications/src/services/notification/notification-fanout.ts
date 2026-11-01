// TASK-1104 AC-8 / OD-3 — the live push behind the notification bell.
//
// After a notification row is written (or its read flag flips) the change is published to TWO Redis
// channels: the owner's (`notifications:user:{tenantId}:{userId}`, the clinician's own SSE) and the
// tenant's (`notifications:tenant:{tenantId}`, the service-account stream ALaaS fans out from). There is
// no replay buffer: the inbox is persistent, so a reconnecting client lists `?since=<last createdAt>`.
//
// A frame is IDS ONLY (AC-11, PB-1): the owner, the row id, the category, the consultation pointer and
// the unread count (a `read` frame also carries the row's new `read` flag). Never the title, the body, a patient name or the patient id — a frame reaches log
// pipelines and the integrator's own fan-out, neither of which is a place for PHI.
//
// Publishing is best-effort: a Redis or count failure is logged and swallowed, the row stands.
import { Inject, Injectable, Logger, Optional, type MessageEvent } from '@nestjs/common';
import type { Observable } from 'rxjs';
import { NOTIFICATION_SUBJECT_CONSULTATION, NotificationEntity, NotificationRepository } from '@arcaai/domains';
import { sseFromRedisChannel } from '../../common/sse/redis-channel-sse';
import { IRedisCacheService } from '../baseServices/redis';
import { RedisSubscriberService } from '../stt/realtime/redisSubscriber.service';

/** SSE keep-alive period for both inbox streams (proxies drop silent streams). */
export const NOTIFICATION_STREAM_HEARTBEAT_MS = 15_000;

/** The owner's channel: every frame for one clinician's inbox. */
export function notificationUserChannel(tenantId: string, userId: string): string {
  return `notifications:user:${tenantId}:${userId}`;
}

/** The tenant channel: every frame of every inbox in the tenant (service-account stream, OD-3). */
export function notificationTenantChannel(tenantId: string): string {
  return `notifications:tenant:${tenantId}`;
}

export type NotificationStreamFrameType = 'created' | 'read' | 'read_all' | 'expired';

/** One SSE frame. `userId` is the inbox owner, so a tenant-stream consumer can route it. */
export interface NotificationStreamFrame {
  type: NotificationStreamFrameType;
  userId: string;
  id?: string;
  category?: string;
  consultationId?: string;
  /** `read` frames only: the row's NEW read flag (`false` = marked unread). */
  read?: boolean;
  unread: number;
}

@Injectable()
export class NotificationFanoutPublisher {
  private readonly logger = new Logger(NotificationFanoutPublisher.name);

  constructor(
    private readonly notificationRepository: NotificationRepository,
    @Optional() @Inject(IRedisCacheService) private readonly cache?: Pick<IRedisCacheService, 'publish'>,
    @Optional() private readonly redisSubscriber?: RedisSubscriberService,
  ) {}

  /** A row was written. */
  publishCreated(entity: NotificationEntity): Promise<void> {
    return this.publishRow('created', entity);
  }

  /** One row's read flag changed. */
  publishRead(entity: NotificationEntity): Promise<void> {
    return this.publishRow('read', entity);
  }

  /** Several of one owner's rows were marked read at once. */
  async publishReadAll(tenantId: string, userId: string): Promise<void> {
    await this.publish(tenantId, userId, { type: 'read_all', userId });
  }

  /** The retention sweep soft-deleted some of one owner's rows: an ids-only refresh (new `unread`). */
  async publishExpired(tenantId: string, userId: string): Promise<void> {
    await this.publish(tenantId, userId, { type: 'expired', userId });
  }

  /** The owner's live inbox frames. The caller has already proved the caller may read this inbox. */
  subscribeUser(tenantId: string, userId: string): Observable<MessageEvent> {
    return this.relay(notificationUserChannel(tenantId, userId), { tenantId, userId });
  }

  /** Every inbox frame of the tenant. Service accounts only — the caller enforces that. */
  subscribeTenant(tenantId: string): Observable<MessageEvent> {
    return this.relay(notificationTenantChannel(tenantId), { tenantId });
  }

  private async publishRow(type: NotificationStreamFrameType, entity: NotificationEntity): Promise<void> {
    const consultationId = entity.subjectType === NOTIFICATION_SUBJECT_CONSULTATION && entity.subjectId ? entity.subjectId : undefined;
    await this.publish(entity.tenantId, entity.targetUserId, {
      type,
      userId: entity.targetUserId,
      id: entity.id,
      category: entity.category,
      ...(consultationId ? { consultationId } : {}),
      ...(type === 'read' ? { read: entity.read } : {}),
    });
  }

  private async publish(tenantId: string, userId: string, frame: Omit<NotificationStreamFrame, 'unread'>): Promise<void> {
    if (!this.cache) return;
    try {
      const unread = await this.notificationRepository.countUnread(tenantId, userId);
      const raw = JSON.stringify({ ...frame, unread } satisfies NotificationStreamFrame);
      await this.cache.publish(notificationUserChannel(tenantId, userId), raw);
      await this.cache.publish(notificationTenantChannel(tenantId), raw);
    } catch (error) {
      this.logger.warn({
        message: 'Notification frame not published (best-effort, the notification stands)',
        tenantId,
        type: frame.type,
        notificationId: frame.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private relay(channel: string, logContext: Record<string, unknown>): Observable<MessageEvent> {
    if (!this.redisSubscriber) {
      throw new Error('Notification stream unavailable: no Redis subscriber is wired');
    }
    return sseFromRedisChannel(this.redisSubscriber, this.logger, {
      channel,
      heartbeatMs: NOTIFICATION_STREAM_HEARTBEAT_MS,
      setupErrorPayload: JSON.stringify({ type: 'error', message: 'Notification stream could not be opened' }),
      logContext,
    });
  }
}
