import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ActionConfirmationService } from '../settings-registry/action-confirmation.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  CoreDatabaseService,
  DepartmentRepository,
  PipelinePolicyScope,
  ResourceType,
  SysEventType,
  WorkflowAssignmentChangeFactory,
  WorkflowAssignmentChangeRepository,
  WorkflowAssignmentEntity,
  WorkflowAssignmentFactory,
  WorkflowAssignmentRepository,
  WorkflowDefinitionRepository,
} from '@arcaai/domains';
import { agentTagProblems, agentTagsSatisfy, canonicalAgentTags, WORKFLOW_NODE_REGISTRY } from '@arcaai/workflow-contract';
import { BaseService } from '../../common';
import { IActiveUserContext } from '../../interfaces';
import { IDepartmentAdminGuard, PersonalizationErrorCode } from '../personalization/contracts';
import { UpsertWorkflowAssignmentRequest, WorkflowAssignmentResponse } from './dto';
import {
  IWorkflowAssignmentService,
  ResolvedWorkflowAssignment,
  WorkflowAssignmentErrorCode,
  WorkflowAssignmentSource,
  WorkflowSetEntry,
  WorkflowSets,
} from './IWorkflowAssignmentService';
import { WorkflowAssignmentDtoMapper } from './workflow-assignment.dto.mapper';

/**
 * The palettes a definition may target, derived from the code-owned node
 * registry rather than re-declared here — `paletteKey` is never a free string
 * at the API boundary (the same call `WorkflowDefinitionService` makes for
 * graphs). A palette with no registered node types cannot be assigned, which
 * is the fail-closed answer, not a gap.
 */
function registeredPalettes(): ReadonlySet<string> {
  return new Set(
    Object.values(WORKFLOW_NODE_REGISTRY)
      .map((descriptor) => descriptor.paletteKey)
      .filter((key): key is string => typeof key === 'string'),
  );
}

/**
 * The tiers this ticket exposes. DOCTOR is structurally supported by the cascade
 * but is a product decision nobody has made (so it is rejected.
 */
const WRITABLE_SCOPES: ReadonlySet<PipelinePolicyScope> = new Set([PipelinePolicyScope.TENANT, PipelinePolicyScope.DEPARTMENT]);

/** Prisma's unique-constraint violation (the one-default-per-key partial index, or one row per (key, slug)). */
function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';
}

/** The identity of one assignment key — a set of rows, exactly one of them the default. */
interface AssignmentKey {
  tenantId: string;
  scope: PipelinePolicyScope;
  scopeId: string | null;
  paletteKey: string;
  selectorKey: string;
}

/**
 * WHICH workflow definition governs a scope for a palette.
 *
 * Two responsibilities: OCC-guarded CRUD with referential validation at WRITE
 * time, and `resolve()` — the `department → tenant → platform default` walk.
 * TASK-891 adds an optional TAG SELECTOR within the department/tenant tiers
 * (mirrors `AgentAssignmentService`'s TASK-884 selector), so the platform
 * default remains the ONLY tier `walkCascade` would still describe; the two
 * real tiers are now walked candidate-by-candidate here instead.
 */
@Injectable()
export class WorkflowAssignmentService extends BaseService implements IWorkflowAssignmentService {
  private readonly logger = new Logger(WorkflowAssignmentService.name);

  constructor(
    private readonly assignmentRepository: WorkflowAssignmentRepository,
    private readonly changeRepository: WorkflowAssignmentChangeRepository,
    private readonly workflowDefinitionRepository: WorkflowDefinitionRepository,
    private readonly departmentRepository: DepartmentRepository,
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    // TASK-1057 — the platform policy deciding whether this action demands a reason. TRAILING and
    // @Optional() like every dependency above; the module always wires it, and only a hand-built
    // fixture omits it (absent ⇒ no policy, no stamp).
    @Optional() private readonly confirmations?: ActionConfirmationService,
    // TASK-1102 AC-12 — department admins reach DEPARTMENT-scope rows only for the departments they
    // administer. Row-DEPENDENT, so it runs after the department / row lookup. Trailing and
    // @Optional() like `confirmations`: the module always wires it (stage-C stub until L-ROLE).
    @Optional() private readonly departmentAdminGuard?: IDepartmentAdminGuard,
  ) {
    super(eventEmitter, clsService, ResourceType.WorkflowAssignment);
  }

  // ---------------------------------------------------------------------
  // Resolution
  // ---------------------------------------------------------------------

  async resolve(
    tenantId: string,
    paletteKey: string,
    departmentId?: string | null,
    selectorTags: readonly string[] = [],
  ): Promise<ResolvedWorkflowAssignment> {
    const requestTags = canonicalAgentTags([...selectorTags]);
    const candidates: Array<{ source: WorkflowAssignmentSource; slug: string; selector: string[] }> = [];

    // TIER order: department → tenant → platform default. WITHIN each tier, TASK-891's
    // selector applies (mirrors AgentAssignmentService.resolve's TASK-884 walk): the rows
    // whose `key:value` selector is a SUBSET of the request's tags, most specific first,
    // unqualified last — so a request carrying no tags sees exactly the one unqualified
    // row each tier always had.
    if (departmentId) {
      candidates.push(...(await this.tierCandidates(tenantId, PipelinePolicyScope.DEPARTMENT, departmentId, paletteKey, requestTags, 'department')));
    }
    candidates.push(...(await this.tierCandidates(tenantId, PipelinePolicyScope.TENANT, null, paletteKey, requestTags, 'tenant')));

    // First-match-wins, but a matched row must also RESOLVE: an assignment is a REFERENCE
    // and a reference can rot (the definition was deprecated or soft-deleted since). Skip
    // it with a warning and keep walking — never serve a stale slug, never silently
    // substitute one either.
    for (const candidate of candidates) {
      const published = await this.workflowDefinitionRepository.findPublishedBySlug(tenantId, candidate.slug);
      if (published && published.paletteKey === paletteKey) {
        return { workflowDefinitionSlug: candidate.slug, source: candidate.source, selector: candidate.selector };
      }
      this.logger.warn({
        message: 'Workflow assignment points at a slug with no ACTIVE PUBLISHED definition — skipping this tier',
        tenantId,
        paletteKey,
        departmentId: departmentId ?? null,
        workflowDefinitionSlug: candidate.slug,
        assignedAt: candidate.source,
        selector: candidate.selector,
      });
    }

    // `null` is the code default: NO tier assigned anything resolvable, so the caller
    // keeps its own platform-default resolution. Falling back to it is the declared last
    // tier, not a silent substitution.
    return { workflowDefinitionSlug: null, source: 'platform-default', selector: [] };
  }

  /**
   * One tier's rows that the request's tags SATISFY, ordered most specific first.
   *
   * Specificity is the selector's length, and ties are broken by the canonical selector
   * string so the order is total and deterministic — two equally specific selectors must
   * not resolve differently between two identical requests. Mirrors
   * `AgentAssignmentService.tierCandidates` (TASK-884).
   */
  private async tierCandidates(
    tenantId: string,
    scope: PipelinePolicyScope,
    scopeId: string | null,
    paletteKey: string,
    requestTags: readonly string[],
    source: WorkflowAssignmentSource,
  ): Promise<Array<{ source: WorkflowAssignmentSource; slug: string; selector: string[] }>> {
    const rows = await this.assignmentRepository.findAllForScope(tenantId, scope, scopeId, paletteKey);
    return (
      rows
        // TASK-1102 (OD-12) — a key may hold a SET of workflows; only its default row serves the
        // cascade. A non-default sibling is selectable by slug at open, never resolved implicitly.
        .filter((row) => row.isDefault !== false)
        .map((row) => ({ row, selector: row.selectorKey ? row.selectorKey.split(',') : [] }))
        .filter(({ selector }) => agentTagsSatisfy(requestTags, selector))
        .sort((a, b) => b.selector.length - a.selector.length || a.row.selectorKey.localeCompare(b.row.selectorKey))
        .map(({ row, selector }) => ({ source, slug: row.workflowDefinitionSlug, selector }))
    );
  }

  // ---------------------------------------------------------------------
  // CRUD
  // ---------------------------------------------------------------------

  async listForPalette(paletteKey: string): Promise<WorkflowAssignmentResponse[]> {
    const tenantId = this.requireTenant();
    const all = await this.assignmentRepository.findAllForPalette(tenantId, paletteKey);
    // W4 B8 — a department admin reads only the DEPARTMENT rows of the departments they administer.
    const managed = await this.managedDepartmentIds(tenantId);
    const rows = managed === null ? all : all.filter((row) => WorkflowAssignmentService.inManagedDepartments(row, managed));

    this.broadcastSysEvent(SysEventType.ResourceViewed, { data: { paletteKey, count: rows.length } });

    return rows.map(WorkflowAssignmentDtoMapper.toResponse);
  }

  async getById(id: string): Promise<WorkflowAssignmentResponse> {
    const entity = await this.loadOwned(id);
    // W4 B8 — row-DEPENDENT, so after the lookup: an unknown / foreign id is 404 first.
    // AUTH-NOTE: department admins read only their departments' rows (IDepartmentAdminGuard.managedDepartmentIds).
    const managed = await this.managedDepartmentIds(entity.tenantId);
    if (managed !== null && !WorkflowAssignmentService.inManagedDepartments(entity, managed)) {
      throw new ForbiddenException({
        message: 'This workflow assignment belongs to a department you do not administer, or to the tenant tier.',
        code: PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE,
      });
    }
    this.broadcastSysEvent(SysEventType.ResourceViewed, { resourceId: entity.id });
    return WorkflowAssignmentDtoMapper.toResponse(entity);
  }

  /** `null` = not department-limited (or no guard wired): every row of the tenant is readable. */
  private async managedDepartmentIds(tenantId: string): Promise<string[] | null> {
    return (await this.departmentAdminGuard?.managedDepartmentIds(tenantId)) ?? null;
  }

  private static inManagedDepartments(row: WorkflowAssignmentEntity, managed: readonly string[]): boolean {
    return row.scope === PipelinePolicyScope.DEPARTMENT && !!row.scopeId && managed.includes(row.scopeId);
  }

  /**
   * TASK-1102 (OD-12) — a key `(scope, scopeId, paletteKey, selector)` holds a SET of workflows,
   * exactly one of them the default. Two writes share this method:
   *
   *  - **POST (no expected version)** — ADD a workflow to the key's set. The first row of a key
   *    becomes its default; every later one joins as a non-default (switch it with
   *    {@link setDefault}). Re-posting a slug already in the set is an idempotent no-op.
   *  - **PATCH (If-Match)** — RE-POINT the key's default row to another slug, as before sets
   *    existed. A slug that is already a sibling in the set is 409: one row per (key, slug).
   *
   * The row edit and its WORM change record commit in ONE transaction — an assignment is never
   * changed without its audit row, and vice versa.
   */
  async upsert(dto: UpsertWorkflowAssignmentRequest, expectedVersion?: number): Promise<WorkflowAssignmentResponse> {
    const tenantId = this.requireTenant();
    const scope = dto.scope;
    const scopeId = scope === PipelinePolicyScope.TENANT ? null : (dto.scopeId ?? null);

    if (!WRITABLE_SCOPES.has(scope)) {
      throw new BadRequestException(`Workflow assignments support TENANT and DEPARTMENT scope only, not ${scope}.`);
    }
    if (scope === PipelinePolicyScope.DEPARTMENT && !scopeId) {
      throw new BadRequestException('A DEPARTMENT-scope assignment requires scopeId (the department id).');
    }
    if (!registeredPalettes().has(dto.paletteKey)) {
      throw new BadRequestException(`Unknown palette '${dto.paletteKey}'.`);
    }

    // Existence first (404 for a foreign department), privilege second (403 for a sibling department).
    await this.assertDepartmentInTenant(scope, scopeId);
    await this.assertMayManageScope(tenantId, scope, scopeId);
    await this.assertSlugPublished(tenantId, dto.paletteKey, dto.workflowDefinitionSlug);

    // TASK-891 — the selector is part of the row's IDENTITY, not one of its editable
    // fields: it is in the uniqueness key, so a different selector addresses a DIFFERENT
    // assignment. Canonicalising here is what makes `{a,b}` and `{b,a}` one row rather
    // than two rows competing for the same tier (mirrors `AgentAssignmentService.upsert`).
    const selectorKey = this.canonicalSelector(dto.selectorTags);

    const changedBy = this.requestUserId ?? null;
    const reason = dto.reason ?? null;
    const confirmation = this.confirmations?.assert('workflowAssignment.set', { value: dto.reason });
    const existing = await this.assignmentRepository.findForScopeSelector(tenantId, scope, scopeId, dto.paletteKey, selectorKey);
    const versionFromCaller = expectedVersion ?? dto.expectedVersion;

    if (existing && versionFromCaller === undefined) {
      // POST onto a key that already has a default: add the slug to the set (or find it there).
      if (existing.workflowDefinitionSlug === dto.workflowDefinitionSlug) {
        return WorkflowAssignmentDtoMapper.toResponse(existing); // idempotent no-op — nothing to write or audit.
      }
      const sibling = await this.findSibling(tenantId, existing, dto.workflowDefinitionSlug);
      if (sibling) return WorkflowAssignmentDtoMapper.toResponse(sibling);
      return this.createRow({
        tenantId,
        scope,
        scopeId,
        paletteKey: dto.paletteKey,
        selectorKey,
        slug: dto.workflowDefinitionSlug,
        isDefault: false,
        changedBy,
        reason,
        confirmation,
      });
    }

    if (existing) {
      const beforeSlug = existing.workflowDefinitionSlug;
      // OCC precondition BEFORE the no-changes short-circuit: a stale client must
      // get 412 ("you are stale, refetch"), not 400/200, even when the payload
      // would change nothing. RFC 7232 evaluates preconditions independently of
      // the payload; the CAS below still guards concurrent writers.
      this.assertExpectedVersion(existing, versionFromCaller);
      if (beforeSlug !== dto.workflowDefinitionSlug && (await this.findSibling(tenantId, existing, dto.workflowDefinitionSlug))) {
        throw new ConflictException({
          message: `'${dto.workflowDefinitionSlug}' is already in this assignment's workflow set. Make that row the default (PATCH :id/default) instead.`,
          code: WorkflowAssignmentErrorCode.WORKFLOW_ASSIGNMENT_DUPLICATE,
        });
      }
      existing.workflowDefinitionSlug = dto.workflowDefinitionSlug;
      if (!existing.hasChanges) {
        return WorkflowAssignmentDtoMapper.toResponse(existing); // idempotent no-op — nothing to write or audit.
      }
      existing.updatedBy = changedBy;
      existing.validate();

      const casVersion = versionFromCaller ?? existing.version;
      const updated = await this.databaseService.baseClient.$transaction(async (tx) => {
        const saved = await this.assignmentRepository.updateWithVersion(existing.id, existing, casVersion, tx);
        await this.appendChange(
          { tenantId, scope, scopeId, paletteKey: dto.paletteKey, changedBy, reason },
          { beforeSlug, afterSlug: saved.workflowDefinitionSlug, assignmentVersion: saved.version },
          tx,
        );
        return saved;
      });

      this.broadcastSysEvent(SysEventType.ResourceUpdated, {
        resourceId: updated.id,
        data: {
          previousVersion: casVersion,
          newVersion: updated.version,
          beforeSlug,
          afterSlug: updated.workflowDefinitionSlug,
          ...(confirmation ? { confirmation } : {}),
        },
      });
      return WorkflowAssignmentDtoMapper.toResponse(updated);
    }

    // The first row of a key is its default (exactly one default per key).
    return this.createRow({
      tenantId,
      scope,
      scopeId,
      paletteKey: dto.paletteKey,
      selectorKey,
      slug: dto.workflowDefinitionSlug,
      isDefault: true,
      changedBy,
      reason,
      confirmation,
    });
  }

  /**
   * TASK-1102 (OD-12) — make one row its key's default. The current default is demoted and the
   * target promoted in ONE transaction, demotion first, so the partial "one default per key" index
   * never sees two. Both writes are compare-and-set: the target against the caller's If-Match
   * version, the demoted row against the version just read. The WORM change row records the key's
   * governed fact moving from the old default's slug to the new one.
   */
  async setDefault(id: string, expectedVersion?: number, reason?: string | null): Promise<WorkflowAssignmentResponse> {
    const target = await this.loadOwned(id);
    await this.assertMayManageScope(target.tenantId, target.scope, target.scopeId ?? null);

    if (target.isDefault) {
      this.assertExpectedVersion(target, expectedVersion);
      return WorkflowAssignmentDtoMapper.toResponse(target); // already the default — nothing to write or audit.
    }
    this.assertExpectedVersion(target, expectedVersion);

    const scopeId = target.scopeId ?? null;
    const current = await this.assignmentRepository.findDefaultForScopeSelector(
      target.tenantId,
      target.scope,
      scopeId,
      target.paletteKey,
      target.selectorKey,
    );
    const changedBy = this.requestUserId ?? null;
    const casVersion = expectedVersion ?? target.version;

    const promoted = await this.databaseService.baseClient.$transaction(async (tx) => {
      if (current && current.id !== target.id) {
        current.isDefault = false;
        current.updatedBy = changedBy;
        await this.assignmentRepository.updateWithVersion(current.id, current, current.version, tx);
      }
      target.isDefault = true;
      target.updatedBy = changedBy;
      const saved = await this.assignmentRepository.updateWithVersion(target.id, target, casVersion, tx);
      await this.appendChange(
        { tenantId: target.tenantId, scope: target.scope, scopeId, paletteKey: target.paletteKey, changedBy, reason: reason ?? null },
        { beforeSlug: current?.workflowDefinitionSlug ?? null, afterSlug: saved.workflowDefinitionSlug, assignmentVersion: saved.version },
        tx,
      );
      return saved;
    });

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: promoted.id,
      data: {
        action: 'setDefault',
        previousVersion: casVersion,
        newVersion: promoted.version,
        demotedAssignmentId: current?.id ?? null,
        beforeSlug: current?.workflowDefinitionSlug ?? null,
        afterSlug: promoted.workflowDefinitionSlug,
      },
    });
    return WorkflowAssignmentDtoMapper.toResponse(promoted);
  }

  /**
   * TASK-1102 (OD-12) — the department's and the tenant's workflow SETS for one palette: every live
   * row of each tier, across selectors, de-duplicated by slug. `isDefault` marks the slug that is
   * the tier's UNQUALIFIED (`''`) default — the one `resolve()` serves when no visit-type row
   * matches. Reads only; references are NOT re-checked for publication here (callers that list
   * them filter against the selectable definitions, the gate refuses an unpublished slug anyway).
   */
  async listWorkflowSets(tenantId: string, paletteKey: string, departmentId: string | null): Promise<WorkflowSets> {
    const department = departmentId
      ? WorkflowAssignmentService.toSet(
          await this.assignmentRepository.findAllForScope(tenantId, PipelinePolicyScope.DEPARTMENT, departmentId, paletteKey),
        )
      : [];
    const tenant = WorkflowAssignmentService.toSet(
      await this.assignmentRepository.findAllForScope(tenantId, PipelinePolicyScope.TENANT, null, paletteKey),
    );
    return { department, tenant };
  }

  private static toSet(rows: WorkflowAssignmentEntity[]): WorkflowSetEntry[] {
    const bySlug = new Map<string, WorkflowSetEntry>();
    const ordered = [...rows].sort((a, b) => a.workflowDefinitionSlug.localeCompare(b.workflowDefinitionSlug));
    for (const row of ordered) {
      const isUnqualifiedDefault = row.isDefault !== false && (row.selectorKey ?? '') === '';
      const entry = bySlug.get(row.workflowDefinitionSlug);
      if (entry) {
        entry.isDefault = entry.isDefault || isUnqualifiedDefault;
      } else {
        bySlug.set(row.workflowDefinitionSlug, { slug: row.workflowDefinitionSlug, isDefault: isUnqualifiedDefault });
      }
    }
    return [...bySlug.values()];
  }

  /** Soft-delete one assignment. Appends a change row with a null `afterSlug`. The DEFAULT row of a
   *  key that still has siblings cannot go (409): make another row the default first, so the key
   *  never silently loses its default. The last row of a key may go — the tier reverts to inheriting. */
  async remove(id: string, expectedVersion?: number, reason?: string | null): Promise<WorkflowAssignmentResponse> {
    const entity = await this.loadOwned(id);
    await this.assertMayManageScope(entity.tenantId, entity.scope, entity.scopeId ?? null);
    const changedBy = this.requestUserId ?? null;

    if (entity.isDefault === true) {
      const keyRows = await this.assignmentRepository.findAllForScopeSelector(
        entity.tenantId,
        entity.scope,
        entity.scopeId ?? null,
        entity.paletteKey,
        entity.selectorKey,
      );
      if (keyRows.some((other) => other.id !== entity.id)) {
        throw new ConflictException({
          message:
            'This is the default workflow of a set that has other workflows. Make another one the default (PATCH :id/default) before removing it.',
          code: WorkflowAssignmentErrorCode.WORKFLOW_DEFAULT_IN_USE,
        });
      }
    }

    const removed = await this.databaseService.baseClient.$transaction(async (tx) => {
      const deleted = await this.assignmentRepository.softDelete(entity.id, changedBy ?? undefined, tx);
      await this.appendChange(
        {
          tenantId: entity.tenantId,
          scope: entity.scope,
          scopeId: entity.scopeId ?? null,
          paletteKey: entity.paletteKey,
          changedBy,
          reason: reason ?? null,
        },
        { beforeSlug: entity.workflowDefinitionSlug, afterSlug: null, assignmentVersion: deleted?.version ?? entity.version },
        tx,
      );
      return deleted ?? entity;
    });

    this.broadcastSysEvent(SysEventType.ResourceDeleted, {
      resourceId: entity.id,
      data: { expectedVersion: expectedVersion ?? null, beforeSlug: entity.workflowDefinitionSlug },
    });

    // W4 B7 — the sibling check above ran before this commit, so a sibling added concurrently can
    // be left with no default. Re-read AFTER the commit and promote the oldest remaining row.
    if (entity.isDefault === true) {
      const key = WorkflowAssignmentService.keyOf(entity);
      const remaining = (
        await this.assignmentRepository.findAllForScopeSelector(key.tenantId, key.scope, key.scopeId, key.paletteKey, key.selectorKey)
      ).filter((other) => other.id !== entity.id);
      if (remaining.length > 0) await this.ensureKeyHasDefault(key, remaining[0], changedBy);
    }
    return WorkflowAssignmentDtoMapper.toResponse(removed);
  }

  private async createRow(input: {
    tenantId: string;
    scope: PipelinePolicyScope;
    scopeId: string | null;
    paletteKey: string;
    selectorKey: string;
    slug: string;
    isDefault: boolean;
    changedBy: string | null;
    reason: string | null;
    confirmation: unknown;
  }): Promise<WorkflowAssignmentResponse> {
    const { tenantId, scope, scopeId, paletteKey, selectorKey, changedBy, reason, confirmation } = input;
    const entity = WorkflowAssignmentFactory.CreateWorkflowAssignment({
      tenantId,
      scope,
      scopeId,
      paletteKey,
      workflowDefinitionSlug: input.slug,
      selectorKey,
      isDefault: input.isDefault,
      createdBy: changedBy,
    });
    entity.validate();

    let created: WorkflowAssignmentEntity;
    try {
      created = await this.databaseService.baseClient.$transaction(async (tx) => {
        const saved = await this.assignmentRepository.create(entity, tx);
        await this.appendChange(
          { tenantId, scope, scopeId, paletteKey, changedBy, reason },
          // A non-default sibling does not change what the key governs, but it IS an assignment
          // edit, so it is recorded like one (before = none for this row, after = its slug).
          { beforeSlug: null, afterSlug: saved.workflowDefinitionSlug, assignmentVersion: saved.version },
          tx,
        );
        return saved;
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // W4 B7 — a FIRST row lost the race for the key's one default (partial unique index): another
      // first row won, so this one joins the set as a sibling instead.
      if (input.isDefault) return this.createRow({ ...input, isDefault: false });
      throw new ConflictException({
        message: `'${input.slug}' is already in this assignment's workflow set.`,
        code: WorkflowAssignmentErrorCode.WORKFLOW_ASSIGNMENT_DUPLICATE,
      });
    }

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: created.id,
      data: {
        scope,
        scopeId,
        paletteKey: created.paletteKey,
        workflowDefinitionSlug: created.workflowDefinitionSlug,
        selectorKey,
        isDefault: input.isDefault,
        ...(confirmation ? { confirmation } : {}),
      },
    });

    // W4 B7 — a sibling joined a key whose default was read before this commit; a remove of that
    // default committing meanwhile leaves the key with none. Re-read AFTER the commit and promote.
    // Together with the same re-read in `remove`, one of the two always sees both commits.
    if (!input.isDefault) {
      const promoted = await this.ensureKeyHasDefault({ tenantId, scope, scopeId, paletteKey, selectorKey }, created, changedBy);
      if (promoted) return WorkflowAssignmentDtoMapper.toResponse(promoted);
    }
    return WorkflowAssignmentDtoMapper.toResponse(created);
  }

  /**
   * W4 B7 — "exactly one default per key" is AT MOST one by the partial unique index; this keeps the
   * AT LEAST one after a race. When the key has live rows but no default, `candidate` is promoted
   * by compare-and-set (audited like any default change). A lost race — the CAS version moved, or
   * another row won the index — means a default exists, so it is not an error; nor is any other
   * failure of this repair allowed to fail the write that already committed (it is logged).
   */
  private async ensureKeyHasDefault(
    key: AssignmentKey,
    candidate: WorkflowAssignmentEntity,
    changedBy: string | null,
  ): Promise<WorkflowAssignmentEntity | null> {
    try {
      const current = await this.assignmentRepository.findDefaultForScopeSelector(
        key.tenantId,
        key.scope,
        key.scopeId,
        key.paletteKey,
        key.selectorKey,
      );
      if (current) return null;
      const expected = candidate.version;
      candidate.isDefault = true;
      candidate.updatedBy = changedBy;
      const promoted = await this.databaseService.baseClient.$transaction(async (tx) => {
        const saved = await this.assignmentRepository.updateWithVersion(candidate.id, candidate, expected, tx);
        await this.appendChange(
          { tenantId: key.tenantId, scope: key.scope, scopeId: key.scopeId, paletteKey: key.paletteKey, changedBy, reason: null },
          { beforeSlug: null, afterSlug: saved.workflowDefinitionSlug, assignmentVersion: saved.version },
          tx,
        );
        return saved;
      });
      this.logger.warn({
        message: 'Workflow assignment key had no default after a concurrent write — a remaining row was promoted',
        tenantId: key.tenantId,
        scope: key.scope,
        scopeId: key.scopeId,
        paletteKey: key.paletteKey,
        assignmentId: promoted.id,
      });
      this.broadcastSysEvent(SysEventType.ResourceUpdated, {
        resourceId: promoted.id,
        data: { action: 'autoPromoteDefault', newVersion: promoted.version, afterSlug: promoted.workflowDefinitionSlug },
      });
      return promoted;
    } catch (error) {
      this.logger.warn({
        message: 'Workflow assignment default repair skipped — another write settled the default',
        tenantId: key.tenantId,
        assignmentId: candidate.id,
        reason: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private static keyOf(row: WorkflowAssignmentEntity): AssignmentKey {
    return { tenantId: row.tenantId, scope: row.scope, scopeId: row.scopeId ?? null, paletteKey: row.paletteKey, selectorKey: row.selectorKey };
  }

  /** Another live row of `keyRow`'s key that names `slug`, if one exists. */
  private async findSibling(tenantId: string, keyRow: WorkflowAssignmentEntity, slug: string): Promise<WorkflowAssignmentEntity | null> {
    const rows = await this.assignmentRepository.findAllForScopeSelector(
      tenantId,
      keyRow.scope,
      keyRow.scopeId ?? null,
      keyRow.paletteKey,
      keyRow.selectorKey,
    );
    return rows.find((row) => row.id !== keyRow.id && row.workflowDefinitionSlug === slug) ?? null;
  }

  /**
   * AC-12 — department admins manage only the departments they administer. Row-DEPENDENT: every
   * caller runs it AFTER the department / row lookup, so an unknown or foreign id is 404 first.
   * TENANT-scope rows refuse a department-limited caller outright (AC-12).
   */
  // AUTH-NOTE: imperative department-scope check (IDepartmentAdminGuard) on top of @CanManage('WorkflowAssignment').
  private async assertMayManageScope(tenantId: string, scope: PipelinePolicyScope, scopeId: string | null): Promise<void> {
    if (scope !== PipelinePolicyScope.DEPARTMENT || !scopeId) {
      await this.departmentAdminGuard?.assertMayManageTenantTier(tenantId);
      return;
    }
    await this.departmentAdminGuard?.assertMayManageDepartment(tenantId, scopeId);
  }

  // ---------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------

  private requireTenant(): string {
    const tenantId = this.tenantId;
    if (!tenantId) {
      throw new BadRequestException('Tenant ID is required');
    }
    return tenantId;
  }

  /** 404-over-403: a foreign tenant's id is indistinguishable from a missing one. */
  private async loadOwned(id: string): Promise<WorkflowAssignmentEntity> {
    const tenantId = this.requireTenant();
    const entity = await this.assignmentRepository.findById(id);
    if (!entity || entity.tenantId !== tenantId) {
      throw new NotFoundException('Workflow assignment not found');
    }
    return entity;
  }

  /**
   * The stored form of a selector: validated against the `key:value` grammar, de-duplicated,
   * sorted and comma-joined. A bare key is REFUSED rather than dropped — a silently dropped
   * tag changes which assignment the row is, and therefore which workflow a request
   * resolves. Mirrors `AgentAssignmentService.canonicalSelector` (TASK-884).
   */
  private canonicalSelector(selectorTags?: readonly string[]): string {
    if (!selectorTags || selectorTags.length === 0) return '';
    const problems = agentTagProblems([...selectorTags], 'selectorTags');
    if (problems.length > 0) {
      throw new BadRequestException({ message: 'An assignment selector must be `key:value` tags.', code: 'TAG_GRAMMAR', findings: problems });
    }
    return canonicalAgentTags([...selectorTags]).join(',');
  }

  private async assertDepartmentInTenant(scope: PipelinePolicyScope, scopeId: string | null): Promise<void> {
    if (scope !== PipelinePolicyScope.DEPARTMENT || !scopeId) return;
    const tenantId = this.requireTenant();
    const department = await this.departmentRepository.findById(scopeId);
    if (!department || department.tenantId !== tenantId) {
      throw new NotFoundException('Department not found');
    }
  }

  private async assertSlugPublished(tenantId: string, paletteKey: string, slug: string): Promise<void> {
    const published = await this.workflowDefinitionRepository.findPublishedBySlug(tenantId, slug);
    if (!published || published.paletteKey !== paletteKey) {
      throw new BadRequestException(`No PUBLISHED '${paletteKey}' workflow definition with slug '${slug}'.`);
    }
  }

  private async appendChange(
    key: {
      tenantId: string;
      scope: PipelinePolicyScope;
      scopeId: string | null;
      paletteKey: string;
      changedBy: string | null;
      reason: string | null;
    },
    delta: { beforeSlug: string | null; afterSlug: string | null; assignmentVersion: number },
    tx: unknown,
  ): Promise<void> {
    await this.changeRepository.create(
      WorkflowAssignmentChangeFactory.CreateWorkflowAssignmentChange({
        tenantId: key.tenantId,
        scope: key.scope,
        scopeId: key.scopeId,
        paletteKey: key.paletteKey,
        changedBy: key.changedBy,
        assignmentVersion: delta.assignmentVersion,
        beforeSlug: delta.beforeSlug,
        afterSlug: delta.afterSlug,
        reason: key.reason,
        createdBy: key.changedBy,
      }),
      tx,
    );
  }
}
