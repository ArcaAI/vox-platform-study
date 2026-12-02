import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConsultationRepository, WorkflowRunRepository } from '@arcaai/domains';
import {
  GOVERNING_RUN_WATCH_BACKSTOP_MS,
  GOVERNING_RUN_WATCH_SETTING_KEYS,
  HarnessGatewayService,
  HarnessInternalService,
  IGuardrailHoldService,
  IWorkflowRunService,
  TenantSettingsService,
  createWorkerSession,
  deliveredRunResultFrom,
  governingRunWatchDeadline,
  interpreterSessionId,
  isDeliveredRunResult,
  terminalStatusOf,
} from '@arcaai/applications';
import type {
  DeliveredRunResult,
  GoverningRunReconcileOutcome,
  GuardrailHoldService,
  IActiveUserContext,
  IWorkflowRunCompletionPort,
  OrphanedRunReconcileResult,
  RecordGovernedRunWaitingInput,
} from '@arcaai/applications';
import { RESUME_FROM_BEGINNING, parseStoredRunEvent, type RunEventV2 } from '@arcaai/async-contract';
import { ClsService } from 'nestjs-cls';
import { runCompletedCountsFromPayload, runCompletedCountsFromStages } from './run-completed-counts';
import type { RunCompletedCounts } from './run-completed-counts';
import { RunEventStreamHub } from './run-event-stream-hub';
import { RunEventFold, terminalOutcomeOf } from './run-protocol-delivery';
import { terminalCheckIntervalMs } from './run-stream-delivery';

/** TASK-1068 — what a governing run is parked on (read through applications, like `GuardrailNotice` below). */
type GoverningRunWaitingOn = NonNullable<RecordGovernedRunWaitingInput['waitingOn']>;

/** The `GuardrailNotice` v1 the hold entry takes (apps/api reads the type through applications, not `@arcaai/types`). */
type GuardrailNotice = Parameters<GuardrailHoldService['enterGuardrailHold']>[2];

export { runCompletedCountsFromPayload, runCompletedCountsFromStages } from './run-completed-counts';
export type { RunCompletedCounts } from './run-completed-counts';

/** How long ONE watcher stays attached before giving up — a run's own ceiling, not a poll interval. */
export const RUN_COMPLETION_WATCH_CEILING_MS = 6 * 60 * 60 * 1000;
/** A single read waits this long for new entries before re-checking liveness. */
const RUN_COMPLETION_BLOCK_MS = 15_000;
/** R-2 — backoff after a failed read: doubles from the floor to the cap, reset on success. */
export const RUN_COMPLETION_RETRY_FLOOR_MS = 250;
export const RUN_COMPLETION_RETRY_CAP_MS = 30_000;
/** Watchers per process. A run past the cap is reconciled by the next status read, as before. */
export const RUN_COMPLETION_MAX_WATCHERS = 256;
/**
 * TASK-1068 — the `WorkflowRun.trigger` values a consultation's governing run is stamped with
 * (`ConsultationWorkflowDispatchService`: started at open, or superseding on a resumed recording).
 */
export const CONSULTATION_RUN_TRIGGERS: readonly string[] = Object.freeze(['consultation open', 'consultation resume']);
/** TASK-1068 — how far back the reconcile pass looks: one watcher's backstop plus a day. Older RUNNING rows are left to a status read. */
export const RUN_RECONCILE_LOOKBACK_MS = GOVERNING_RUN_WATCH_BACKSTOP_MS + 24 * 60 * 60 * 1000;
/** TASK-1068 — rows one reconcile pass checks; the rest wait for the next sweep tick. */
export const RUN_RECONCILE_BATCH_LIMIT = 200;
/** TASK-1180 — reconcile failures remembered for log de-duplication: a few passes' worth of runs. */
const RECONCILE_FAILURES_REMEMBERED = RUN_RECONCILE_BATCH_LIMIT * 5;

/** Status words a terminal path reports in place of a reason — never a run's error code. */
const RUN_STATUS_WORDS: ReadonlySet<string> = new Set([
  'COMPLETED',
  'SUCCEEDED',
  'DEGRADED',
  'FAILED',
  'TIMED_OUT',
  'CANCELED',
  'CANCELLED',
  'TERMINATED',
]);

/**
 * The run's own error code for the read model's `firstErrorCode`: a v2 `run.failed` names
 * `error.code` (a fixed code, PHI-free) and the watcher hands it on as `reason`. Only a FAILED or
 * TIMED_OUT run carries one, and only a code-shaped value is taken — a status word or free text is
 * not a code (the read model then stamps the generic code for the status).
 */
function runErrorCodeOf(status: string, reason: string): string | undefined {
  if (status !== 'FAILED' && status !== 'TIMED_OUT') return undefined;
  return /^[A-Z][A-Z0-9_]{1,63}$/.test(reason) && !RUN_STATUS_WORDS.has(reason) ? reason : undefined;
}

/**
 * `WorkflowRunCompletionService` — TASK-864 §3.3, the fix for finding G9.
 *
 * Until now a run's TERMINAL status reached the read model only when someone READ it
 * (`getRunStatus` → `syncTerminalStatus`): a fire-and-forget `mode=async` run with no reader
 * stayed `RUNNING` forever, and no run-completed webhook could ever fire. This service is the
 * background consumer that closes that: after every invoke it attaches a watcher to the run's
 * event stream (`wf:run:<runId>:events`, the SAME transport the SSE route reads — one producer,
 * one terminal definition), detached from any HTTP connection, and on `workflow.run.completed`
 * calls `recordRunFinished` inside a CLS context carrying the run's tenant — which is what makes
 * the resulting `WorkflowRun` sys-event fan out to that tenant's webhooks.
 *
 * Process-local and bounded rather than a BullMQ job: the transport is already durable
 * (Temporal + the retained stream), a watcher is one blocking `XREAD` on a dedicated connection,
 * and a run that outlives the ceiling or a restart is still reconciled by the next status read,
 * exactly as before. Recorded as a deviation from the ticket's "BullMQ processor" wording.
 *
 * TASK-1038: reads go through the shared `RunEventStreamHub` (R-1 — a watcher no longer holds a
 * place in a per-service connection queue). A failed read is RETRIED with exponential backoff
 * instead of silently ending the watcher (R-2), and an idle watcher re-asks the harness for the
 * run's status every `workflowRuns.streamTerminalCheckSeconds`, so a completion event that was
 * lost still reaches the read model. The completed event's `payload.result` — the delivered
 * output, inline or as a claim-check ref — is persisted as `WorkflowRun.resultRef` (D-I).
 */
@Injectable()
export class WorkflowRunCompletionService implements OnModuleDestroy, OnApplicationBootstrap, IWorkflowRunCompletionPort {
  private readonly logger = new Logger(WorkflowRunCompletionService.name);
  private readonly watching = new Map<string, Promise<void>>();
  /**
   * runId → the reconcile failure last reported for it. The sweep re-checks the same runs every
   * tick, so an unchanged failure is reported once (log-line contract §4.1). Insertion-ordered and
   * capped: past the cap the oldest entry goes, which can only cost one repeated line.
   */
  private readonly reconcileFailures = new Map<string, string>();
  private readonly shutdown = new AbortController();
  private reconciling = false;

  constructor(
    @Inject(IWorkflowRunService) private readonly workflowRunService: IWorkflowRunService,
    private readonly cls: ClsService<IActiveUserContext>,
    // TASK-1038 — the shared multiplexed reader. `@Optional()`: absent (or no Redis), no watcher
    // is attached and the next status read reconciles the run, exactly as before.
    @Optional() private readonly hub?: RunEventStreamHub,
    // TASK-946 OD-4 — the consultation lifecycle's single writer for this outcome. `@Optional()`
    // so a Nest context without the harness-internal plane still records run terminality; absent
    // ⇒ a failed consultation run leaves the consultation to the 24h timeout sweep, which is the
    // pre-existing behaviour rather than a new failure.
    @Optional() private readonly harnessInternal?: HarnessInternalService,
    // TASK-1038 R-2 — the idle re-check asks the harness directly; there is no slug or caller
    // here, so the exposure plane's `getRunStatus` is not the right door. Absent ⇒ no re-check.
    @Optional() private readonly harnessGateway?: HarnessGatewayService,
    @Optional() private readonly settings?: TenantSettingsService,
    // TASK-1050 §9.8.1 — the ONE guardrail hold-entry path (a `@Global()` provider). A run that
    // pauses on a block before its evaluation drained must still hold its consultation. Absent ⇒
    // the drained evaluation enters the hold instead, later.
    @Optional() @Inject(IGuardrailHoldService) private readonly guardrailHolds?: Pick<GuardrailHoldService, 'enterGuardrailHold'>,
    // TASK-1068 — a consultation run's watcher follows the consultation's auto-close, so it reads
    // the consultation (last activity, closed at). Absent ⇒ the watcher holds to the backstop.
    @Optional() private readonly consultations?: ConsultationRepository,
    // TASK-1068 — the reconcile pass finds RUNNING consultation runs on the read model. Absent ⇒
    // no reconcile (the pre-existing "next status read" behaviour).
    @Optional() private readonly workflowRuns?: WorkflowRunRepository,
  ) {}

  async onModuleDestroy(): Promise<void> {
    this.shutdown.abort();
  }

  /**
   * TASK-1068 — a restart drops every in-memory watcher. Re-check the consultation runs the read
   * model still holds as RUNNING once the app is up; fire-and-forget, it never delays boot.
   */
  onApplicationBootstrap(): void {
    void this.reconcileOrphanedRuns();
  }

  /** Attach a watcher for `runId`. Idempotent; never throws; returns whether one is attached. */
  watch(tenantId: string, runId: string, consultationId?: string | null): boolean {
    if (this.shutdown.signal.aborted || this.watching.has(runId)) return this.watching.has(runId);
    if (this.watching.size >= RUN_COMPLETION_MAX_WATCHERS) return false;
    const hub = this.hub;
    if (!hub?.available()) return false;
    const task = this.consume(hub, tenantId, runId, consultationId ?? null)
      .catch((err) => this.logger.warn({ message: 'run completion watcher failed', runId, error: err instanceof Error ? err.message : String(err) }))
      .finally(() => this.watching.delete(runId));
    this.watching.set(runId, task);
    return true;
  }

  /** Exposed for tests and the status route's own reconciliation. */
  get activeWatchers(): number {
    return this.watching.size;
  }

  private async consume(hub: RunEventStreamHub, tenantId: string, runId: string, consultationId: string | null): Promise<void> {
    const startedAt = Date.now();
    // TASK-1068 — a consultation's governing run follows the consultation's auto-close (plus
    // grace), recomputed while it waits; a standalone run keeps the fixed ceiling.
    let deadline = consultationId
      ? await this.consultationWatchDeadline(tenantId, consultationId, startedAt, startedAt + GOVERNING_RUN_WATCH_BACKSTOP_MS)
      : startedAt + RUN_COMPLETION_WATCH_CEILING_MS;
    const checkEveryMs = terminalCheckIntervalMs(this.settings);
    const signal = this.shutdown.signal;
    let lastCheck = Date.now();
    let backoffMs = 0;
    let cursor = RESUME_FROM_BEGINNING;
    const fold = new RunEventFold();
    // TASK-1050 — the `guardrail.notice` frames seen so far, by id: a `run.paused` names its notice.
    const notices = new Map<string, GuardrailNotice>();
    // TASK-1068 — what this run is parked on, as last written to the marker.
    const waiting: { on: GoverningRunWaitingOn | null } = { on: null };

    while (!signal.aborted) {
      if (Date.now() >= deadline) {
        if (!consultationId) break;
        deadline = await this.consultationWatchDeadline(tenantId, consultationId, startedAt, deadline);
        if (Date.now() >= deadline) {
          // One last look before letting go: a run that ended in the gap is still recorded. One
          // that is still going is picked up again by the reconcile pass.
          await this.reconcileFromHarness(hub, tenantId, runId, consultationId, fold);
          return;
        }
      }
      let entries;
      try {
        // TASK-1184 W5b — the run's own key layout (tagged, or a pre-W5b run's legacy key), re-resolved
        // until it settles; cached after that.
        entries = await hub.read(await hub.eventsKeyFor(runId), cursor, {
          timeoutMs: Math.min(RUN_COMPLETION_BLOCK_MS, checkEveryMs, Math.max(1, deadline - Date.now())),
          signal,
        });
        backoffMs = 0;
      } catch (err) {
        // R-2 — a transient Redis failure used to END the watcher, leaving the run `RUNNING` in
        // the read model until someone happened to read it. Retry instead; the stream is durable.
        backoffMs = Math.min(RUN_COMPLETION_RETRY_CAP_MS, Math.max(RUN_COMPLETION_RETRY_FLOOR_MS, backoffMs * 2));
        this.logger.warn({
          message: 'run completion watcher read failed — retrying',
          runId,
          backoffMs,
          error: err instanceof Error ? err.message : String(err),
        });
        await abortableSleep(backoffMs, signal);
        continue;
      }

      for (const entry of entries) {
        cursor = entry.id;
        // TASK-1038 B3a — producers write protocol v2 from this release; the node events are
        // folded for the TASK-982 counts (`run.completed` does not carry them), and a pre-v2
        // `workflow.run.completed` of a run that started before the deploy still ends the watch.
        const parsed = parseStoredRunEvent(runId, entry.fields);
        if (parsed.kind === 'event') {
          fold.apply(parsed.event);
          this.observeGuardrailHold(tenantId, runId, consultationId, parsed.event, notices);
          await this.observeWaiting(tenantId, runId, consultationId, parsed.event, waiting);
        }
        const outcome = terminalOutcomeOf(runId, entry.fields);
        if (outcome === null) continue;
        const status = terminalStatusOf(outcome.status);
        if (status === null) return;
        void hub.expireAfterTerminal(runId);
        const counts = outcome.legacyPayload ? runCompletedCountsFromPayload(outcome.legacyPayload) : (fold.counts() ?? {});
        await this.recordTerminal(
          tenantId,
          runId,
          status,
          outcome.reason ?? outcome.status,
          outcome.occurredAt,
          consultationId,
          counts,
          deliveredRunResultFrom({ result: outcome.result }),
        );
        return;
      }

      if (entries.length === 0 && !signal.aborted && Date.now() - lastCheck >= checkEveryMs) {
        lastCheck = Date.now();
        if (await this.reconcileFromHarness(hub, tenantId, runId, consultationId, fold)) return;
        // TASK-1068 — activity on the consultation pushes its auto-close (and so this deadline) out.
        if (consultationId) deadline = await this.consultationWatchDeadline(tenantId, consultationId, startedAt, deadline);
      }
    }
  }

  /**
   * TASK-1068 — when this consultation's governing-run watcher stops listening: the moment the
   * tenant's `consultation.autoClose` would close it, plus grace; for a closed consultation, the
   * close plus grace; never past the backstop measured from `startedAt`. A consultation that no
   * longer resolves (deleted, another tenant's) ends the watch now. A read failure keeps `fallback`
   * — a database hiccup neither ends the watch nor extends it.
   */
  private async consultationWatchDeadline(tenantId: string, consultationId: string, startedAt: number, fallback: number): Promise<number> {
    const backstop = startedAt + GOVERNING_RUN_WATCH_BACKSTOP_MS;
    if (!this.consultations) return backstop;
    try {
      const consultation = await this.cls.run(async () => {
        this.cls.set('tenantId', tenantId);
        this.cls.set('user', createWorkerSession({ tenantId, kind: 'workflow-run-completion' }));
        return this.consultations!.findByIdOrNull(consultationId);
      });
      if (!consultation || consultation.tenantId !== tenantId) return Date.now();
      const setting = (key: string): unknown => {
        try {
          return this.settings?.resolve<unknown>(key, tenantId).value;
        } catch {
          return undefined;
        }
      };
      return governingRunWatchDeadline({
        autoClose: setting(GOVERNING_RUN_WATCH_SETTING_KEYS.autoClose),
        timeZone: setting(GOVERNING_RUN_WATCH_SETTING_KEYS.timeZone),
        lastActivityAt: consultation.lastActivityAt,
        closedAt: consultation.closedAt ?? null,
        now: new Date(),
        watchStartedAt: new Date(startedAt),
      }).getTime();
    } catch (err) {
      this.logger.warn({
        message: 'run completion watcher could not read its consultation — keeping the current deadline',
        consultationId,
        error: err instanceof Error ? err.message : String(err),
      });
      return Math.min(fallback, backstop);
    }
  }

  /**
   * TASK-1068 (c) — ONE run, now: ask the harness and, when it reports a terminal state, record it
   * exactly as the watcher would. The auto-close sweep calls this before it closes a consultation
   * whose governing run still reads RUNNING. Idempotent (every write is); never throws.
   */
  async reconcileGoverningRun(tenantId: string, runId: string, consultationId: string | null): Promise<GoverningRunReconcileOutcome> {
    if (!this.harnessGateway) return 'unknown';
    try {
      const upstream = await this.harnessGateway.getWorkflowRun(runId);
      this.reconcileFailures.delete(runId);
      if (!upstream) return 'unknown';
      const status = terminalStatusOf(upstream.status);
      if (status === null) return 'running';
      void this.hub?.expireAfterTerminal(runId);
      await this.recordTerminal(
        tenantId,
        runId,
        status,
        String(upstream.status),
        upstream.endedAt ?? new Date().toISOString(),
        consultationId,
        runCompletedCountsFromStages(upstream.stages),
      );
      return 'terminal';
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      if (this.reconcileFailures.get(runId) !== error) {
        this.reconcileFailures.delete(runId);
        if (this.reconcileFailures.size >= RECONCILE_FAILURES_REMEMBERED) {
          this.reconcileFailures.delete(this.reconcileFailures.keys().next().value as string);
        }
        this.reconcileFailures.set(runId, error);
        this.logger.warn({ message: 'governing run could not be reconciled with the harness', runId, error });
      }
      return 'unknown';
    }
  }

  /**
   * TASK-1068 (b) — the restart-safe pass. Consultation runs the read model still holds as RUNNING
   * (bounded look-back, oldest first) with no watcher in THIS process are checked with the harness:
   * a terminal one is recorded, a running one gets a watcher again. Every write is idempotent, so
   * several API replicas may run it at once (each may attach its own watcher to the same run — the
   * per-process cap still bounds them). One pass per process at a time; never throws.
   */
  async reconcileOrphanedRuns(): Promise<OrphanedRunReconcileResult> {
    const result: OrphanedRunReconcileResult = { checked: 0, recorded: 0, reattached: 0 };
    if (!this.workflowRuns || this.shutdown.signal.aborted || this.reconciling) return result;
    this.reconciling = true;
    try {
      const rows = await this.workflowRuns.findRunningConsultationRuns({
        startedAfter: new Date(Date.now() - RUN_RECONCILE_LOOKBACK_MS),
        triggers: CONSULTATION_RUN_TRIGGERS,
        limit: RUN_RECONCILE_BATCH_LIMIT,
      });
      for (const row of rows) {
        if (this.shutdown.signal.aborted) break;
        if (!row.runId || this.watching.has(row.runId)) continue;
        result.checked++;
        const consultationId = consultationIdOf(row.metaData);
        const outcome = await this.reconcileGoverningRun(row.tenantId, row.runId, consultationId);
        if (outcome === 'terminal') result.recorded++;
        else if (outcome === 'running' && this.watch(row.tenantId, row.runId, consultationId)) result.reattached++;
      }
    } catch (err) {
      this.logger.warn({
        message: 'governing-run reconcile pass failed — the next sweep tick retries',
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.reconciling = false;
    }
    return result;
  }

  /**
   * TASK-1050 §9.8.1 — a run PAUSED at a guardrail-blocked node holds its consultation. The notice
   * is the one the stream carried in its `guardrail.notice` frame (same `noticeId`); the
   * consultation is the run's subject (the id the watcher was attached with), else the notice's
   * own. A standalone run holds nothing (its "resume" is a re-run). Fire-and-forget: the hold entry
   * is idempotent on the notice id, never throws, and never delays the watcher.
   */
  private observeGuardrailHold(
    tenantId: string,
    runId: string,
    consultationId: string | null,
    event: RunEventV2,
    notices: Map<string, GuardrailNotice>,
  ): void {
    try {
      if (event.type === 'guardrail.notice') {
        const notice = event.data as unknown as GuardrailNotice;
        if (notice?.noticeId) notices.set(notice.noticeId, notice);
        return;
      }
      if (event.type !== 'run.paused') return;
      const paused = event.data as { reason?: string; noticeId?: string };
      if (paused.reason !== 'guardrail_hold' || !paused.noticeId) return;
      const notice = notices.get(paused.noticeId);
      if (!notice) {
        this.logger.warn({
          message: 'run paused on a guardrail notice the stream never carried — no hold entered here',
          runId,
          noticeId: paused.noticeId,
        });
        return;
      }
      const subject = consultationId ?? notice.consultationId ?? null;
      if (!subject || !this.guardrailHolds) return;
      // TASK-1072 — the watcher names its run, so a block whose notice id collides with a run-less
      // (live-summary) or already-resolved notice is stored as its own run-scoped notice and held.
      void this.guardrailHolds.enterGuardrailHold(tenantId, subject, notice, { runId }).catch((err: unknown) =>
        this.logger.warn({
          message: 'guardrail hold could not be entered from the run pause',
          runId,
          consultationId: subject,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    } catch (err) {
      this.logger.warn({ message: 'guardrail hold observer failed (ignored)', runId, error: err instanceof Error ? err.message : String(err) });
    }
  }

  /**
   * TASK-1068 — `governingRun.waitingOn`, from the run's own events. A `run.paused` at a guardrail
   * block sets GUARDRAIL_HOLD (since the pause); the next step event (`node.*`) means the run moved
   * on and clears it; a terminal stamp drops it with the rest of the wait. Awaited, so a set and
   * its clear land in order; the writer never throws and skips a write that changes nothing. A
   * standalone run has no marker and writes nothing. (A clinician review wait emits no run event —
   * it is derived from the consultation's processing at read time, in `governingRunOf`.)
   */
  private async observeWaiting(
    tenantId: string,
    runId: string,
    consultationId: string | null,
    event: RunEventV2,
    waiting: { on: GoverningRunWaitingOn | null },
  ): Promise<void> {
    if (!consultationId || !this.harnessInternal?.recordGovernedRunWaiting) return;
    let next: GoverningRunWaitingOn | null = waiting.on;
    if (event.type === 'run.paused' && (event.data as { reason?: string }).reason === 'guardrail_hold') next = 'GUARDRAIL_HOLD';
    else if (waiting.on !== null && (event.type === 'node.started' || event.type === 'node.completed' || event.type === 'node.failed')) next = null;
    if (next === waiting.on) return;
    waiting.on = next;
    try {
      await this.harnessInternal.recordGovernedRunWaiting(
        consultationId,
        next ? { tenantId, runId, waitingOn: next, at: new Date(event.ts) } : { tenantId, runId, waitingOn: null },
      );
    } catch (err) {
      this.logger.warn({
        message: 'governing run wait could not be recorded (ignored)',
        runId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * R-2 — the terminal fallback. The run's completion event never reached its stream (or was
   * trimmed away); ask the harness. A terminal answer is recorded with what the harness knows —
   * no result, which stays as it is rather than being invented.
   *
   * TASK-1036 (lane B6b) — the TASK-982 counts are no longer dropped on this path: the node events
   * this watcher folded are the run's own record (whole-run only, `fold.counts()`); failing that,
   * the harness state query's settled `stages` are. Neither ⇒ the columns stay untouched.
   */
  private async reconcileFromHarness(
    hub: RunEventStreamHub | undefined,
    tenantId: string,
    runId: string,
    consultationId: string | null,
    fold?: RunEventFold,
  ): Promise<boolean> {
    if (!this.harnessGateway) return false;
    // swallow-ok: the idle re-check is a fallback; an unreachable harness means "ask again next interval", never a terminal status.
    const upstream = await this.harnessGateway.getWorkflowRun(runId).catch(() => null);
    const status = terminalStatusOf(upstream?.status);
    if (!upstream || status === null) return false;
    this.logger.warn({
      message: 'run reached a terminal state without a completion event on its stream — recording it from the harness',
      runId,
      status,
    });
    void hub?.expireAfterTerminal(runId);
    const folded = fold?.counts();
    const counts = folded && (folded.nodeCount ?? 0) > 0 ? folded : runCompletedCountsFromStages(upstream.stages);
    await this.recordTerminal(tenantId, runId, status, String(upstream.status), upstream.endedAt ?? new Date().toISOString(), consultationId, counts);
    return true;
  }

  /**
   * Apply ONE run's terminal outcome. The watcher loop's only side effect, and the seam this
   * service's tests drive directly (there is no other way to reach it without a live Redis).
   *
   * TWO INDEPENDENT WRITES, deliberately. The read-model row and the consultation's lifecycle
   * are different systems of record, and on 2026-09-10 the failure of the first is exactly what
   * left the second stranded. Each is therefore attempted and logged on its own: a run row that
   * cannot be resolved must not stop a consultation from reaching a terminal state, and a
   * consultation that refuses the transition must not lose the run's terminal status.
   *
   * TASK-982 — the four settled-node counts now ride the SAME `workflow.run.completed` payload
   * (`apps/harness/.../interpreter/activities.py::_envelope_for`) and are passed through verbatim
   * to `recordRunFinished`; `undefined` (an older interpreter build, or a field the payload never
   * carried) leaves the corresponding column/bag entry untouched, exactly as before this change.
   */
  async recordTerminal(
    tenantId: string,
    runId: string,
    status: 'COMPLETED' | 'FAILED' | 'CANCELED' | 'TIMED_OUT',
    reason: string,
    endedAt: string,
    consultationId: string | null,
    counts: RunCompletedCounts = {},
    // TASK-1038 D-I — the run's delivered output from the completed event, already validated by
    // `deliveredRunResultFrom`. `undefined` leaves `WorkflowRun.resultRef` untouched.
    result?: DeliveredRunResult,
  ): Promise<void> {
    // A CLS context carrying the run's tenant: `broadcastSysEvent` stamps `tenantId` from CLS,
    // and the webhook matcher finds a tenant's subscriptions by it. Without this the event would
    // carry the SYSTEM tenant and fan out to no one — the same reason the delivery processor
    // opens a worker session.
    await this.cls.run(async () => {
      this.cls.set('tenantId', tenantId);
      this.cls.set('user', createWorkerSession({ tenantId, kind: 'workflow-run-completion' }));

      const firstErrorCode = runErrorCodeOf(status, reason);
      try {
        await this.workflowRunService.recordRunFinished({
          tenantId,
          // `recordRunFinished` resolves BOTH conventional session keys (TASK-946 D3), so a
          // consultation-dispatched run — anchored as `wf-<runId>` — reaches its own row.
          sessionId: interpreterSessionId(runId),
          runId,
          status,
          endedAt: new Date(endedAt),
          terminalReason: reason,
          ...(firstErrorCode ? { firstErrorCode } : {}),
          consultationId,
          nodeCount: counts.nodeCount,
          failedNodeCount: counts.failedNodeCount,
          degradedNodeCount: counts.degradedNodeCount,
          skippedNodeCount: counts.skippedNodeCount,
          ...(isDeliveredRunResult(result) ? { resultRef: result as unknown as Record<string, unknown> } : {}),
        });
      } catch (err) {
        this.logger.warn({
          message: 'run terminal status could not be recorded on the run read model',
          runId,
          status,
          error: err instanceof Error ? err.message : String(err),
        });
      }

      // TASK-946 OD-4 — a governed consultation whose run ended with no clinical result reaches
      // `CLOSED_INCOMPLETE` instead of sitting in `DRAINING` until the 24h sweep. `COMPLETED`
      // (SUCCEEDED/DEGRADED) changes nothing: `persistDraft`/`finalizeAssurance` own success.
      // `CANCELED` is likewise left alone — whoever cancelled the run owns what happens next.
      if (consultationId && (status === 'FAILED' || status === 'TIMED_OUT')) {
        try {
          await this.harnessInternal?.failGovernedRun(consultationId, { tenantId, runId, status, reason, at: new Date(endedAt) });
        } catch (err) {
          this.logger.warn({
            message: 'governed consultation could not be closed after its run failed — it falls back to the session-timeout sweep',
            runId,
            consultationId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // TASK-1068 — the outcome as a FACT on the marker, whatever the consultation's status.
      // `failGovernedRun` deliberately leaves an APPROVED or closed consultation alone, and nothing
      // stamped CANCELED, so such a consultation kept reporting a finished run as RUNNING. This
      // marker-only stamp is idempotent (an outcome already recorded is not rewritten).
      if (consultationId && (status === 'FAILED' || status === 'TIMED_OUT' || status === 'CANCELED')) {
        try {
          await this.harnessInternal?.recordGovernedRunEnded?.(consultationId, {
            tenantId,
            runId,
            status,
            reason: RUN_STATUS_WORDS.has(reason) ? null : reason,
            at: new Date(endedAt),
          });
        } catch (err) {
          this.logger.warn({
            message: 'governed run ended but its outcome could not be stamped on the consultation — the run row still carries it',
            runId,
            consultationId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // The SUCCESSFUL half of the same marker. `persistDraft` / `finalizeAssurance` already own
      // what a completed run MEANS for the consultation's lifecycle; what they do not carry is
      // that the RUN reached a terminal state at all, so the marker read back by every
      // consultation surface said `RUNNING` for a run that had finished hours earlier.
      //
      // The write itself is delegated: `Consultation.metadata`'s marker shape belongs to
      // `@arcaai/applications` (`governing-engine.ts`), and a second writer here would drift from
      // `governingRunOf`. Its own method never throws, so this try/catch only covers a broken
      // stub. `CANCELED` is deliberately absent — whoever cancelled the run owns what follows.
      if (consultationId && status === 'COMPLETED') {
        try {
          await this.harnessInternal?.recordGovernedRunCompleted(consultationId, {
            tenantId,
            runId,
            // ABSENT counts are read as "no warnings", never as unknown: an interpreter build
            // that emits none must not make every run look degraded, or look suspiciously clean.
            degraded: (counts.degradedNodeCount ?? 0) > 0,
            at: new Date(endedAt),
          });
        } catch (err) {
          this.logger.warn({
            message: 'governed run completed but its outcome could not be stamped on the consultation — the run row still carries it',
            runId,
            consultationId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    });
  }
}

/** The consultation a consultation-dispatched run row names (`metaData.consultationId`), or `null`. */
function consultationIdOf(metaData: unknown): string | null {
  if (typeof metaData !== 'object' || metaData === null || Array.isArray(metaData)) return null;
  const id = (metaData as Record<string, unknown>).consultationId;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}
