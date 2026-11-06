import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import type { ConsultationAutoStopReason } from './IConsultationLifecycleService';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  CAPTURE_GROUP_MAX_MICROPHONES_CEILING,
  isGuardrailHoldReason,
  type CaptureHeldHolder,
  type CaptureState,
  type ConsultationCaptureView,
  type LifecycleEventType,
  type StopResult,
} from '@arcaai/types';
import {
  ConsultationClosedReason,
  ConsultationEncounterRepository,
  ConsultationEntity,
  ConsultationProcessing,
  ConsultationRepository,
  ConsultationStatus,
  ContextItemRepository,
  HarnessAuditAction,
  TranscriptionJobRepository,
  TranscriptionJobType,
  UserDepartmentRepository,
  UserRepository,
  UserRoleAssignmentRepository,
} from '@arcaai/domains';
import { IActiveUserContext } from '../../../interfaces';
import { IRedisCacheService } from '../../baseServices/redis';
import { HarnessAuditService } from '../../harness-audit';
import { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import {
  CONSULTATION_CAPTURE_STOP_IS_FINAL_KEY,
  CONSULTATION_REOPEN_ALLOW_CLOSED_COMPLETE_KEY,
  CONSULTATION_STOP_FINAL_TRANSCRIPT_TIMEOUT_KEY,
} from '../../settings-registry/descriptors/consultation-lifecycle.descriptors';
import {
  STT_CAPTURE_GROUP_MAX_MICROPHONES_DEFAULT,
  STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY,
} from '../../settings-registry/descriptors/stt-capture-group.descriptors';
import { StreamingAudioBridgeService } from '../../stt/streaming/streamingAudioBridge.service';
import { StreamingSessionService } from '../../stt/streaming/streamingSession.service';
import type { IStreamingSessionService } from '../../stt/streaming/IStreamingSessionService';
import { STREAM_SESSION_AUDIO_KEY_PREFIX } from '../../stt/streaming/stream-metadata-timeline';
import { ConsultationDtoMapper } from '../consultation/consultation.dto.mapper';
import type { ConsultationResponse } from '../consultation/dto/consultation.response';
import {
  STT_SESSION_SUPERSEDED_EVENT,
  STT_SESSION_TAKEOVER_REASON,
  type SttSessionSupersededEvent,
} from '../consultation/stt-session-superseded.event';
import { toCaptureHeldHolder, toCaptureView } from '../capture-lock/capture-holder';
import {
  IConsultationCaptureLockServiceToken,
  isSameCapturePrincipal,
  type CaptureClaimant,
  type CaptureLockTarget,
  type CapturePrincipal,
  type IConsultationCaptureLockService,
} from '../capture-lock/consultation-capture-lock.interface';
import type { ClinicalCredentialClass } from '../summary/clinician-attribution';
import { ConsultationPipelineEvent, type EncounterStoppedPayload } from '../events/consultation.events';
import { ITranscriptRecordService, ITranscriptRecordServiceToken } from '../transcript-record/ITranscriptRecordService';
import { TRANSCRIPT_RECORD_MARKER_TTL_SECONDS, encounterStoppedRedisKey } from '../transcript-record/transcript-record.keys';
import { IConsultationEncounterService, IConsultationEncounterServiceToken } from '../encounter/IConsultationEncounterService';
import { pendingEncounterSeq, readPendingEncounter } from '../consultation/open-markers';
import { IConsentGrantService } from '../../consent/IConsentGrantService';
import { ISummaryTriggerService, TRANSCRIPT_READY_REASON } from '../summary-trigger/summary-trigger';
import { resolveAttributedActor } from './attributed-actor';
import { guardrailHoldPausedCapture, toCaptureState, withCaptureHeld, withGuardrailHoldPausedCapture } from './capture-state';
import { ConsultationApprovalService, toSignerCaller, type ApproveOptions } from './consultation-approval.service';
import { ConsultationLifecycleGate } from './consultation-lifecycle.gate';
import {
  IConsultationLifecycleService,
  type ClinicalCaller,
  type StartCaptureGroup,
  type StartCaptureOptions,
} from './IConsultationLifecycleService';
import {
  LifecycleBadRequestCode,
  LifecycleConflictCode,
  STOP_BEFORE_START_MESSAGE,
  applyLifecycleTransition,
  captureHeldConflict,
  lifecycleBadRequest,
  lifecycleConflict,
  stopFinalConflict,
} from './lifecycle-errors';
import { ConsultationLifecycleEventPublisher, type LifecycleSubject } from './lifecycle-event.publisher';

/**
 * Used only when the settings service is unwired or cannot answer — the same value the
 * descriptor declares as its default.
 */
const STOP_FINAL_TRANSCRIPT_TIMEOUT_FALLBACK_SECONDS = 30;

type ControlAction = 'finalize' | 'pause' | 'resume';

/**
 * TASK-1105 — what the exclusive-capture guard decided for one `start` (absent while the tenant's
 * `consultation.capture.exclusive` is off).
 */
interface CaptureDecision {
  /** `captureHeld` for the answer and the frames. */
  held: boolean;
  /** This start CREATED the lease (`acquired`, no takeover): a failure after the claim undoes it. */
  created: boolean;
  /**
   * OD-5 — the sessions of the live holder this start took the capture from: the replaced lease's,
   * or (review #1) the live competitors the derived check found when the lease did not know them.
   */
  takenOverSessionIds?: readonly string[];
}

/** A bound STREAMING session the derived check found live, of another holder and another principal. */
interface LiveCompetitor {
  sessionId: string;
  holder: CaptureHeldHolder;
}

/** The STREAMING job row's `metaData.owner` (`STREAM_SESSION_OWNER_KEY`, TASK-1042) as a credential class. */
const OWNER_CREDENTIAL_CLASS: Readonly<Record<string, ClinicalCredentialClass>> = {
  user: 'jwt',
  apiKey: 'api-key',
  serviceAccount: 'service-account',
};

/**
 * The consultation lifecycle commands — WHERE the consultation is (`status`, the matrix in
 * `ConsultationEntity`) — plus the transcript hand-off on `stop`.
 *
 * Status transitions are compare-and-set writes (`updateWithVersion`): on the If-Match routes
 * (close / reopen) against the client's version, on the capture commands against the version
 * just read. `processing` and `lastActivityAt` move through the gate's no-version-bump writers.
 * Every applied change emits one lifecycle event (in-process, Redis frame, sys-event); a
 * self-transition is an idempotent no-op that writes and emits nothing.
 *
 * STT sessions bound to a consultation are its open STREAMING `TranscriptionJob` rows; control
 * commands (pause / resume / finalize) go to the ones apps/stt reports as live, through the same
 * Redis control stream the WS gateway uses, so the server is authoritative across pods.
 */
/** Processing a stop carries across the recording: background work that is still running. */
const IN_FLIGHT_PROCESSING: ReadonlySet<ConsultationProcessing> = new Set([
  ConsultationProcessing.SUMMARIZING,
  ConsultationProcessing.PROCESSING_ATTACHMENT,
]);

@Injectable()
export class ConsultationLifecycleService extends IConsultationLifecycleService {
  private readonly logger = new Logger(ConsultationLifecycleService.name);

  constructor(
    private readonly consultationRepository: ConsultationRepository,
    private readonly encounterRepository: ConsultationEncounterRepository,
    private readonly contextItemRepository: ContextItemRepository,
    private readonly approvals: ConsultationApprovalService,
    private readonly gate: ConsultationLifecycleGate,
    private readonly events: ConsultationLifecycleEventPublisher,
    private readonly eventEmitter: EventEmitter2,
    private readonly clsService: ClsService<IActiveUserContext>,
    @Optional()
    @Inject(TranscriptionJobRepository)
    private readonly transcriptionJobs?: Pick<TranscriptionJobRepository, 'findAll' | 'update'>,
    @Optional()
    @Inject(StreamingSessionService)
    private readonly streamingSessions?: Pick<IStreamingSessionService, 'getSessionStatus'>,
    // `@Inject` is load-bearing on every `Pick<>` param below (TASK-1116): without it the param emits
    // `Object`, `@Optional` injects `undefined`, and pause / resume / stop / close never reach STT.
    @Optional()
    @Inject(StreamingAudioBridgeService)
    private readonly audioBridge?: Pick<StreamingAudioBridgeService, 'writeControlCommand'>,
    @Optional() @Inject(ITranscriptRecordServiceToken) private readonly transcriptRecord?: Pick<ITranscriptRecordService, 'awaitFinal'>,
    // `@Inject` is load-bearing: a `Pick<>` param emits `Object`, and `@Optional` would then inject
    // `undefined` and serve every tenant the code default (stopIsFinal / reopen / stop-timeout).
    @Optional() @Inject(EffectiveSettingsService) private readonly effectiveSettings?: Pick<EffectiveSettingsService, 'resolveEffective'>,
    // The episode facts a consultation response carries; unwired ⇒ the row alone.
    @Optional()
    @Inject(IConsultationEncounterServiceToken)
    private readonly encounterService?: Pick<IConsultationEncounterService, 'lifecycleView' | 'startStagedEncounter'>,
    // The once-only claim on `EncounterStopped` (SET NX), shared with the transcript record's
    // session-final path. Unwired ⇒ `stop` announces the encounter unconditionally.
    // Also read for the gateway's audio marker on a stop (TASK-1100 follow-up).
    @Optional() @Inject(IRedisCacheService) private readonly markers?: Pick<IRedisCacheService, 'eval' | 'exists'>,
    // The `SESSION_CLOSED_*` WORM row. Unwired ⇒ no row (best-effort, never rolls a close back).
    @Optional() @Inject(HarnessAuditService) private readonly harnessAudit?: Pick<HarnessAuditService, 'append'>,
    // Membership of a NAMED clinician on close. Unwired ⇒ a named third party is 404 (fail closed).
    @Optional() private readonly userRoleAssignmentRepository?: UserRoleAssignmentRepository,
    @Optional() private readonly userDepartmentRepository?: UserDepartmentRepository,
    @Optional() private readonly userRepository?: UserRepository,
    // TASK-1094 (owner): consent is recorded PER ENCOUNTER, at the start that begins it.
    @Optional() @Inject(IConsentGrantService) private readonly consentGrantService?: IConsentGrantService,
    // TASK-1101 (AC-4) — a MANUAL-mode stop settles IDLE + TRANSCRIPT_READY ("transcript ready, no
    // note yet"). Unwired ⇒ the pre-1101 restore (no reason).
    @Optional() @Inject(ISummaryTriggerService) private readonly summaryTrigger?: Pick<ISummaryTriggerService, 'isManual'>,
    // TASK-1105 — the exclusive capture lease. Unwired ⇒ exclusive capture is off (today's behaviour).
    @Optional() @Inject(IConsultationCaptureLockServiceToken) private readonly captureLock?: IConsultationCaptureLockService,
  ) {
    super();
  }

  // ── start / pause ──────────────────────────────────────────────────────────────────────────

  async start(consultationId: string, options: StartCaptureOptions = {}): Promise<CaptureState> {
    if (options.sttSessionId !== undefined && options.sttSessionIds !== undefined) {
      throw lifecycleBadRequest(
        LifecycleBadRequestCode.START_SESSION_TARGET_CONFLICT,
        'Name either sessionId (one STT session) or sessionIds (a capture group), not both.',
      );
    }
    // TASK-1100 — the sessions this start binds: one, or every named member of one capture group.
    const grouped = options.sttSessionIds !== undefined;
    const sessionIds = grouped ? [...(options.sttSessionIds ?? [])] : options.sttSessionId ? [options.sttSessionId] : [];
    let consultation = await this.load(consultationId);
    if (!consultation.isRecordable) {
      throw lifecycleConflict(
        LifecycleConflictCode.CONSULTATION_NOT_RECORDABLE,
        `Consultation ${consultationId} is ${consultation.status} and cannot be recorded. Reopen it, or open a new consultation.`,
        { status: consultation.status },
      );
    }
    // TASK-1050 §9.7.5 — a guardrail hold is resolved through `guardrail-hold/resume` (or approve's
    // `resolveHold`); recording again around it would make the hold bypassable.
    if (consultation.processing === ConsultationProcessing.AWAITING_REVIEW && isGuardrailHoldReason(consultation.processingReason)) {
      throw lifecycleConflict(
        LifecycleConflictCode.GUARDRAIL_HOLD,
        'The consultation is in a guardrail hold: resume it (`POST consultations/:id/guardrail-hold/resume`) before recording again.',
        { processingReason: consultation.processingReason },
      );
    }
    if (grouped) {
      // Existence and ownership (404) are the gateway's; then liveness (409), then the group rules (400).
      await this.assertSttSessionsLive(consultation, sessionIds);
      await this.assertCaptureGroupStart(consultation, sessionIds, options.captureGroup);
    } else if (options.sttSessionId) {
      await this.assertSttSessionLive(consultation, options.sttSessionId);
    }

    // TASK-1105 — both opt-in guards run here, BEFORE the staged encounter and its consent are
    // written: a refused start leaves nothing behind (AC-2, AC-13).
    await this.assertStopNotFinal(consultation);
    const capture = await this.claimCapture(consultation, sessionIds, options);
    const captureHeld = capture?.held;
    // OD-5 (review #2) — a takeover is COMMITTED by the claim: the replaced holder's next renew reads
    // `lost` and closes 4409 whatever happens below, so it is announced, framed and audited NOW,
    // before the fallible writes. A start that then fails leaves a complete, audited takeover whose
    // lease the claimant keeps (a retry joins), never an unaudited one. Each step never throws.
    const announced = capture?.takenOverSessionIds
      ? await this.commitTakeover(consultation, capture.takenOverSessionIds, sessionIds)
      : new Set<string>();

    try {
      consultation = await this.appendStagedEncounter(consultation, captureHeld);

      const from = consultation.status;
      const changed = applyLifecycleTransition(consultation, ConsultationStatus.RECORDING, this.actor(), 'start');
      // TASK-1072 — capture runs again: a guardrail hold's "I paused this" no longer holds.
      if (changed && guardrailHoldPausedCapture(consultation.metadata)) {
        consultation.metadata = withGuardrailHoldPausedCapture(consultation.metadata, false) as ConsultationEntity['metadata'];
      }
      const current = changed ? await this.persist(consultation, consultation.version) : consultation;
      await this.consultationRepository.touchActivity(consultationId);

      if (changed && from === ConsultationStatus.STOPPED) {
        await this.continueCurrentEncounter(current);
        await this.releaseEmptyEncounterStopped(current);
      }
      if (changed && from === ConsultationStatus.PAUSED) {
        await this.sendControl(await this.liveBoundSessions(consultation), 'resume', consultationId);
      }
      // Each stamp never throws, and the members' rows are independent.
      await Promise.all(sessionIds.map((sessionId) => this.stampRecordingOffset(consultation, sessionId)));
      await this.stampEncounterRecordingStart(consultation);
      // The durable supersede skips what the takeover already announced (with its own reason).
      if (sessionIds.length > 0 && options.supersedeByDurableBinding) {
        await this.supersedeByDurableBinding(consultation, sessionIds, options.captureGroup, announced);
      }
      if (changed) {
        await this.publishFrame(current, 'started', undefined, captureHeld);
      }
      if (!grouped) return withCaptureHeld(toCaptureState(current, options.sttSessionId), captureHeld);
      return withCaptureHeld({ ...toCaptureState(current), sessionIds, captureGroupId: options.captureGroup?.captureGroupId }, captureHeld);
    } catch (error) {
      if (capture?.created) await this.releaseCapture(this.captureTarget(consultation), { sessionIds });
      throw error;
    }
  }

  // ── exclusive capture / stop is final (TASK-1105) ──────────────────────────────────────────

  /** AC-13 — `consultation.capture.stopIsFinal`: STOPPED with no staged next encounter cannot be started. */
  private async assertStopNotFinal(consultation: ConsultationEntity): Promise<void> {
    if (consultation.status !== ConsultationStatus.STOPPED || readPendingEncounter(consultation.metadata)) return;
    if ((await this.readSetting(CONSULTATION_CAPTURE_STOP_IS_FINAL_KEY, consultation)) === true) {
      throw stopFinalConflict();
    }
  }

  /**
   * The exclusive-capture guard of `start` (AC-2..AC-7, AC-10, OD-4, OD-5, PB-3). `undefined` while
   * the tenant's `consultation.capture.exclusive` is off. Throws 409 `CONSULTATION_CAPTURE_HELD`.
   */
  private async claimCapture(
    consultation: ConsultationEntity,
    sessionIds: string[],
    options: StartCaptureOptions,
  ): Promise<CaptureDecision | undefined> {
    if (!this.captureLock) return undefined;
    if (!(await this.captureLock.resolvePolicy(consultation.tenantId)).exclusive) return undefined;
    const target = this.captureTarget(consultation);
    const principal = this.capturePrincipalOf(options);

    if (sessionIds.length === 0) {
      // OD-4 — nothing to claim with: only the holder's own principal may resume the held capture.
      const peeked = await this.captureLock.peek(target);
      if (peeked.outcome === 'held') {
        if (isSameCapturePrincipal(peeked.lease.principal, principal)) return { held: true, created: false };
        throw captureHeldConflict(toCaptureHeldHolder(peeked.lease, principal, consultation.status));
      }
      // Review #3 — `free` may be a lease lost to a flush or a failover: tab 2 (another principal)
      // must not resume tab 1's paused capture through it, so the derived check runs here too.
      await this.assertNoLiveCompetitor(consultation, { sessionIds, principal });
      return { held: false, created: false };
    }

    const takeover = options.takeover === true;
    const captureGroupId = options.captureGroup?.captureGroupId;
    const claimant: CaptureClaimant = { sessionIds, ...(captureGroupId ? { captureGroupId } : {}), principal };
    const claimed = await this.captureLock.claim(target, claimant, { takeover });
    switch (claimed.outcome) {
      case 'held':
        throw captureHeldConflict(toCaptureHeldHolder(claimed.holder, principal, consultation.status));
      case 'joined':
        // Review #4 — the SAME holder key is a join only for the holder's own principal: naming
        // another principal's session must not ride its lease (no 409, no audit, no 4409). The
        // lease is untouched (the join only re-added the named sessions and refreshed the TTL).
        // `takeover` does not help: a takeover replaces the holder with the caller's OWN session.
        if (!isSameCapturePrincipal(claimed.lease.principal, principal)) {
          throw captureHeldConflict(toCaptureHeldHolder(claimed.lease, principal, consultation.status));
        }
        return { held: true, created: false };
      case 'taken_over':
        return { held: true, created: false, takenOverSessionIds: claimed.replaced.sessionIds };
      case 'acquired': {
        // OD-1 / PB-3 — a NEW lease still respects a live competitor the lease does not know about
        // (a flush, a failover): undo it and refuse — or, on a takeover (review #1), take it over.
        const competitors = await this.liveCompetitors(consultation, claimant);
        if (competitors.length === 0) return { held: true, created: true };
        if (takeover) return { held: true, created: false, takenOverSessionIds: competitors.map((competitor) => competitor.sessionId) };
        await this.releaseCapture(target, { sessionIds });
        throw captureHeldConflict(competitors[0].holder);
      }
      case 'unavailable': {
        // AC-10 — Redis down: the durable check alone decides; there is no lease to undo. A
        // takeover (review #1) supersedes the live competitors instead of looping on 409.
        const competitors = await this.liveCompetitors(consultation, claimant);
        if (competitors.length === 0) return { held: true, created: false };
        if (takeover) return { held: true, created: false, takenOverSessionIds: competitors.map((competitor) => competitor.sessionId) };
        throw captureHeldConflict(competitors[0].holder);
      }
    }
  }

  /** {@link liveCompetitors}, refusing (409) on the first one. */
  private async assertNoLiveCompetitor(
    consultation: ConsultationEntity,
    claimant: { sessionIds: readonly string[]; captureGroupId?: string; principal: CapturePrincipal },
  ): Promise<void> {
    const [first] = await this.liveCompetitors(consultation, claimant);
    if (first) throw captureHeldConflict(first.holder);
  }

  /**
   * AC-10 / PB-3 — the DERIVED check: the bound STREAMING sessions apps/stt REPORTS active that
   * belong to another holder (not one of the claimant's sessions, not a sibling of its group) AND
   * another principal (or one the row does not name), newest first. A binding it cannot read or
   * verify is not a known-live competitor.
   */
  private async liveCompetitors(
    consultation: ConsultationEntity,
    claimant: { sessionIds: readonly string[]; captureGroupId?: string; principal: CapturePrincipal },
  ): Promise<LiveCompetitor[]> {
    if (!this.transcriptionJobs) return [];
    let rows: Array<{ streamSessionId?: string | null; createdAt: Date; metaData?: unknown }>;
    try {
      rows = (await this.transcriptionJobs.findAll({
        // STREAMING rows carry no transcript ciphertext, so this read decrypts nothing.
        filters: { consultationId: consultation.id, jobType: TranscriptionJobType.STREAMING, completedAt: null } as never,
        sort: [{ createdAt: 'desc' }],
      })) as Array<{ streamSessionId?: string | null; createdAt: Date; metaData?: unknown }>;
    } catch {
      return [];
    }
    const mine = new Set(claimant.sessionIds);
    const others = rows.filter((row) => {
      if (!row.streamSessionId || mine.has(row.streamSessionId)) return false;
      const group = (row.metaData as { captureGroupId?: unknown } | null | undefined)?.captureGroupId;
      return !(claimant.captureGroupId && group === claimant.captureGroupId);
    });
    const active = new Set(await this.verifiedActiveSessions(consultation, [...new Set(others.map((row) => row.streamSessionId as string))]));
    const competitors: LiveCompetitor[] = [];
    for (const row of others) {
      const sessionId = row.streamSessionId as string;
      if (!active.has(sessionId) || competitors.some((competitor) => competitor.sessionId === sessionId)) continue;
      const owner = this.ownerPrincipalOf(row.metaData);
      if (owner && isSameCapturePrincipal(owner, claimant.principal)) continue;
      competitors.push({
        sessionId,
        holder: {
          heldSince: new Date(row.createdAt).toISOString(),
          leaseExpiresAt: null,
          credentialClass: owner?.credentialClass ?? null,
          heldByCaller: false,
          status: consultation.status,
        },
      });
    }
    return competitors;
  }

  private ownerPrincipalOf(metaData: unknown): CapturePrincipal | null {
    const owner = (metaData as { owner?: { type?: unknown; id?: unknown } } | null | undefined)?.owner;
    const credentialClass = typeof owner?.type === 'string' ? OWNER_CREDENTIAL_CLASS[owner.type] : undefined;
    return credentialClass && typeof owner?.id === 'string' && owner.id ? { credentialClass, principalId: owner.id } : null;
  }

  /**
   * OD-5 — commit a takeover: announce the replaced sessions as superseded (reason `takeover`),
   * publish the state-only `capture_taken_over` frame and write the `captureTakeover` audit, all
   * against the consultation as it is BEFORE this start's writes. Never throws (each step is
   * best-effort by contract). Answers the announced sessions, which the durable supersede skips.
   */
  private async commitTakeover(consultation: ConsultationEntity, replacedSessionIds: readonly string[], sessionIds: string[]): Promise<Set<string>> {
    const announced = this.announceTakeover(consultation, replacedSessionIds, sessionIds);
    await this.events.publish(consultation, 'capture_taken_over', { captureHeld: true });
    this.events.auditCaptureTakeover(consultation, { sessionIds, replacedSessionIds });
    return announced;
  }

  /** OD-5 — announce each session of the taken-over holder as superseded (reason `takeover`). Never throws. */
  private announceTakeover(consultation: ConsultationEntity, replacedSessionIds: readonly string[], sessionIds: string[]): Set<string> {
    const announced = new Set<string>();
    for (const supersededSessionId of replacedSessionIds) {
      if (sessionIds.includes(supersededSessionId)) continue;
      announced.add(supersededSessionId);
      this.emitSuperseded({
        tenantId: consultation.tenantId,
        consultationId: consultation.id,
        supersededSessionId,
        supersedingSessionId: sessionIds[0],
        reason: STT_SESSION_TAKEOVER_REASON,
      });
    }
    return announced;
  }

  /** OD-4 — the credential that starts the capture: the controller's, else the request's. */
  private capturePrincipalOf(options: StartCaptureOptions): CapturePrincipal {
    if (options.capturePrincipal) return options.capturePrincipal;
    const serviceAccount = this.clsService.get('serviceAccount') as { id?: string } | undefined;
    if (serviceAccount?.id) return { credentialClass: 'service-account', principalId: serviceAccount.id };
    const apiKey = this.clsService.get('apiKey') as { id?: string } | undefined;
    if (apiKey?.id) return { credentialClass: 'api-key', principalId: apiKey.id };
    return { credentialClass: 'jwt', principalId: this.requestUserId() ?? '' };
  }

  private captureTarget(consultation: ConsultationEntity): CaptureLockTarget {
    return { tenantId: consultation.tenantId, consultationId: consultation.id };
  }

  /** Whether exclusive capture is on for this consultation's tenant (unwired lock ⇒ off). */
  private async captureExclusive(tenantId: string): Promise<boolean> {
    if (!this.captureLock) return false;
    return (await this.captureLock.resolvePolicy(tenantId)).exclusive;
  }

  /** AC-8 — release (all, or the named members). Never throws: an unreleased lease lapses on its TTL. */
  private async releaseCapture(target: CaptureLockTarget, scope?: { sessionIds: readonly string[] }): Promise<void> {
    if (!this.captureLock) return;
    const released = scope ? await this.captureLock.release(target, scope) : await this.captureLock.release(target);
    if (released.outcome === 'unavailable') {
      this.logger.warn({
        message: 'Capture lease not released — it lapses on its TTL',
        consultationId: target.consultationId,
        reason: released.reason,
      });
    }
  }

  /** A lifecycle frame, with `captureHeld` only when exclusive capture decided one (AC-9). */
  private publishFrame(
    subject: LifecycleSubject,
    type: LifecycleEventType,
    extras: { userId?: string; noticeId?: string } | undefined,
    captureHeld: boolean | undefined,
  ): Promise<unknown> {
    const merged = captureHeld === undefined ? extras : { ...(extras ?? {}), captureHeld };
    return merged === undefined ? this.events.publish(subject, type) : this.events.publish(subject, type, merged);
  }

  async captureView(consultationId: string, options: { capturePrincipal?: CapturePrincipal } = {}): Promise<ConsultationCaptureView | undefined> {
    if (!this.captureLock) return undefined;
    // Review #7 — the flag first, for the REQUEST tenant: off ⇒ no consultation read per `GET :id`.
    // `load` then pins the consultation to that same tenant (404 otherwise); no request tenant ⇒
    // `load` refuses (400) as before.
    const requestTenantId = this.clsService.get('tenantId') || null;
    if (requestTenantId && !(await this.captureExclusive(requestTenantId))) return undefined;
    const consultation = await this.load(consultationId);
    const peeked = await this.captureLock.peek(this.captureTarget(consultation));
    if (peeked.outcome === 'unavailable') return undefined;
    return toCaptureView(peeked.outcome === 'held' ? peeked.lease : null, options.capturePrincipal ?? this.capturePrincipalOf({}));
  }

  /**
   * TASK-1100 (AC-2) — a group start names members of ONE capture group, each an active member of it
   * (the gateway passes the group's members on this consultation), on distinct mics, and no more of
   * them than the tenant's `stt.captureGroup.maxMicrophones`. 400 otherwise; nothing is written.
   */
  private async assertCaptureGroupStart(
    consultation: ConsultationEntity,
    sessionIds: string[],
    captureGroup: StartCaptureGroup | undefined,
  ): Promise<void> {
    if (!captureGroup || sessionIds.length === 0) {
      throw lifecycleBadRequest(LifecycleBadRequestCode.CAPTURE_GROUP_INVALID, 'The named STT sessions do not share one capture group.');
    }
    const micOf = new Map(captureGroup.members.map((member) => [member.sessionId, member.micId]));
    const strangers = sessionIds.filter((id) => !micOf.has(id));
    if (strangers.length > 0) {
      throw lifecycleBadRequest(
        LifecycleBadRequestCode.CAPTURE_GROUP_INVALID,
        'Every named STT session must be an active member of the same capture group.',
        { captureGroupId: captureGroup.captureGroupId, sessionIds: strangers },
      );
    }
    const mics = sessionIds.map((id) => micOf.get(id) as string);
    const repeated = mics.find((mic, index) => mics.indexOf(mic) !== index);
    if (repeated !== undefined) {
      throw lifecycleBadRequest(LifecycleBadRequestCode.CAPTURE_GROUP_INVALID, `Two named STT sessions carry the same micId '${repeated}'.`, {
        captureGroupId: captureGroup.captureGroupId,
        micId: repeated,
      });
    }
    const max = await this.captureGroupMaxMicrophones(consultation);
    if (sessionIds.length > max) {
      throw lifecycleBadRequest(LifecycleBadRequestCode.CAPTURE_GROUP_TOO_LARGE, `A capture group start binds at most ${max} microphones.`, {
        max,
        requested: sessionIds.length,
      });
    }
  }

  /** `open-to-default`: a value that is not a whole number in 1..ceiling (or none at all) serves the default. */
  private async captureGroupMaxMicrophones(consultation: ConsultationEntity): Promise<number> {
    const value = await this.readSetting(STT_CAPTURE_GROUP_MAX_MICROPHONES_KEY, consultation);
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= CAPTURE_GROUP_MAX_MICROPHONES_CEILING
      ? value
      : STT_CAPTURE_GROUP_MAX_MICROPHONES_DEFAULT;
  }

  /**
   * TASK-1094 (owner OD-4) — `open` STAGES the encounter (`metadata.pendingEncounter`) instead of
   * creating it: encounter 1 of a new consultation, or the next encounter of an open one. Opening the
   * screen therefore neither starts an encounter nor ends the previous one; the first recording
   * start begins it here, through the encounter service (which clears the marker in the same
   * versioned write). A PAUSED capture being resumed is the current encounter, never a new one.
   *
   * Consent is recorded PER ENCOUNTER at this start (owner), BEFORE the encounter is written: a
   * consent write that fails leaves no encounter without its record, and the start is retryable.
   * Unwired encounter service ⇒ the marker is left alone and the current encounter records.
   */
  private async appendStagedEncounter(consultation: ConsultationEntity, captureHeld?: boolean): Promise<ConsultationEntity> {
    const staged = readPendingEncounter(consultation.metadata);
    if (!staged) return consultation;
    if (consultation.status !== ConsultationStatus.OPEN && consultation.status !== ConsultationStatus.STOPPED) return consultation;
    if (!this.encounterService?.startStagedEncounter) {
      this.logger.warn({ message: 'A staged encounter was not begun: the encounter service is not wired', consultationId: consultation.id });
      return consultation;
    }
    const encounterSeq = pendingEncounterSeq(staged, consultation.currentEncounterSeq);
    if (this.consentGrantService) {
      await this.consentGrantService.recordEncounterConsent(consultation.patientId, { consultationId: consultation.id, encounterSeq });
    } else {
      this.logger.warn({
        message: 'Consent grant service is NOT WIRED — the encounter recorded no consent',
        consultationId: consultation.id,
        encounterSeq,
      });
    }
    const started = await this.encounterService.startStagedEncounter(consultation, this.actor());
    if (!started) return consultation;
    // Encounter 1 of a new consultation is not an append: the consultation simply had none yet.
    if (started.appended) {
      await this.publishFrame(started.consultation, 'encounter_appended', undefined, captureHeld);
    }
    return started.consultation;
  }

  async pause(
    consultationId: string,
    options: { reason?: 'user' | 'stale_recording' | 'guardrail_hold'; noticeId?: string } = {},
  ): Promise<CaptureState> {
    const consultation = await this.load(consultationId, { allowTenantless: options.reason === 'stale_recording' });
    const changed = applyLifecycleTransition(consultation, ConsultationStatus.PAUSED, this.actor(), options.reason ?? 'user');
    if (!changed) return toCaptureState(consultation);

    // TASK-1072 — a hold that stops capture says so on the row (same persist, no extra version bump):
    // its release resumes what it stopped, and nothing else does.
    if (options.reason === 'guardrail_hold') {
      consultation.metadata = withGuardrailHoldPausedCapture(consultation.metadata, true) as ConsultationEntity['metadata'];
    }
    const current = await this.persist(consultation, consultation.version);
    await this.sendControl(await this.liveBoundSessions(consultation), 'pause', consultationId);
    // TASK-1105 — a pause keeps the lease (the paused session is still live, OD-3); report it.
    const captureHeld = await this.captureHeldNow(current);
    await this.publishFrame(current, 'paused', options.noticeId ? { noticeId: options.noticeId } : {}, captureHeld);
    return withCaptureHeld(toCaptureState(current), captureHeld);
  }

  // ── stop ───────────────────────────────────────────────────────────────────────────────────

  /**
   * RECORDING / PAUSED → STOPPED with processing FINALIZING_TRANSCRIPT; finalize every live bound
   * STT session; hold the request (up to the tenant's timeout) for the final transcript. On
   * `complete`, processing returns to what it was — unless the note's re-finalisation already
   * moved it during the wait — and `EncounterStopped` + `transcript_final` are emitted. On
   * `pending` the transcript-record service completes the stop when the final transcript lands.
   * Idempotent on STOPPED (D-28): the current state, nothing written.
   */
  async stop(consultationId: string, options: { waitForFinal?: boolean; autoReason?: ConsultationAutoStopReason } = {}): Promise<StopResult> {
    const consultation = await this.load(consultationId, { allowTenantless: options.autoReason !== undefined });
    if (consultation.status === ConsultationStatus.STOPPED) {
      const finalizing = consultation.processing === ConsultationProcessing.FINALIZING_TRANSCRIPT;
      return this.stopResult(consultation, finalizing ? 'pending' : 'complete', consultation.processing);
    }

    // A consultation that is still OPEN never started capture; the matrix refusal is kept, with the way forward.
    if (consultation.status === ConsultationStatus.OPEN && !consultation.canTransitionTo(ConsultationStatus.STOPPED)) {
      throw lifecycleConflict(LifecycleConflictCode.TRANSITION_ILLEGAL, STOP_BEFORE_START_MESSAGE, {
        from: ConsultationStatus.OPEN,
        to: ConsultationStatus.STOPPED,
      });
    }
    applyLifecycleTransition(consultation, ConsultationStatus.STOPPED, this.actor(), options.autoReason ?? 'stop');
    const previous =
      consultation.processing === ConsultationProcessing.FINALIZING_TRANSCRIPT ? (consultation.processingPrior ?? null) : consultation.processing;
    // Only work still in flight survives a stop. A note outcome (AWAITING_REVIEW, FAILED, IDLE +
    // NOTE_READY) belongs to the speech before this recording: restoring it would present the
    // previous encounter's note as current until the re-finalisation moves processing on.
    const prior = previous !== null && IN_FLIGHT_PROCESSING.has(previous) ? previous : null;
    consultation.setProcessing(ConsultationProcessing.FINALIZING_TRANSCRIPT);
    consultation.processingPrior = prior;
    const stopped = await this.persist(consultation, consultation.version);
    // TASK-1105 (AC-8) — the capture is over: release the lease after the persist; the `stopped`
    // frame itself says so (no separate `capture_released`).
    const captureHeld = (await this.captureExclusive(stopped.tenantId)) ? false : undefined;
    if (captureHeld === false) await this.releaseCapture(this.captureTarget(stopped));
    // The encounter's speech has ended: a later re-visit `open` (no new ref) appends the next
    // encounter. `start` from STOPPED re-opens this one.
    await this.endCurrentEncounter(stopped);
    await this.publishFrame(stopped, 'stopped', undefined, captureHeld);

    const sessions = await this.liveBoundSessions(consultation);
    await this.sendControl(sessions, 'finalize', consultationId);

    let state: 'complete' | 'pending';
    if (sessions.length === 0) {
      state = 'complete';
    } else if (options.waitForFinal === false || !this.transcriptRecord) {
      state = 'pending';
    } else {
      const timeoutMs = (await this.finalTranscriptTimeoutSeconds(consultation)) * 1000;
      state = await this.transcriptRecord.awaitFinal(consultationId, sessions, timeoutMs, {
        settledWithoutFinal: (sttSessionId) => this.finalizedWithoutAudio(sttSessionId, consultation.tenantId),
      });
    }

    if (state === 'pending') {
      return withCaptureHeld(await this.stopResult(stopped, 'pending', ConsultationProcessing.FINALIZING_TRANSCRIPT), captureHeld);
    }

    // A session final that landed during the wait may already have started the note's
    // generation (processing SUMMARIZING): that value is newer than this stop's and stays. The
    // restore is a compare-and-set on FINALIZING_TRANSCRIPT, so a value written between the read
    // and the write is kept too.
    let settled = await this.consultationRepository.findByIdOrNull(consultationId);
    // TASK-1101 — in manual mode an IDLE restore says why nothing follows: the transcript is ready
    // and the note waits for a request. Same compare-and-set, so a note that landed is never overwritten.
    const transcriptReady = prior === null && (await this.isManualTrigger(stopped));
    if (!settled || settled.processing === ConsultationProcessing.FINALIZING_TRANSCRIPT) {
      const written = await this.consultationRepository.setProcessing(consultationId, prior ?? ConsultationProcessing.IDLE, {
        prior: null,
        ...(transcriptReady ? { reason: TRANSCRIPT_READY_REASON } : {}),
        onlyIfProcessing: ConsultationProcessing.FINALIZING_TRANSCRIPT,
      });
      settled = written || !settled ? null : await this.consultationRepository.findByIdOrNull(consultationId);
    }
    const moved = settled !== null && settled.processing !== ConsultationProcessing.FINALIZING_TRANSCRIPT ? settled : null;
    const restored = moved ? moved.processing : (prior ?? ConsultationProcessing.IDLE);
    const restoredReason = moved ? (moved.processingReason ?? null) : transcriptReady ? TRANSCRIPT_READY_REASON : null;
    const payload: EncounterStoppedPayload = {
      consultationId,
      tenantId: stopped.tenantId,
      userId: this.requestUserId(),
      timestamp: new Date().toISOString(),
      encounterSeq: stopped.currentEncounterSeq,
    };
    // The session final that lands during the wait may have announced this encounter already.
    if (await this.claimEncounterStopped(consultationId, stopped.currentEncounterSeq)) {
      this.eventEmitter.emit(ConsultationPipelineEvent.EncounterStopped, payload);
    }
    await this.publishFrame(
      this.subject(stopped, { processing: restored, processingReason: restoredReason }),
      'transcript_final',
      undefined,
      captureHeld,
    );
    return withCaptureHeld(await this.stopResult(stopped, 'complete', restored), captureHeld);
  }

  /**
   * TASK-1101 — manual summary trigger on this consultation. Unwired ⇒ false (pre-1101 behaviour).
   * Only the restore's REASON depends on it, so an unreadable mode never fails the stop itself.
   */
  private async isManualTrigger(consultation: ConsultationEntity): Promise<boolean> {
    if (!this.summaryTrigger) return false;
    try {
      return await this.summaryTrigger.isManual(consultation);
    } catch (error) {
      this.logger.warn({
        message: 'Summary trigger unreadable at stop — processing restored without TRANSCRIPT_READY',
        consultationId: consultation.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  // ── approve / close / reopen ───────────────────────────────────────────────────────────────

  /**
   * TASK-1105 (AC-8) — with exclusive capture on, the approval's frames say `captureHeld: false` and
   * the lease is released once the approval is written. Off ⇒ the approval exactly as before.
   */
  async approve(consultationId: string, options: ApproveOptions): Promise<ConsultationResponse> {
    const tenantId = this.clsService.get('tenantId') || null;
    if (!tenantId || !(await this.captureExclusive(tenantId))) {
      return this.approvals.approve(consultationId, options);
    }
    const response = await this.approvals.approve(consultationId, options, { captureHeld: false });
    await this.releaseCapture({ tenantId, consultationId });
    return response;
  }

  /**
   * CLOSED_COMPLETE when APPROVED (closedReason APPROVED), else CLOSED_INCOMPLETE (AUTO for the
   * sweep, MANUAL otherwise). A capturing consultation is flushed first (finalize control). The
   * current encounter ends. Idempotent on a closed consultation (D-29).
   *
   * A manual close is attributed by the sign-off's named-clinician rule (`attributed-actor.ts`):
   * a machine credential must name the clinician (400), a human may name another only as a tenant
   * or super administrator (400), a named clinician outside the tenant is 404. It is resolved
   * after the terminal short-circuit and before anything is flushed or written. An auto close is
   * the system's. Either way a `SESSION_CLOSED_*` WORM row names the clinician and the credential.
   */
  async close(
    consultationId: string,
    options: { expectedVersion?: number; clinicianUserId?: string; caller?: ClinicalCaller; auto?: boolean } = {},
  ): Promise<ConsultationResponse> {
    const consultation = await this.load(consultationId, { allowTenantless: options.auto === true });
    if (consultation.isClosed) {
      return this.respond(consultation);
    }

    const attribution = options.auto ? null : await this.resolveCloseAttribution(consultation, options);
    const actor = attribution?.clinicianId ?? this.actor();

    if (consultation.status === ConsultationStatus.RECORDING || consultation.status === ConsultationStatus.PAUSED) {
      await this.sendControl(await this.liveBoundSessions(consultation), 'finalize', consultationId);
    }

    const target = consultation.status === ConsultationStatus.APPROVED ? ConsultationStatus.CLOSED_COMPLETE : ConsultationStatus.CLOSED_INCOMPLETE;
    applyLifecycleTransition(consultation, target, actor, options.auto ? 'auto_close' : 'close', {
      closedReason: options.auto ? ConsultationClosedReason.AUTO : ConsultationClosedReason.MANUAL,
    });
    if (!options.auto) consultation.updatedBy = actor;

    const closed = await this.persist(consultation, options.expectedVersion ?? consultation.version);
    // TASK-1105 (AC-8) — released after the persist; the `closed` frame says so.
    const captureHeld = (await this.captureExclusive(closed.tenantId)) ? false : undefined;
    if (captureHeld === false) await this.releaseCapture(this.captureTarget(closed));
    await this.endCurrentEncounter(closed, closed.closedAt ?? undefined);
    await this.appendCloseAudit(closed, actor, attribution?.submittedBy ?? null);
    await this.publishFrame(closed, 'closed', { userId: actor }, captureHeld);
    return this.respond(closed);
  }

  /**
   * CLOSED_INCOMPLETE → OPEN always; CLOSED_COMPLETE → OPEN only under the tenant's
   * `consultation.reopen.allowClosedComplete`. Clears `approvedAt`; `reopenCount` increments.
   *
   * Attributed to a clinician, never to a machine: a named clinician follows the close rule (400 /
   * 404 before anything is written); a service account that names nobody reopens for the
   * clinician the row names; a human that names nobody reopens as themselves.
   */
  async reopen(
    consultationId: string,
    options: { expectedVersion: number; reason?: string; clinicianUserId?: string; caller?: ClinicalCaller },
  ): Promise<ConsultationResponse> {
    const consultation = await this.load(consultationId);
    if (!consultation.isClosed) {
      throw lifecycleConflict(
        LifecycleConflictCode.TRANSITION_ILLEGAL,
        `Only a closed consultation can be reopened (it is ${consultation.status}).`,
        {
          from: consultation.status,
          to: ConsultationStatus.OPEN,
        },
      );
    }
    const allowClosedCompleteReopen =
      consultation.status === ConsultationStatus.CLOSED_COMPLETE ? await this.allowClosedCompleteReopen(consultation) : false;

    const actor = await this.resolveReopenActor(consultation, options);
    applyLifecycleTransition(consultation, ConsultationStatus.OPEN, actor, 'reopen', { allowClosedCompleteReopen });
    consultation.approvedAt = null;
    consultation.updatedBy = actor;

    const reopened = await this.persist(consultation, options.expectedVersion);
    await this.events.publish(reopened, 'reopened');
    return this.respond(reopened);
  }

  // ── helpers ────────────────────────────────────────────────────────────────────────────────

  /** WHOSE reopen this is (see `reopen`). */
  private async resolveReopenActor(
    consultation: ConsultationEntity,
    options: { clinicianUserId?: string; caller?: ClinicalCaller },
  ): Promise<string> {
    if (options.clinicianUserId !== undefined) {
      return (await this.resolveCloseAttribution(consultation, options)).clinicianId;
    }
    const serviceAccount = this.clsService.get('serviceAccount') as { id?: string } | undefined;
    if (serviceAccount?.id || options.caller?.serviceAccountId) {
      return consultation.doctorId;
    }
    return this.actor();
  }

  /** WHOSE close this is (the clinician) and WHICH credential submitted it. */
  private async resolveCloseAttribution(
    consultation: ConsultationEntity,
    options: { clinicianUserId?: string; caller?: ClinicalCaller },
  ): Promise<{ clinicianId: string; submittedBy: string }> {
    const { clinicianId, caller } = await resolveAttributedActor({
      tenantId: consultation.tenantId,
      named: options.clinicianUserId,
      caller: toSignerCaller(options.caller),
      requestUser: this.clsService.get('user'),
      requestServiceAccount: this.clsService.get('serviceAccount'),
      repositories: {
        userRoleAssignmentRepository: this.userRoleAssignmentRepository,
        userDepartmentRepository: this.userDepartmentRepository,
        userRepository: this.userRepository,
      },
    });
    return { clinicianId, submittedBy: caller.principalId || clinicianId };
  }

  /**
   * The `SESSION_CLOSED_COMPLETE` / `SESSION_CLOSED_INCOMPLETE` WORM row. `clinicianId` is whose
   * close it is (none for the system); `createdBy` is the credential that submitted it. Best
   * effort: a failed append is logged and never rolls back the persisted close.
   */
  private async appendCloseAudit(closed: ConsultationEntity, actor: string, submittedBy: string | null): Promise<void> {
    if (!this.harnessAudit) return;
    const action =
      closed.status === ConsultationStatus.CLOSED_COMPLETE
        ? HarnessAuditAction.SESSION_CLOSED_COMPLETE
        : HarnessAuditAction.SESSION_CLOSED_INCOMPLETE;
    const clinicianId = actor === 'system' ? null : actor;
    try {
      await this.harnessAudit.append({
        tenantId: closed.tenantId,
        consultationId: closed.id,
        action,
        modelName: 'session-lifecycle',
        modelVersion: 'v1',
        sensorScores: {},
        citations: [],
        clinicianId,
        createdBy: submittedBy ?? clinicianId,
      });
    } catch (error) {
      this.logger.warn({
        message: 'WORM append failed for a session close (non-fatal, the close stands)',
        consultationId: closed.id,
        action,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async load(consultationId: string, options: { allowTenantless?: boolean } = {}): Promise<ConsultationEntity> {
    const tenantId = this.clsService.get('tenantId') || null;
    if (!tenantId && !options.allowTenantless) {
      throw new BadRequestException('Tenant ID is required');
    }
    const consultation = await this.consultationRepository.findByIdOrNull(consultationId);
    if (!consultation || (tenantId && consultation.tenantId !== tenantId)) {
      throw new NotFoundException('Consultation not found');
    }
    return consultation;
  }

  private async respond(entity: ConsultationEntity): Promise<ConsultationResponse> {
    const view = this.encounterService ? await this.encounterService.lifecycleView(entity) : undefined;
    return ConsultationDtoMapper.toResponseWithContext(entity, false, view);
  }

  /** End the current encounter (if still open), closing its span at the recording cursor. Never throws. */
  private async endCurrentEncounter(entity: ConsultationEntity, endedAt: Date = new Date()): Promise<void> {
    try {
      await this.encounterRepository.endEncounter(entity.id, entity.currentEncounterSeq, { endedAt, recordingEndMs: entity.recordingCursorMs });
    } catch (error) {
      this.logger.warn({
        message: 'Ending the current encounter failed (the lifecycle change stands)',
        consultationId: entity.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Recording resumed after a stop: the current encounter continues, so its end is cleared. Never throws. */
  private async continueCurrentEncounter(entity: ConsultationEntity): Promise<void> {
    try {
      const encounter = await this.encounterRepository.findBySeq(entity.id, entity.currentEncounterSeq);
      if (!encounter || (encounter.endedAt == null && encounter.recordingEndMs == null)) return;
      encounter.endedAt = null;
      encounter.recordingEndMs = null;
      await this.encounterRepository.update(encounter.id, encounter);
    } catch (error) {
      this.logger.warn({
        message: 'Re-opening the current encounter failed (the recording start stands)',
        consultationId: entity.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * BUG-068 — a stop that captured no speech announced an encounter with nothing to build from, and
   * the claim then blocks the announcement of the stop that does have speech, so that encounter gets
   * no fact ledger. Recording resumed with no segments: the claim is released. Never throws.
   */
  private async releaseEmptyEncounterStopped(entity: ConsultationEntity): Promise<void> {
    if (!this.markers) return;
    try {
      const segments = await this.contextItemRepository.findSegments(entity.id, { encounterSeq: entity.currentEncounterSeq });
      if (segments.length > 0) return;
      await this.markers.eval("return redis.call('DEL', KEYS[1])", 1, encounterStoppedRedisKey(entity.id, entity.currentEncounterSeq));
    } catch (error) {
      this.logger.warn({
        message: 'EncounterStopped claim not released (the recording start stands)',
        consultationId: entity.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** The encounter's recording window opens at the cursor where its first capture starts. Never throws. */
  private async stampEncounterRecordingStart(consultation: ConsultationEntity): Promise<void> {
    try {
      const encounter = await this.encounterRepository.findBySeq(consultation.id, consultation.currentEncounterSeq);
      if (!encounter || encounter.recordingStartMs != null) return;
      encounter.recordingStartMs = consultation.recordingCursorMs ?? 0;
      await this.encounterRepository.update(encounter.id, encounter);
    } catch (error) {
      this.logger.warn({
        message: 'Encounter recording start not stamped (the recording start stands)',
        consultationId: consultation.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Bind the STT session to the recording timeline: its job's `metaData.recordingOffsetMs` is the
   * recording cursor as it stands at `start`, so its session-relative times land after the audio
   * already captured; `metaData.encounterSeq` is the encounter it records (TASK-1092 N2). Values
   * the job already carries are kept. Never throws.
   */
  private async stampRecordingOffset(consultation: ConsultationEntity, sttSessionId: string): Promise<void> {
    if (!this.transcriptionJobs) return;
    try {
      const [job] = await this.transcriptionJobs.findAll({
        // STREAMING rows carry no transcript ciphertext, so this read decrypts nothing.
        filters: { streamSessionId: sttSessionId } as never,
        limit: 1,
        sort: [{ createdAt: 'desc' }],
      });
      if (!job) return;
      const meta = (job.metaData ?? {}) as Record<string, unknown>;
      // TASK-1092 N2 — the session also binds to the encounter it records: its speech belongs there
      // even when it lands after a later `open` appended the next encounter.
      const hasOffset = typeof meta.recordingOffsetMs === 'number';
      const hasEncounter = typeof meta.encounterSeq === 'number';
      if (hasOffset && hasEncounter) return;
      job.metaData = {
        ...meta,
        ...(hasOffset ? {} : { recordingOffsetMs: consultation.recordingCursorMs ?? 0 }),
        ...(hasEncounter ? {} : { encounterSeq: consultation.currentEncounterSeq }),
      };
      await this.transcriptionJobs.update(job.id, job);
    } catch (error) {
      this.logger.warn({
        message: 'Recording offset not stamped on the STT session job (the transcript record binds it at the first final)',
        consultationId: consultation.id,
        sttSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** SET NX on the encounter's marker; `true` when this caller announces it. Redis down ⇒ announce. */
  private async claimEncounterStopped(consultationId: string, encounterSeq: number): Promise<boolean> {
    if (!this.markers) return true;
    try {
      const result = await this.markers.eval(
        "return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', ARGV[2])",
        1,
        encounterStoppedRedisKey(consultationId, encounterSeq),
        '1',
        TRANSCRIPT_RECORD_MARKER_TTL_SECONDS,
      );
      return result === 'OK';
    } catch (error) {
      this.logger.warn({
        message: 'EncounterStopped claim failed — announcing anyway (consumers dedupe)',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return true;
    }
  }

  private persist(consultation: ConsultationEntity, expectedVersion: number): Promise<ConsultationEntity> {
    return this.consultationRepository.updateWithVersion(consultation.id, consultation, expectedVersion);
  }

  private requestUserId(): string | undefined {
    return this.clsService.get('user')?.id ?? undefined;
  }

  private actor(): string {
    return this.requestUserId() ?? 'system';
  }

  private subject(entity: ConsultationEntity, overrides: Partial<LifecycleSubject> = {}): LifecycleSubject {
    return {
      id: entity.id,
      tenantId: entity.tenantId,
      status: entity.status,
      processing: entity.processing,
      processingReason: entity.processingReason,
      closedReason: entity.closedReason,
      currentEncounterSeq: entity.currentEncounterSeq,
      version: entity.version,
      ...overrides,
    };
  }

  private async stopResult(entity: ConsultationEntity, state: 'complete' | 'pending', processing: ConsultationProcessing): Promise<StopResult> {
    let contextItemId: string | null = null;
    let versionNumber: number | null = null;
    let segmentCount = entity.segmentSeqHead;
    if (state === 'complete') {
      try {
        const full = await this.contextItemRepository.findFullTranscript(entity.id);
        // TASK-1092 X10 — the consultation's single FULL_TRANSCRIPT moves to the newest encounter its
        // segments reach, so until this encounter's rebuild lands it still belongs to an earlier one:
        // that item (and its segment count) is the previous encounter's, never this stop's.
        const itemEncounter = typeof full?.encounterSeq === 'number' ? full.encounterSeq : null;
        if (full && (itemEncounter === null || itemEncounter >= entity.currentEncounterSeq)) {
          contextItemId = full.id;
          versionNumber = Number(full.currentVersionNumber ?? 1);
          const counted = (full.metaData as { segmentCount?: unknown } | null | undefined)?.segmentCount;
          if (typeof counted === 'number') segmentCount = counted;
        }
      } catch (error) {
        this.logger.warn({
          message: 'Full transcript unreadable while answering stop',
          consultationId: entity.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {
      ...toCaptureState(entity),
      processing,
      finalTranscript: { state, contextItemId, versionNumber, segmentCount, lastSegmentSeq: entity.segmentSeqHead },
    } as StopResult;
  }

  /** Open STREAMING bindings of the consultation whose session apps/stt reports live (unknown ⇒ kept). */
  private async liveBoundSessions(consultation: ConsultationEntity): Promise<string[]> {
    if (!this.transcriptionJobs) return [];
    let rows: Array<{ streamSessionId?: string | null }>;
    try {
      rows = (await this.transcriptionJobs.findAll({
        // STREAMING rows carry no transcript ciphertext, so this read decrypts nothing.
        filters: { consultationId: consultation.id, jobType: TranscriptionJobType.STREAMING, completedAt: null } as never,
        sort: [{ createdAt: 'desc' }],
      })) as Array<{ streamSessionId?: string | null }>;
    } catch (error) {
      this.logger.warn({
        message: 'Could not read the STT sessions bound to the consultation — no control sent',
        consultationId: consultation.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
    const ids = [...new Set(rows.map((row) => row.streamSessionId).filter((id): id is string => !!id))];
    if (!this.streamingSessions) return ids;
    const streamingSessions = this.streamingSessions;
    const live = await Promise.all(
      ids.map(async (id) => {
        try {
          return (await streamingSessions.getSessionStatus(id, consultation.tenantId))?.status === 'active' ? id : null;
        } catch {
          return id;
        }
      }),
    );
    return live.filter((id): id is string => id !== null);
  }

  /**
   * The sessions apps/stt REPORTS active. Unlike `liveBoundSessions` (a control command goes to a
   * session it cannot check), a lookup that fails or is unwired verifies nothing: a supersede
   * announces only what is known live.
   */
  private async verifiedActiveSessions(consultation: ConsultationEntity, sessionIds: string[]): Promise<string[]> {
    if (!this.streamingSessions || sessionIds.length === 0) return [];
    const streamingSessions = this.streamingSessions;
    const active = await Promise.all(
      sessionIds.map(async (id) => {
        try {
          return (await streamingSessions.getSessionStatus(id, consultation.tenantId))?.status === 'active' ? id : null;
        } catch (error) {
          this.logger.warn({
            message: 'start could not ask apps/stt whether an older STT session is live — not superseded',
            consultationId: consultation.id,
            sttSessionId: id,
            error: error instanceof Error ? error.message : String(error),
          });
          return null;
        }
      }),
    );
    return active.filter((id): id is string => id !== null);
  }

  /**
   * TASK-1100 follow-up — true when a bound session will never send a final transcript: the gateway
   * never marked it as having forwarded audio, and apps/stt no longer reports it active (it took the
   * stop's finalize, or is gone). apps/stt persists no transcript for a session with no text, so the
   * stop would otherwise wait out the whole timeout for it. A session that streamed is never settled
   * here; an unreadable marker or status answers false (the stop keeps waiting, as before).
   */
  private async finalizedWithoutAudio(sttSessionId: string, tenantId: string): Promise<boolean> {
    if (!this.markers || !this.streamingSessions) return false;
    try {
      if (await this.markers.exists(`${STREAM_SESSION_AUDIO_KEY_PREFIX}${sttSessionId}`)) return false;
      return (await this.streamingSessions.getSessionStatus(sttSessionId, tenantId))?.status !== 'active';
    } catch {
      return false;
    }
  }

  private async sendControl(sessionIds: string[], action: ControlAction, consultationId: string): Promise<void> {
    if (!this.audioBridge) return;
    for (const sessionId of sessionIds) {
      try {
        await this.audioBridge.writeControlCommand(sessionId, action);
      } catch (error) {
        this.logger.warn({
          message: 'STT control command not delivered (the lifecycle change stands)',
          consultationId,
          sessionId,
          action,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /**
   * Refuse (409) a session apps/stt reports as not active. A lookup that FAILS proceeds: this
   * refuses a session it knows is stale, never one it merely could not check.
   */
  private async assertSttSessionLive(consultation: ConsultationEntity, sttSessionId: string): Promise<void> {
    if (!this.streamingSessions) return;
    let status: string;
    try {
      status = (await this.streamingSessions.getSessionStatus(sttSessionId, consultation.tenantId))?.status ?? 'unknown';
    } catch (error) {
      this.logger.warn({
        message: 'start could not ask apps/stt whether the STT session is live — binding it unchecked',
        consultationId: consultation.id,
        sttSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (status === 'active') return;
    throw lifecycleConflict(
      LifecycleConflictCode.STT_SESSION_NOT_ACTIVE,
      `STT streaming session ${sttSessionId} is not active (${status}); it was not bound to this recording. Create a new STT streaming session and start with it.`,
      { sttSessionId, sttSessionStatus: status },
    );
  }

  /**
   * TASK-1100 — {@link assertSttSessionLive} over every member of a group start, asked in parallel;
   * the first refusal in the order the ids were named is the one answered.
   */
  private async assertSttSessionsLive(consultation: ConsultationEntity, sttSessionIds: string[]): Promise<void> {
    const outcomes = await Promise.allSettled(sttSessionIds.map((id) => this.assertSttSessionLive(consultation, id)));
    const refused = outcomes.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
    if (refused) throw refused.reason;
  }

  /**
   * Supersede by the durable binding, GROUP-AWARE (TASK-1100 AC-3; TASK-1003 last-writer-wins for
   * an ungrouped start, which is a group of one). For each open STREAMING binding of the
   * consultation that apps/stt REPORTS active, other than a started session:
   *   - a member of the started group G (`captureGroup.members`) is a SIBLING and is never
   *     superseded — unless it carries the same `micId` as a started session and is older than it
   *     (a mic hot-swap), when that started session supersedes it;
   *   - any other binding (another group, or ungrouped) is superseded when it is not newer than the
   *     newest started session, so two racing starts can never supersede each other.
   * Each superseded session is announced once (its listener finalizes it). Never throws.
   */
  private async supersedeByDurableBinding(
    consultation: ConsultationEntity,
    startedSessionIds: string[],
    captureGroup?: StartCaptureGroup,
    alreadyAnnounced: ReadonlySet<string> = new Set(),
  ): Promise<void> {
    if (!this.transcriptionJobs) return;
    let rows: Array<{ streamSessionId?: string | null; createdAt: Date }>;
    try {
      rows = (await this.transcriptionJobs.findAll({
        filters: { consultationId: consultation.id, jobType: TranscriptionJobType.STREAMING, completedAt: null } as never,
        sort: [{ createdAt: 'desc' }],
      })) as Array<{ streamSessionId?: string | null; createdAt: Date }>;
    } catch {
      return;
    }
    // Read the group first, then compute the superseded set (README instruction 3).
    const started = new Set(startedSessionIds);
    const micOf = new Map((captureGroup?.members ?? []).map((member) => [member.sessionId, member.micId]));
    const startedByMic = new Map<string, string>();
    for (const id of startedSessionIds) {
      const mic = micOf.get(id);
      if (mic !== undefined && !startedByMic.has(mic)) startedByMic.set(mic, id);
    }
    const createdAtOf = (sessionId: string) => rows.find((row) => row.streamSessionId === sessionId)?.createdAt;
    const startedAt = startedSessionIds.map(createdAtOf).filter((at): at is Date => at instanceof Date);
    const newestStarted = startedAt.length > 0 ? new Date(Math.max(...startedAt.map((at) => at.getTime()))) : undefined;

    const superseding = new Map<string, string>();
    for (const row of rows) {
      const id = row.streamSessionId;
      if (!id || started.has(id) || superseding.has(id) || alreadyAnnounced.has(id)) continue;
      const mic = micOf.get(id);
      if (mic !== undefined) {
        const replacement = startedByMic.get(mic);
        if (!replacement) continue; // a sibling of the started group
        const replacementAt = createdAtOf(replacement);
        if (replacementAt && row.createdAt > replacementAt) continue;
        superseding.set(id, replacement);
        continue;
      }
      if (newestStarted && row.createdAt > newestStarted) continue;
      superseding.set(id, startedSessionIds[0]);
    }
    for (const supersededSessionId of await this.verifiedActiveSessions(consultation, [...superseding.keys()])) {
      this.emitSuperseded({
        tenantId: consultation.tenantId,
        consultationId: consultation.id,
        supersededSessionId,
        supersedingSessionId: superseding.get(supersededSessionId) as string,
      });
    }
  }

  /** The supersede announcement (its listener finalizes the session — never cancels). Never throws. */
  private emitSuperseded(event: SttSessionSupersededEvent): void {
    try {
      this.eventEmitter.emit(STT_SESSION_SUPERSEDED_EVENT, event);
    } catch (error) {
      this.logger.warn({
        message: 'STT session superseded event not delivered — the old session ends by its own idle reaper',
        ...event,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** AC-9 — whether the lease is held right now, while exclusive capture is on (`undefined` otherwise or unreadable). */
  private async captureHeldNow(consultation: ConsultationEntity): Promise<boolean | undefined> {
    if (!this.captureLock || !(await this.captureExclusive(consultation.tenantId))) return undefined;
    const peeked = await this.captureLock.peek(this.captureTarget(consultation));
    return peeked.outcome === 'unavailable' ? undefined : peeked.outcome === 'held';
  }

  private async allowClosedCompleteReopen(consultation: ConsultationEntity): Promise<boolean> {
    const value = await this.readSetting(CONSULTATION_REOPEN_ALLOW_CLOSED_COMPLETE_KEY, consultation);
    return value === true;
  }

  private async finalTranscriptTimeoutSeconds(consultation: ConsultationEntity): Promise<number> {
    const value = await this.readSetting(CONSULTATION_STOP_FINAL_TRANSCRIPT_TIMEOUT_KEY, consultation);
    return typeof value === 'number' && value > 0 ? value : STOP_FINAL_TRANSCRIPT_TIMEOUT_FALLBACK_SECONDS;
  }

  private async readSetting(key: string, consultation: ConsultationEntity): Promise<unknown> {
    if (!this.effectiveSettings) return undefined;
    try {
      const result = await this.effectiveSettings.resolveEffective(key, {
        tenantId: consultation.tenantId,
        departmentId: consultation.departmentId ?? null,
        doctorId: consultation.doctorId,
      });
      return result.value;
    } catch (error) {
      this.logger.warn({
        message: 'Lifecycle setting unresolved — using the fail-safe value',
        key,
        consultationId: consultation.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }
}
