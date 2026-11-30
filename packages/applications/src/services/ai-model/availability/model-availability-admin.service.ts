import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  AiModelRepository,
  AiProviderConnectionRepository,
  CoreDatabaseService,
  ResourceType,
  SYSTEM_TENANT_ID,
  SysEventType,
  TenantPlan,
  TenantRepository,
} from '@arcaai/domains';
import { BaseService } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { MODEL_TASK_TYPE_SERVICE } from '../../ai-provider-connection/constants';
import { ModelUsageReader } from '../lifecycle/model-usage.reader';
import { assertPlatformRegistryAdmin } from '../lifecycle/platform-admin';
import {
  AvailabilityImpact,
  ConnectionAvailabilityChangeResponse,
  ModelAvailabilityChangeResponse,
  SetConnectionAvailabilityRequest,
  SetModelAvailabilityRequest,
} from './dto';

const OFFERED_PLANS: readonly string[] = Object.values(TenantPlan);

interface TenantRow {
  id: string;
  name?: string | null;
  plan?: string | null;
}

/** Who may use a row, before or after a change: plans (models only) and tenants. Empty = everyone. */
interface Scope {
  plans: readonly string[];
  tenants: readonly string[];
}

const planAllowed = (plans: readonly string[], plan: string): boolean => plans.length === 0 || plans.includes(plan);
const allows = (scope: Scope, tenant: TenantRow): boolean =>
  planAllowed(scope.plans, String(tenant.plan)) && (scope.tenants.length === 0 || scope.tenants.includes(tenant.id));
const losingPlansOf = (before: readonly string[], after: readonly string[]): string[] =>
  OFFERED_PLANS.filter((plan) => planAllowed(before, plan) && !planAllowed(after, plan));

const NO_IMPACT: AvailabilityImpact = Object.freeze({ tenantCount: 0, agentCount: 0, workflowCount: 0, tenants: [], agents: [], workflows: [] });

/**
 * TASK-1166 (D-3, AC-C5/C6) — the plan limit on a built-in model.
 * TASK-1188 C-3 / J5 — and the PUBLISH scope (`limitedToTenants`) on a built-in model and on a SYSTEM
 * connection. Configuration on the SYSTEM row, never a copy: an empty list means every tenant.
 *
 * Platform administrators only, in a tenant-less context (the registry's posture, 403 otherwise):
 * a tenant admin can switch a built-in model OFF for itself, never limit it for others. The impact
 * is computed against the tenants that LOSE the model (allowed before, not after), so widening never
 * reports a loss; it lists their agents AND workflows bound to it. `dryRun` writes nothing; a real
 * run CASes on the expected version.
 */
@Injectable()
export class ModelAvailabilityAdminService extends BaseService {
  constructor(
    private readonly models: AiModelRepository,
    private readonly tenants: TenantRepository,
    // A class type, not a `Pick<>`: Nest resolves by the emitted design type.
    private readonly usage: ModelUsageReader,
    // TASK-1188 C-3 — the SYSTEM connections a publish scope is set on.
    private readonly connections: AiProviderConnectionRepository,
    // The UNSCOPED base client: the registry's SYSTEM write lane (see `AiModelService`).
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.AiModel);
  }

  async setAvailability(id: string, dto: SetModelAvailabilityRequest, expectedVersion?: number): Promise<ModelAvailabilityChangeResponse> {
    assertPlatformRegistryAdmin(this.requestUser, this.tenantId, "limit a model's plans or tenants");
    const requestedPlans = dto.limitedToPlans === undefined ? undefined : [...new Set(dto.limitedToPlans)];
    const unknown = (requestedPlans ?? []).filter((plan) => !OFFERED_PLANS.includes(plan));
    if (unknown.length > 0) {
      throw new BadRequestException({
        code: 'PLAN_NOT_OFFERED',
        message: `Not a plan: ${unknown.join(', ')}. Plans are ${OFFERED_PLANS.join(', ')}.`,
      });
    }
    const requestedTenants = await this.validTenantList(dto.limitedToTenants);

    const row = await this.models.findByIdOrNull(id);
    if (!row || row.tenantId !== SYSTEM_TENANT_ID) throw new NotFoundException(`Model ${id} not found`);
    const previous = [...(row.limitedToPlans ?? [])] as string[];
    const previousTenants = [...(row.limitedToTenants ?? [])];
    const next = requestedPlans ?? previous;
    const nextTenants = requestedTenants ?? previousTenants;
    const losingPlans = losingPlansOf(previous, next);
    const impact = await this.impactOf(
      [{ id: row.id, slug: row.slug }],
      { plans: previous, tenants: previousTenants },
      { plans: next, tenants: nextTenants },
    );
    const change = {
      limitedToPlans: next,
      previousLimitedToPlans: previous,
      losingPlans,
      limitedToTenants: nextTenants,
      previousLimitedToTenants: previousTenants,
    };

    if (dto.dryRun) return { modelId: row.id, slug: row.slug, ...change, applied: false, version: row.version, impact };

    row.limitedToPlans = next as TenantPlan[];
    row.limitedToTenants = nextTenants;
    const updated = await this.models.updateWithVersion(
      row.id,
      row,
      expectedVersion ?? dto.expectedVersion ?? row.version,
      this.databaseService.baseClient,
    );
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: updated.id,
      data: { slug: updated.slug, ...change, tenantCount: impact.tenantCount, agentCount: impact.agentCount, workflowCount: impact.workflowCount },
    });
    return { modelId: updated.id, slug: updated.slug, ...change, applied: true, version: updated.version, impact };
  }

  /**
   * TASK-1188 C-3 — publish a SYSTEM connection to a list of tenants (empty = every tenant). Every model
   * served on it (declared on it, or — for THE platform row of its provider — a legacy connection-less
   * built-in model of that provider) becomes `NOT_PUBLISHED` for a tenant outside the list.
   */
  async setConnectionAvailability(
    connectionId: string,
    dto: SetConnectionAvailabilityRequest,
    expectedVersion?: number,
  ): Promise<ConnectionAvailabilityChangeResponse> {
    assertPlatformRegistryAdmin(this.requestUser, this.tenantId, 'limit a platform connection to tenants');
    const requested = (await this.validTenantList(dto.limitedToTenants)) ?? [];

    const row = await this.connections.findByIdOrNull(connectionId);
    if (!row || row.tenantId !== SYSTEM_TENANT_ID) throw new NotFoundException(`Connection ${connectionId} not found`);
    const previous = [...(row.limitedToTenants ?? [])];
    const served = await this.modelsServedOn(row);
    const impact = await this.impactOf(served, { plans: [], tenants: previous }, { plans: [], tenants: requested });
    const change = { limitedToTenants: requested, previousLimitedToTenants: previous };
    const identity = { connectionId: row.id, service: row.service, provider: row.provider, slug: row.slug, models: served };

    if (dto.dryRun) return { ...identity, ...change, applied: false, version: row.version, impact };

    row.limitedToTenants = requested;
    const updated = await this.connections.updateWithVersion(
      row.id,
      row,
      expectedVersion ?? dto.expectedVersion ?? row.version,
      this.databaseService.baseClient,
    );
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceType: ResourceType.AiProviderConnection,
      resourceId: updated.id,
      data: {
        service: row.service,
        slug: row.slug,
        ...change,
        tenantCount: impact.tenantCount,
        agentCount: impact.agentCount,
        workflowCount: impact.workflowCount,
      },
    });
    return { ...identity, ...change, applied: true, version: updated.version, impact };
  }

  /** `undefined` = unchanged. Otherwise de-duplicated; SYSTEM is refused and every id must be a tenant. */
  private async validTenantList(ids: readonly string[] | undefined): Promise<string[] | undefined> {
    if (ids === undefined) return undefined;
    const list = [...new Set(ids)];
    if (list.includes(SYSTEM_TENANT_ID)) {
      throw new BadRequestException({
        code: 'TENANT_NOT_PUBLISHABLE',
        message: 'The SYSTEM tenant is the platform itself; it is never on a publish list.',
      });
    }
    if (list.length === 0) return list;
    const found = (await this.tenants.findAll({ filters: { id: { in: list } } as never })) as TenantRow[];
    const known = new Set(found.map((tenant) => tenant.id));
    const missing = list.filter((id) => !known.has(id));
    if (missing.length > 0) throw new BadRequestException({ code: 'TENANT_NOT_FOUND', message: `No such tenant: ${missing.join(', ')}.` });
    return list;
  }

  /** The SYSTEM models a connection serves: declared on it, plus (its provider's platform row) the legacy ones. */
  private async modelsServedOn(row: {
    id: string;
    service: string;
    provider: string;
    defaultForProvider?: string | null;
  }): Promise<Array<{ id: string; slug: string }>> {
    const taskTypes = Object.entries(MODEL_TASK_TYPE_SERVICE)
      .filter(([, service]) => service === row.service)
      .map(([taskType]) => taskType);
    const legacy = row.defaultForProvider === row.provider && taskTypes.length > 0;
    const [declared, connectionless] = await Promise.all([
      this.models.findAll({ filters: { tenantId: SYSTEM_TENANT_ID, sourceConnectionId: row.id } as never }),
      legacy
        ? this.models.findAll({
            filters: { tenantId: SYSTEM_TENANT_ID, sourceConnectionId: null, provider: row.provider, taskType: { in: taskTypes } } as never,
          })
        : Promise.resolve([]),
    ]);
    const byId = new Map(
      [...declared, ...connectionless].filter((m) => m.tenantId === SYSTEM_TENANT_ID).map((m) => [m.id, { id: m.id, slug: m.slug }]),
    );
    return [...byId.values()];
  }

  /** The tenants allowed before and not after, and their agents and workflows bound to any of `models`. */
  private async impactOf(models: ReadonlyArray<{ id: string; slug: string }>, before: Scope, after: Scope): Promise<AvailabilityImpact> {
    const losingPlans = losingPlansOf(before.plans, after.plans);
    const narrowsTenants = after.tenants.length > 0 && (before.tenants.length === 0 || before.tenants.some((id) => !after.tenants.includes(id)));
    if ((losingPlans.length === 0 && !narrowsTenants) || models.length === 0) return NO_IMPACT;

    // Only a tenant that held the model can lose it; when only the plans narrow, only one on a losing plan can.
    const filters: Record<string, unknown> = {};
    if (before.tenants.length > 0) filters.id = { in: [...before.tenants] };
    if (!narrowsTenants) filters.plan = { in: losingPlans };
    const [candidates, referrers] = await Promise.all([
      this.tenants.findAll({ filters: filters as never }) as Promise<TenantRow[]>,
      // One read per model the change touches (a connection serves a handful), in parallel.
      Promise.all(models.map((model) => this.usage.referrersOf(model))).then((lists) => lists.flat()),
    ]);
    const losing = candidates.filter((tenant) => tenant.id !== SYSTEM_TENANT_ID && allows(before, tenant) && !allows(after, tenant));
    const losingIds = new Set(losing.map((tenant) => tenant.id));
    const of = (kind: string) =>
      referrers
        .filter((ref) => ref.kind === kind && !!ref.tenantId && losingIds.has(ref.tenantId))
        .map((ref) => ({ tenantId: ref.tenantId as string, id: ref.id, name: ref.name }));
    const agents = of('agent');
    const workflows = of('workflow');
    return {
      tenantCount: losing.length,
      agentCount: agents.length,
      workflowCount: workflows.length,
      tenants: losing.map((tenant) => ({ id: tenant.id, name: tenant.name ?? null, plan: String(tenant.plan) })),
      agents,
      workflows,
    };
  }
}
