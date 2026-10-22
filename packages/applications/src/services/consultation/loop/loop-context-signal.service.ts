import { forwardRef, HttpException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { ConsultationProcessing, ConsultationRepository } from '@arcaai/domains';
import { IActiveUserContext } from '../../../interfaces';
import { IEntitlementsService } from '../../entitlements/IEntitlementsService';
import { TenantSettingsService } from '../../settings-registry/tenant-settings.service';
import { HARNESS_LOOP_EMERGENCY_STOP_KEY } from '../consultation-gates.constants';
import { tenantWorkflowGoverns } from '../governing-engine';
import { ConsultationPipelineEvent, type ContextAddedPayload } from '../events';
import { HarnessGatewayService, type HarnessConsultationEndingSignal, type HarnessLoopCancelSignal } from '../harness/harness-gateway.service';
import { HarnessInternalService } from '../harness/harness-internal.service';
import { IConsultationLifecycleGate, IConsultationLifecycleGateToken } from '../lifecycle/IConsultationLifecycleService';
import { NOTE_INPUT_EXCEEDS_CONTEXT, SAFETY_CHECK_UNAVAILABLE, type NotePlanRef } from '../note-composition/note-plan.types';

/** Composer refusals that fail the note path by name: the loop still ends, with no plan. */
const NOTE_PLAN_FAIL_CLOSED_CODES: ReadonlySet<string> = new Set([
  NOTE_INPUT_EXCEEDS_CONTEXT,
  'NOTE_MODEL_CONTEXT_UNDECLARED',
  // TASK-1092 D1 — the guardrail judge unavailable for longer than the governed bound.
  SAFETY_CHECK_UNAVAILABLE,
]);

/**
 * LoopContextSignalService — the `@OnEvent(ContextAdded)` consumer that
 * signals the `ConsultationLoopWorkflow`, plus the two lifecycle-boundary
 * signal callers (`signalConsultationEnding`, `signalLoopCancel`) that share
 * its exact gating/best-effort posture.
 *
 * Registered alongside `LiveDocumentationService` in
 * `LiveDocumentationServiceModule` — no controller or route change.
 *
 * ─── THE GATE ────────────────────────────────────────────────────
 *
 * The harness agentic loop is CORE BUSINESS and is packaged as a SUBSCRIPTION
 * FEATURE (owner decision, `owner-decisions-2026-08-17.md` §2 row 705). Two
 * different concerns therefore decide whether a signal leaves this service, and
 * conflating them is what the previous single `harness.loop.enabled`
 * kill-switch got wrong:
 *
 *   ELIGIBILITY — commercial, per tenant, resolved from the DATABASE through
 *     `IEntitlementsService.isFeatureEnabled(tenantId, 'agenticLoop')`
 *     (plan matrix ← plan row ← per-tenant override).
 *   EMERGENCY STOP — operational, platform-wide, resolved per signal from the
 *     `harness.loop.emergencyStop` `global-kv` row so an operator can halt a
 *     misbehaving loop with no redeploy.
 *
 *     signals(tenant) ⇔ entitled(tenant) AND NOT emergencyStop
 *
 * The stop can only ever SUBTRACT: engaging it stops an entitled tenant,
 * disengaging it never grants an unentitled one. Read the AND in that order —
 * the stop short-circuits, so an incident costs no entitlement lookups.
 *
 * Three deliberate DENY answers, each fail-closed for a different reason:
 *
 *   • no tenant identity — eligibility that cannot be established is not
 *     eligibility, and `X-Tenant-Id` is mandatory on tenant-scoped work
 *     (`00-project-context.md` §Tenant identity).
 *   • no entitlements resolver wired — a commercial gate that cannot be read
 *     must not hand out the feature.
 *   • the entitlement read THREW — same reasoning. A DB blip degrades the loop
 *     (Layer 1 live documentation is untouched and the consultation is
 *     unaffected); it must not silently grant a paid capability.
 *
 * The `harness.loop.emergencyStop` resolver is `@Optional()`: absent ⇒ NO stop
 * is engaged. That is the correct direction now that the switch is a veto
 * rather than the eligibility source — an unwired resolver must not
 * impersonate an operator pulling the emergency handle.
 *
 * ─── SUBSTRATE EXCLUSIVITY ───────────────────────────────────────
 *
 * A THIRD, orthogonal question joins the two above: is this consultation already
 * governed by a tenant-authored `consultation`-palette graph running on the
 * `WorkflowInterpreter` (Substrate B)? That graph's `consultation.persistDraft`
 * node calls the SAME `persist_draft` activity `HarnessDocWorkflow` (Substrate A)
 * uses, so running both means two uncoordinated writers on one document.
 *
 *     signals(consultation) ⇔ entitled(tenant)
 *                             AND NOT emergencyStop
 *                             AND NOT tenantWorkflowGoverns(consultation)
 *
 * The answer is read from a DURABLE marker written at consultation open, so it
 * survives a restart and holds in any process. Unlike the two gates above, this
 * one fails OPEN — see `standDownForTenantWorkflow` for why the directions differ.
 *
 * ─── IDEMPOTENCE ────────────────────────────────────────────────────────────
 *
 * `OcrEnrichmentProcessor` re-emits `ContextAdded` for the SAME `contextItemId`
 * once OCR text lands, and any other at-least-once redelivery of an IDENTICAL
 * payload must not double-signal the workflow. Tracked by a small bounded
 * in-memory set keyed on `(consultationId, contextItemId, timestamp)` — the
 * same three fields that make two emissions "the same event" rather than "new
 * content arrived" (a re-emit with fresh content carries a new `timestamp`, so
 * it is correctly treated as a NEW signal, not a duplicate).
 */
/** The loop-cancel reason sent when a tenant-authored workflow governs the consultation (TASK-1022). */
export const LOOP_CANCEL_REASON_SUBSTRATE_EXCLUSIVITY = 'substrate-exclusivity';

@Injectable()
export class LoopContextSignalService {
  private readonly logger = new Logger(LoopContextSignalService.name);

  /** Bounded de-dup guard so a long-running consultation can't grow this unbounded. */
  private static readonly MAX_TRACKED = 2000;
  private readonly signalled = new Set<string>();

  /**
   * Bounded, per-consultation cache of the DETERMINATE governing-engine answer
   * `TRANSCRIPT` is on the `ContextAdded` bus, so `handleContextAdded`
   * runs roughly per utterance; without this the gate would add a row read to every
   * one of them. The decision is written ONCE, at open, before the consultation id is
   * returned to the client — but AFTER the open-time context items are emitted, so a
   * signal CAN precede it (TASK-1022, measured). A cached "governed" is therefore final,
   * while a cached "ungoverned" may be stale: the ending and cancel paths re-read past it.
   *
   * INDETERMINATE answers (a throwing read) are deliberately NOT cached: a DB blip
   * must not pin a consultation to the wrong engine for the rest of its life.
   */
  private readonly governedByTenantWorkflow = new Map<string, boolean>();

  constructor(
    private readonly harnessGatewayService: HarnessGatewayService,
    @Optional() @Inject(TenantSettingsService) private readonly tenantSettings?: TenantSettingsService,
    @Optional() @Inject(IEntitlementsService) private readonly entitlements?: IEntitlementsService,
    @Optional() @Inject(ClsService) private readonly clsService?: ClsService<IActiveUserContext>,
    // reads the durable governing-engine marker written at consultation
    // open. `@Optional()` matches this file's existing convention; absent ⇒ the gate is
    // inert and Substrate A runs, which is this gate's declared FAIL-SAFE direction (see
    // `standDownForTenantWorkflow`). `LiveDocumentationServiceModule` — the one module
    // that provides this service — imports `CoreDatabaseModule`, and
    // `substrate-exclusivity.di-wiring.test.ts` pins that so the gate cannot go silently
    // inert the way `IGateEditExemplarRetriever` did.
    @Optional() @Inject(ConsultationRepository) private readonly consultationRepository?: ConsultationRepository,
    // TASK-1045 — composes the note plan the loop's finalize child executes. Optional + trailing
    // like every dependency above it; ABSENT ⇒ the ending signal carries no plan, as before.
    // `forwardRef`: the harness-internal service file reaches this one through barrels.
    @Optional()
    @Inject(forwardRef(() => HarnessInternalService))
    private readonly notePlanComposer?: Pick<HarnessInternalService, 'composeNotePlan'>,
    // TASK-1045 — a plan that cannot be composed fails the consultation's processing by name.
    @Optional() @Inject(IConsultationLifecycleGateToken) private readonly lifecycleGate?: IConsultationLifecycleGate,
  ) {}

  /**
   * The live platform veto. Read PER CALL, never cached on the instance — that
   * is the whole point of the `global-kv` tier: a `GlobalSetting` write
   * publishes on `app-settings:invalidate` and this node's next signal sees the
   * new value.
   *
   * `resolvePlatform` is the platform lane (`maxScope: 'system'`) and is
   * synchronous — it reads the in-memory settings cache and does no I/O, so it
   * is safe on this per-event path. `maxScope: 'system'` also means the tenant
   * lane is never consulted, so a row planted under a customer tenant can never
   * govern this key. A backend error propagates rather than being disguised as
   * the default, exactly as `SettingFailMode` requires.
   */
  private get emergencyStopEngaged(): boolean {
    if (!this.tenantSettings) return false;
    return this.tenantSettings.resolvePlatform<boolean>(HARNESS_LOOP_EMERGENCY_STOP_KEY).value === true;
  }

  /**
   * SUBSTRATE EXCLUSIVITY — `true` when a tenant-authored
   * `consultation`-palette graph already governs this consultation, in which case
   * Substrate A must stand down.
   *
   * ─── WHY A PERSISTED MARKER ─────────────────────────────────────────────────
   *
   * The decision is taken once, at consultation OPEN, by
   * `ConsultationWorkflowDispatchService`. It has to be re-readable on a LATER
   * signal, in ANOTHER process, after a restart — so it is durable state on the
   * consultation row, not a recomputed lookup. It cannot be a `WorkflowRun` query:
   * that table has no consultation linkage to join on (see `governing-engine.ts`).
   *
   * ─── WHY THIS FAILS OPEN WHILE THE ENTITLEMENT GATE FAILS CLOSED ────────────
   *
   * The three DENY answers above are fail-CLOSED because an unresolvable
   * COMMERCIAL gate must not hand out a paid feature — the cost of being wrong is
   * a degraded loop on an unaffected consultation.
   *
   * This gate is the opposite. Being wrong in the "suppress" direction means
   * Substrate A stands down for a consultation Substrate B is NOT actually running,
   * leaving the encounter with NO documentation at all — clinically worse than one
   * documented by the default engine. So an absent marker, a missing row, an
   * unwired repository and a THROWING read are all "Substrate A governs". Only a
   * well-formed, positively-read marker suppresses it.
   *
   * The residual this leaves is bounded and deliberate: if Substrate B genuinely IS
   * running and this read fails, both engines write for that window. That is the
   * lesser of the two harms, and it is the direction the owner brief names.
   */
  private async standDownForTenantWorkflow(consultationId: string, options: { fresh?: boolean } = {}): Promise<boolean> {
    if (!this.consultationRepository) return false;

    // TASK-1022 — only a POSITIVE answer is final. The marker is written once and never removed,
    // but it is written at the END of the open request, AFTER the open-time context items have
    // already been emitted on this bus — so the first read of a governed consultation can
    // legitimately answer "ungoverned". `fresh` re-reads past a cached negative; the ending and
    // cancel paths ask for it, because that is the one decision that must not rest on the race.
    const cached = this.governedByTenantWorkflow.get(consultationId);
    if (cached === true || (cached === false && !options.fresh)) return cached;

    let governs: boolean;
    try {
      const consultation = await this.consultationRepository.findById(consultationId);
      governs = tenantWorkflowGoverns(consultation?.metadata);
    } catch (error) {
      // NOT cached — see the field doc. Retried on the next signal.
      this.logger.warn({
        message: 'Governing-engine marker could not be read — defaulting to the built-in loop so the consultation is still documented',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }

    this.trackGovernance(consultationId, governs);
    if (governs) {
      this.logger.log({
        message: 'Loop signal suppressed — a tenant-authored workflow governs this consultation (substrate exclusivity)',
        consultationId,
      });
    }
    return governs;
  }

  /**
   * The composition rule, in one place: emergency stop first (it short-circuits
   * and costs no I/O), then the tenant's subscription entitlement, then substrate
   * exclusivity.
   *
   * Exclusivity is resolved LAST because it is the only per-CONSULTATION read; the
   * two gates before it are per-platform and per-tenant, so a stopped platform or
   * an unentitled tenant never pays for a row read.
   */
  private async loopAllowedFor(tenantId: string | null | undefined, consultationId: string): Promise<boolean> {
    return (await this.loopGate(tenantId, consultationId)) === 'signal';
  }

  /**
   * The same composition as {@link loopAllowedFor}, keeping the GOVERNED answer distinct from a
   * denial: the ending and cancel paths must act on it (TASK-1022), where a context signal simply
   * stops.
   */
  private async loopGate(
    tenantId: string | null | undefined,
    consultationId: string,
    options: { fresh?: boolean } = {},
  ): Promise<'signal' | 'deny' | 'governed'> {
    if (this.emergencyStopEngaged) return 'deny';

    if (!tenantId) {
      this.logger.warn({
        message: 'Loop signal suppressed — no tenant identity, so the subscription entitlement cannot be resolved',
        consultationId,
      });
      return 'deny';
    }

    if (!this.entitlements) {
      this.logger.warn({
        message: 'Loop signal suppressed — no entitlements resolver wired; a commercial gate fails closed',
        consultationId,
        tenantId,
      });
      return 'deny';
    }

    let entitled: boolean;
    try {
      entitled = await this.entitlements.isFeatureEnabled(tenantId, 'agenticLoop');
    } catch (error) {
      this.logger.error({
        message: 'Loop signal suppressed — the agenticLoop entitlement could not be resolved',
        consultationId,
        tenantId,
        error: error instanceof Error ? error.message : String(error),
      });
      return 'deny';
    }
    if (!entitled) return 'deny';

    return (await this.standDownForTenantWorkflow(consultationId, options)) ? 'governed' : 'signal';
  }

  /** The request tenant, when this call is running inside a CLS-scoped request. */
  private get contextTenantId(): string | null {
    return this.clsService?.get('tenantId') ?? null;
  }

  @OnEvent(ConsultationPipelineEvent.ContextAdded, { async: true })
  async handleContextAdded(payload: ContextAddedPayload): Promise<void> {
    // The event carries its own tenant explicitly — it may be emitted from a
    // background drain with no CLS scope, so never fall back to the ambient one.
    if (!(await this.loopAllowedFor(payload.tenantId, payload.consultationId))) return;

    const key = `${payload.consultationId}:${payload.contextItemId}:${payload.timestamp}`;
    if (this.signalled.has(key)) return;
    this.trackSignalled(key);

    try {
      await this.harnessGatewayService.signalContextAdded(payload.consultationId, {
        tenantId: payload.tenantId,
        contextItemId: payload.contextItemId,
        contextType: payload.contextType,
        subType: payload.subType,
        contentPreview: payload.contentPreview,
        // Payload completeness: kindKey/occurredAt/depth/content.
        kindKey: payload.kindKey,
        occurredAt: payload.timestamp,
        depth: payload.depth ?? 0,
        content: payload.content,
      });
    } catch (error) {
      // Best-effort — never break the context-add path over a loop-signal hiccup.
      this.logger.warn({
        message: 'Failed to signal loop of new context (best-effort)',
        consultationId: payload.consultationId,
        contextItemId: payload.contextItemId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Tell the loop the recording stopped. Same gate + best-effort posture as
   * `handleContextAdded`; the caller (`ConsultationController.stopRecording`)
   * never awaits a failure into a broken response. The tenant comes from CLS —
   * this method is only ever called inside a request scope, and the signal
   * payload has no tenant field of its own.
   */
  async signalConsultationEnding(consultationId: string, payload: HarnessConsultationEndingSignal = {}): Promise<void> {
    const gate = await this.loopGate(this.contextTenantId, consultationId, { fresh: true });
    if (gate === 'governed') {
      // TASK-1022 — the governing run's finalizer is the ONLY writer of this consultation's note.
      // `consultation-ending` would run the loop's ending actions, whose `harness.finalize` starts
      // `HarnessDocWorkflow` — a second writer that replaced the governed note (TASK-1020 replay,
      // run 3). A loop can exist here although the gate stands Substrate A down: the open-time
      // context items are signalled before the governance marker is written. So the loop is
      // CANCELLED (no ending actions) instead of ended; a cancel to no loop is a harmless miss.
      this.logger.log({
        message:
          'Loop consultation-ending NOT sent — a tenant-authored workflow governs this consultation, so the default engine must not finalize a ' +
          'second note. A loop-cancel was sent instead, to stop any loop started before the governance marker was written.',
        consultationId,
      });
      await this.sendLoopCancel(consultationId, { reason: LOOP_CANCEL_REASON_SUBSTRATE_EXCLUSIVITY });
      return;
    }
    if (gate !== 'signal') return;

    const notePlanRef = await this.composeEndingNotePlan(consultationId);
    try {
      await this.harnessGatewayService.signalConsultationEnding(consultationId, notePlanRef ? { ...payload, notePlanRef } : payload);
    } catch (error) {
      this.logger.warn({
        message: 'Failed to signal loop consultation-ending (best-effort)',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * The note plan the loop's finalize child executes, composed at the ending signal — the same
   * plan the harness-doc starter composes before a direct start. Never throws: the loop must end
   * whatever happens here. A plan that cannot fit the model's window, or a model with no declared
   * window, fails the consultation's processing with that reason and the loop ends WITHOUT a plan;
   * any other failure ends it without a plan too (its `assemble` composes or refuses itself).
   */
  private async composeEndingNotePlan(consultationId: string): Promise<NotePlanRef | undefined> {
    const tenantId = this.contextTenantId;
    if (!this.notePlanComposer || !tenantId) return undefined;
    const userId = this.clsService?.get('user')?.id;
    try {
      const summary = await this.notePlanComposer.composeNotePlan(consultationId, { tenantId, ...(userId ? { userId } : {}), mode: 'final' });
      return summary.notePlanRef;
    } catch (error) {
      const body = error instanceof HttpException ? error.getResponse() : null;
      const raw = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).code : undefined;
      const code = typeof raw === 'string' ? raw : undefined;
      if (code && NOTE_PLAN_FAIL_CLOSED_CODES.has(code)) {
        this.logger.warn({ message: 'Note plan could not be composed at the loop ending — the note path fails closed', consultationId, code });
        try {
          await this.lifecycleGate?.setProcessing(consultationId, ConsultationProcessing.FAILED, code);
        } catch (gateError) {
          this.logger.warn({
            message: 'Consultation processing could not be set FAILED after a note-plan refusal',
            consultationId,
            code,
            error: gateError instanceof Error ? gateError.message : String(gateError),
          });
        }
        return undefined;
      }
      this.logger.warn({
        message: 'Note plan could not be composed at the loop ending — the loop finalizes without a plan',
        consultationId,
        code,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /**
   * Tell the loop to stop WITHOUT running its ending actions (the
   * consultation was abandoned). Same gate + best-effort posture.
   */
  async signalLoopCancel(consultationId: string, payload: HarnessLoopCancelSignal = {}): Promise<void> {
    // TASK-1022 — a GOVERNED consultation is cancelled too: a cancel runs no ending actions, so it
    // can never start a second writer, and it reaps a loop the open race started.
    if ((await this.loopGate(this.contextTenantId, consultationId, { fresh: true })) === 'deny') return;
    await this.sendLoopCancel(consultationId, payload);
  }

  private async sendLoopCancel(consultationId: string, payload: HarnessLoopCancelSignal): Promise<void> {
    try {
      await this.harnessGatewayService.signalLoopCancel(consultationId, payload);
    } catch (error) {
      // The loop is not running: 409 = already closed (an earlier stop of this visit cancelled it, so
      // every later encounter's stop meets a closed workflow), 404 = never started. Both are the
      // outcome a cancel wants, so they are not failures.
      const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
      if (status === 409 || status === 404) {
        this.logger.debug({ message: 'Loop-cancel found no running loop — nothing to cancel', consultationId, status });
        return;
      }
      this.logger.warn({
        message: 'Failed to signal loop-cancel (best-effort)',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private trackSignalled(key: string): void {
    this.signalled.add(key);
    if (this.signalled.size > LoopContextSignalService.MAX_TRACKED) {
      const oldest = this.signalled.values().next().value;
      if (oldest !== undefined) this.signalled.delete(oldest);
    }
  }

  /** Same bounded-FIFO discipline as {@link trackSignalled}. */
  private trackGovernance(consultationId: string, governs: boolean): void {
    this.governedByTenantWorkflow.set(consultationId, governs);
    if (this.governedByTenantWorkflow.size > LoopContextSignalService.MAX_TRACKED) {
      const oldest = this.governedByTenantWorkflow.keys().next().value;
      if (oldest !== undefined) this.governedByTenantWorkflow.delete(oldest);
    }
  }
}
