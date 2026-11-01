import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { CAPTURE_GROUP_MAX_MICROPHONES_CEILING, isGuardrailHoldReason, type CaptureState, type StopResult } from '@arcaai/types';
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
import { ConsultationDtoMapper } from '../consultation/consultation.dto.mapper';
import type { ConsultationResponse } from '../consultation/dto/consultation.response';
import { STT_SESSION_SUPERSEDED_EVENT, type SttSessionSupersededEvent } from '../consultation/stt-session-superseded.event';
import { ConsultationPipelineEvent, type EncounterStoppedPayload } from '../events/consultation.events';
import { ITranscriptRecordService, ITranscriptRecordServiceToken } from '../transcript-record/ITranscriptRecordService';
import { TRANSCRIPT_RECORD_MARKER_TTL_SECONDS, encounterStoppedRedisKey } from '../transcript-record/transcript-record.keys';
import { IConsultationEncounterService, IConsultationEncounterServiceToken } from '../encounter/IConsultationEncounterService';
import { pendingEncounterSeq, readPendingEncounter } from '../consultation/open-markers';
import { IConsentGrantService } from '../../consent/IConsentGrantService';
import { ISummaryTriggerService, TRANSCRIPT_READY_REASON } from '../summary-trigger/summary-trigger';
import { resolveAttributedActor } from './attributed-actor';
import { guardrailHoldPausedCapture, toCaptureState, withGuardrailHoldPausedCapture } from './capture-state';
import { ConsultationApprovalService, toSignerCaller, type ApproveOptions } from './consultation-approval.service';
import { ConsultationLifecycleGate } from './consultation-lifecycle.gate';
import {
  IConsultationLifecycleService,
  type ClinicalCaller,
  type StartCaptureGroup,
  type StartCaptureOptions,
} from './IConsultationLifecycleService';
import { LifecycleBadRequestCode, LifecycleConflictCode, applyLifecycleTransition, lifecycleBadRequest, lifecycleConflict } from './lifecycle-errors';
import { ConsultationLifecycleEventPublisher, type LifecycleSubject } from './lifecycle-event.publisher';

/**
 * Used only when the settings service is unwired or cannot answer — the same value the
 * descriptor declares as its default.
 */
const STOP_FINAL_TRANSCRIPT_TIMEOUT_FALLBACK_SECONDS = 30;

type ControlAction = 'finalize' | 'pause' | 'resume';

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
    @Optional() private readonly audioBridge?: Pick<StreamingAudioBridgeService, 'writeControlCommand'>,
    @Optional() @Inject(ITranscriptRecordServiceToken) private readonly transcriptRecord?: Pick<ITranscriptRecordService, 'awaitFinal'>,
    @Optional() private readonly effectiveSettings?: Pick<EffectiveSettingsService, 'resolveEffective'>,
    // The episode facts a consultation response carries; unwired ⇒ the row alone.
    @Optional()
    @Inject(IConsultationEncounterServiceToken)
    private readonly encounterService?: Pick<IConsultationEncounterService, 'lifecycleView' | 'startStagedEncounter'>,
    // The once-only claim on `EncounterStopped` (SET NX), shared with the transcript record's
    // session-final path. Unwired ⇒ `stop` announces the encounter unconditionally.
    @Optional() @Inject(IRedisCacheService) private readonly markers?: Pick<IRedisCacheService, 'eval'>,
    // The `SESSION_CLOSED_*` WORM row. Unwired ⇒ no row (best-effort, never rolls a close back).
    @Optional() private readonly harnessAudit?: Pick<HarnessAuditService, 'append'>,
    // Membership of a NAMED clinician on close. Unwired ⇒ a named third party is 404 (fail closed).
    @Optional() private readonly userRoleAssignmentRepository?: UserRoleAssignmentRepository,
    @Optional() private readonly userDepartmentRepository?: UserDepartmentRepository,
    @Optional() private readonly userRepository?: UserRepository,
    // TASK-1094 (owner): consent is recorded PER ENCOUNTER, at the start that begins it.
    @Optional() @Inject(IConsentGrantService) private readonly consentGrantService?: IConsentGrantService,
    // TASK-1101 (AC-4) — a MANUAL-mode stop settles IDLE + TRANSCRIPT_READY ("transcript ready, no
    // note yet"). Unwired ⇒ the pre-1101 restore (no reason).
    @Optional() @Inject(ISummaryTriggerService) private readonly summaryTrigger?: Pick<ISummaryTriggerService, 'isManual'>,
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

    consultation = await this.appendStagedEncounter(consultation);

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
    }
    if (changed && from === ConsultationStatus.PAUSED) {
      await this.sendControl(await this.liveBoundSessions(consultation), 'resume', consultationId);
    }
    // Each stamp never throws, and the members' rows are independent.
    await Promise.all(sessionIds.map((sessionId) => this.stampRecordingOffset(consultation, sessionId)));
    await this.stampEncounterRecordingStart(consultation);
    if (sessionIds.length > 0 && options.supersedeByDurableBinding) {
      await this.supersedeByDurableBinding(consultation, sessionIds, options.captureGroup);
    }
    if (changed) {
      await this.events.publish(current, 'started');
    }
    if (!grouped) return toCaptureState(current, options.sttSessionId);
    return { ...toCaptureState(current), sessionIds, captureGroupId: options.captureGroup?.captureGroupId };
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
  private async appendStagedEncounter(consultation: ConsultationEntity): Promise<ConsultationEntity> {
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
      await this.events.publish(started.consultation, 'encounter_appended');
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
    await this.events.publish(current, 'paused', options.noticeId ? { noticeId: options.noticeId } : {});
    return toCaptureState(current);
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
  async stop(consultationId: string, options: { waitForFinal?: boolean } = {}): Promise<StopResult> {
    const consultation = await this.load(consultationId);
    if (consultation.status === ConsultationStatus.STOPPED) {
      const finalizing = consultation.processing === ConsultationProcessing.FINALIZING_TRANSCRIPT;
      return this.stopResult(consultation, finalizing ? 'pending' : 'complete', consultation.processing);
    }

    applyLifecycleTransition(consultation, ConsultationStatus.STOPPED, this.actor(), 'stop');
    const previous =
      consultation.processing === ConsultationProcessing.FINALIZING_TRANSCRIPT ? (consultation.processingPrior ?? null) : consultation.processing;
    // Only work still in flight survives a stop. A note outcome (AWAITING_REVIEW, FAILED, IDLE +
    // NOTE_READY) belongs to the speech before this recording: restoring it would present the
    // previous encounter's note as current until the re-finalisation moves processing on.
    const prior = previous !== null && IN_FLIGHT_PROCESSING.has(previous) ? previous : null;
    consultation.setProcessing(ConsultationProcessing.FINALIZING_TRANSCRIPT);
    consultation.processingPrior = prior;
    const stopped = await this.persist(consultation, consultation.version);
    // The encounter's speech has ended: a later re-visit `open` (no new ref) appends the next
    // encounter. `start` from STOPPED re-opens this one.
    await this.endCurrentEncounter(stopped);
    await this.events.publish(stopped, 'stopped');

    const sessions = await this.liveBoundSessions(consultation);
    await this.sendControl(sessions, 'finalize', consultationId);

    let state: 'complete' | 'pending';
    if (sessions.length === 0) {
      state = 'complete';
    } else if (options.waitForFinal === false || !this.transcriptRecord) {
      state = 'pending';
    } else {
      const timeoutMs = (await this.finalTranscriptTimeoutSeconds(consultation)) * 1000;
      state = await this.transcriptRecord.awaitFinal(consultationId, sessions, timeoutMs);
    }

    if (state === 'pending') {
      return this.stopResult(stopped, 'pending', ConsultationProcessing.FINALIZING_TRANSCRIPT);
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
    await this.events.publish(this.subject(stopped, { processing: restored, processingReason: restoredReason }), 'transcript_final');
    return this.stopResult(stopped, 'complete', restored);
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

  approve(consultationId: string, options: ApproveOptions): Promise<ConsultationResponse> {
    return this.approvals.approve(consultationId, options);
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
    await this.endCurrentEncounter(closed, closed.closedAt ?? undefined);
    await this.appendCloseAudit(closed, actor, attribution?.submittedBy ?? null);
    await this.events.publish(closed, 'closed', { userId: actor });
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
      if (!id || started.has(id) || superseding.has(id)) continue;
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
      const event: SttSessionSupersededEvent = {
        tenantId: consultation.tenantId,
        consultationId: consultation.id,
        supersededSessionId,
        supersedingSessionId: superseding.get(supersededSessionId) as string,
      };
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
