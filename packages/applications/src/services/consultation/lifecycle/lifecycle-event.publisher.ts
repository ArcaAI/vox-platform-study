import { Inject, Injectable, Logger, Optional, type MessageEvent } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import type { Observable } from 'rxjs';
import {
  CAPTURE_LIFECYCLE_EVENT_TYPES,
  type ConsultationClosedReason,
  type ConsultationLiveFrame,
  type ConsultationLiveGoverningRunFrame,
  type ConsultationLiveHeartbeatFrame,
  type ConsultationLiveResyncFrame,
  type ConsultationLiveStreamFrame,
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
import { ConsultationPipelineEvent, type LifecycleChangedPayload, type SegmentsStoredPayload } from '../events/consultation.events';

/** The replay buffer behind `GET consultations/:id/events?since=` holds this many frames. */
export const LIFECYCLE_REPLAY_SIZE = 50;

/**
 * The tenant replay buffer behind `GET admin/consultations/live/events?since=`. A client whose gap is
 * wider gets a `resync` frame and re-reads the list, so this only sets how often that happens.
 */
export const CONSULTATION_LIVE_REPLAY_SIZE = 1000;

/** At most one `activity` frame per consultation per this long. */
export const CONSULTATION_LIVE_ACTIVITY_THROTTLE_MS = 5000;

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

/*
 * TASK-1184 W5b (OD-6) — Cluster key layout. A script may only touch keys of ONE slot, so the
 * consultation buffer + counter carry `{<consultationId>}` and the tenant buffer + counter carry
 * `{<tenantId>}`; the two streams are written by two scripts (see `pushFrame`). Channel names are
 * not keys and stay as they were.
 *
 * W5B-LEGACY-KEYS: the pre-W5b consultation keys are read ONLY to carry a live consultation's seq
 * over the deploy (`nextSeq`) and to replay its buffer (`replay`); delete `legacyReplayKey`,
 * `legacySeqKey` and their two call sites once W5b has been deployed for longer than
 * LIFECYCLE_BUFFER_TTL_SECONDS. The tenant stream needs no legacy read: a lower head is already a
 * `resync` to its clients (F4), the same path a Redis restart takes.
 */
export function replayKey(consultationId: string): string {
  return `consultation:lifecycle:{${consultationId}}:replay`;
}

export function seqKey(consultationId: string): string {
  return `consultation:lifecycle:{${consultationId}}:seq`;
}

/** W5B-LEGACY-KEYS */
function legacyReplayKey(consultationId: string): string {
  return `${lifecycleChannel(consultationId)}:replay`;
}

/** W5B-LEGACY-KEYS */
function legacySeqKey(consultationId: string): string {
  return `${lifecycleChannel(consultationId)}:seq`;
}

export function liveChannel(tenantId: string): string {
  return `consultation:live:${tenantId}`;
}

export function liveReplayKey(tenantId: string): string {
  return `consultation:live:{${tenantId}}:replay`;
}

export function liveSeqKey(tenantId: string): string {
  return `consultation:live:{${tenantId}}:seq`;
}

export function liveActivityKey(consultationId: string): string {
  return `consultation:live:activity:${consultationId}`;
}

/**
 * Lua: number a tenant frame, buffer it and publish it. The frame arrives without its `seq`; Redis
 * allocates it here, so two publishers cannot reach the buffer out of order. Each argument names
 * the KEYS / ARGV slot holding that value.
 */
function appendLiveFrameLua(slots: { replay: string; seq: string; frame: string; size: string; ttl: string; channel: string }): string {
  return `
local liveFrame = string.sub(${slots.frame}, 1, -2) .. ',"seq":' .. redis.call('INCR', ${slots.seq}) .. '}'
redis.call('RPUSH', ${slots.replay}, liveFrame)
redis.call('LTRIM', ${slots.replay}, tonumber(${slots.size}), -1)
redis.call('EXPIRE', ${slots.replay}, tonumber(${slots.ttl}))
redis.call('EXPIRE', ${slots.seq}, tonumber(${slots.ttl}))
redis.call('PUBLISH', ${slots.channel}, liveFrame)
`;
}

/**
 * The consultation half of a lifecycle publish: append + trim + refresh TTLs + publish,
 * atomically, so a subscriber that replays from the buffer and then listens cannot miss a frame
 * between the two. KEYS: replay list, seq counter (one slot, `{consultationId}`). ARGV: frame,
 * -size, ttl, channel.
 *
 * TASK-1184 W5b — this used to write the tenant buffer in the same script (TASK-1143), which a
 * Cluster refuses: the two halves are keyed by different ids. The tenant half is
 * {@link LIVE_FRAME_SCRIPT}, run right after; each half is best-effort on its own, as the whole
 * publish already was. A tenant frame lost between the two is a stale row in a monitor until that
 * consultation's next frame — the tenant stream carries state only and every row re-reads.
 */
const PUBLISH_SCRIPT = `
redis.call('RPUSH', KEYS[1], ARGV[1])
redis.call('LTRIM', KEYS[1], tonumber(ARGV[2]), -1)
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[3]))
redis.call('EXPIRE', KEYS[2], tonumber(ARGV[3]))
redis.call('PUBLISH', ARGV[4], ARGV[1])
return 1
`;

/**
 * The throttle marker of `activity` frames: at most one per consultation per window. KEYS: throttle
 * marker. ARGV: throttle ms. 'OK' when this call took the window. W5b split it from the tenant frame
 * it gates (different slots).
 */
const ACTIVITY_THROTTLE_SCRIPT = `return redis.call('SET', KEYS[1], '1', 'NX', 'PX', tonumber(ARGV[1]))`;

/**
 * One tenant frame, alone. KEYS: tenant replay list, tenant seq counter (one slot, `{tenantId}`).
 * ARGV: tenant frame (no seq), -tenant size, ttl, tenant channel.
 */
const LIVE_FRAME_SCRIPT = `
${appendLiveFrameLua({ replay: 'KEYS[1]', seq: 'KEYS[2]', frame: 'ARGV[1]', size: 'ARGV[2]', ttl: 'ARGV[3]', channel: 'ARGV[4]' })}
return 1
`;

/** W5B-LEGACY-KEYS — one key read, so a legacy read never spans two slots. */
const GET_SCRIPT = `return redis.call('GET', KEYS[1])`;

/** W5B-LEGACY-KEYS — lift a fresh counter to the legacy head + 1. KEYS: counter. ARGV: legacy head. */
const CARRY_SEQ_SCRIPT = `return redis.call('INCRBY', KEYS[1], tonumber(ARGV[1]))`;

const REPLAY_SCRIPT = `return redis.call('LRANGE', KEYS[1], 0, -1)`;

/** The buffer and the head together, so a frame published between two reads cannot look like a gap. */
const LIVE_REPLAY_SCRIPT = `return {redis.call('GET', KEYS[2]) or '0', redis.call('LRANGE', KEYS[1], 0, -1)}`;

/** `or '0'`: an absent counter is a head of 0. The cache's `eval` answers null only when it could not read. */
const LIVE_SEQ_SCRIPT = `return redis.call('GET', KEYS[1]) or '0'`;

/** A tenant frame before Redis numbers it. */
type UnnumberedLiveFrame = Omit<ConsultationLiveFrame, 'seq'>;

/** What the tenant buffer holds: every frame that has a `seq` of its own. */
type BufferedLiveFrame = ConsultationLiveFrame | ConsultationLiveGoverningRunFrame;

function liveSeqOf(raw: string): number | null {
  try {
    const { seq } = JSON.parse(raw) as { seq?: unknown };
    return typeof seq === 'number' ? seq : null;
  } catch {
    return null;
  }
}

/** The tenant stream's view of a change. Named field by field: this is what keeps it state only. */
function toLiveFrame(event: LifecycleEvent): UnnumberedLiveFrame {
  return {
    type: event.type,
    consultationId: event.consultationId,
    status: event.status,
    processing: event.processing,
    processingReason: event.processingReason ?? null,
    closedReason: event.closedReason ?? null,
    encounterSeq: event.encounterSeq ?? 1,
    version: event.version,
    at: event.at,
  };
}

/** What a subscriber is sent before live frames, and the seq up to which a live frame is a repeat. */
export interface LiveReplayPlan {
  frames: ConsultationLiveStreamFrame[];
  deliveredUpTo: number;
}

/**
 * Whether the buffer can cover `since`. It can only when every number after `since` up to the head
 * is present, which also rejects a sequence that restarted below `since`. No `since` means live from
 * now; a `null` buffer could not be read.
 */
export function planLiveReplay(buffer: { head: number; frames: BufferedLiveFrame[] } | null, since: number | undefined, at: string): LiveReplayPlan {
  if (!buffer) {
    return since === undefined ? { frames: [], deliveredUpTo: 0 } : { frames: [{ type: 'resync', seq: 0, at }], deliveredUpTo: 0 };
  }
  const { head, frames } = buffer;
  if (since === undefined || since === head) return { frames: [], deliveredUpTo: head };
  const missed = frames.filter((frame) => frame.seq > since);
  if (since > head || missed.length !== head - since) return { frames: [{ type: 'resync', seq: head, at }], deliveredUpTo: head };
  return { frames: missed, deliveredUpTo: head };
}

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
 * Emits one lifecycle change on its paths:
 *
 * 1. in-process — `ConsultationPipelineEvent.LifecycleChanged` (EventEmitter2);
 * 2. connected clients — a frame on Redis `consultation:lifecycle:{id}` plus a
 *    {@link LIFECYCLE_REPLAY_SIZE}-entry replay buffer for `?since=`, and in the same script a
 *    state-only frame with its own `seq` on the tenant's `consultation:live:{tenantId}` plus a
 *    {@link CONSULTATION_LIVE_REPLAY_SIZE}-entry buffer (TASK-1143, the live monitor);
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
      await this.pushFrame(subject.id, subject.tenantId, event);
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
      await this.pushFrame(payload.consultationId, payload.tenantId, event);
    }
    if (!CAPTURE_EVENT_TYPES.has(event.type)) {
      this.broadcastLifecycle(event);
    }
  }

  /**
   * TASK-1143 AC-7 — finalized segments were stored: tell the tenant stream, so a monitor learns that
   * a silent session is speaking again. Throttled per consultation, tenant stream only: no
   * per-consultation frame, no sys-event, no webhook. Best-effort, like every publish.
   */
  @OnEvent(ConsultationPipelineEvent.SegmentsStored)
  async onSegmentsStored(payload: SegmentsStoredPayload): Promise<void> {
    if (!this.cache) return;
    const frame: UnnumberedLiveFrame = {
      type: 'activity',
      consultationId: payload.consultationId,
      status: payload.status,
      processing: payload.processing,
      processingReason: payload.processingReason,
      closedReason: payload.closedReason,
      encounterSeq: payload.encounterSeq,
      version: payload.version,
      at: payload.timestamp,
    };
    try {
      // W5b: the throttle marker (consultation) and the tenant frame are two slots, two scripts.
      const took = await this.cache.eval(ACTIVITY_THROTTLE_SCRIPT, 1, liveActivityKey(payload.consultationId), CONSULTATION_LIVE_ACTIVITY_THROTTLE_MS);
      if (took !== 'OK') return;
      await this.cache.eval(
        LIVE_FRAME_SCRIPT,
        2,
        liveReplayKey(payload.tenantId),
        liveSeqKey(payload.tenantId),
        JSON.stringify(frame),
        -CONSULTATION_LIVE_REPLAY_SIZE,
        LIFECYCLE_BUFFER_TTL_SECONDS,
        liveChannel(payload.tenantId),
      );
    } catch (error) {
      this.logger.warn({
        message: 'Live activity frame not published (best-effort, the segments are stored)',
        consultationId: payload.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * TASK-1143 — the governing run reached a terminal status: tell the tenant stream, so a monitor can
   * move the row. The caller has stamped the marker, which is what a re-read of the list reports.
   * State only, tenant stream only: no per-consultation frame, no sys-event, no webhook. Best-effort,
   * like every publish.
   */
  async publishGoverningRun(input: { tenantId: string; consultationId: string; governingRunStatus: string; at: string }): Promise<void> {
    if (!this.cache) return;
    const frame: Omit<ConsultationLiveGoverningRunFrame, 'seq'> = {
      type: 'governing_run',
      consultationId: input.consultationId,
      governingRunStatus: input.governingRunStatus,
      at: input.at,
    };
    try {
      await this.cache.eval(
        LIVE_FRAME_SCRIPT,
        2,
        liveReplayKey(input.tenantId),
        liveSeqKey(input.tenantId),
        JSON.stringify(frame),
        -CONSULTATION_LIVE_REPLAY_SIZE,
        LIFECYCLE_BUFFER_TTL_SECONDS,
        liveChannel(input.tenantId),
      );
    } catch (error) {
      this.logger.warn({
        message: 'Governing run frame not published (best-effort, the outcome is on the consultation)',
        consultationId: input.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Buffered frames with `seq > since` (all of them when `since` is absent), oldest first. */
  async replay(consultationId: string, since?: number): Promise<LifecycleEvent[]> {
    if (!this.cache) return [];
    let raw: unknown;
    try {
      raw = await this.cache.eval(REPLAY_SCRIPT, 1, replayKey(consultationId));
      // W5B-LEGACY-KEYS: a consultation with no frame since W5b still has its buffer under the old key.
      if (!Array.isArray(raw) || raw.length === 0) raw = await this.cache.eval(REPLAY_SCRIPT, 1, legacyReplayKey(consultationId));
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

  /**
   * The SSE relay `GET admin/consultations/live/events?since=` serves: what `since` missed, or a
   * `resync` frame when the buffer cannot cover it, then live frames. The caller asserts access and
   * passes the WORKING tenant; a frame of any other tenant is on another channel.
   */
  subscribeTenant(tenantId: string, since?: number): Observable<MessageEvent> {
    if (!this.redisSubscriber) {
      throw new Error('Live event stream unavailable: no Redis subscriber is wired');
    }
    // Everything at or below this number has been delivered, or was already in what the client read.
    let deliveredUpTo = 0;
    // Pub/sub is another connection than the buffer read, so a frame published just before that read
    // can arrive just after it, numbered below the head. Such a repeat is byte for byte a buffer entry.
    // Past the first heartbeat none can still be on its way, so this does not outlive a stream's start.
    let repeatable: ReadonlySet<string> | null = null;
    const resync = (seq: number, at = new Date().toISOString()) => JSON.stringify({ type: 'resync', seq, at } satisfies ConsultationLiveResyncFrame);

    return sseFromRedisChannel(this.redisSubscriber, this.logger, {
      channel: liveChannel(tenantId),
      heartbeatMs: LIFECYCLE_SSE_HEARTBEAT_MS,
      loadSnapshot: async () => {
        const buffer = await this.readLiveBuffer(tenantId);
        const plan = planLiveReplay(buffer, since, new Date().toISOString());
        deliveredUpTo = plan.deliveredUpTo;
        repeatable = new Set(buffer?.entries);
        return plan.frames.map((frame) => JSON.stringify(frame));
      },
      relayFrames: (raw) => {
        const seq = liveSeqOf(raw);
        if (seq === null) return [raw];
        if (seq > deliveredUpTo) {
          deliveredUpTo = seq;
          return [raw];
        }
        if (repeatable?.has(raw)) return [];
        // A number this stream has passed, on a frame it never saw: the sequence restarted, so a Redis
        // restart lowered it. The frame still counts. The resync makes it the next one a client expects.
        deliveredUpTo = seq;
        return [resync(seq - 1), raw];
      },
      heartbeatFrames: async () => {
        repeatable = null;
        const before = deliveredUpTo;
        const head = await this.readLiveHead(tenantId);
        const at = new Date().toISOString();
        // `before`, not the current value: a frame relayed during the read is newer than this head.
        // A changed value means the relay moved on, and it has answered any restart itself.
        const frames: string[] = [];
        if (head !== null && head < before && deliveredUpTo === before) {
          deliveredUpTo = head;
          frames.push(resync(head, at));
        }
        frames.push(JSON.stringify({ type: 'heartbeat', seq: Math.max(head ?? 0, deliveredUpTo), at } satisfies ConsultationLiveHeartbeatFrame));
        return frames;
      },
      // Nothing can arrive once the channel subscription has completed. The client re-reads the list
      // and opens a new stream, as it does for a setup failure, instead of watching heartbeats.
      endOnChannelComplete: true,
      // The stream ends after this frame. The client re-reads the list and opens a new one.
      setupErrorPayload: resync(0),
      logContext: { tenantId },
    });
  }

  /** The tenant stream's head. 0 when nothing was published or Redis is down: `since=0` then answers with a `resync` if it matters. */
  async currentLiveSeq(tenantId: string): Promise<number> {
    return (await this.readLiveHead(tenantId)) ?? 0;
  }

  /** The tenant stream's head, or null when it could not be read: never mistake that for a restart. */
  private async readLiveHead(tenantId: string): Promise<number | null> {
    if (!this.cache) return null;
    try {
      const head = await this.cache.eval(LIVE_SEQ_SCRIPT, 1, liveSeqKey(tenantId));
      return head === null || head === undefined ? null : Number(head) || 0;
    } catch (error) {
      this.logger.warn({
        message: 'Live stream head unreadable',
        tenantId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async readLiveBuffer(tenantId: string): Promise<{ head: number; frames: BufferedLiveFrame[]; entries: string[] } | null> {
    if (!this.cache) return null;
    try {
      const [head, raw] = (await this.cache.eval(LIVE_REPLAY_SCRIPT, 2, liveReplayKey(tenantId), liveSeqKey(tenantId))) as [string, string[]];
      const frames = raw.flatMap((entry) => {
        try {
          return [JSON.parse(entry) as BufferedLiveFrame];
        } catch {
          return [];
        }
      });
      return { head: Number(head) || 0, frames, entries: raw };
    } catch (error) {
      this.logger.warn({
        message: 'Live replay buffer unreadable — asking the client to re-read',
        tenantId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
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
          // TASK-1143 — a machine code, never free text; the timeline names why processing moved.
          ...(event.processingReason ? { processingReason: event.processingReason } : {}),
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
      const seq = await this.cache.incr(seqKey(consultationId));
      if (seq !== 1) return seq;
      // W5B-LEGACY-KEYS: the first frame under the W5b key. A consultation that was live across the
      // deploy continues its old numbering, so a client resuming `?since=` does not drop new frames
      // as already seen. Two reads on two slots, never one script.
      const legacy = Number(await this.cache.eval(GET_SCRIPT, 1, legacySeqKey(consultationId))) || 0;
      return legacy > 0 ? Number(await this.cache.eval(CARRY_SEQ_SCRIPT, 1, seqKey(consultationId), legacy)) : seq;
    } catch (error) {
      this.logger.warn({
        message: 'Lifecycle seq counter unavailable — frame not buffered or published',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    }
  }

  /** One script per slot (W5b): the consultation stream first, then the tenant stream. Each half is best-effort. */
  private async pushFrame(consultationId: string, tenantId: string, event: LifecycleEvent): Promise<void> {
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
    try {
      await this.cache!.eval(
        LIVE_FRAME_SCRIPT,
        2,
        liveReplayKey(tenantId),
        liveSeqKey(tenantId),
        JSON.stringify(toLiveFrame(event)),
        -CONSULTATION_LIVE_REPLAY_SIZE,
        LIFECYCLE_BUFFER_TTL_SECONDS,
        liveChannel(tenantId),
      );
    } catch (error) {
      this.logger.warn({
        message: 'Live tenant frame not published (best-effort, the change stands)',
        consultationId,
        type: event.type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
