import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  AgentRepository,
  NotificationCategory,
  UserRoleAssignmentRepository,
  ResourceStatusType,
  ResourceType,
  SYSTEM_TENANT_ID,
  SysEventType,
  WorkflowDefinitionRepository,
  WorkflowDefinitionStatus,
} from '@arcaai/domains';
import {
  compiledAgentRefFacts,
  planAgentFollowCascade,
  planPromptCascade,
  type CascadeAgentFact,
  type CascadeWorkflowFact,
} from '@arcaai/workflow-contract';
import { BaseService } from '../../common';
import { IActiveUserContext } from '../../interfaces';
import { IAgentService } from '../agent/IAgentService';
import { IWorkflowDefinitionService } from '../workflow-definition/IWorkflowDefinitionService';
import { INotificationInboxService } from '../notification/INotificationInboxService';
import {
  VERSION_CASCADE_BASE_MOVED,
  versionCascadeKey,
  versionCascadeKeyOf,
  type VersionCascadeMoveOutcome,
  type VersionCascadeProvenance,
  type VersionCascadeTrigger,
} from './IVersionCascadeQueue';
import { VersionCascadeActorAuthorizer, type VersionCascadeSubject } from './version-cascade-actor.authorizer';

/** One lineage the job could not move, with the codes that refused it (P-20). */
export interface VersionCascadeFailure {
  kind: 'agent' | 'workflow';
  slug: string;
  codes: string[];
}

/** A lineage the job left where it was on purpose: a failed `warn` eval (OD-8) or a missing permission (OD-12). */
export interface VersionCascadeHeld {
  kind: 'agent' | 'workflow';
  slug: string;
  versionNumber: number;
  reason?: 'permission';
}

export interface VersionCascadeSummary {
  key: string;
  moved: number;
  held: number;
  failed: VersionCascadeFailure[];
  skippedPinned: number;
  /** An agent activation that is no longer the active version: its successor has its own job. */
  stale?: boolean;
  skipped?: 'system-tenant';
}

export interface VersionCascadeRunOptions {
  /** P-20 — the queue's last attempt: a transient failure is then reported as failed instead of rethrown. */
  finalAttempt?: boolean;
}

type AgentRow = {
  id: string;
  tenantId: string;
  slug: string;
  versionNumber: number;
  status: string;
  isActive: boolean;
  resourceStatus?: string;
  instruction?: unknown;
  metaData?: unknown;
};
type WorkflowRow = { id: string; tenantId: string; slug: string; versionNumber: number; graph?: unknown; compiledConfig?: unknown };

/** The per-job working set: what was held, and the actor's permission per subject (resolved once). */
interface JobState {
  trigger: VersionCascadeTrigger;
  summary: VersionCascadeSummary;
  held: VersionCascadeHeld[];
  options: VersionCascadeRunOptions;
  permissions: Map<VersionCascadeSubject, Promise<boolean>>;
}

const TENANT_ADMIN_ROLE_NAME = 'TENANT_ADMIN';

/**
 * TASK-1182 Phase C (C6) — the version cascade EXECUTOR. Runs inside the queue worker, in a CLS
 * context pinned to the trigger's tenant (P-19).
 *
 * | Trigger | Step 1 | Step 2 |
 * |---|---|---|
 * | `prompt-approved` | move every ACTIVE agent whose binding follows the template (`latest-approved`), activating per OD-8 | ONE workflow step for every agent step 1 ACTIVATED (P-16), including one a previous attempt of this job activated (review C1) |
 * | `agent-activated` | — (stale ⇒ stop: the newer activation has its own job) | the workflows that follow that slug |
 *
 * Who moves is the pure planner's answer; each move goes through `advancePromptPins` /
 * `advanceAgentPins`, i.e. the ordinary publish paths and every gate. OD-12: a lineage moves only
 * when the trigger's ACTOR may manage it, re-resolved here from the actor's id (never a permission
 * list carried by the job); otherwise it is held. A refused lineage is reported and the job goes on;
 * a transient failure retries the job, and is reported on the last attempt (P-20, review C3).
 */
@Injectable()
export class VersionCascadeService extends BaseService {
  private readonly logger = new Logger(VersionCascadeService.name);

  constructor(
    private readonly agentRepository: AgentRepository,
    private readonly workflowDefinitionRepository: WorkflowDefinitionRepository,
    @Inject(IAgentService) private readonly agents: Pick<IAgentService, 'advancePromptPins'>,
    @Inject(IWorkflowDefinitionService) private readonly workflows: Pick<IWorkflowDefinitionService, 'advanceAgentPins'>,
    // OD-12. Explicit token: a `Pick<>` parameter type carries no runtime metadata for Nest to resolve.
    @Inject(VersionCascadeActorAuthorizer) private readonly authorizer: Pick<VersionCascadeActorAuthorizer, 'canManage'>,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    // OD-11 — the held / failed notification. Optional: absent ⇒ the summary event is the only record.
    @Optional() @Inject(INotificationInboxService) private readonly inbox?: Pick<INotificationInboxService, 'createSystem'>,
    // Review S3 — the tenant's admins, notified when the actor is not a member of the tenant.
    @Optional() @Inject(UserRoleAssignmentRepository) private readonly assignments?: Pick<UserRoleAssignmentRepository, 'findAll'>,
  ) {
    super(eventEmitter, clsService, ResourceType.Agent);
  }

  async run(trigger: VersionCascadeTrigger, jobId: string, options: VersionCascadeRunOptions = {}): Promise<VersionCascadeSummary> {
    const key = versionCascadeKey(trigger);
    const summary: VersionCascadeSummary = { key, moved: 0, held: 0, failed: [], skippedPinned: 0 };
    // OD-10 — SYSTEM content moves only by promote-to-system; a SYSTEM trigger moves nothing.
    if (trigger.tenantId === SYSTEM_TENANT_ID) return { ...summary, skipped: 'system-tenant' };
    // P-19 — the worker session must be pinned to the trigger's tenant before anything is read.
    if (this.tenantId !== trigger.tenantId) {
      throw new Error(`Version cascade ${key}: the CLS tenant (${this.tenantId ?? 'none'}) is not the trigger tenant.`);
    }

    const state: JobState = { trigger, summary, held: [], options, permissions: new Map() };
    const provenance: VersionCascadeProvenance =
      trigger.kind === 'prompt-approved'
        ? {
            key,
            triggeredBy: trigger.triggeredBy,
            jobId,
            cause: 'prompt-approved',
            templateId: trigger.templateId,
            versionNumber: trigger.versionNumber,
          }
        : { key, triggeredBy: trigger.triggeredBy, jobId, cause: 'agent-activated', slug: trigger.slug, versionNumber: trigger.versionNumber };

    let activated: Map<string, number>;
    if (trigger.kind === 'prompt-approved') {
      // OD-8 — the approval's own verdict: a failed `warn` eval holds every move.
      const activate = !(trigger.verdict?.evaluated && !trigger.verdict.passed);
      activated = await this.movePromptFollowers(state, trigger, provenance, activate);
    } else {
      const active = await this.agentRepository.findOwnActiveBySlug(trigger.tenantId, trigger.slug);
      if (!active || active.versionNumber !== trigger.versionNumber) {
        summary.stale = true;
        activated = new Map();
      } else {
        this.assertTenant(active as unknown as AgentRow, trigger.tenantId);
        activated = new Map([[trigger.slug, trigger.versionNumber]]);
      }
    }

    if (activated.size > 0) await this.moveWorkflowFollowers(state, activated, provenance);

    this.broadcastSummary(state);
    await this.notify(state);
    return summary;
  }

  private async movePromptFollowers(
    state: JobState,
    trigger: Extract<VersionCascadeTrigger, { kind: 'prompt-approved' }>,
    provenance: VersionCascadeProvenance,
    activate: boolean,
  ): Promise<Map<string, number>> {
    const rows = (await this.agentRepository.findAllForTenant(trigger.tenantId)) as unknown as AgentRow[];
    const live = rows.filter((row) => isActivePublished(row));
    const facts = live.map((row) => this.agentFact(row, trigger.tenantId));
    const plan = planPromptCascade({ templateId: trigger.templateId, versionNumber: trigger.versionNumber, agents: facts });
    state.summary.skippedPinned += plan.skippedPinned.length;

    const activated = new Map<string, number>();
    // Review C1 — a lineage whose ACTIVE version THIS trigger already made (an earlier attempt of the
    // job) is a planner no-op, but the workflows that follow it may still be behind.
    const byId = new Map(live.map((row) => [row.id, row]));
    for (const noop of plan.noops) {
      if (versionCascadeKeyOf(byId.get(noop.agentId)?.metaData) === provenance.key) activated.set(noop.slug, noop.versionNumber);
    }

    if (plan.moves.length > 0 && !(await this.permitted(state, 'Agent'))) {
      for (const move of plan.moves) this.holdForPermission(state, 'agent', move.slug, move.fromVersion);
      return activated;
    }
    for (const move of plan.moves) {
      const outcome = await this.attempt(state, 'agent', move.slug, async () => {
        const first = await this.agents.advancePromptPins(move.agentId, { provenance, activate });
        if (first.outcome !== 'base-moved') return first;
        // P-13c — rebuild once from the version that is active now, if it still follows behind.
        const current = (await this.agentRepository.findOwnActiveBySlug(trigger.tenantId, move.slug)) as unknown as AgentRow | null;
        if (!current) return first;
        const replan = planPromptCascade({
          templateId: trigger.templateId,
          versionNumber: trigger.versionNumber,
          agents: [this.agentFact(current, trigger.tenantId)],
        });
        if (replan.moves.length === 0) return { outcome: 'noop', id: current.id, versionNumber: current.versionNumber } as const;
        return this.agents.advancePromptPins(current.id, { provenance, activate });
      });
      if (!outcome) continue;
      if (outcome.outcome === 'moved' || (outcome.outcome === 'noop' && outcome.active === true)) {
        if (outcome.outcome === 'moved') state.summary.moved += 1;
        activated.set(move.slug, outcome.versionNumber);
      } else if (outcome.outcome === 'held') {
        state.summary.held += 1;
        state.held.push({ kind: 'agent', slug: move.slug, versionNumber: outcome.versionNumber });
      }
    }
    return activated;
  }

  private async moveWorkflowFollowers(state: JobState, activated: ReadonlyMap<string, number>, provenance: VersionCascadeProvenance): Promise<void> {
    const tenantId = state.trigger.tenantId;
    const rows = (await this.workflowDefinitionRepository.findActivePublishedByTenant(tenantId)) as unknown as WorkflowRow[];
    const facts = rows
      .filter((row) => (row as { resourceStatus?: string }).resourceStatus !== ResourceStatusType.DISABLED)
      .map((row) => this.workflowFact(row, tenantId));
    const plan = planAgentFollowCascade({ activated, workflows: facts });
    state.summary.skippedPinned += plan.skippedPinned.length;
    if (plan.moves.length > 0 && !(await this.permitted(state, 'WorkflowDefinition'))) {
      for (const move of plan.moves) this.holdForPermission(state, 'workflow', move.slug, move.fromVersion);
      return;
    }
    for (const move of plan.moves) {
      const outcome = await this.attempt(state, 'workflow', move.slug, async () => {
        const first = await this.workflows.advanceAgentPins(move.workflowId, { provenance });
        if (first.outcome !== 'base-moved') return first;
        // P-13c — rebuild once from the active version, when it still follows behind.
        const current = (await this.workflowDefinitionRepository.findActivePublishedByTenant(tenantId)).find(
          (row) => row.slug === move.slug,
        ) as unknown as WorkflowRow | undefined;
        if (!current) return first;
        const replan = planAgentFollowCascade({ activated, workflows: [this.workflowFact(current, tenantId)] });
        if (replan.moves.length === 0) return { outcome: 'noop', id: current.id, versionNumber: current.versionNumber } as const;
        return this.workflows.advanceAgentPins(current.id, { provenance });
      });
      if (outcome?.outcome === 'moved') state.summary.moved += 1;
    }
  }

  /** OD-12 — may the trigger's actor manage `subject` in this tenant? Re-resolved once per job; no actor ⇒ no. */
  private permitted(state: JobState, subject: VersionCascadeSubject): Promise<boolean> {
    const actor = state.trigger.actor;
    if (!actor) return Promise.resolve(false);
    let answer = state.permissions.get(subject);
    if (!answer) {
      answer = this.authorizer.canManage(actor, state.trigger.tenantId, subject);
      state.permissions.set(subject, answer);
    }
    return answer;
  }

  private holdForPermission(state: JobState, kind: 'agent' | 'workflow', slug: string, versionNumber: number): void {
    state.summary.held += 1;
    state.held.push({ kind, slug, versionNumber, reason: 'permission' });
    this.logger.warn({ message: 'version_cascade.held_for_permission', key: state.summary.key, kind, slug });
  }

  /**
   * P-20 — one lineage's refusal is recorded with its codes and never stops the job. A transient
   * failure (no refusal payload, a 5xx, or a dependency that answered `…_UNAVAILABLE`, review C3)
   * fails the JOB so BullMQ retries it; lineages already moved are no-ops on the retry (P-13b). On the
   * last attempt it is reported like a refusal, so it never vanishes. A lineage that loses the base
   * race twice is reported too (review S2).
   */
  private async attempt(
    state: JobState,
    kind: 'agent' | 'workflow',
    slug: string,
    work: () => Promise<VersionCascadeMoveOutcome>,
  ): Promise<VersionCascadeMoveOutcome | null> {
    try {
      const outcome = await work();
      if (outcome.outcome === 'base-moved') {
        this.recordFailure(state, kind, slug, [VERSION_CASCADE_BASE_MOVED]);
        return null;
      }
      return outcome;
    } catch (error) {
      if (isTransient(error) && !state.options.finalAttempt) throw error;
      this.recordFailure(state, kind, slug, errorCodes(error));
      return null;
    }
  }

  private recordFailure(state: JobState, kind: 'agent' | 'workflow', slug: string, codes: string[]): void {
    state.summary.failed.push({ kind, slug, codes });
    this.logger.warn({ message: 'version_cascade.lineage_failed', key: state.summary.key, kind, slug, codes });
  }

  private agentFact(row: AgentRow, tenantId: string): CascadeAgentFact {
    this.assertTenant(row, tenantId);
    return { id: row.id, slug: row.slug, versionNumber: row.versionNumber, instruction: row.instruction };
  }

  private workflowFact(row: WorkflowRow, tenantId: string): CascadeWorkflowFact {
    this.assertTenant(row, tenantId);
    return { id: row.id, slug: row.slug, versionNumber: row.versionNumber, agentRefs: compiledAgentRefFacts(row.compiledConfig, row.graph) };
  }

  /** AC-10 / P-19 — every row the cascade acts on belongs to the trigger tenant. */
  private assertTenant(row: { id: string; tenantId: string }, tenantId: string): void {
    if (row.tenantId !== tenantId) throw new Error(`Version cascade: row ${row.id} belongs to another tenant; refused.`);
  }

  /** P-18 — one summary event per job, on the trigger resource; it is also the audit record of OD-12 holds. */
  private broadcastSummary(state: JobState): void {
    const { trigger, summary } = state;
    const heldForPermission = state.held.filter((item) => item.reason === 'permission').map(({ kind, slug }) => ({ kind, slug }));
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceType: trigger.kind === 'prompt-approved' ? ResourceType.PromptTemplate : ResourceType.Agent,
      resourceId: trigger.kind === 'prompt-approved' ? trigger.templateId : trigger.slug,
      data: {
        action: 'versionCascade',
        key: summary.key,
        cause: trigger.kind,
        versionNumber: trigger.versionNumber,
        actor: trigger.actor,
        moved: summary.moved,
        held: summary.held,
        failed: summary.failed.length,
        skippedPinned: summary.skippedPinned,
        ...(summary.failed.length > 0 ? { failures: summary.failed } : {}),
        ...(heldForPermission.length > 0 ? { heldForPermission } : {}),
        ...(summary.stale ? { stale: true } : {}),
      },
    });
  }

  /**
   * OD-11 — tell someone in the tenant when something was held or failed. Best effort. The user who
   * approved / activated first; when that is not possible — no human behind the trigger (a service
   * account), or a human who is not a member of this tenant (a super admin) — every ENABLED
   * `TENANT_ADMIN` of the tenant instead (review S3, the `AiEndpointGovernanceNotifier` audience).
   */
  private async notify(state: JobState): Promise<void> {
    const { trigger, summary } = state;
    if (!this.inbox || (state.held.length === 0 && summary.failed.length === 0)) return;
    if (trigger.triggeredBy && (await this.notifyOne(state, trigger.triggeredBy))) return;
    for (const userId of await this.tenantAdminUserIds(trigger.tenantId)) await this.notifyOne(state, userId);
  }

  private async notifyOne(state: JobState, targetUserId: string): Promise<boolean> {
    const { trigger, summary } = state;
    try {
      await this.inbox!.createSystem({
        tenantId: trigger.tenantId,
        targetUserId,
        category: NotificationCategory.VERSION_CASCADE_HELD as Exclude<NotificationCategory, 'GENERAL'>,
        dedupeKey: `version-cascade:${summary.key}`,
        subject: trigger.kind === 'prompt-approved' ? { type: 'PromptTemplate', id: trigger.templateId } : { type: 'Agent', id: trigger.slug },
        data: { key: summary.key, cause: trigger.kind, versionNumber: trigger.versionNumber, held: state.held, failed: summary.failed },
      });
      return true;
    } catch (error) {
      this.logger.warn({
        message: 'notification.producer_failed',
        producer: 'version-cascade',
        key: summary.key,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return false;
    }
  }

  private async tenantAdminUserIds(tenantId: string): Promise<string[]> {
    if (!this.assignments) return [];
    const rows = await this.assignments.findAll({
      where: { tenantId, resourceStatus: ResourceStatusType.ENABLED, Role: { name: TENANT_ADMIN_ROLE_NAME } } as never,
    });
    return [...new Set(rows.map((row) => row.userId).filter((id): id is string => typeof id === 'string' && id.length > 0))];
  }
}

function isActivePublished(row: AgentRow): boolean {
  return row.isActive && row.status === WorkflowDefinitionStatus.PUBLISHED && row.resourceStatus !== ResourceStatusType.DISABLED;
}

/**
 * Review C3 — transient, so the job retries: no refusal payload at all (the database, Redis), a
 * 5xx-class status, or a dependency that could not answer (`…_UNAVAILABLE`, e.g. a guardrail screen
 * that fails closed). Everything else carrying a `response` / `status` is a final refusal.
 */
function isTransient(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return true;
  const record = error as { response?: unknown; status?: unknown; getStatus?: () => unknown };
  const status = typeof record.getStatus === 'function' ? record.getStatus() : record.status;
  const refusal = typeof status === 'number' || (typeof record.response === 'object' && record.response !== null);
  if (!refusal) return true;
  if (typeof status === 'number' && status >= 500) return true;
  return errorCodes(error).some((code) => code.endsWith('_UNAVAILABLE'));
}

/** The machine-readable codes a refusal carries (`response.code`, then each finding's), else its name. */
function errorCodes(error: unknown): string[] {
  const response = typeof error === 'object' && error !== null ? (error as { response?: unknown }).response : undefined;
  const record = typeof response === 'object' && response !== null ? (response as Record<string, unknown>) : {};
  const codes = new Set<string>();
  if (typeof record.code === 'string') codes.add(record.code);
  if (Array.isArray(record.findings)) {
    for (const finding of record.findings) {
      const code = typeof finding === 'object' && finding !== null ? (finding as { code?: unknown }).code : undefined;
      if (typeof code === 'string') codes.add(code);
    }
  }
  if (codes.size === 0) codes.add(error instanceof Error ? error.name : 'UnknownError');
  return [...codes];
}
