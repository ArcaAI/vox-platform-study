import { randomUUID } from 'node:crypto';
import { HttpException, Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  ConsultationProcessing,
  ConsultationRepository,
  ContextItemRepository,
  DnaHouseStyleRepository,
  DnaWritingStyleReportRepository,
} from '@arcaai/domains';
import { createWorkerSession } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { SecretsService } from '../../baseServices/_meta/secrets';
import { IRedisCacheService } from '../../baseServices/redis';
import { ConfigResolver } from '../../config-resolver';
import { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import {
  CONSULTATION_NOTE_REQUEST_FINAL_WAIT_KEY,
  resolveNoteRequestFinalWaitSeconds,
} from '../../settings-registry/descriptors/consultation-note-request.descriptors';
import { IConsultationJobService } from '../jobs/consultation-job.service';
import { isGuardrailHoldReason } from '@arcaai/types';
import {
  ConsultationPipelineEvent,
  type EncounterStoppedPayload,
  type LifecycleChangedPayload,
  type TranscriptionCreatedPayload,
} from '../events/consultation.events';
import { governingRunOf, readGoverningEngineMarker, tenantWorkflowGoverns } from '../governing-engine';
import { NOTE_READY_REASON } from '../lifecycle/legacy-status-projection';
import { HarnessGatewayService } from '../harness/harness-gateway.service';
import { HarnessInternalService } from '../harness/harness-internal.service';
import { IConsultationLifecycleGate, IConsultationLifecycleGateToken } from '../lifecycle/IConsultationLifecycleService';
import { NOTE_INPUT_EXCEEDS_CONTEXT, SAFETY_CHECK_UNAVAILABLE, type NotePlanRef } from '../note-composition/note-plan.types';
import {
  NOTE_REFINALIZE_CLAIM_TTL_SECONDS,
  NOTE_REFINALIZE_FAILED,
  NOTE_REQUEST_NOT_RUN,
  PENDING_NOTE_REQUEST_DUE_KEY,
  PENDING_NOTE_REQUEST_LAYOUTS,
  type PendingNoteRequestKeys,
  classifySessionFinal,
  noteBeforeFinalKey,
  noteRefinalizeClaimKey,
  pendingNoteRequestJobsKey,
  pendingNoteRequestKey,
  refinalizeStateKey,
  transcriptFinalPending,
  type SessionFinalKind,
} from './encounter-refinalize';
import { IWritingStyleResolutionService } from '../../personalization/contracts';
import { IConsultationWorkflowDispatchService } from './IConsultationWorkflowDispatchService';
import { ISummaryTriggerService, REFINALIZE_MANUAL_TRIGGER_REASON } from '../summary-trigger/summary-trigger';
import { rebuildAuthoredContext, resolveHarnessRedactionRules } from './refinalize-start-context';

export type RefinalizeLane = 'governed' | 'harness-doc';

/**
 * - `not-refinalize` — not a re-finalisation (see `classifySessionFinal`); the caller's usual path applies.
 * - `started` — this call started the note generation; `jobId` is the harness-doc job id, or the
 *   superseding governing run id.
 * - `coalesced` — a generation for the same transcript state is already claimed; nothing started.
 * - `failed` — nothing is running; processing is FAILED with `reason`.
 */
export type RefinalizeOutcome =
  | { kind: 'not-refinalize'; reason: Exclude<SessionFinalKind, 'refinalize'> | 'not-found' | typeof REFINALIZE_MANUAL_TRIGGER_REASON }
  | { kind: 'started' | 'coalesced'; lane: RefinalizeLane; jobId: string | null }
  | { kind: 'failed'; lane: RefinalizeLane; reason: string };

interface RefinalizeClaim {
  lane: RefinalizeLane;
  jobId: string | null;
}

interface RefinalizeInput {
  consultationId: string;
  tenantId: string;
  userId?: string;
  trigger: 'stop' | 'explicit';
  /** `stop`: the FULL_TRANSCRIPT item the session final rebuilt. */
  contextItemId?: string;
  /** `explicit`: the job id the caller already minted and will hand back. */
  jobId?: string;
  /**
   * `explicit`: regenerate only these sections — a `section_regen` plan on the harness-doc lane; on the
   * governed lane the superseding run's marker names them and its live handoff composes that plan.
   */
  sectionKeys?: readonly string[];
  /** BUG-412 — a waiting note request being run now (it already waited; it is never recorded again). */
  resumed?: boolean;
}

/** Composer refusals that fail the note path closed (never a run over truncated input). */
const PLAN_FAIL_CLOSED_CODES: ReadonlySet<string> = new Set([
  NOTE_INPUT_EXCEEDS_CONTEXT,
  'NOTE_MODEL_CONTEXT_UNDECLARED',
  // TASK-1092 D1 — the guardrail judge unavailable for longer than the governed bound.
  SAFETY_CHECK_UNAVAILABLE,
]);
/** Section-regenerate refusals: the target cannot be served, so the request fails — never widened to the whole note. */
const SECTION_REQUEST_REFUSALS: ReadonlySet<string> = new Set(['NOTE_SECTION_UNKNOWN', 'NOTE_SECTION_REGEN_NO_DRAFT']);

/**
 * Re-finalises a consultation's note after every stop that adds speech to it (encounter 2 and
 * later, or the same encounter recorded again) — once, over the WHOLE consultation, on both lanes:
 *
 *  - **governed** — the governing run is SUPERSEDED (`supersedeGoverningRun`). The fresh
 *    run's finalizer reads the live handoff, whose note plan is composed for the current transcript.
 *    Never the default engine.
 *  - **harness-doc** — one start with `supersede: true` (the earlier run is parked at its review gate
 *    and would otherwise answer `already_running`), carrying the note plan composed here.
 *
 * ## Why exactly once
 *
 * The transcript state is the FULL_TRANSCRIPT item at its current version. A Redis `SET NX` claim on
 * (consultation, state) decides who generates: the session-final event (`stop`) or an explicit
 * `summary/async` arriving before it — the other coalesces onto the claimant's job. A stop retry
 * (a no-op on a STOPPED consultation) writes no new version, so it claims nothing new. The governed
 * supersede is additionally idempotent on its trigger id (the marker compare-and-set), so even a
 * Redis outage cannot start two governing runs for one state. An explicit request on a state whose note is already written (not
 * SUMMARIZING) is a real regenerate.
 *
 * Processing: SUMMARIZING when the generation starts, then the note writer moves it to
 * IDLE + NOTE_READY (or AWAITING_REVIEW); a start that fails is FAILED with a reason.
 */
@Injectable()
export class EncounterRefinalizeService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EncounterRefinalizeService.name);
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;

  constructor(
    private readonly consultationRepository: ConsultationRepository,
    private readonly contextItemRepository: ContextItemRepository,
    private readonly harnessGateway: HarnessGatewayService,
    private readonly cls: ClsService<IActiveUserContext>,
    // Same module (`HarnessInternalServiceModule`); composes the plan the harness-doc run executes.
    @Optional() @Inject(HarnessInternalService) private readonly composer?: Pick<HarnessInternalService, 'composeNotePlan'>,
    @Optional()
    @Inject(IConsultationWorkflowDispatchService)
    private readonly dispatch?: Pick<IConsultationWorkflowDispatchService, 'supersedeGoverningRun'>,
    // The claim store. Unwired ⇒ every call claims (the governed marker still dedupes).
    @Optional() @Inject(IRedisCacheService) private readonly redis?: Pick<IRedisCacheService, 'eval' | 'get' | 'del'>,
    @Optional() @Inject(IConsultationLifecycleGateToken) private readonly lifecycleGate?: Pick<IConsultationLifecycleGate, 'setProcessing'>,
    @Optional() @Inject(ConfigResolver) private readonly configResolver?: ConfigResolver,
    @Optional() @Inject(DnaWritingStyleReportRepository) private readonly dnaReportRepository?: DnaWritingStyleReportRepository,
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
    // TASK-1102 AC-9 — the redaction rules come from the same tier-chain profile as the prompt's style.
    @Optional()
    @Inject(IWritingStyleResolutionService)
    private readonly writingStyles?: Pick<IWritingStyleResolutionService, 'resolveWritingStyle'>,
    @Optional() @Inject(DnaHouseStyleRepository) private readonly houseStyleRepository?: DnaHouseStyleRepository,
    // BUG-412 — the bounded wait of a note request that arrived before its session final.
    @Optional()
    @Inject(EffectiveSettingsService)
    private readonly effectiveSettings?: Pick<EffectiveSettingsService, 'resolveEffective'>,
    // BUG-412 — settles the job of a waiting note request that could not run (never RUNNING forever).
    @Optional() @Inject(IConsultationJobService) private readonly jobs?: Pick<IConsultationJobService, 'notifyFailed'>,
    // TASK-1101 (AC-4/AC-6) — MANUAL mode: a stop re-finalises nothing; an explicit request releases the
    // held governing run (or the run that supersedes it). Unwired ⇒ the pre-1101 auto_on_stop behaviour.
    @Optional()
    @Inject(ISummaryTriggerService)
    private readonly summaryTrigger?: Pick<ISummaryTriggerService, 'isManual' | 'release'>,
  ) {}

  /** BUG-412 — every replica sweeps the waiting note requests; taking one is atomic, so each runs once. */
  onModuleInit(): void {
    if (!this.redis) return;
    this.sweepTimer = setInterval(() => void this.sweepPendingNoteRequests(), PENDING_NOTE_REQUEST_SWEEP_MS);
    this.sweepTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
  }

  /** The stop trigger: a session final folded new speech into the FULL_TRANSCRIPT. */
  @OnEvent(ConsultationPipelineEvent.TranscriptionCreated, { async: true })
  async onTranscriptionCreated(payload: TranscriptionCreatedPayload): Promise<RefinalizeOutcome> {
    if (!payload.tenantId) return { kind: 'not-refinalize', reason: 'not-found' };
    return this.cls.run(async () => {
      this.cls.set('tenantId', payload.tenantId);
      this.cls.set('user', createWorkerSession({ userId: payload.userId, tenantId: payload.tenantId, kind: 'transcription-created-event' }));
      try {
        const outcome = await this.refinalize({
          consultationId: payload.consultationId,
          tenantId: payload.tenantId,
          userId: payload.userId,
          trigger: 'stop',
          contextItemId: payload.contextItemId,
        });
        // BUG-412 — after the stop's own decision, so a note request that waited for this final
        // joins a generation the final just started instead of starting a second one.
        await this.runPendingOnFinal(payload.consultationId, payload.tenantId);
        return outcome;
      } catch (error) {
        this.logger.error({
          message: 'Encounter re-finalisation check failed — the note was not re-generated for this stop',
          consultationId: payload.consultationId,
          error: error instanceof Error ? error.message : String(error),
        });
        return { kind: 'not-refinalize', reason: 'not-found' };
      }
    });
  }

  /**
   * The stop announced the encounter. A session final that landed BEFORE the stop (the client
   * closed its STT session first) found the consultation still capturing and reported nothing, and
   * the stop then restored IDLE: the governed encounter-1 note is reported here instead, under the
   * same rule. A governed re-finalisation that early final could not start is started here — only
   * for the transcript version that final recorded (`earlyFinalKey`), through the same claim and
   * supersede marker, so a stop with no new transcript since the last re-finalisation does nothing.
   */
  @OnEvent(ConsultationPipelineEvent.EncounterStopped, { async: true })
  async onEncounterStopped(payload: EncounterStoppedPayload): Promise<void> {
    if (!payload.tenantId) return;
    await this.cls.run(async () => {
      this.cls.set('tenantId', payload.tenantId);
      this.cls.set('user', createWorkerSession({ userId: payload.userId, tenantId: payload.tenantId, kind: 'encounter-stopped-event' }));
      try {
        const consultation = await this.consultationRepository.findByIdOrNull(payload.consultationId);
        if (!consultation || consultation.tenantId !== payload.tenantId) return;
        // TASK-1101 — manual mode: the stop writes no note, so nothing is reported or started here.
        if (await this.isManual(consultation)) return;
        const found = await this.contextItemRepository.findFullTranscript(consultation.id);
        const item = found && found.consultationId === consultation.id ? found : null;
        await this.markGovernedFirstSummarizing(consultation, item);
        if (item && (await this.takeEarlyFinal(consultation.id, refinalizeStateKey(item)))) {
          await this.refinalize({
            consultationId: consultation.id,
            tenantId: payload.tenantId,
            userId: payload.userId,
            trigger: 'stop',
            contextItemId: item.id,
          });
        }
      } catch (error) {
        this.logger.warn({
          message: 'Governed encounter-1 note could not be reported at the stop (best-effort)',
          consultationId: payload.consultationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }

  /**
   * TASK-1092 N4 — a note was written (processing settled on IDLE + NOTE_READY, or AWAITING_REVIEW
   * outside a guardrail hold): run the section regenerate that joined the stop, once the stop's final
   * has folded. Before that it stays queued — the stop's whole-note run still has to happen first.
   */
  @OnEvent(ConsultationPipelineEvent.LifecycleChanged, { async: true })
  async onLifecycleChanged(payload: LifecycleChangedPayload): Promise<void> {
    const event = payload?.event;
    if (!payload?.tenantId || !event) return;
    const written =
      (event.processing === ConsultationProcessing.IDLE && event.processingReason === NOTE_READY_REASON) ||
      (event.processing === ConsultationProcessing.AWAITING_REVIEW && !isGuardrailHoldReason(event.processingReason));
    if (!written || !this.redis) return;
    await this.cls.run(async () => {
      this.cls.set('tenantId', payload.tenantId);
      this.cls.set('user', createWorkerSession({ userId: payload.userId, tenantId: payload.tenantId, kind: 'note-written-event' }));
      try {
        const raw = await this.redis!.get(pendingSectionKey(payload.consultationId));
        if (!raw) return;
        const consultation = await this.consultationRepository.findByIdOrNull(payload.consultationId);
        if (!consultation || consultation.tenantId !== payload.tenantId) return;
        const found = await this.contextItemRepository.findFullTranscript(consultation.id);
        const item = found && found.consultationId === consultation.id ? found : null;
        if (transcriptFinalPending(consultation, item)) return;
        await this.redis!.del(pendingSectionKey(consultation.id));
        const queued = JSON.parse(raw) as QueuedSectionRegenerate;
        this.logger.log({
          message: 'Running the section regenerate that joined the stop — the stop’s note is written',
          consultationId: consultation.id,
          sectionKeys: queued.sectionKeys,
        });
        await this.refinalize({
          consultationId: consultation.id,
          tenantId: payload.tenantId,
          userId: queued.userId,
          trigger: 'explicit',
          jobId: queued.jobId,
          sectionKeys: queued.sectionKeys,
        });
      } catch (error) {
        this.logger.warn({
          message: 'Queued section regenerate could not be run after the stop’s note (best-effort)',
          consultationId: payload.consultationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }

  /**
   * An explicit note request (`POST :id/summary/async`). `not-refinalize` ⇒ the caller's usual
   * path; otherwise this service started, joined or failed the generation and the caller hands
   * back `jobId` (its own `jobId` when `null`).
   */
  onExplicitRequest(input: {
    consultationId: string;
    tenantId: string;
    userId?: string;
    jobId: string;
    sectionKeys?: readonly string[];
  }): Promise<RefinalizeOutcome> {
    return this.refinalize({ ...input, trigger: 'explicit' });
  }

  private async refinalize(input: RefinalizeInput): Promise<RefinalizeOutcome> {
    const consultation = await this.consultationRepository.findByIdOrNull(input.consultationId);
    if (!consultation || consultation.tenantId !== input.tenantId) return { kind: 'not-refinalize', reason: 'not-found' };
    // TASK-1101 (AC-4) — manual mode: a stop finalises the transcript only. Decided before the governed
    // SUMMARIZING mark, the early-final record and the claim, so the request that follows owns the state.
    const manual = await this.isManual(consultation);
    if (manual && input.trigger === 'stop') {
      this.logger.log({ message: 'Manual summary trigger — the stop starts no note', consultationId: consultation.id });
      return { kind: 'not-refinalize', reason: REFINALIZE_MANUAL_TRIGGER_REASON };
    }

    const found =
      input.trigger === 'stop'
        ? input.contextItemId
          ? await this.contextItemRepository.findByIdOrNull(input.contextItemId)
          : null
        : await this.contextItemRepository.findFullTranscript(consultation.id);
    const item = found && found.consultationId === consultation.id ? found : null;
    const kind = classifySessionFinal({ status: String(consultation.status), currentEncounterSeq: consultation.currentEncounterSeq }, item);
    // An explicit request that arrives before the stop's session final folded the new speech in
    // would generate for a transcript state that is about to change (and the stop then generates
    // again). It waits for that final instead.
    // TASK-1101 (W1 review) — in manual mode a stop still FINALIZING_TRANSCRIPT waits too, even when
    // the segment counts read as folded: a release names ONE transcript state, and the late final
    // rebuilds FULL_TRANSCRIPT as a new version the release would not match (the run stays held while
    // processing says SUMMARIZING). Recorded, it runs on the state the final writes.
    const awaitingStopFinal = manual && !input.resumed && consultation.processing === ConsultationProcessing.FINALIZING_TRANSCRIPT;
    if (
      input.trigger === 'explicit' &&
      String(consultation.status) === 'STOPPED' &&
      (transcriptFinalPending(consultation, item) || awaitingStopFinal)
    ) {
      const pendingLane: RefinalizeLane = tenantWorkflowGoverns(consultation.metadata) ? 'governed' : 'harness-doc';
      // TASK-1092 N4 — the stop re-writes the WHOLE note; a section regenerate is not that. Its target
      // is queued and run, as a section regenerate, once the joined note is written.
      if (input.sectionKeys?.length) {
        const queued = await this.queueSectionRegenerate(consultation.id, input);
        this.logger.log({
          message: queued
            ? 'Section regenerate joins the stop — queued; it runs for its sections once the stop’s note is written'
            : 'Section regenerate joins the stop — it could not be queued; only the stop’s note will be written',
          consultationId: consultation.id,
          lane: pendingLane,
        });
        return { kind: 'coalesced', lane: pendingLane, jobId: null };
      }
      // BUG-412 (OD-1) — the stop path does not always generate (a governing workflow, auto-summary
      // off), so the request is RECORDED and runs exactly once: when the final lands, or on the live
      // segments once its bound passes. Its job is watched and settles with the note that lands.
      const waitSeconds = await this.noteRequestFinalWaitSeconds(consultation);
      if (await this.recordPendingNoteRequest(consultation.id, input, waitSeconds)) {
        this.logger.log({
          message:
            'Note request waits for its session final — it runs once the final folds the new speech in, or on the live segments after the bound',
          consultationId: consultation.id,
          lane: pendingLane,
          waitSeconds,
        });
        return { kind: 'coalesced', lane: pendingLane, jobId: null };
      }
      // Nowhere to record it: run now on the live segments (coverage `unchecked`) rather than drop it.
      return this.runNoteRequestBeforeFinal(consultation, item, input, { supersede: true, finalPending: true });
    }
    // An explicit request on encounter 1: a note being written is joined; a note already written
    // (TASK-1074 — including one parked at its review gate, whose run writes nothing more) is a
    // real regenerate that SUPERSEDES the parked run. On a governed consultation it always belongs
    // to the governing run — the default engine would write a second, ungoverned note beside it.
    let firstRegenerate = false;
    if (input.trigger === 'explicit' && kind === 'first' && item) {
      const first = explicitFirstRequest(consultation);
      // TASK-1101 (AC-6) — manual mode: the open-time governing run is HELD at its live handoff
      // (`SUMMARY_TRIGGER_MANUAL`), not writing. The request releases it for this transcript state.
      if (manual && first.kind === 'join' && first.lane === 'governed' && heldForRequest(consultation)) {
        return this.releaseHeldGoverningRun(consultation, item);
      }
      if (first.kind === 'join') {
        this.logger.log({ message: 'Note request joins the first note still being written', consultationId: consultation.id, lane: first.lane });
        return { kind: 'coalesced', lane: first.lane, jobId: null };
      }
      firstRegenerate = first.kind === 'regenerate';
    }
    // TASK-1092 N3 — the governing run already wrote this encounter's note BEFORE its session final
    // (the stop returned `pending`): the final is not the first note's input any more, it is new
    // speech for a written note. Re-finalise it through the governing graph like any later stop.
    if (
      input.trigger === 'stop' &&
      kind === 'first' &&
      item &&
      tenantWorkflowGoverns(consultation.metadata) &&
      (await this.noteWrittenBeforeFinal(consultation.id, consultation.currentEncounterSeq))
    ) {
      this.logger.log({
        message: 'Late session final on a note written before it — re-finalising the encounter’s note',
        consultationId: consultation.id,
        encounterSeq: consultation.currentEncounterSeq,
      });
      firstRegenerate = true;
    }
    if (input.trigger === 'stop' && !firstRegenerate) await this.markGovernedFirstSummarizing(consultation, item);
    // A governed session final that re-finalises once stopped, ingested while the consultation is
    // still capturing (the client closed its STT session before the stop): the stop starts it.
    if (
      input.trigger === 'stop' &&
      kind === 'not-stopped' &&
      item &&
      tenantWorkflowGoverns(consultation.metadata) &&
      classifySessionFinal({ status: 'STOPPED', currentEncounterSeq: consultation.currentEncounterSeq }, item) === 'refinalize'
    ) {
      await this.recordEarlyFinal(consultation.id, refinalizeStateKey(item));
    }
    if ((kind !== 'refinalize' && !firstRegenerate) || !item) {
      return { kind: 'not-refinalize', reason: kind === 'refinalize' ? 'not-full-transcript' : kind };
    }

    const stateKey = refinalizeStateKey(item);
    const claimKey = noteRefinalizeClaimKey(consultation.id, stateKey);
    const lane: RefinalizeLane = tenantWorkflowGoverns(consultation.metadata) ? 'governed' : 'harness-doc';
    const jobId = lane === 'harness-doc' ? (input.jobId ?? `harness-doc-${randomUUID()}`) : null;

    let regenerate = firstRegenerate;
    if (!(await this.claim(claimKey, { lane, jobId }, true))) {
      const existing = await this.readClaim(claimKey);
      const inFlight = consultation.processing === ConsultationProcessing.SUMMARIZING;
      if (input.trigger === 'stop' || inFlight) {
        // TASK-1092 D3 — a SECTION regenerate that joins a generation already running is not that
        // generation (it rewrites the whole note): its target is queued and runs, as a section
        // regenerate, once the in-flight note is written (the note-ready handler above).
        const queued = input.trigger === 'explicit' && input.sectionKeys?.length ? await this.queueSectionRegenerate(consultation.id, input) : false;
        this.logger.log({
          message: queued
            ? 'Section regenerate joins the generation in flight — queued; it runs for its sections once that note is written'
            : 'Note re-finalisation coalesced onto the generation already claimed for this transcript',
          consultationId: consultation.id,
          stateKey,
          trigger: input.trigger,
        });
        return { kind: 'coalesced', lane: existing?.lane ?? lane, jobId: existing?.jobId ?? null };
      }
      // The note for this state is written: an explicit request is a real regenerate.
      regenerate = true;
      await this.claim(claimKey, { lane, jobId }, false);
    } else if (input.trigger === 'explicit' && lane === 'governed' && supersededFor(consultation.metadata, stateKey)) {
      // The claim is gone (TTL, Redis) but the marker says this state was already re-finalised: a
      // plain trigger id would read as that stop's duplicate and start nothing (TASK-1074).
      regenerate = true;
    }

    const ctx = { consultation, item, stateKey, claimKey, input, regenerate };
    if (lane === 'governed') return this.refinalizeGoverned({ ...ctx, releaseRun: manual });
    await this.markSummarizing(consultation);
    return this.refinalizeHarnessDoc({ ...ctx, jobId: jobId! });
  }

  /** TASK-1101 — the consultation's manual summary trigger. Unwired ⇒ false (pre-1101 behaviour). */
  private async isManual(consultation: { tenantId: string; departmentId?: string | null; metadata?: unknown }): Promise<boolean> {
    return this.summaryTrigger ? this.summaryTrigger.isManual(consultation) : false;
  }

  /**
   * TASK-1101 (AC-6, OD-3a) — a manual-mode request for the first note of a governed consultation
   * whose open-time run is still RUNNING: that run is parked at its live handoff, so the request
   * RELEASES it for the current transcript state (and run). The run's next poll ends the handoff and
   * it writes the note; the caller's job is watched (jobId-less governed job) and settles with it.
   * The claim makes a repeat for the same state coalesce; SUMMARIZING says the note is now being written.
   */
  private async releaseHeldGoverningRun(
    consultation: { id: string; metadata?: unknown; processing?: ConsultationProcessing | string | null },
    item: { id: string; currentVersionNumber: number },
  ): Promise<RefinalizeOutcome> {
    const stateKey = refinalizeStateKey(item);
    const runId = readGoverningEngineMarker(consultation.metadata)?.workflowRunId;
    await this.claim(noteRefinalizeClaimKey(consultation.id, stateKey), { lane: 'governed', jobId: null }, false);
    await this.summaryTrigger!.release(consultation.id, { stateKey, ...(runId ? { runId } : {}) });
    await this.setProcessing(consultation.id, ConsultationProcessing.SUMMARIZING);
    this.logger.log({
      message: 'Note request releases the held governing run (manual summary trigger)',
      consultationId: consultation.id,
      stateKey,
      runId,
    });
    return { kind: 'coalesced', lane: 'governed', jobId: null };
  }

  /**
   * The stop of encounter 1 hands the transcript to the governing run, which writes the first note
   * now; processing reports it (the harness settles it like any other note generation). The stop
   * may still hold FINALIZING_TRANSCRIPT while it awaits the final; its restore keeps the
   * SUMMARIZING written here.
   */
  private async markGovernedFirstSummarizing(
    consultation: {
      id: string;
      status: unknown;
      currentEncounterSeq: number;
      processing?: ConsultationProcessing | string | null;
      metadata?: unknown;
    },
    item: { type: string; currentVersionNumber: number } | null,
  ): Promise<void> {
    if (
      item &&
      classifySessionFinal({ status: String(consultation.status), currentEncounterSeq: consultation.currentEncounterSeq }, item) === 'first' &&
      tenantWorkflowGoverns(consultation.metadata) &&
      governingRunOf(consultation.metadata)?.status === 'RUNNING' &&
      (consultation.processing === ConsultationProcessing.IDLE || consultation.processing === ConsultationProcessing.FINALIZING_TRANSCRIPT)
    ) {
      await this.setProcessing(consultation.id, ConsultationProcessing.SUMMARIZING);
    }
  }

  /**
   * SUMMARIZING for a generation this call starts; an attachment in progress keeps its marker.
   * `keepFinalizing` — BUG-412: a note started before its final keeps a stop's FINALIZING_TRANSCRIPT,
   * the note writer's signal that the final is still pending (coverage `unchecked`, TASK-1092 N3).
   */
  private async markSummarizing(
    consultation: { id: string; processing?: ConsultationProcessing | string | null },
    opts: { keepFinalizing?: boolean } = {},
  ): Promise<void> {
    if (opts.keepFinalizing && consultation.processing === ConsultationProcessing.FINALIZING_TRANSCRIPT) return;
    if (consultation.processing !== ConsultationProcessing.PROCESSING_ATTACHMENT) {
      await this.setProcessing(consultation.id, ConsultationProcessing.SUMMARIZING);
    }
  }

  private async refinalizeGoverned(ctx: {
    consultation: { id: string; tenantId: string; processing?: ConsultationProcessing | string | null };
    stateKey: string;
    claimKey: string;
    input: RefinalizeInput;
    regenerate: boolean;
    keepFinalizing?: boolean;
    /** TASK-1101 — manual mode: the superseding run must not be held at its handoff; release it. */
    releaseRun?: boolean;
  }): Promise<RefinalizeOutcome> {
    const { consultation, stateKey, claimKey, input } = ctx;
    if (!this.dispatch?.supersedeGoverningRun) {
      return this.fail(consultation.id, claimKey, 'governed', NOTE_REFINALIZE_FAILED, 'the governing-workflow dispatcher is not wired');
    }
    // A regenerate on the same state needs a trigger id of its own — the marker would read the
    // state's id as "already re-finalised".
    const triggerId = ctx.regenerate ? `refinalize:${stateKey}:${input.jobId ?? randomUUID()}` : `refinalize:${stateKey}`;
    const result = await this.dispatch.supersedeGoverningRun({
      consultationId: consultation.id,
      tenantId: consultation.tenantId,
      userId: input.userId ?? null,
      triggerId,
      authoredContext: await rebuildAuthoredContext(this.contextItemRepository, this.secretsService, consultation.id),
      // TASK-1079 r14 — a section regenerate rewrites only these sections; the rest are preserved.
      ...(input.sectionKeys?.length ? { sectionKeys: [...input.sectionKeys] } : {}),
    });
    // Only a superseding run reports SUMMARIZING: a duplicate starts nothing that would settle it.
    if (result.superseded) {
      if (ctx.releaseRun && result.runId) await this.summaryTrigger?.release(consultation.id, { stateKey, runId: result.runId });
      await this.markSummarizing(consultation, { keepFinalizing: ctx.keepFinalizing });
      await this.claim(claimKey, { lane: 'governed', jobId: result.runId }, false);
      this.logger.log({
        message: 'Stop re-finalises the governed note over the whole consultation (governing run superseded)',
        consultationId: consultation.id,
        stateKey,
        runId: result.runId,
        supersededRunId: result.supersededRunId,
      });
      return { kind: 'started', lane: 'governed', jobId: result.runId };
    }
    if (result.skippedReason === 'duplicate') return { kind: 'coalesced', lane: 'governed', jobId: result.runId };
    return this.fail(
      consultation.id,
      claimKey,
      'governed',
      NOTE_REFINALIZE_FAILED,
      `governing run not superseded (${result.skippedReason ?? 'unknown'})`,
    );
  }

  private async refinalizeHarnessDoc(ctx: {
    consultation: { id: string; tenantId: string; patientId?: string | null; doctorId?: string | null; departmentId?: string | null };
    /** `null` — BUG-412: no FULL_TRANSCRIPT yet; the run is composed from the live segments. */
    item: { id: string; content?: string | null } | null;
    stateKey: string;
    claimKey: string;
    input: RefinalizeInput;
    jobId: string;
    /** `false` — BUG-412: a first note's plain start, which leaves an auto-pipeline run of the same final alone. */
    supersede?: boolean;
  }): Promise<RefinalizeOutcome> {
    const { consultation, item, stateKey, claimKey, input, jobId } = ctx;
    const supersede = ctx.supersede ?? true;
    const sectionKeys = input.sectionKeys?.length ? [...input.sectionKeys] : undefined;

    let notePlanRef: NotePlanRef | undefined;
    if (this.composer) {
      try {
        notePlanRef = (
          await this.composer.composeNotePlan(consultation.id, {
            tenantId: consultation.tenantId,
            userId: input.userId,
            ...(sectionKeys ? { mode: 'section_regen' as const, sectionKeys } : { mode: 'final' as const }),
          })
        ).notePlanRef;
      } catch (error) {
        const code = refusalCode(error);
        if (code && (PLAN_FAIL_CLOSED_CODES.has(code) || (sectionKeys && SECTION_REQUEST_REFUSALS.has(code)))) {
          return this.fail(consultation.id, claimKey, 'harness-doc', code, 'note plan refused');
        }
        // Same posture as the auto-pipeline: start without a plan; the run's assemble composes or refuses.
        this.logger.warn({
          message: 'Note plan could not be composed for the re-finalisation — starting without a plan',
          consultationId: consultation.id,
          code,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const redactionRules = await resolveHarnessRedactionRules(
      {
        configResolver: this.configResolver,
        writingStyles: this.writingStyles,
        dnaReportRepository: this.dnaReportRepository,
        houseStyleRepository: this.houseStyleRepository,
        secretsService: this.secretsService,
      },
      consultation,
    );
    try {
      await this.harnessGateway.start(consultation.id, {
        tenantId: consultation.tenantId,
        userId: input.userId,
        jobId,
        correlationId: jobId,
        contextItemId: item?.id,
        transcriptText: item?.content ?? undefined,
        redactionRules,
        externalPatientId: consultation.patientId ?? undefined,
        ...(supersede ? { supersede: true } : {}),
        ...(notePlanRef ? { notePlanRef } : {}),
      });
    } catch (error) {
      return this.fail(consultation.id, claimKey, 'harness-doc', NOTE_REFINALIZE_FAILED, error instanceof Error ? error.message : String(error));
    }
    this.logger.log({
      message: 'Stop re-finalises the note over the whole consultation (harness-doc run superseded)',
      consultationId: consultation.id,
      stateKey,
      jobId,
      trigger: input.trigger,
    });
    return { kind: 'started', lane: 'harness-doc', jobId };
  }

  /** Release the claim (a retry may try again) and make the failure visible on processing. */
  private async fail(consultationId: string, claimKey: string, lane: RefinalizeLane, reason: string, detail: string): Promise<RefinalizeOutcome> {
    // `detail` may carry a downstream message: logged here, never persisted on the row.
    this.logger.error({
      message: 'Note re-finalisation not started — the note still covers only the earlier recordings',
      consultationId,
      lane,
      reason,
      detail,
    });
    try {
      await this.redis?.del(claimKey);
    } catch {
      // swallow-ok: the claim expires on its own (TTL); only a same-state retry waits for it.
    }
    await this.setProcessing(consultationId, ConsultationProcessing.FAILED, reason);
    return { kind: 'failed', lane, reason };
  }

  private async setProcessing(consultationId: string, processing: ConsultationProcessing, reason?: string): Promise<void> {
    if (!this.lifecycleGate) return;
    try {
      if (reason === undefined) await this.lifecycleGate.setProcessing(consultationId, processing);
      else await this.lifecycleGate.setProcessing(consultationId, processing, reason);
    } catch (error) {
      this.logger.warn({
        message: 'Consultation processing could not be updated for the note re-finalisation (best-effort)',
        consultationId,
        processing,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * BUG-412 — the session final for a consultation with a waiting note request landed. Once the
   * final has folded all the speech in, the request is TAKEN (atomically: one runner) and run.
   */
  private async runPendingOnFinal(consultationId: string, tenantId: string): Promise<void> {
    if (!this.redis) return;
    try {
      if (!(await this.hasPendingNoteRequest(consultationId))) return;
      const consultation = await this.consultationRepository.findByIdOrNull(consultationId);
      if (!consultation || consultation.tenantId !== tenantId) return;
      const found = await this.contextItemRepository.findFullTranscript(consultation.id);
      const item = found && found.consultationId === consultation.id ? found : null;
      // A final that has not folded all the speech yet (another session still to come): keep waiting.
      if (transcriptFinalPending(consultation, item)) return;
      const request = await this.takePendingNoteRequest(consultationId);
      if (request) await this.runPendingNoteRequest(request);
    } catch (error) {
      this.logger.warn({
        message: 'Waiting note request could not be checked at the session final — the bounded sweep runs it',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * BUG-412 — run the waiting note requests whose bound has passed (the final never arrived, e.g.
   * a dropped STT session). Each is taken atomically, so a replica, a late final and a repeat sweep
   * never run one twice. Returns how many ran.
   */
  async sweepPendingNoteRequests(now: number = Date.now()): Promise<number> {
    if (!this.redis || this.sweeping) return 0;
    this.sweeping = true;
    let ran = 0;
    try {
      // W5b layout first, then W5B-LEGACY-KEYS (requests waiting at the deploy).
      for (const layout of PENDING_NOTE_REQUEST_LAYOUTS) {
        const due = await this.redis.eval(DUE_SCRIPT, 1, layout.due, now, PENDING_NOTE_REQUEST_SWEEP_BATCH);
        for (const consultationId of Array.isArray(due) ? due.map(String) : []) {
          const request = await this.takePendingNoteRequestIn(layout, consultationId);
          if (!request) continue;
          ran += 1;
          await this.runPendingNoteRequest(request);
        }
      }
    } catch (error) {
      this.logger.warn({
        message: 'Waiting note requests could not be swept (best-effort; the next sweep retries)',
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.sweeping = false;
    }
    return ran;
  }

  /** BUG-412 — run one taken request; whatever cannot run settles its job FAILED by name. */
  private async runPendingNoteRequest(request: PendingNoteRequest): Promise<void> {
    await this.cls.run(async () => {
      this.cls.set('tenantId', request.tenantId);
      this.cls.set('user', createWorkerSession({ userId: request.userId, tenantId: request.tenantId, kind: 'pending-note-request' }));
      let outcome: RefinalizeOutcome;
      try {
        outcome = await this.resumeNoteRequest(request);
      } catch (error) {
        this.logger.error({
          message: 'Waiting note request failed to run',
          consultationId: request.consultationId,
          jobId: request.jobId,
          error: error instanceof Error ? error.message : String(error),
        });
        outcome = { kind: 'failed', lane: 'harness-doc', reason: NOTE_REQUEST_NOT_RUN };
      }
      // Every Generate that joined the waiting request handed its client a job: settle them all.
      const jobIds = [...new Set([request.jobId, ...(request.joinedJobIds ?? [])])];
      if (outcome.kind === 'failed') for (const jobId of jobIds) await this.failNoteJob(jobId, outcome.reason);
      if (outcome.kind === 'not-refinalize') {
        this.logger.warn({
          message: 'Waiting note request not run — the consultation can no longer take it',
          consultationId: request.consultationId,
          jobIds,
          reason: outcome.reason,
        });
        for (const jobId of jobIds) await this.failNoteJob(jobId, NOTE_REQUEST_NOT_RUN);
      }
    });
  }

  /**
   * BUG-412 — what a waiting request does now:
   *  - the final is in — exactly what a Generate sent after the final does (`refinalize`), and where
   *    that leaves the start to the caller (no note yet, nothing running), the request's own start;
   *  - the final is still missing past the bound — a generation already in flight is joined (its
   *    note settles the watched job); otherwise it runs on the live segments.
   */
  private async resumeNoteRequest(request: PendingNoteRequest): Promise<RefinalizeOutcome> {
    const consultation = await this.consultationRepository.findByIdOrNull(request.consultationId);
    if (!consultation || consultation.tenantId !== request.tenantId) return { kind: 'not-refinalize', reason: 'not-found' };
    const found = await this.contextItemRepository.findFullTranscript(consultation.id);
    const item = found && found.consultationId === consultation.id ? found : null;
    const input: RefinalizeInput = {
      consultationId: consultation.id,
      tenantId: request.tenantId,
      userId: request.userId,
      trigger: 'explicit',
      jobId: request.jobId,
      resumed: true,
    };
    if (!transcriptFinalPending(consultation, item)) {
      // The stop is still awaiting this final (FINALIZING_TRANSCRIPT) and the final started nothing —
      // a generation it started would read SUMMARIZING by now. The explicit rules would "join" the
      // first note being written, and there is none: start it.
      const kind = classifySessionFinal({ status: String(consultation.status), currentEncounterSeq: consultation.currentEncounterSeq }, item);
      if (kind === 'first' && consultation.processing === ConsultationProcessing.FINALIZING_TRANSCRIPT) {
        return this.runNoteRequestBeforeFinal(consultation, item, input, { supersede: false });
      }
      const outcome = await this.refinalize(input);
      if (outcome.kind !== 'not-refinalize' || (outcome.reason !== 'first' && outcome.reason !== 'not-full-transcript')) return outcome;
      return this.runNoteRequestBeforeFinal(consultation, item, input, { supersede: false });
    }
    if (String(consultation.status) !== 'STOPPED') {
      // Approved / closed (`locked`), or recording again (`not-stopped`): nothing to write a note for now.
      const anyTranscript = { type: 'FULL_TRANSCRIPT', currentVersionNumber: 1 };
      const kind = classifySessionFinal(
        { status: String(consultation.status), currentEncounterSeq: consultation.currentEncounterSeq },
        anyTranscript,
      );
      return { kind: 'not-refinalize', reason: kind === 'refinalize' ? 'not-stopped' : kind };
    }
    const lane: RefinalizeLane = tenantWorkflowGoverns(consultation.metadata) ? 'governed' : 'harness-doc';
    if (consultation.processing === ConsultationProcessing.SUMMARIZING) {
      this.logger.log({
        message: 'Waiting note request past its bound joins the generation in flight',
        consultationId: consultation.id,
        lane,
      });
      return { kind: 'coalesced', lane, jobId: null };
    }
    this.logger.log({
      message: 'Session final not delivered within the bound — the note request runs on the live segments (coverage unchecked)',
      consultationId: consultation.id,
      lane,
      jobId: request.jobId,
    });
    return this.runNoteRequestBeforeFinal(consultation, item, input, { supersede: true, finalPending: true });
  }

  /**
   * BUG-412 — start the note for an explicit request without the explicit-request rules: on the
   * governed lane a superseding run of the governing graph, on the default lane a harness-doc run on
   * the request's own job id. With no FULL_TRANSCRIPT the state is the live segments; the note writer
   * reports a note written before its final as coverage `unchecked` (TASK-1092 N3).
   */
  private async runNoteRequestBeforeFinal(
    consultation: {
      id: string;
      tenantId: string;
      segmentSeqHead?: number | null;
      metadata?: unknown;
      processing?: ConsultationProcessing | string | null;
      patientId?: string | null;
      doctorId?: string | null;
      departmentId?: string | null;
    },
    item: { id: string; currentVersionNumber: number; content?: string | null } | null,
    input: RefinalizeInput,
    /** `finalPending` — the final has not folded the speech in: keep a stop's FINALIZING_TRANSCRIPT. */
    opts: { supersede: boolean; finalPending?: boolean },
  ): Promise<RefinalizeOutcome> {
    const lane: RefinalizeLane = tenantWorkflowGoverns(consultation.metadata) ? 'governed' : 'harness-doc';
    const stateKey = item ? refinalizeStateKey(item) : `segments:${consultation.segmentSeqHead ?? 0}`;
    const claimKey = noteRefinalizeClaimKey(consultation.id, stateKey);
    if (lane === 'governed') {
      await this.claim(claimKey, { lane, jobId: null }, false);
      // TASK-1101 — manual mode: the superseding run would otherwise be held at its handoff; the
      // request it answers releases it.
      const releaseRun = await this.isManual(consultation);
      return this.refinalizeGoverned({ consultation, stateKey, claimKey, input, regenerate: true, keepFinalizing: opts.finalPending, releaseRun });
    }
    const jobId = input.jobId ?? `harness-doc-${randomUUID()}`;
    await this.claim(claimKey, { lane, jobId }, false);
    await this.markSummarizing(consultation, { keepFinalizing: opts.finalPending });
    return this.refinalizeHarnessDoc({ consultation, item, stateKey, claimKey, input, jobId, supersede: opts.supersede });
  }

  /** BUG-412 — the bounded wait, tenant → SYSTEM → code default; unresolved ⇒ the default (`open-to-default`). */
  private async noteRequestFinalWaitSeconds(consultation: {
    id: string;
    tenantId: string;
    departmentId?: string | null;
    doctorId?: string | null;
  }): Promise<number> {
    let value: unknown;
    try {
      value = (
        await this.effectiveSettings?.resolveEffective(CONSULTATION_NOTE_REQUEST_FINAL_WAIT_KEY, {
          tenantId: consultation.tenantId,
          departmentId: consultation.departmentId ?? null,
          doctorId: consultation.doctorId ?? null,
        })
      )?.value;
    } catch (error) {
      this.logger.warn({
        message: 'Note request wait unresolved — using the default',
        consultationId: consultation.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return resolveNoteRequestFinalWaitSeconds(value);
  }

  /** BUG-412 — record the waiting request (a second one while it waits joins it). `false` ⇒ not recorded. */
  private async recordPendingNoteRequest(consultationId: string, input: RefinalizeInput, waitSeconds: number): Promise<boolean> {
    if (!this.redis || !input.jobId) return false;
    const request: PendingNoteRequest = {
      consultationId,
      tenantId: input.tenantId,
      userId: input.userId,
      jobId: input.jobId,
      deadlineAt: Date.now() + waitSeconds * 1000,
    };
    try {
      await this.redis.eval(
        RECORD_SCRIPT,
        3,
        pendingNoteRequestKey(consultationId),
        PENDING_NOTE_REQUEST_DUE_KEY,
        pendingNoteRequestJobsKey(consultationId),
        JSON.stringify(request),
        NOTE_REFINALIZE_CLAIM_TTL_SECONDS,
        request.deadlineAt,
        consultationId,
        input.jobId,
      );
      return true;
    } catch (error) {
      this.logger.warn({
        message: 'Note request could not be recorded to wait for its session final',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /** BUG-412 — take (read + forget, atomically) the waiting request; `null` when none or unreadable. */
  private async takePendingNoteRequest(consultationId: string): Promise<PendingNoteRequest | null> {
    for (const layout of PENDING_NOTE_REQUEST_LAYOUTS) {
      const request = await this.takePendingNoteRequestIn(layout, consultationId);
      if (request) return request;
    }
    return null;
  }

  /** BUG-412 — is a request waiting (either key layout, W5B-LEGACY-KEYS)? */
  private async hasPendingNoteRequest(consultationId: string): Promise<boolean> {
    for (const layout of PENDING_NOTE_REQUEST_LAYOUTS) {
      if (await this.redis!.get(layout.request(consultationId))) return true;
    }
    return false;
  }

  /** The TAKE in one key layout. Its three keys share one hash tag in the W5b layout (one slot). */
  private async takePendingNoteRequestIn(layout: PendingNoteRequestKeys, consultationId: string): Promise<PendingNoteRequest | null> {
    if (!this.redis) return null;
    const raw = await this.redis.eval(TAKE_SCRIPT, 3, layout.request(consultationId), layout.due, layout.jobs(consultationId), consultationId);
    const [record, joined] = Array.isArray(raw) ? raw : [];
    if (typeof record !== 'string') return null;
    try {
      const parsed = JSON.parse(record) as Partial<PendingNoteRequest>;
      if (typeof parsed?.jobId !== 'string' || typeof parsed.tenantId !== 'string' || parsed.consultationId !== consultationId) return null;
      return { ...(parsed as PendingNoteRequest), joinedJobIds: Array.isArray(joined) ? joined.map(String) : [] };
    } catch {
      return null; // swallow-ok: not a request record — nothing to run
    }
  }

  private async failNoteJob(jobId: string, reason: string): Promise<void> {
    try {
      await this.jobs?.notifyFailed(jobId, reason);
    } catch (error) {
      this.logger.warn({
        message: 'Note job could not be settled FAILED (best-effort)',
        jobId,
        reason,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** TASK-1092 N3 — the note writer's mark: this encounter's note was written before its final. Redis down ⇒ `false`. */
  private async noteWrittenBeforeFinal(consultationId: string, encounterSeq: number): Promise<boolean> {
    if (!this.redis) return false;
    try {
      return Boolean(await this.redis.get(noteBeforeFinalKey(consultationId, encounterSeq)));
    } catch {
      return false;
    }
  }

  /**
   * TASK-1092 N4 — remember a section regenerate that joined a pending stop; a second one while it
   * waits widens the same request (union of sections, latest job). `true` when queued.
   */
  private async queueSectionRegenerate(consultationId: string, input: RefinalizeInput): Promise<boolean> {
    if (!this.redis) return false;
    try {
      const key = pendingSectionKey(consultationId);
      const raw = await this.redis.get(key);
      const prior = raw ? (JSON.parse(raw) as QueuedSectionRegenerate) : null;
      const queued: QueuedSectionRegenerate = {
        sectionKeys: [...new Set([...(prior?.sectionKeys ?? []), ...(input.sectionKeys ?? [])])],
        jobId: input.jobId ?? prior?.jobId,
        userId: input.userId ?? prior?.userId,
      };
      await this.redis.eval(
        "return redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])",
        1,
        key,
        JSON.stringify(queued),
        NOTE_REFINALIZE_CLAIM_TTL_SECONDS,
      );
      return true;
    } catch (error) {
      this.logger.warn({
        message: 'Section regenerate could not be queued behind the stop — only the stop’s whole-note run will happen',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /** Remember the transcript state an early session final could not re-finalise. Best-effort. */
  private async recordEarlyFinal(consultationId: string, stateKey: string): Promise<void> {
    try {
      await this.redis?.eval(
        "return redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])",
        1,
        earlyFinalKey(consultationId),
        stateKey,
        NOTE_REFINALIZE_CLAIM_TTL_SECONDS,
      );
    } catch (error) {
      this.logger.warn({
        message: 'Early session final could not be recorded — the stop will not re-finalise it',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** `true` (and forgotten) when the early session final recorded exactly `stateKey`. Redis down ⇒ `false`. */
  private async takeEarlyFinal(consultationId: string, stateKey: string): Promise<boolean> {
    if (!this.redis) return false;
    try {
      const key = earlyFinalKey(consultationId);
      if ((await this.redis.get(key)) !== stateKey) return false;
      await this.redis.del(key);
      return true;
    } catch {
      return false;
    }
  }

  /** `SET NX` (`onlyIfAbsent`) or plain `SET`, with the claim TTL. `true` when written. Redis down ⇒ `true`. */
  private async claim(key: string, value: RefinalizeClaim, onlyIfAbsent: boolean): Promise<boolean> {
    if (!this.redis) return true;
    const script = onlyIfAbsent
      ? "return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', ARGV[2])"
      : "return redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])";
    try {
      return (await this.redis.eval(script, 1, key, JSON.stringify(value), NOTE_REFINALIZE_CLAIM_TTL_SECONDS)) === 'OK';
    } catch (error) {
      this.logger.warn({
        message: 'Note re-finalisation claim failed — proceeding unclaimed',
        error: error instanceof Error ? error.message : String(error),
      });
      return true;
    }
  }

  private async readClaim(key: string): Promise<RefinalizeClaim | null> {
    try {
      const raw = await this.redis?.get(key);
      return raw ? (JSON.parse(raw) as RefinalizeClaim) : null;
    } catch {
      return null;
    }
  }
}

/**
 * TASK-1074 — what an explicit note request on encounter 1 means:
 *
 *  - `join` — the first note is being written (the stop's final / the auto-pipeline, or the
 *    open-time governing run before it wrote anything): the request settles with it;
 *  - `regenerate` — the note is written (waiting for review, marked ready, or its path failed), or
 *    the governing run ended: supersede the run that wrote it;
 *  - `not-ours` — not governed and no note yet: the seam's usual start applies.
 *
 * A guardrail hold is not a written note: the held generation is joined, never superseded around.
 */
function explicitFirstRequest(consultation: {
  processing?: ConsultationProcessing | string | null;
  processingReason?: string | null;
  metadata?: unknown;
}): { kind: 'join'; lane: RefinalizeLane } | { kind: 'regenerate' | 'not-ours' } {
  const governed = tenantWorkflowGoverns(consultation.metadata);
  const lane: RefinalizeLane = governed ? 'governed' : 'harness-doc';
  const processing = consultation.processing;
  if (processing === ConsultationProcessing.SUMMARIZING || processing === ConsultationProcessing.FINALIZING_TRANSCRIPT) return { kind: 'join', lane };
  const held = processing === ConsultationProcessing.AWAITING_REVIEW && isGuardrailHoldReason(consultation.processingReason);
  if (held) return { kind: 'join', lane };
  const run = governed ? governingRunOf(consultation.metadata, { processing, processingReason: consultation.processingReason }) : null;
  const written =
    processing === ConsultationProcessing.AWAITING_REVIEW ||
    processing === ConsultationProcessing.FAILED ||
    (processing === ConsultationProcessing.IDLE && consultation.processingReason === NOTE_READY_REASON) ||
    run?.waitingOn === 'HUMAN_REVIEW';
  if (written) return { kind: 'regenerate' };
  if (!governed) return { kind: 'not-ours' };
  // The open-time run is still writing the first note: join it rather than supersede it.
  return run?.status === 'RUNNING' ? { kind: 'join', lane } : { kind: 'regenerate' };
}

/**
 * TASK-1101 — a manual-mode governed consultation whose first note is not being written yet: the
 * open-time run is parked at the handoff. SUMMARIZING (already released) and a guardrail hold are joins.
 * A stop still FINALIZING_TRANSCRIPT is not released here: the request waits for its final (W1 review).
 */
function heldForRequest(consultation: { processing?: ConsultationProcessing | string | null }): boolean {
  return consultation.processing === ConsultationProcessing.IDLE;
}

/** `true` when the governing marker records a re-finalisation of exactly this transcript state. */
function supersededFor(metadata: unknown, stateKey: string): boolean {
  const triggerId = readGoverningEngineMarker(metadata)?.supersedeTriggerId;
  const base = `refinalize:${stateKey}`;
  return triggerId === base || (typeof triggerId === 'string' && triggerId.startsWith(`${base}:`));
}

/** TASK-1092 N4 — a section regenerate waiting behind a pending stop. */
interface QueuedSectionRegenerate {
  sectionKeys: string[];
  jobId?: string;
  userId?: string;
}

/** BUG-412 — a note request waiting for its session final (`pendingNoteRequestKey`). */
interface PendingNoteRequest {
  consultationId: string;
  tenantId: string;
  userId?: string;
  /** The job id the client was handed; the run that answers the request settles it. */
  jobId: string;
  /** Epoch ms after which it runs on the live segments. */
  deadlineAt: number;
  /** Every job handed out while it waited (the first one included), read back when it is taken. */
  joinedJobIds?: string[];
}

/** BUG-412 — how often each replica looks for waiting requests past their bound. */
const PENDING_NOTE_REQUEST_SWEEP_MS = 5_000;
const PENDING_NOTE_REQUEST_SWEEP_BATCH = 50;
/** The first request records; a later one while it waits joins it (its job id is kept beside it). */
const RECORD_SCRIPT =
  "redis.call('SADD', KEYS[3], ARGV[5]); redis.call('EXPIRE', KEYS[3], ARGV[2]); " +
  "if redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', ARGV[2]) then redis.call('ZADD', KEYS[2], ARGV[3], ARGV[4]) return 1 end return 0";
/** Read and forget the request and its joined job ids in one step: whoever gets it runs it. */
const TAKE_SCRIPT =
  "local v = redis.call('GET', KEYS[1]); local j = redis.call('SMEMBERS', KEYS[3]); " +
  "redis.call('DEL', KEYS[1], KEYS[3]); redis.call('ZREM', KEYS[2], ARGV[1]); return {v, j}";
const DUE_SCRIPT = "return redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, ARGV[2])";

/** TASK-1092 N4 — where that request waits (one per consultation). */
function pendingSectionKey(consultationId: string): string {
  return `consultation:note-refinalize:pending-section:${consultationId}`;
}

/** The transcript state a governed session final ingested before its stop left for the stop to re-finalise. */
function earlyFinalKey(consultationId: string): string {
  return `consultation:note-refinalize:early-final:${consultationId}`;
}

function refusalCode(error: unknown): string | undefined {
  const body = error instanceof HttpException ? error.getResponse() : null;
  const code = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).code : undefined;
  return typeof code === 'string' ? code : undefined;
}
