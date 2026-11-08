import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { AiModelRepository, CoreDatabaseService, ResourceType, SYSTEM_TENANT_ID, SysEventType, TenantPlan, TenantRepository } from '@arcaai/domains';
import { BaseService } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { ModelUsageReader } from '../lifecycle/model-usage.reader';
import { assertPlatformRegistryAdmin } from '../lifecycle/platform-admin';
import { ModelAvailabilityChangeResponse, SetModelAvailabilityRequest } from './dto';

const OFFERED_PLANS: readonly string[] = Object.values(TenantPlan);

/**
 * TASK-1166 (D-3, AC-C5/C6) — the plan limit on a built-in model.
 *
 * Platform administrators only, in a tenant-less context (the registry's posture, 403 otherwise):
 * a tenant admin can switch a built-in model OFF for itself, never limit it for others. The impact
 * is computed against the plans that LOSE the model (allowed before, not after), so widening never
 * reports a loss. `dryRun` writes nothing; a real run CASes on the expected version.
 */
@Injectable()
export class ModelAvailabilityAdminService extends BaseService {
  constructor(
    private readonly models: AiModelRepository,
    private readonly tenants: TenantRepository,
    // A class type, not a `Pick<>`: Nest resolves by the emitted design type.
    private readonly usage: ModelUsageReader,
    // The UNSCOPED base client: the registry's SYSTEM write lane (see `AiModelService`).
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.AiModel);
  }

  async setAvailability(id: string, dto: SetModelAvailabilityRequest, expectedVersion?: number): Promise<ModelAvailabilityChangeResponse> {
    assertPlatformRegistryAdmin(this.requestUser, this.tenantId, "limit a model's plans");
    const next = [...new Set(dto.limitedToPlans ?? [])];
    const unknown = next.filter((plan) => !OFFERED_PLANS.includes(plan));
    if (unknown.length > 0) {
      throw new BadRequestException({ code: 'PLAN_NOT_OFFERED', message: `Not a plan: ${unknown.join(', ')}. Plans are ${OFFERED_PLANS.join(', ')}.` });
    }

    const row = await this.models.findById(id).catch(() => null);
    if (!row || row.tenantId !== SYSTEM_TENANT_ID) throw new NotFoundException(`Model ${id} not found`);
    const previous = [...(row.limitedToPlans ?? [])] as string[];

    const allowed = (plans: readonly string[], plan: string) => plans.length === 0 || plans.includes(plan);
    const losingPlans = OFFERED_PLANS.filter((plan) => allowed(previous, plan) && !allowed(next, plan));
    const impact = await this.impactOf({ id: row.id, slug: row.slug }, losingPlans);

    if (dto.dryRun) {
      return { modelId: row.id, slug: row.slug, limitedToPlans: next, previousLimitedToPlans: previous, losingPlans, applied: false, version: row.version, impact };
    }

    row.limitedToPlans = next as TenantPlan[];
    const updated = await this.models.updateWithVersion(row.id, row, expectedVersion ?? dto.expectedVersion ?? row.version, this.databaseService.baseClient);
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: updated.id,
      data: { slug: updated.slug, limitedToPlans: next, previousLimitedToPlans: previous, losingPlans, tenantCount: impact.tenantCount, agentCount: impact.agentCount },
    });
    return { modelId: updated.id, slug: updated.slug, limitedToPlans: next, previousLimitedToPlans: previous, losingPlans, applied: true, version: updated.version, impact };
  }

  private async impactOf(model: { id: string; slug: string }, losingPlans: readonly string[]): Promise<ModelAvailabilityChangeResponse['impact']> {
    if (losingPlans.length === 0) return { tenantCount: 0, agentCount: 0, tenants: [], agents: [] };
    const [tenants, referrers] = await Promise.all([
      this.tenants.findAll({ filters: { plan: { in: [...losingPlans] } } as never }),
      this.usage.referrersOf(model),
    ]);
    const losing = tenants.filter((tenant) => tenant.id !== SYSTEM_TENANT_ID);
    const losingIds = new Set(losing.map((tenant) => tenant.id));
    const agents = referrers
      .filter((ref) => ref.kind === 'agent' && !!ref.tenantId && losingIds.has(ref.tenantId))
      .map((ref) => ({ tenantId: ref.tenantId as string, id: ref.id, name: ref.name }));
    return {
      tenantCount: losing.length,
      agentCount: agents.length,
      tenants: losing.map((tenant) => ({ id: tenant.id, name: tenant.name ?? null, plan: String(tenant.plan) })),
      agents,
    };
  }
}
