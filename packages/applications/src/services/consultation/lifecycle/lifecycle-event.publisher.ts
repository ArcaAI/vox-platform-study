import { Inject, Injectable, Logger, Optional, type MessageEvent } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import type { Observable } from 'rxjs';
import {
  CAPTURE_LIFECYCLE_EVENT_TYPES,
  type ConsultationClosedReason,
  type ConsultationProcessing,
  type ConsultationStatus,
  type LifecycleEvent,
  type LifecycleEventType,
} from '@arcaai/types';
import { ResourceType, SysEventType } from '@arcaai/domains';
import { BaseService } from '../../../common';
import { sseFromRedisChannel } from '../../../common/sse/redis-channel-sse';
import { IActiveUserContext } from '../../../interfaces';
import { IRedisCacheService } from '../../baseServices/redis';
import { RedisSubscriberService } from '../../stt/realtime/redisSubscriber.service';
import { ConsultationPipelineEvent, type LifecycleChangedPayload } from '../events/consultation.events';

/** The replay buffer behind `GET consultations/:id/events?since=` holds this many frames. */
export const LIFECYCLE_REPLAY_SIZE = 50;

/**
 * How long the replay buffer and the seq counter outlive the last event. Refreshed on every
 * publish; a consultation silent for longer restarts its seq at 1, and a client then re-reads
 * the consultation instead of replaying.
 */
const LIFECYCLE_BUFFER_TTL_SECONDS = 30 * 24 * 60 * 60;

/** SSE keep-alive period for the lifecycle stream. */
const LIFECYCLE_SSE_HEARTBEAT_MS = 15_000;

export function lifecycleChannel(consultationId: string): string {
  return `consultation:lifecycle:${consultationId}`;
}

function replayKey(consultationId: string): string {
  return `${lifecycleChannel(consultationId)}:replay`;
}

function seqKey(consultationId: string): string {
  return `${lifecycleChannel(consultationId)}:seq`;
}

/**
 * Append + trim + refresh TTLs + publish, atomically, so a subscriber that replays from the
 * buffer and then listens cannot miss a frame between the two. KEYS: replay list, seq counter.
 * ARGV: frame, -size, ttl, channel.
 */
const PUBLISH_SCRIPT = `
redis.call('RPUSH', KEYS[1], ARGV[1])
redis.call('LTRIM', KEYS[1], tonumber(ARGV[2]), -1)
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[3]))
redis.call('EXPIRE', KEYS[2], tonumber(ARGV[3]))
redis.call('PUBLISH', ARGV[4], ARGV[1])
return 1
`;

const REPLAY_SCRIPT = `return redis.call('LRANGE', KEYS[1], 0, -1)`;

/**
 * TASK-1105 — capture-ownership frames are SSE-only: no lifecycle sys-event (owner PB-2: they never
 * reach webhooks; a takeover is audited by its own `captureTakeover` sys-event instead).
 */
const CAPTURE_EVENT_TYPES: ReadonlySet<string> = new Set(CAPTURE_LIFECYCLE_EVENT_TYPES);

/** The consultation fields a lifecycle frame reports. */
export interface LifecycleSubject {
  id: string;
  tenantId: string;
  status: string;
  processing: string;
  processingReason?: string | null;
  closedReason?: string | null;
  currentEncounterSeq: number;
  version: number;
}

/**
 * Emits one lifecycle change on its three paths:
 *
 * 1. in-process — `ConsultationPipelineEvent.LifecycleChanged` (EventEmitter2);
 * 2. connected clients — a frame on Redis `consultation:lifecycle:{id}` plus a
 *    {@link LIFECYCLE_REPLAY_SIZE}-entry replay buffer for `?since=`;
 * 3. unconnected consumers — the sys-event `ResourceUpdated` (resourceType `Consultation`,
 *    `data.action = 'lifecycle'`, `data.event`), which feeds the audit log and the webhook fan-out.
 *
 * Best-effort by contract: the lifecycle command has already committed when this runs, so a Redis
 * failure is logged and never raised. The frame carries state only — no content, no PHI.
 */
@Injectable()
export class ConsultationLifecycleEventPublisher extends BaseService {
  private readonly logger = new Logger(ConsultationLifecycleEventPublisher.name);
  /** Payloads this publisher emitted itself — already fanned out, even when Redis gave no seq. */
  private readonly ownPayloads = new WeakSet<LifecycleChangedPayload>();

  constructor(
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    @Optional() @Inject(IRedisCacheService) private readonly cache?: Pick<IRedisCacheService, 'incr' | 'eval'>,
    @Optional() private readonly redisSubscriber?: RedisSubscriberService,
  ) {
    super(eventEmitter, clsService, ResourceType.Consultation);
  }

  async publish(
    subject: LifecycleSubject,
    type: LifecycleEventType,
    extras: { encounterSeq?: number; userId?: string; noticeId?: string; captureHeld?: boolean } = {},
  ): Promise<LifecycleEvent> {
    // TASK-1050 — `noticeId` is a POINTER (a guardrail hold's notice), never content: the frame
    // stays state-only and the client reads the notice by id (`GET consultations/:id/guardrail-notices`).
    const event: LifecycleEvent & { noticeId?: string } = {
      type,
      consultationId: subject.id,
      status: subject.status as ConsultationStatus,
      processing: subject.processing as ConsultationProcessing,
      ...(subject.processingReason ? { processingReason: subject.processingReason } : {}),
      ...(subject.closedReason ? { closedReason: subject.closedReason as ConsultationClosedReason } : {}),
      encounterSeq: extras.encounterSeq ?? subject.currentEncounterSeq,
      // TASK-1105 (AC-9) — only while exclusive capture is on; absent, the frame is unchanged.
      ...(extras.captureHeld !== undefined ? { captureHeld: extras.captureHeld } : {}),
      version: subject.version,
      ...(extras.noticeId ? { noticeId: extras.noticeId } : {}),
      at: new Date().toISOString(),
      seq: await this.nextSeq(subject.id),
    };

    if (event.seq > 0) {
      await this.pushFrame(subject.id, event);
    }

    try {
      const payload: LifecycleChangedPayload = {
        consultationId: subject.id,
        tenantId: subject.tenantId,
        userId: extras.userId ?? this.requestUserId ?? undefined,
        timestamp: event.at,
        event,
      };
      this.ownPayloads.add(payload);
      this.eventEmitter.emit(ConsultationPipelineEvent.LifecycleChanged, payload);
    } catch (error) {
      this.logger.warn({
        message: 'Lifecycle event fan-out failed (best-effort, the change stands)',
        consultationId: subject.id,
        type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (!CAPTURE_EVENT_TYPES.has(type)) {
      this.broadcastLifecycle(event);
    }

    return event;
  }

  /**
   * TASK-1105 (OD-5) — the audit row of a capture takeover: one `Consultation` sys-event,
   * `data.action = 'captureTakeover'`, ids only. The actor (the credential that took over) is
   * stamped from the request by `broadcastSysEvent`. Best-effort, like every publish.
   */
  auditCaptureTakeover(subject: LifecycleSubject, ids: { sessionIds: readonly string[]; replacedSessionIds: readonly string[] }): void {
    try {
      this.broadcastSysEvent(SysEventType.ResourceUpdated, {
        resourceId: subject.id,
        resourceType: ResourceType.Consultation,
        createdAt: new Date(),
        data: {
          action: 'captureTakeover',
          status: subject.status,
          encounterSeq: subject.currentEncounterSeq,
          sessionIds: [...ids.sessionIds],
          replacedSessionIds: [...ids.replacedSessionIds],
        },
      });
    } catch (error) {
      this.logger.warn({
        message: 'Capture takeover audit not broadcast (best-effort, the takeover stands)',
        consultationId: subject.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * A lifecycle change announced by another service (`open` emits `opened` /
   * `encounter_appended` with `seq: 0`): sequence it, buffer + publish its frame and fan out its
   * sys-event, so the SSE stream and its replay see EVERY change. Frames this publisher emitted
   * itself carry their seq already and are skipped.
   */
  @OnEvent(ConsultationPipelineEvent.LifecycleChanged)
  async onLifecycleChanged(payload: LifecycleChangedPayload): Promise<void> {
    if (!payload?.event || payload.event.seq > 0 || this.ownPayloads.has(payload)) return;
    const event: LifecycleEvent = { ...payload.event, seq: await this.nextSeq(payload.consultationId) };
    if (event.seq > 0) {
      await this.pushFrame(payload.consultationId, event);
    }
    if (!CAPTURE_EVENT_TYPES.has(event.type)) {
      this.broadcastLifecycle(event);
    }
  }

  /** Buffered frames with `seq > since` (all of them when `since` is absent), oldest first. */
  async replay(consultationId: string, since?: number): Promise<LifecycleEvent[]> {
    if (!this.cache) return [];
    let raw: unknown;
    try {
      raw = await this.cache.eval(REPLAY_SCRIPT, 1, replayKey(consultationId));
    } catch (error) {
      this.logger.warn({
        message: 'Lifecycle replay buffer unreadable — replaying nothing',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
    const frames = (Array.isArray(raw) ? raw : []).flatMap((entry) => {
      try {
        return [JSON.parse(String(entry)) as LifecycleEvent];
      } catch {
        return [];
      }
    });
    return frames.filter((frame) => since === undefined || frame.seq > since).sort((a, b) => a.seq - b.seq);
  }

  /**
   * The SSE relay `GET consultations/:id/events?since=` serves: the buffered frames newer than
   * `since` first, then live frames, with any live frame the replay already delivered dropped.
   * The caller asserts tenancy before subscribing.
   */
  subscribe(consultationId: string, since?: number): Observable<MessageEvent> {
    if (!this.redisSubscriber) {
      throw new Error('Lifecycle event stream unavailable: no Redis subscriber is wired');
    }
    let replayedUpTo = since ?? 0;
    return sseFromRedisChannel(this.redisSubscriber, this.logger, {
      channel: lifecycleChannel(consultationId),
      heartbeatMs: LIFECYCLE_SSE_HEARTBEAT_MS,
      loadSnapshot: async () => {
        const frames = await this.replay(consultationId, since);
        if (frames.length > 0) replayedUpTo = frames[frames.length - 1].seq;
        return frames.map((frame) => JSON.stringify(frame));
      },
      isDuplicateOfSnapshot: (raw) => {
        try {
          return (JSON.parse(raw) as LifecycleEvent).seq <= replayedUpTo;
        } catch {
          return false;
        }
      },
      setupErrorPayload: JSON.stringify({ type: 'error', consultationId, message: 'Lifecycle event stream could not be opened' }),
      logContext: { consultationId },
    });
  }

  /** The sys-event fan-out: audit log + webhooks (`ResourceUpdated`, `data.action = 'lifecycle'`). */
  private broadcastLifecycle(event: LifecycleEvent): void {
    try {
      this.broadcastSysEvent(SysEventType.ResourceUpdated, {
        resourceId: event.consultationId,
        resourceType: ResourceType.Consultation,
        createdAt: new Date(event.at),
        data: {
          action: 'lifecycle',
          event: event.type,
          status: event.status,
          processing: event.processing,
          ...(event.closedReason ? { closedReason: event.closedReason } : {}),
          encounterSeq: event.encounterSeq,
          version: event.version,
          seq: event.seq,
        },
      });
    } catch (error) {
      this.logger.warn({
        message: 'Lifecycle sys-event not broadcast (best-effort, the change stands)',
        consultationId: event.consultationId,
        type: event.type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async nextSeq(consultationId: string): Promise<number> {
    if (!this.cache) return 0;
    try {
      return await this.cache.incr(seqKey(consultationId));
    } catch (error) {
      this.logger.warn({
        message: 'Lifecycle seq counter unavailable — frame not buffered or published',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    }
  }

  private async pushFrame(consultationId: string, event: LifecycleEvent): Promise<void> {
    try {
      await this.cache!.eval(
        PUBLISH_SCRIPT,
        2,
        replayKey(consultationId),
        seqKey(consultationId),
        JSON.stringify(event),
        -LIFECYCLE_REPLAY_SIZE,
        LIFECYCLE_BUFFER_TTL_SECONDS,
        lifecycleChannel(consultationId),
      );
    } catch (error) {
      this.logger.warn({
        message: 'Lifecycle frame not published (best-effort, the change stands)',
        consultationId,
        type: event.type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
