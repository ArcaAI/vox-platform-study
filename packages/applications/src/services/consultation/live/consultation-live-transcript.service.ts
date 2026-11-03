import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional, type MessageEvent } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { Observable, Subscription } from 'rxjs';
import { ConsultationProcessing, ConsultationRepository, ConsultationStatus, ResourceType, SysEventType } from '@arcaai/domains';
import {
  CONSULTATION_LIVE_TENANT_REQUIRED_CODE,
  type ConsultationLiveTranscriptCloseReason,
  type ConsultationLiveTranscriptFrame,
  type ConsultationStatus as ConsultationStatusValue,
} from '@arcaai/types';
import { BaseService } from '../../../common';
import { sseFromRedisChannel } from '../../../common/sse/redis-channel-sse';
import { IActiveUserContext } from '../../../interfaces';
import { IRedisCacheService } from '../../baseServices/redis';
import { RedisSubscriberService } from '../../stt/realtime/redisSubscriber.service';
import { ConsultationPipelineEvent, type SegmentsStoredPayload } from '../events/consultation.events';
import { ConsultationHistoryService } from '../history/consultation-history.service';
import { lifecycleChannel } from '../lifecycle/lifecycle-event.publisher';

/** Most segments one read decrypts. A long backlog is read page by page. */
const LIVE_TRANSCRIPT_PAGE = 100;

const LIVE_TRANSCRIPT_HEARTBEAT_MS = 15_000;

/**
 * Every this many heartbeats a stream reads once with no signal, so a stop or a segment whose pub/sub
 * message was lost still reaches it. One read a minute per stream; nothing else polls.
 */
export const CONSULTATION_LIVE_RECONCILE_EVERY = 4;

/**
 * How long a stream waits for the final transcript of a stop before it ends anyway. A code constant,
 * not a setting: it is transport timing with no clinical or tenant meaning, as `GOVERNING_RUN_WATCH_GRACE_MS` is.
 */
export const CONSULTATION_LIVE_FINAL_GRACE_MS = 120_000;

/** Emitted once each channel is subscribed: the first read comes after it, so nothing stored meanwhile is missed. */
const STREAM_START = JSON.stringify({ type: 'start' });

/** The wake-up on Redis names the consultation and nothing else. Segment text never goes on a channel. */
export function liveTranscriptChannel(consultationId: string): string {
  return `consultation:live-transcript:${consultationId}`;
}

function isHeartbeat(raw: string): boolean {
  try {
    return (JSON.parse(raw) as { type?: unknown }).type === 'heartbeat';
  } catch {
    return false;
  }
}

function closeReasonOf(status: string): ConsultationLiveTranscriptCloseReason | null {
  switch (status) {
    case ConsultationStatus.RECORDING:
    case ConsultationStatus.PAUSED:
      return null;
    case ConsultationStatus.OPEN:
      return 'not_recording';
    case ConsultationStatus.STOPPED:
      return 'stopped';
    default:
      return 'terminal';
  }
}

/**
 * `GET admin/consultations/:id/transcript/live`: one session's finalized segments, for one authorised
 * reader at a time.
 *
 * Redis only says "look again". Each stream then reads what it has not sent yet from the database, by
 * segment number, through the admin transcript read, so text is decrypted for the connected reader
 * alone and replay and follow are one code path. `allocateSegmentSeqs` takes the consultation row lock
 * until its batch commits, so numbers become visible in order and a number below the head never appears late.
 */
@Injectable()
export class ConsultationLiveTranscriptService extends BaseService {
  private readonly logger = new Logger(ConsultationLiveTranscriptService.name);

  constructor(
    private readonly consultations: ConsultationRepository,
    private readonly history: ConsultationHistoryService,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    @Optional() @Inject(IRedisCacheService) private readonly cache?: Pick<IRedisCacheService, 'publish'>,
    @Optional() private readonly redisSubscriber?: RedisSubscriberService,
  ) {
    super(eventEmitter, clsService, ResourceType.Consultation);
  }

  /** The guard's check, run before the response opens: 404 for an id outside the working tenant. */
  async assertInTenant(consultationId: string, tenantId: string): Promise<void> {
    const consultation = await this.consultations.findByIdOrNull(consultationId);
    if (consultation?.tenantId !== tenantId) throw new NotFoundException(`Consultation ${consultationId} not found`);
  }

  /** The caller has passed the gate and `assertInTenant`. Audits the open, once, before any text can leave. */
  openStream(consultationId: string, afterSeq = 0): Observable<MessageEvent> {
    const tenantId = this.tenantId;
    if (!tenantId) {
      throw new BadRequestException({
        code: CONSULTATION_LIVE_TENANT_REQUIRED_CODE,
        message: 'Choose a working tenant to read a live transcript.',
      });
    }
    if (!this.redisSubscriber) {
      throw new Error('Live transcript stream unavailable: no Redis subscriber is wired');
    }
    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      resourceId: consultationId,
      forceAuditLog: true,
      data: { action: 'consultation_live_transcript_opened', consultationId, afterSeq },
    });
    return this.follow(this.redisSubscriber, consultationId, tenantId, afterSeq);
  }

  /** Best-effort: the segments are stored, and the slow reconcile covers a lost wake-up. */
  @OnEvent(ConsultationPipelineEvent.SegmentsStored)
  async onSegmentsStored(payload: SegmentsStoredPayload): Promise<void> {
    try {
      await this.cache?.publish(
        liveTranscriptChannel(payload.consultationId),
        JSON.stringify({ type: 'segments_stored', consultationId: payload.consultationId }),
      );
    } catch (error) {
      this.logger.warn({
        message: 'Live transcript wake-up not published (best-effort, the segments are stored)',
        consultationId: payload.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private follow(redisSubscriber: RedisSubscriberService, consultationId: string, tenantId: string, afterSeq: number): Observable<MessageEvent> {
    // A wake-up runs in the Redis client's context, not the request's, and the tenant scope reads CLS.
    const requestContext = this.clsService.get();
    const setupErrorPayload = JSON.stringify({
      type: 'error',
      consultationId,
      message: 'Live transcript stream could not be opened',
    } satisfies ConsultationLiveTranscriptFrame);
    const relay = (channel: string) =>
      sseFromRedisChannel(redisSubscriber, this.logger, {
        channel,
        heartbeatMs: LIVE_TRANSCRIPT_HEARTBEAT_MS,
        loadSnapshot: async () => STREAM_START,
        setupErrorPayload,
        logContext: { consultationId },
      });

    return new Observable<MessageEvent>((subscriber) => {
      let cursor = afterSeq;
      let reading = false;
      let readAgain = false;
      let finalizingSince: number | null = null;
      let heartbeats = 0;

      const send = (frame: ConsultationLiveTranscriptFrame) => subscriber.next({ data: JSON.stringify(frame) } as MessageEvent);

      const close = (reason: ConsultationLiveTranscriptCloseReason, status: string | null) => {
        send({ type: 'closed', reason, status: status as ConsultationStatusValue | null, lastSeq: cursor, at: new Date().toISOString() });
        subscriber.complete();
      };

      /** The status FIRST: whatever was stored before it changed is then below the head this read sends up to. */
      const readOnce = async () => {
        const consultation = await this.consultations.findByIdOrNull(consultationId);
        if (subscriber.closed) return;
        if (consultation?.tenantId !== tenantId) {
          close('terminal', null);
          return;
        }
        while (cursor < consultation.segmentSeqHead) {
          const to = Math.min(cursor + LIVE_TRANSCRIPT_PAGE, consultation.segmentSeqHead);
          const segments = await this.history.readSegmentRange(tenantId, consultationId, cursor + 1, to);
          if (subscriber.closed) return;
          for (const segment of segments) send({ type: 'segment', ...segment });
          cursor = to;
        }
        // A stop flushes the last utterances after the status moves, so a stream stays for them until
        // processing leaves FINALIZING_TRANSCRIPT. A final that never lands must not hold it for ever.
        const finalizing =
          consultation.status === ConsultationStatus.STOPPED && consultation.processing === ConsultationProcessing.FINALIZING_TRANSCRIPT;
        if (finalizing) {
          finalizingSince ??= Date.now();
          if (Date.now() - finalizingSince < CONSULTATION_LIVE_FINAL_GRACE_MS) return;
        } else {
          finalizingSince = null;
        }
        const reason = closeReasonOf(consultation.status);
        if (reason) close(reason, consultation.status);
      };

      /** One read at a time per stream; a signal during a read asks for one more, however many arrive. */
      const read = () => {
        if (reading) {
          readAgain = true;
          return;
        }
        reading = true;
        void this.clsService.runWith(requestContext as IActiveUserContext, async () => {
          do {
            readAgain = false;
            try {
              await readOnce();
            } catch (error) {
              // The cursor has not moved past what was not sent, so the next signal resumes from it.
              this.logger.warn({
                message: 'Live transcript read failed — retrying on the next signal',
                consultationId,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          } while (readAgain && !subscriber.closed);
          reading = false;
        });
      };

      const onSignal = (event: MessageEvent, onHeartbeat?: (event: MessageEvent) => void) => {
        const raw = String(event.data);
        if (raw === setupErrorPayload) {
          subscriber.next(event);
          subscriber.complete();
        } else if (!isHeartbeat(raw)) {
          read();
        } else {
          onHeartbeat?.(event);
        }
      };

      const channels = new Subscription();
      channels.add(
        relay(lifecycleChannel(consultationId)).subscribe({ next: (event) => onSignal(event), error: (error) => subscriber.error(error) }),
      );
      channels.add(
        relay(liveTranscriptChannel(consultationId)).subscribe({
          next: (event) =>
            onSignal(event, (heartbeat) => {
              subscriber.next(heartbeat);
              heartbeats += 1;
              if (heartbeats % CONSULTATION_LIVE_RECONCILE_EVERY === 0) read();
            }),
          error: (error) => subscriber.error(error),
        }),
      );
      return () => channels.unsubscribe();
    });
  }
}
