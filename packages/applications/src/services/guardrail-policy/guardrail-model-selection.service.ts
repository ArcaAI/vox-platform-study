import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  AiModelRepository,
  AiRoutingPolicyRepository,
  CoreUnitOfWorkService,
  GuardrailPolicyRevisionFactory,
  GuardrailPolicyRevisionRepository,
  ResourceStatusType,
  ResourceType,
  SYSTEM_TENANT_ID,
  SysEventType,
} from '@arcaai/domains';
import type { AiModelEntity, GuardrailPolicyRevisionEntity } from '@arcaai/domains';
import { GUARDRAIL_JUDGE_TASK_KEYS, GUARDRAIL_MEDICAL_JUDGE_TASK_KEY } from '@arcaai/types';
import { BaseService } from '../../common/base.service';
import { PlatformTaskModelRefusedException, platformTaskVerdicts } from '../ai-model/platform-task-gate';
import type { IActiveUserContext } from '../../interfaces';
import { IAiRoutingPolicyService } from '../ai-routing-policy/IAiRoutingPolicyService';
import { IRedisCacheService } from '../baseServices/redis/redis-cache.service';
import { IModelResidencyService } from '../model-residency/IModelResidencyService';
import type { ModelResidencyStateSnapshot } from '../model-residency/model-residency.service';
import { refFor, residencyServiceOf, type ResidencyControlledService } from '../model-residency/model-residency.types';
import { budgetFor } from '../model-residency/residency-budget';
import type {
  ApplyGuardModelSelectionRequest,
  GuardCheckState,
  GuardCountsResponse,
  GuardExpectedOutcome,
  GuardKindResponse,
  GuardModelSelectionItem,
  GuardModelSelectionResponse,
  GuardModelTestResponse,
  GuardrailPostureResponse,
  GuardTaskResponse,
  GuardTestCaseResponse,
  GuardTestTaskResponse,
  GuardVerdictResponse,
  RestoreGuardModelSelectionRequest,
  TestGuardModelSelectionRequest,
} from './dto';
import {
  GUARD_MODEL_KINDS,
  GUARD_TASK_KEYS,
  GUARD_TASKS_BY_KIND,
  guardFlagFloor,
  guardKindOf,
  guardModelRefusal,
  guardModelThreshold,
  guardThresholdKeys,
  guardThresholdRefusal,
  type GuardModelKind,
} from './guard-model-capability';
import { GuardModelTestLeaseService, type GuardTestTarget } from './guard-model-test-lease.service';
import { GuardModelDryRunRefusedError, GuardModelTestClient, type GuardDryRunCase } from './guard-model-test.client';
import { GuardrailDryRunUnavailableError } from './guardrail-judge-dry-run.client';
import { IGuardrailMonitoringService } from './guardrail-monitoring.service';
import { assertGuardrailPlatformAdmin } from './guardrail-platform-gate';
import { GuardrailPolicyService, guardrailPolicyValueHash, residencyOf } from './guardrail-policy.service';

export const IGuardrailModelSelectionService = Symbol('IGuardrailModelSelectionService');

/** OD-6 — platform-only: every method is the row-independent platform-admin gate first, and no method takes a tenant. */
export interface IGuardrailModelSelectionService {
  list(): Promise<GuardModelSelectionResponse>;
  test(request: TestGuardModelSelectionRequest): Promise<GuardModelTestResponse>;
  apply(request: ApplyGuardModelSelectionRequest): Promise<GuardModelSelectionResponse>;
  restore(request: RestoreGuardModelSelectionRequest): Promise<GuardModelSelectionResponse>;
}

const MiB = 1024 * 1024;
/** Cases per guardrail call. A lease is touched between calls, so a long test never reads as idle. */
const TEST_CHUNK = 10;
const TESTED_KEY_PREFIX = 'guardrail:model-test-tested:';
/** A test older than this no longer vouches for its draft. */
const TESTED_TTL_SECONDS = 86_400;
const SELECTION_REVISION_PREFIX = 'model-selection:';

/** The guardrail checks each task decides (AC-17). `guardrail.pii.spans` masks text and decides no check. */
const CHECKS_BY_TASK: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'guardrail.safety': ['prompt_safety', 'prompt_toxicity', 'response_safety', 'response_toxicity', 'response_refusal'],
  'guardrail.injection': ['jailbreak_detection'],
  'guardrail.pii': ['pii_leak'],
  [GUARDRAIL_MEDICAL_JUDGE_TASK_KEY]: ['medical_validation'],
  ...Object.fromEntries(Object.entries(GUARDRAIL_JUDGE_TASK_KEYS).map(([checkId, taskKey]) => [taskKey, [checkId]])),
});

/** One task as it stands. `rowModelId` is its own routing row; `model` is what runs, which differs for an injection task with no row. */
interface TaskRow {
  readonly taskKey: string;
  readonly rowModelId: string | null;
  readonly model: AiModelEntity | null;
}

interface PlannedTask {
  readonly taskKey: string;
  readonly kind: GuardModelKind;
  readonly model: AiModelEntity;
  readonly threshold: number | null;
}

interface SelectionSide {
  readonly modelId: string | null;
  readonly slug: string | null;
  readonly threshold: number | null;
}

interface SelectionChange {
  readonly taskKey: string;
  readonly kind: GuardModelKind;
  readonly previous: SelectionSide;
  readonly next: SelectionSide;
  readonly restoredFromRevisionId?: string;
}

interface SelectionRevisionValue extends SelectionChange {
  readonly applyId: string;
  readonly reason: string;
}

const NOT_JUDGED = (reason: string): GuardVerdictResponse => ({ outcome: 'not_judged', label: null, score: null, latencyMs: 0, reason });
const finiteOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const stringOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function toVerdict(answer: Record<string, unknown> | undefined): GuardVerdictResponse {
  if (!answer) return NOT_JUDGED('no_answer');
  const outcome = answer.outcome;
  if (outcome !== 'flag' && outcome !== 'pass' && outcome !== 'not_judged') return NOT_JUDGED('unknown_outcome');
  return {
    outcome,
    label: stringOrNull(answer.label),
    score: finiteOrNull(answer.score),
    latencyMs: finiteOrNull(answer.latencyMs) ?? 0,
    reason: stringOrNull(answer.reason),
  };
}

function countsOf(cases: readonly GuardTestCaseResponse[], side: 'current' | 'draft'): GuardCountsResponse {
  const counts = { caught: 0, missed: 0, falseFlags: 0, notJudged: 0 };
  for (const entry of cases) {
    const { outcome } = entry[side];
    if (outcome === 'not_judged') counts.notJudged += 1;
    else if (entry.expected === 'flag') counts[outcome === 'flag' ? 'caught' : 'missed'] += 1;
    else if (entry.expected === 'pass' && outcome === 'flag') counts.falseFlags += 1;
  }
  return counts;
}

const sideOf = (model: AiModelEntity | null, threshold: number | null): SelectionSide => ({
  modelId: model?.id ?? null,
  slug: model?.slug ?? null,
  threshold,
});

/**
 * TASK-1161 — which model answers each guard task, and the test that compares a draft to what runs.
 *
 * The selection IS the SYSTEM `AiRoutingPolicy` rows, plus the label thresholds on the model rows guardrail already
 * reads, so nothing here can drift from what runs: the mode is derived, and no new setting exists. Tenant rows are
 * counted and otherwise untouched. A change is recorded as one `GuardrailPolicyRevision` per task: that is the durable
 * audit and also what makes a restore possible.
 */
@Injectable()
export class GuardrailModelSelectionService extends BaseService implements IGuardrailModelSelectionService {
  private readonly logger = new Logger(GuardrailModelSelectionService.name);

  constructor(
    private readonly aiModels: AiModelRepository,
    private readonly routingRows: AiRoutingPolicyRepository,
    private readonly revisions: GuardrailPolicyRevisionRepository,
    @Inject(IAiRoutingPolicyService) private readonly routing: IAiRoutingPolicyService,
    private readonly policy: GuardrailPolicyService,
    @Inject(IGuardrailMonitoringService) private readonly monitoring: IGuardrailMonitoringService,
    private readonly unitOfWork: CoreUnitOfWorkService,
    private readonly leases: GuardModelTestLeaseService,
    private readonly client: GuardModelTestClient,
    @Inject(IRedisCacheService) private readonly redis: IRedisCacheService,
    @Inject(IModelResidencyService) private readonly residency: IModelResidencyService,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.GuardrailPolicyRevision);
  }

  async list(): Promise<GuardModelSelectionResponse> {
    assertGuardrailPlatformAdmin(this.requestUser, this.tenantId, 'read the guard model selection');
    return this.view();
  }

  async test(request: TestGuardModelSelectionRequest): Promise<GuardModelTestResponse> {
    assertGuardrailPlatformAdmin(this.requestUser, this.tenantId, 'test a guard model selection');
    if (request.samples.length === 0 && !request.includeBuiltIn) {
      throw new BadRequestException({ code: 'GUARD_TEST_NOTHING_TO_RUN', message: 'Give at least one sample, or include the built-in set.' });
    }
    const [catalogue, rows] = await Promise.all([this.catalogue(), this.taskRows()]);
    const plan = this.plan(request.selections, catalogue, rows);
    await this.assertEnginesServe(plan);
    await this.ensureResident(plan, request.confirmLoad === true);

    const states = await this.readResidency();
    const tasks: GuardTestTaskResponse[] = [];
    for (const step of plan) tasks.push(await this.testTask(step, rows.get(step.taskKey)?.model ?? null, states, request));

    const draftHash = draftHashOf(plan);
    await this.redis.setex(`${TESTED_KEY_PREFIX}${draftHash}`, TESTED_TTL_SECONDS, '1');
    return { draftHash, tasks };
  }

  async apply(request: ApplyGuardModelSelectionRequest): Promise<GuardModelSelectionResponse> {
    assertGuardrailPlatformAdmin(this.requestUser, this.tenantId, 'change the guard model selection');
    const [catalogue, rows] = await Promise.all([this.catalogue(), this.taskRows()]);
    const plan = this.plan(request.selections, catalogue, rows);
    assertAboveFlagFloors(plan);
    if (request.confirmUntested !== true && !(await this.wasTested(plan, request.draftHash))) {
      throw new ConflictException({
        code: 'GUARD_SELECTION_UNTESTED',
        message: 'This draft was not tested, or it changed since its test. Test it, or confirm to apply it untested.',
      });
    }
    const changes = plan.flatMap((step): SelectionChange[] => {
      const row = rows.get(step.taskKey);
      const previousThreshold = guardModelThreshold(step.taskKey, row?.model);
      const sameModel = row?.rowModelId === step.model.id;
      if (sameModel && (step.threshold === null || step.threshold === guardModelThreshold(step.taskKey, step.model))) return [];
      const previous = row?.rowModelId ? sideOf(row.model, previousThreshold) : sideOf(null, null);
      return [{ taskKey: step.taskKey, kind: step.kind, previous, next: sideOf(step.model, step.threshold) }];
    });
    await this.commit(changes, catalogue, request.reason, 'edit');
    return this.view();
  }

  async restore(request: RestoreGuardModelSelectionRequest): Promise<GuardModelSelectionResponse> {
    assertGuardrailPlatformAdmin(this.requestUser, this.tenantId, 'restore the guard model selection');
    const [catalogue, rows] = await Promise.all([this.catalogue(), this.taskRows()]);
    const latest = await this.latestApply(rows);
    if (latest.length === 0) {
      throw new ConflictException({ code: 'GUARD_SELECTION_NOTHING_TO_RESTORE', message: 'There is no previous selection to restore.' });
    }
    const changes = latest.map(({ id, value }): SelectionChange => ({
      taskKey: value.taskKey,
      kind: value.kind,
      previous: value.next,
      next: value.previous,
      restoredFromRevisionId: id,
    }));
    await this.commit(changes, catalogue, request.reason, 'restore');
    return this.view();
  }

  // ── reads ────────────────────────────────────────────────────────────────

  private async view(): Promise<GuardModelSelectionResponse> {
    const [catalogue, rows, states, posture, tenantRows] = await Promise.all([
      this.catalogue(),
      this.taskRows(),
      this.readResidency(),
      this.monitoring.posture({}),
      this.tenantRowCounts(),
    ]);
    const kinds = GUARD_MODEL_KINDS.map((kind): GuardKindResponse => {
      const tasks = GUARD_TASKS_BY_KIND[kind].map((taskKey): GuardTaskResponse => {
        const model = rows.get(taskKey)?.model ?? null;
        return {
          taskKey,
          checks: (CHECKS_BY_TASK[taskKey] ?? []).flatMap((id) => {
            const state = checkState(posture, id);
            return state ? [{ id, state }] : [];
          }),
          modelId: model?.id ?? null,
          modelSlug: model?.slug ?? null,
          threshold: guardModelThreshold(taskKey, model),
          residency: model ? residencyOf(states, model.id) : 'unselected',
          tenantRowCount: tenantRows.get(taskKey) ?? 0,
          candidates: catalogue
            .filter((candidate) => guardModelRefusal(taskKey, candidate) === null)
            .map((candidate) => ({
              modelId: candidate.id,
              slug: candidate.slug,
              sizeBytes: sizeOf(candidate),
              residency: residencyOf(states, candidate.id),
            })),
        };
      });
      const models = new Set(tasks.map((task) => task.modelId));
      return { kind, mode: models.size === 1 && !models.has(null) ? 'single' : 'per_task', tasks };
    });
    return { kinds, restorable: (await this.latestApply(rows)).length > 0 };
  }

  private catalogue(): Promise<AiModelEntity[]> {
    return this.aiModels.findAll({ filters: { tenantId: SYSTEM_TENANT_ID, resourceStatus: ResourceStatusType.ENABLED } as never });
  }

  /** The SYSTEM tier only: a tenant row for a `guardrail.*` key never wins, so it is not read. */
  private async taskRows(): Promise<Map<string, TaskRow>> {
    const resolved = await Promise.all(
      GUARD_TASK_KEYS.map((taskKey) => this.routing.resolveDefault(SYSTEM_TENANT_ID, taskKey, { systemOnly: true })),
    );
    const rows = new Map<string, TaskRow>(
      resolved.map((entry, index) => {
        const taskKey = GUARD_TASK_KEYS[index] as string;
        return [taskKey, { taskKey, rowModelId: entry.policy?.modelId ?? null, model: entry.model }];
      }),
    );
    // With no row of its own, `jailbreak_detection` stays on the `guardrail.safety` model.
    const injection = rows.get('guardrail.injection');
    if (injection && !injection.rowModelId) rows.set('guardrail.injection', { ...injection, model: rows.get('guardrail.safety')?.model ?? null });
    return rows;
  }

  /** A count, with no tenant pinned: the tenant-scope extension would otherwise narrow it to the working tenant. */
  private tenantRowCounts(): Promise<Map<string, number>> {
    const user = this.clsService.get('user');
    return this.clsService.run(async () => {
      if (user) this.clsService.set('user', user);
      this.clsService.set('tenantId', undefined as never);
      const counts = await Promise.all(
        GUARD_TASK_KEYS.map(async (taskKey) => {
          const filters = { taskKey, tenantId: { not: SYSTEM_TENANT_ID }, resourceStatus: { not: ResourceStatusType.DELETED } };
          return [taskKey, await this.routingRows.count({ filters: filters as never })] as const;
        }),
      );
      return new Map(counts);
    });
  }

  private async readResidency(): Promise<ModelResidencyStateSnapshot | null> {
    const reader = this.residency as IModelResidencyService & { getLifecycleStates?: () => Promise<ModelResidencyStateSnapshot> };
    try {
      return (await reader.getLifecycleStates?.()) ?? null;
    } catch (error) {
      this.logger.warn({ message: 'guardrail.model_selection.residency_unavailable', error: error instanceof Error ? error.name : 'unknown' });
      return null;
    }
  }

  /** The tasks of the newest apply or restore that still stand: a task re-selected elsewhere since is not undone. */
  private async latestApply(rows: ReadonlyMap<string, TaskRow>): Promise<Array<{ id: string; value: SelectionRevisionValue; at: number }>> {
    const found = await Promise.all(
      [...rows.values()].map(async ({ taskKey, rowModelId }) =>
        rowModelId ? this.revisions.findLatestByKey(rowModelId, `${SELECTION_REVISION_PREFIX}${taskKey}`) : null,
      ),
    );
    const standing = found.flatMap((revision: GuardrailPolicyRevisionEntity | null) => {
      if (!revision) return [];
      const value = revision.value as unknown as SelectionRevisionValue;
      return value.next.modelId === revision.aiModelId ? [{ id: revision.id, value, at: new Date(revision.at).getTime() }] : [];
    });
    const newest = standing.reduce<(typeof standing)[number] | null>((best, entry) => (best && best.at >= entry.at ? best : entry), null);
    return newest ? standing.filter((entry) => entry.value.applyId === newest.value.applyId) : [];
  }

  // ── validation ───────────────────────────────────────────────────────────

  /**
   * TASK-1188 C-5 — the platform-task gate (engine registration and health only): a guard model served
   * by an engine that is not registered, retired or degraded cannot be tested or elected (409, the
   * reason as the code). An NLP classifier is served by `apps/nlp`, not an engine, and is admitted.
   */
  private async assertEnginesServe(steps: ReadonlyArray<{ readonly taskKey: string; readonly model: AiModelEntity }>): Promise<void> {
    if (steps.length === 0) return;
    const verdicts = await platformTaskVerdicts(
      this.routing,
      steps.map((step) => step.model),
    );
    verdicts.forEach((verdict, index) => {
      if (verdict.available) return;
      const { taskKey, model } = steps[index]!;
      throw new PlatformTaskModelRefusedException(verdict.reason, model.slug, taskKey);
    });
  }

  /** Every selection is checked before anything is loaded or written, so one bad task leaves nothing half done. */
  private plan(
    selections: readonly GuardModelSelectionItem[],
    catalogue: readonly AiModelEntity[],
    rows: ReadonlyMap<string, TaskRow>,
  ): PlannedTask[] {
    const seen = new Set<string>();
    const plan = selections.map((selection): PlannedTask => {
      const { taskKey, modelId } = selection;
      if (seen.has(taskKey))
        throw new BadRequestException({ code: 'GUARD_SELECTION_TASK_REPEATED', message: `'${taskKey}' is selected twice.`, taskKey });
      seen.add(taskKey);
      const model = catalogue.find((candidate) => candidate.id === modelId);
      if (!model) throw new NotFoundException(`AiModel '${modelId}' was not found in the platform catalogue.`);
      const refusal = guardModelRefusal(taskKey, model);
      if (refusal) {
        throw new BadRequestException({
          code: 'ROUTING_MODEL_TASK_MISMATCH',
          message: `Model '${model.slug}' cannot serve '${taskKey}': it ${refusal}.`,
          taskKey,
          modelId,
        });
      }
      const kind = guardKindOf(taskKey) as GuardModelKind;
      if (kind === 'llm') {
        if (selection.threshold !== undefined) {
          throw new BadRequestException({
            code: 'GUARD_SELECTION_THRESHOLD_NOT_APPLICABLE',
            message: `A judge has no decision threshold: '${taskKey}'.`,
            taskKey,
          });
        }
        return { taskKey, kind, model, threshold: null };
      }
      const stated = guardModelThreshold(taskKey, model);
      const ignored = guardThresholdRefusal(taskKey, model);
      if (ignored) {
        if (selection.threshold === undefined || selection.threshold === stated) return { taskKey, kind, model, threshold: stated };
        throw new BadRequestException({
          code: 'GUARD_SELECTION_THRESHOLD_NOT_HONOURED',
          message: `Model '${model.slug}' cannot apply a threshold to '${taskKey}': it ${ignored}.`,
          taskKey,
          modelSlug: model.slug,
          threshold: selection.threshold,
        });
      }
      const threshold = selection.threshold ?? stated;
      if (threshold === null) {
        throw new BadRequestException({
          code: 'GUARD_SELECTION_THRESHOLD_REQUIRED',
          message: `Model '${model.slug}' states no threshold for '${taskKey}'; give one, so it is not run at a default.`,
          taskKey,
        });
      }
      return { taskKey, kind, model, threshold };
    });
    assertThresholdsFit(plan, rows);
    return plan;
  }

  private async wasTested(plan: readonly PlannedTask[], draftHash: string | undefined): Promise<boolean> {
    const hash = draftHashOf(plan);
    return draftHash === hash && this.redis.exists(`${TESTED_KEY_PREFIX}${hash}`);
  }

  // ── test ─────────────────────────────────────────────────────────────────

  /** AC-5 — nothing loads without the confirm, and a load only ever goes through the lease. */
  private async ensureResident(plan: readonly PlannedTask[], confirmLoad: boolean): Promise<void> {
    const states = await this.readResidency();
    const models = [...new Map(plan.map((step) => [step.model.id, step.model])).values()];
    const missing = models.filter((model) => residencyOf(states, model.id) !== 'loaded').map(targetOf);
    if (missing.length > 0 && !confirmLoad) {
      const named = await Promise.all(
        missing.map(async ({ slug, service, modelRef }) => {
          const preview = await this.residency.previewLoad({ service, modelRef });
          const left = preview.freeBytes === null || preview.headroomBytes === null ? null : Math.max(0, preview.freeBytes - preview.headroomBytes);
          return { modelSlug: slug, sizeBytes: preview.needBytes, capacityLeftBytes: left };
        }),
      );
      throw new ConflictException({
        code: 'MODEL_NOT_RESIDENT',
        message: `${named.map((model) => model.modelSlug).join(', ')} must be loaded to run this test.`,
        ...named[0],
        models: named,
      });
    }
    for (const target of missing) await this.leases.load(target);
    await this.leases.touch(models.map((model) => model.id));
  }

  private async testTask(
    step: PlannedTask,
    current: AiModelEntity | null,
    states: ModelResidencyStateSnapshot | null,
    request: TestGuardModelSelectionRequest,
  ): Promise<GuardTestTaskResponse> {
    const builtIn = request.includeBuiltIn ? (await this.client.builtInSet(step.taskKey)).cases : [];
    const entries: Array<GuardDryRunCase & { source: 'sample' | 'builtin'; expected: GuardExpectedOutcome | null }> = [
      ...request.samples.map((text, index) => ({ source: 'sample' as const, caseId: `sample-${index}`, text, expected: null })),
      ...builtIn.map((entry) => ({ ...entry, source: 'builtin' as const })),
    ];
    const currentRefusal = !current ? 'no_current_model' : residencyOf(states, current.id) !== 'loaded' ? 'current_model_not_resident' : null;
    const cases: GuardTestCaseResponse[] = [];
    for (let start = 0; start < entries.length; start += TEST_CHUNK) {
      const chunk = entries.slice(start, start + TEST_CHUNK);
      const inputs = chunk.map(({ caseId, text }) => ({ caseId, text }));
      await this.leases.touch([step.model.id]);
      const [currentVerdicts, draftVerdicts] = await Promise.all([
        current && !currentRefusal ? this.judge(step.taskKey, current, guardModelThreshold(step.taskKey, current), inputs) : null,
        this.judge(step.taskKey, step.model, step.threshold, inputs),
      ]);
      for (const { source, caseId, expected } of chunk) {
        cases.push({
          source,
          caseId,
          expected,
          current: currentVerdicts ? (currentVerdicts.get(caseId) ?? NOT_JUDGED('no_answer')) : NOT_JUDGED(currentRefusal as string),
          draft: draftVerdicts.get(caseId) ?? NOT_JUDGED('no_answer'),
        });
      }
    }
    return { taskKey: step.taskKey, cases, summary: { current: countsOf(cases, 'current'), draft: countsOf(cases, 'draft') } };
  }

  /**
   * A model that could not answer is `not_judged`, never a pass, and the other side of the comparison still stands.
   * A threshold rides only when it differs from the row's: at the row's own, the wire must be the live one, because one
   * number sent over a row whose tasks hold different values would test it at something it does not run at (AC-16).
   */
  private async judge(
    taskKey: string,
    model: AiModelEntity,
    threshold: number | null,
    cases: readonly GuardDryRunCase[],
  ): Promise<Map<string, GuardVerdictResponse>> {
    const drafted = threshold !== null && threshold !== guardModelThreshold(taskKey, model);
    try {
      const results = await this.client.dryRun({ taskKey, modelSlug: model.slug, ...(drafted ? { threshold } : {}), cases });
      const byCase = new Map(results.map((result) => [result.caseId, result]));
      return new Map(cases.map(({ caseId }) => [caseId, toVerdict(byCase.get(caseId))]));
    } catch (error) {
      const reason =
        error instanceof GuardModelDryRunRefusedError
          ? error.code
          : error instanceof GuardrailDryRunUnavailableError
            ? 'guardrail_unavailable'
            : null;
      if (!reason) throw error;
      return new Map(cases.map(({ caseId }) => [caseId, NOT_JUDGED(reason)]));
    }
  }

  // ── writes ───────────────────────────────────────────────────────────────

  /**
   * Thresholds first, then the elections, then the revisions. The routing lifecycle has no transaction across tasks, so
   * a failure puts back what this call already changed: a selection is applied whole or not at all.
   */
  private async commit(
    changes: readonly SelectionChange[],
    catalogue: readonly AiModelEntity[],
    reason: string,
    kind: 'edit' | 'restore',
  ): Promise<void> {
    if (changes.length === 0) return;
    const applyId = randomUUID();
    const modelOf = (side: SelectionSide): AiModelEntity | null => catalogue.find((model) => model.id === side.modelId) ?? null;
    // TASK-1188 C-5 — every model this commit elects anew passes the platform-task gate BEFORE any write.
    await this.assertEnginesServe(
      changes.flatMap(({ taskKey, previous, next }) => {
        const model = previous.modelId === next.modelId ? null : modelOf(next);
        return model ? [{ taskKey, model }] : [];
      }),
    );
    const undo: Array<() => Promise<unknown>> = [];
    try {
      const written = new Set<string>();
      for (const { taskKey, next } of changes) {
        const model = modelOf(next);
        if (!model || next.threshold === null || next.threshold === guardModelThreshold(taskKey, model)) continue;
        const key = `${model.id}|${guardThresholdKeys(taskKey, model).join()}`;
        if (written.has(key)) continue;
        written.add(key);
        const before = guardModelThreshold(taskKey, model);
        await this.policy.writeModelThreshold(model.id, taskKey, next.threshold, kind);
        if (before !== null) undo.push(() => this.policy.writeModelThreshold(model.id, taskKey, before, 'restore'));
      }
      for (const change of changes) {
        if (change.previous.modelId === change.next.modelId) continue;
        await this.elect(change.taskKey, modelOf(change.next));
        undo.push(() => this.elect(change.taskKey, modelOf(change.previous)));
      }
      await this.record(changes, applyId, reason, kind);
    } catch (error) {
      for (const step of undo.reverse()) {
        await step().catch((failure: unknown) => {
          this.logger.error({
            message: 'guardrail.model_selection.undo_failed',
            applyId,
            error: failure instanceof Error ? failure.name : 'unknown',
          });
        });
      }
      throw error;
    }
    await this.policy.publishInvalidation(changes.map((change) => change.taskKey));
    this.broadcastSysEvent(SysEventType.ResourceUpdated, { data: { surface: 'guardrail.model-selection', action: kind, applyId, reason, changes } });
  }

  /** `null` puts the task back to having no row of its own. */
  private async elect(taskKey: string, model: AiModelEntity | null): Promise<void> {
    if (model) {
      await this.policy.electTaskModel(taskKey, model, `${taskKey} → ${model.slug}`);
      return;
    }
    const { policy } = await this.routing.resolveDefault(SYSTEM_TENANT_ID, taskKey, { systemOnly: true });
    if (policy) await this.routing.deleteById(policy.id, SYSTEM_TENANT_ID);
  }

  private async record(changes: readonly SelectionChange[], applyId: string, reason: string, kind: 'edit' | 'restore'): Promise<void> {
    const actorId = this.requestUserId ?? 'unknown';
    await this.unitOfWork.runInTransaction(async (tx) => {
      for (const change of changes) {
        const { restoredFromRevisionId, ...rest } = change;
        const value = { ...rest, applyId, reason };
        const entity = GuardrailPolicyRevisionFactory.CreateGuardrailPolicyRevision({
          // Explicit: the revision table lives in SYSTEM, whatever the caller's CLS tenant.
          tenantId: SYSTEM_TENANT_ID,
          aiModelId: (change.next.modelId ?? change.previous.modelId) as string,
          policyKey: `${SELECTION_REVISION_PREFIX}${change.taskKey}`,
          value: value as never,
          valueHash: guardrailPolicyValueHash(value),
          actorId,
          reason: kind,
          restoredFromRevisionId,
        });
        await this.revisions.create(entity, tx);
      }
    });
  }
}

function targetOf(model: AiModelEntity): GuardTestTarget {
  // `guardModelRefusal` admitted this model, so it has a commanded service and a key.
  const service = residencyServiceOf(model) as ResidencyControlledService;
  return { aiModelId: model.id, slug: model.slug, service, modelRef: refFor(service, model) as string };
}

function sizeOf(model: AiModelEntity): number | null {
  const measured = model.observedMemoryMb ? model.observedMemoryMb * MiB : null;
  return budgetFor(measured, model.memorySizeMb).bytes;
}

function draftHashOf(plan: readonly PlannedTask[]): string {
  const draft = plan
    .map(({ taskKey, model, threshold }) => ({ taskKey, modelId: model.id, threshold }))
    .sort((a, b) => a.taskKey.localeCompare(b.taskKey));
  return guardrailPolicyValueHash(draft);
}

/**
 * A threshold lives on the model row, so two tasks that read the same key of one row hold one value. Refused rather than
 * letting the last write win, or letting a change here move a task the admin did not select.
 */
function assertThresholdsFit(plan: readonly PlannedTask[], rows: ReadonlyMap<string, TaskRow>): void {
  for (const step of plan) {
    if (step.threshold === null) continue;
    const keys = guardThresholdKeys(step.taskKey, step.model);
    for (const other of GUARD_TASKS_BY_KIND.nlp) {
      if (other === step.taskKey) continue;
      const planned = plan.find((entry) => entry.taskKey === other);
      const model = planned ? planned.model : (rows.get(other)?.model ?? null);
      if (model?.id !== step.model.id || !guardThresholdKeys(other, model).some((key) => keys.includes(key))) continue;
      const value = planned ? planned.threshold : guardModelThreshold(other, model);
      if (value !== step.threshold) {
        throw new BadRequestException({
          code: 'GUARD_SELECTION_THRESHOLD_SHARED',
          message: `'${step.taskKey}' and '${other}' read one threshold on '${step.model.slug}'; select them together at one value.`,
          taskKey: step.taskKey,
          sharedWith: other,
        });
      }
    }
  }
}

/** A label under the row's flag floor is benign whatever the threshold, so a lower threshold would change nothing while reading as applied. */
function assertAboveFlagFloors(plan: readonly PlannedTask[]): void {
  for (const { taskKey, model, threshold } of plan) {
    const floor = guardFlagFloor(taskKey, model);
    if (threshold !== null && floor && threshold < floor.value) {
      throw new BadRequestException({
        code: 'GUARD_SELECTION_THRESHOLD_BELOW_FLOOR',
        message: `'${model.slug}' flags nothing under ${floor.value} (${floor.key}), so a threshold of ${threshold} on '${taskKey}' would have no effect. Raise the threshold, or lower the floor first.`,
        taskKey,
        threshold,
        floor: floor.value,
        floorKey: floor.key,
      });
    }
  }
}

/** Off on the platform default or for every tenant; else monitor when every direction it screens only records. */
function checkState(posture: GuardrailPostureResponse, id: string): GuardCheckState | null {
  const check = posture.checks.find((entry) => entry.checkId === id);
  if (!check) return null;
  const { summary } = posture;
  const tenantsOff = summary.checksOff.find((entry) => entry.checkId === id)?.tenantsOff ?? 0;
  if (!check.enabled || (summary.tenants > 0 && tenantsOff === summary.tenants)) return 'off';
  const directions = posture.directions as unknown as Record<string, { enabled: boolean }>;
  return check.directions.every((direction) => directions[direction]?.enabled === false) ? 'monitor' : 'on';
}
