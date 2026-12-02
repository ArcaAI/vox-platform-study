/**
 * TASK-1188 J4 — which agents a reference-set run cloned into a tenant are bound to a model that tenant
 * may not use, and the in-app notice to that tenant's admins.
 *
 * The clone still COPIES every agent: content is cloned (TASK-890 OD-M), and the model gate refuses the
 * model at runtime anyway (C-5, every tier). What this adds is that the refusal is VISIBLE at the moment
 * the tenant receives the agent, instead of surfacing as a failed inference later.
 *
 * The verdict is the tenant half of the gate (`TenantModelGate` with no engine port): publish scope,
 * plan, opt-outs and suspension — the tenant's entitlement to the model. Engine health is runtime state,
 * not an entitlement, so it is not flagged here.
 *
 * Reads are batched: the SYSTEM fallbacks and models of every agent in one query each (SYSTEM context),
 * and the tenant's availability context once (the tenant's context).
 */
import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ClsService } from 'nestjs-cls';
import {
  AgentModelFallbackRepository,
  AiModelRepository,
  AiProviderConnectionRepository,
  NotificationCategory,
  ResourceStatusType,
  SYSTEM_TENANT_ID,
  TenantAiOptOutRepository,
  TenantRepository,
  UserRoleAssignmentRepository,
} from '@arcaai/domains';
import { createWorkerSession } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { runInTenantContext } from '../../agentPromotion/tenant-context';
import { MODEL_TASK_TYPE_SERVICE } from '../../ai-provider-connection/constants';
import { ModelAvailabilityReader, TenantModelGate, type ModelUnavailableReason } from '../../ai-model/model-availability';
import { INotificationInboxService } from '../../notification/INotificationInboxService';

/** One cloned agent bound to a model the tenant may not use. */
export interface ReferenceSetModelFlag {
  agentSlug: string;
  modelSlug: string;
  binding: 'primary' | 'fallback';
  reason: ModelUnavailableReason;
}

/** The cloned agent as the SYSTEM source row holds it. */
export interface ReferenceSetAgentSource {
  id: string;
  slug: string;
  modelId?: string | null;
}

/** The built-in admin role addressed (as `AiEndpointGovernanceNotifier` does). */
const TENANT_ADMIN_ROLE_NAME = 'TENANT_ADMIN';
/** No category says "an agent you received is bound to a model you may not use"; PLATFORM_ALERT is the nearest. */
export const REFERENCE_SET_MODEL_NOTIFICATION_CATEGORY: Exclude<NotificationCategory, 'GENERAL'> = NotificationCategory.PLATFORM_ALERT;
export const REFERENCE_SET_MODEL_NOTIFICATION_KIND = 'reference-set-model-unavailable';

const NOT_DELETED = { not: ResourceStatusType.DELETED };

interface ModelRow {
  id: string;
  slug: string;
  tenantId: string;
  provider?: string | null;
  taskType: string;
  sourceConnectionId?: string | null;
  limitedToPlans?: readonly string[] | null;
  limitedToTenants?: readonly string[] | null;
}

@Injectable()
export class ReferenceSetModelCheck {
  private readonly logger = new Logger(ReferenceSetModelCheck.name);

  constructor(
    private readonly tenants: TenantRepository,
    private readonly optOuts: TenantAiOptOutRepository,
    private readonly connections: AiProviderConnectionRepository,
    private readonly models: AiModelRepository,
    private readonly fallbacks: AgentModelFallbackRepository,
    private readonly assignments: UserRoleAssignmentRepository,
    /** The inbox is resolved at call time, like the reference set's clone ports (the module stays a leaf). */
    private readonly moduleRef: ModuleRef,
    private readonly cls: ClsService<IActiveUserContext>,
  ) {}

  /** The flags for `agents` (SYSTEM source rows just cloned into `tenantId`), primary then fallbacks, in agent order. */
  async flagsFor(tenantId: string, agents: readonly ReferenceSetAgentSource[]): Promise<ReferenceSetModelFlag[]> {
    if (agents.length === 0 || tenantId === SYSTEM_TENANT_ID) return [];
    const agentIds = agents.map((agent) => agent.id);
    const links = (await runInTenantContext(this.cls, SYSTEM_TENANT_ID, () =>
      this.fallbacks.findAll({ filters: { agentId: { in: agentIds }, resourceStatus: NOT_DELETED } as never, sort: [{ priority: 'asc' }] as never }),
    )) as unknown as Array<{ agentId: string; modelId: string }>;
    const modelIds = [...new Set([...agents.map((agent) => agent.modelId), ...links.map((link) => link.modelId)].filter((id): id is string => !!id))];
    if (modelIds.length === 0) return [];

    const reader = new ModelAvailabilityReader({
      tenants: this.tenants,
      optOuts: this.optOuts as never,
      connections: this.connections as never,
      models: this.models as never,
    });
    const [rows, context] = await Promise.all([
      runInTenantContext(this.cls, SYSTEM_TENANT_ID, () => this.models.findAll({ filters: { id: { in: modelIds } } as never })) as unknown as Promise<
        ModelRow[]
      >,
      runInTenantContext(this.cls, tenantId, () => reader.load(tenantId)),
    ]);
    const modelById = new Map(rows.map((row) => [row.id, row]));
    // The tenant half of the gate only: no engine port (runtime state, not an entitlement).
    const gate = new TenantModelGate(context, reader);

    const flags: ReferenceSetModelFlag[] = [];
    const flag = async (agentSlug: string, modelId: string, binding: ReferenceSetModelFlag['binding']) => {
      const model = modelById.get(modelId);
      if (!model) return;
      const verdict = await gate.check(
        {
          id: model.id,
          slug: model.slug,
          tenantId: model.tenantId,
          provider: model.provider ?? null,
          sourceConnectionId: model.sourceConnectionId ?? null,
          limitedToPlans: model.limitedToPlans ?? [],
          limitedToTenants: model.limitedToTenants ?? [],
        },
        MODEL_TASK_TYPE_SERVICE[model.taskType as keyof typeof MODEL_TASK_TYPE_SERVICE] ?? null,
      );
      if (!verdict.available) flags.push({ agentSlug, modelSlug: model.slug, binding, reason: verdict.reason });
    };
    for (const agent of agents) {
      if (agent.modelId) await flag(agent.slug, agent.modelId, 'primary');
      for (const link of links.filter((l) => l.agentId === agent.id)) await flag(agent.slug, link.modelId, 'fallback');
    }
    return flags;
  }

  /**
   * One in-app notice per admin of `tenantId`, idempotent per flag set. Best effort: any failure is
   * logged by error NAME and swallowed, never thrown into the run.
   */
  async notify(tenantId: string, flags: readonly ReferenceSetModelFlag[]): Promise<void> {
    if (flags.length === 0) return;
    try {
      const inbox = this.moduleRef.get<Pick<INotificationInboxService, 'createSystem'>>(INotificationInboxService as never, { strict: false });
      if (!inbox) return;
      const dedupeKey = `${REFERENCE_SET_MODEL_NOTIFICATION_KIND}:${createHash('sha256').update(JSON.stringify(flags)).digest('hex').slice(0, 32)}`;
      await this.cls.run(async () => {
        // `createSystem` requires the CLS tenant to BE the notification tenant.
        this.cls.set('tenantId', tenantId);
        this.cls.set('user', createWorkerSession({ tenantId, kind: 'audit' }));
        const admins = await this.tenantAdminUserIds(tenantId);
        const results = await Promise.allSettled(
          admins.map((targetUserId) =>
            inbox.createSystem({
              tenantId,
              targetUserId,
              category: REFERENCE_SET_MODEL_NOTIFICATION_CATEGORY,
              dedupeKey,
              subject: { type: 'Tenant', id: tenantId },
              data: { kind: REFERENCE_SET_MODEL_NOTIFICATION_KIND, agents: flags },
            }),
          ),
        );
        for (const result of results) if (result.status === 'rejected') this.logFailure(tenantId, result.reason);
      });
    } catch (error) {
      this.logFailure(tenantId, error);
    }
  }

  private async tenantAdminUserIds(tenantId: string): Promise<string[]> {
    const assignments = await this.assignments.findAll({
      where: { tenantId, resourceStatus: ResourceStatusType.ENABLED, Role: { name: TENANT_ADMIN_ROLE_NAME } } as never,
    });
    return [...new Set(assignments.map((assignment) => assignment.userId).filter((id): id is string => typeof id === 'string' && id.length > 0))];
  }

  private logFailure(tenantId: string, error: unknown): void {
    this.logger.warn({
      message: 'notification.producer_failed',
      producer: REFERENCE_SET_MODEL_NOTIFICATION_KIND,
      tenantId,
      error: error instanceof Error ? error.name : 'unknown',
    });
  }
}
