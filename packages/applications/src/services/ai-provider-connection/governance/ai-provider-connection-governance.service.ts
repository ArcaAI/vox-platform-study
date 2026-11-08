import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  AiProviderConnectionActionEntity,
  AiProviderConnectionActionFactory,
  AiProviderConnectionActionRepository,
  AiProviderConnectionEntity,
  AiProviderConnectionRepository,
  CoreDatabaseService,
  ResourceStatusType,
  ResourceType,
  SYSTEM_TENANT_ID,
  SysEventType,
} from '@arcaai/domains';
import { BaseService } from '../../../common';
import { isSuperAdmin } from '../../../common/tenant-guards';
import { IActiveUserContext } from '../../../interfaces';
import { AiEndpointGovernanceNotifier } from '../../notification/producers/ai-endpoint-governance.notifier';
import type { ProviderService } from '../constants';
import { AiProviderConnectionGovernanceDtoMapper } from './ai-provider-connection-governance.dto.mapper';
import {
  AI_CONNECTION_ACTIONS,
  type AiConnectionAction,
  GOVERNANCE_ERROR_CODES,
  GOVERNANCE_HISTORY_LIMIT,
  GOVERNANCE_REASON_MAX_LENGTH,
  GOVERNANCE_REASON_MIN_LENGTH,
  isAiConnectionAction,
} from './constants';
import { AiProviderConnectionActionResponse, AiProviderConnectionGovernanceResponse, ConnectionGovernanceResponse } from './dto';
import { AiProviderConnectionGovernanceReads } from './governance.reads';
import { GovernanceActor, IAiProviderConnectionGovernanceService, RecordGovernedChangeInput } from './IAiProviderConnectionGovernanceService';

/** The name shown to the tenant when the actor has no first/last name and no email. */
const FALLBACK_ACTOR_NAME = 'Platform administrator';

/**
 * TASK-1166 (D-2, OD-9, OD-10) — the platform's control of a TENANT's own endpoint.
 *
 * WHAT IT OWNS. Suspend / restore (platform only), the reason rule for a platform write outside the
 * actor's own tenant, the append-only `AiProviderConnectionAction` log, the audit sys-event carrying
 * the reason, and the tenant notification. The ordinary PUT / DELETE stay in
 * `AiProviderConnectionService`; it calls `assertGovernanceReason` before and `recordGovernedChange`
 * after a cross-tenant write (integration points, listed in the ticket README).
 *
 * WHAT "SUSPENDED" IS. `resourceStatus = SUSPENDED` on the tenant's row. Every repository read that
 * serves inference (`findByTenantServiceSlug`, `findDefaultByTenantServiceProvider`,
 * `findByTenantIdAndService`) filters `ENABLED`, so a suspended row stops resolving on the next request.
 * The tenant's `enabled` flag is left untouched: restore returns the row exactly as the tenant left it.
 *
 * PRIVILEGE. Suspend and restore are a SUPER_ADMIN-only action on a tenant-manageable resource. The
 * check is row-INDEPENDENT and runs first, so every non-platform caller gets the same 403 for every
 * slug and tenant (no existence oracle; 05-nestjs-api.md §Imperative Privilege Checks). Reading the
 * history is open to the owning tenant; another tenant's history is a 404.
 *
 * AUDIT ATTRIBUTION. `broadcastSysEvent` stamps the CLS tenant (the platform admin's working tenant)
 * and refuses an override, so the AuditLog row lives in the ACTOR's tenant. The tenant-visible record
 * is the action row, which is written under the endpoint's tenant. The event carries the target tenant
 * in `data.tenantId` and `metaData.governance.targetTenantId`.
 */
@Injectable()
export class AiProviderConnectionGovernanceService extends BaseService implements IAiProviderConnectionGovernanceService {
  private readonly logger = new Logger(AiProviderConnectionGovernanceService.name);

  constructor(
    private readonly connectionRepository: AiProviderConnectionRepository,
    private readonly actionRepository: AiProviderConnectionActionRepository,
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    private readonly reads: AiProviderConnectionGovernanceReads,
    // Best effort (OD-9): an absent notifier records and audits without notifying.
    @Optional() private readonly notifier?: AiEndpointGovernanceNotifier,
  ) {
    super(eventEmitter, clsService, ResourceType.AiProviderConnection);
  }

  async suspend(
    service: ProviderService,
    slug: string,
    tenantId: string,
    reason: string | undefined,
  ): Promise<AiProviderConnectionGovernanceResponse> {
    return this.transition('SUSPEND', service, slug, tenantId, reason);
  }

  async restore(
    service: ProviderService,
    slug: string,
    tenantId: string,
    reason: string | undefined,
  ): Promise<AiProviderConnectionGovernanceResponse> {
    return this.transition('RESTORE', service, slug, tenantId, reason);
  }

  async listActions(service: ProviderService, slug: string, tenantId: string): Promise<AiProviderConnectionActionResponse[]> {
    // History is keyed by (tenant, service, slug), never through the connection row, so it outlives a
    // deleted endpoint and spans a re-created one of the same name.
    const filter = { tenantId, service, connectionSlug: slug };
    const rows = await this.readActions(filter, GOVERNANCE_HISTORY_LIMIT);
    return rows.map((row) => AiProviderConnectionGovernanceDtoMapper.toActionResponse(row));
  }

  async governanceFor(connection: AiProviderConnectionEntity): Promise<ConnectionGovernanceResponse | null> {
    // The latest action on THIS row (by id): a re-created endpoint does not inherit its predecessor's block.
    const [latest] = await this.readActions({ tenantId: connection.tenantId, connectionId: connection.id }, 1);
    return latest ? AiProviderConnectionGovernanceDtoMapper.toGovernance(connection, latest) : null;
  }

  assertGovernanceReason(actor: GovernanceActor | null | undefined, targetTenantId: string, reason: string | null | undefined): string | null {
    if (!this.reasonRequired(actor, targetTenantId)) return null;
    return this.validReason(reason);
  }

  async recordGovernedChange(input: RecordGovernedChangeInput): Promise<AiProviderConnectionActionEntity> {
    if (!isAiConnectionAction(input.action)) {
      throw new BadRequestException(`Unknown governance action '${String(input.action)}'. Expected one of: ${AI_CONNECTION_ACTIONS.join(', ')}.`);
    }
    const reason = this.validReason(input.reason);
    const action = this.buildAction(input.connection, input.action, reason, input.changedFields ?? []);
    const saved = await this.actionRepository.create(action, this.crossTenantLane(input.connection.tenantId));
    await this.announce(saved, input.connection.provider);
    return saved;
  }

  assertTenantMayEnable(connection: Pick<AiProviderConnectionEntity, 'resourceStatus'>): void {
    if (connection.resourceStatus !== ResourceStatusType.SUSPENDED) return;
    if (isSuperAdmin(this.requestUser)) return;
    throw new ConflictException({
      code: GOVERNANCE_ERROR_CODES.CONNECTION_SUSPENDED,
      message:
        'The platform suspended this endpoint. You can still edit it, but only the platform can restore it. ' +
        'The reason and who acted are shown on the endpoint.',
    });
  }

  // ===== internals =====

  private async transition(
    kind: Extract<AiConnectionAction, 'SUSPEND' | 'RESTORE'>,
    service: ProviderService,
    slug: string,
    tenantId: string,
    rawReason: string | undefined,
  ): Promise<AiProviderConnectionGovernanceResponse> {
    // AUTH-NOTE: SUPER_ADMIN-only, row-independent, FIRST (no existence oracle for a tenant admin).
    if (!isSuperAdmin(this.requestUser)) {
      throw new ForbiddenException('Only platform administrators can suspend or restore an endpoint.');
    }
    const reason = this.validReason(rawReason);
    if (!tenantId || tenantId === SYSTEM_TENANT_ID) {
      throw new BadRequestException(
        'Suspend and restore apply to a tenant’s own endpoint. Pass ?tenantId= for that tenant; a platform row is disabled, not suspended.',
      );
    }

    const row = await this.reads.findGovernedConnection({ tenantId, service, slug });
    if (!row) throw new NotFoundException(`No connection row named '${slug}' (service '${service}').`);

    const target = kind === 'SUSPEND' ? ResourceStatusType.SUSPENDED : ResourceStatusType.ENABLED;
    if (row.resourceStatus === target) {
      // Idempotent: the endpoint is already there. Nothing is written, audited or sent.
      const [latest] = await this.reads.findActions({ tenantId, connectionId: row.id }, 1);
      return this.toResult(row, false, latest ?? null);
    }

    const previousVersion = row.version;
    if (kind === 'SUSPEND') row.suspend(this.requestUserId ?? undefined);
    else row.enable(this.requestUserId ?? undefined);

    const action = this.buildAction(row, kind, reason, ['resourceStatus']);
    const saved = await this.databaseService.baseClient.$transaction(async (tx) => {
      await this.connectionRepository.updateWithVersion(row.id, row, previousVersion, tx);
      return this.actionRepository.create(action, tx);
    });

    await this.announce(saved, row.provider, { previousVersion, newVersion: previousVersion + 1 });
    return this.toResult(row, true, saved);
  }

  /** Audit sys-event (reason in metadata) + tenant notification. After the write has committed. */
  private async announce(
    action: AiProviderConnectionActionEntity,
    provider: string | undefined,
    versions?: { previousVersion: number; newVersion: number },
  ) {
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: action.connectionId,
      data: {
        service: action.service,
        provider: provider ?? null,
        slug: action.connectionSlug,
        tenantId: action.tenantId,
        action: `connection-governance-${action.action.toLowerCase()}`,
        governanceActionId: action.id,
        changedFields: action.changedFields,
        ...(versions ?? {}),
      },
      metaData: {
        governance: {
          actionId: action.id,
          action: action.action,
          reason: action.reason,
          actorName: action.actorName,
          targetTenantId: action.tenantId,
        },
      },
    });

    if (!this.notifier) return;
    try {
      await this.notifier.notify(action);
    } catch (error) {
      // The notifier swallows its own failures; this is the backstop. Error NAME only.
      this.logger.warn({
        message: 'ai_endpoint_governance.notify_failed',
        actionId: action.id,
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  }

  private buildAction(
    connection: Pick<AiProviderConnectionEntity, 'id' | 'tenantId' | 'service' | 'slug'>,
    action: AiConnectionAction,
    reason: string,
    changedFields: string[],
  ): AiProviderConnectionActionEntity {
    const actorUserId = this.requestUserId;
    if (!actorUserId) throw new ForbiddenException('A governance action needs an identified actor.');
    return AiProviderConnectionActionFactory.CreateAiProviderConnectionAction({
      tenantId: connection.tenantId,
      connectionId: connection.id,
      connectionSlug: connection.slug,
      service: connection.service,
      action,
      reason,
      actorUserId,
      actorName: this.actorDisplayName(),
      changedFields,
    });
  }

  private async readActions(
    where: { tenantId: string; service?: string; connectionSlug?: string; connectionId?: string },
    limit: number,
  ): Promise<AiProviderConnectionActionEntity[]> {
    const user = this.requestUser;
    if (isSuperAdmin(user)) {
      if (where.tenantId !== this.tenantId) return this.reads.findActions(where, limit);
    } else if (!this.tenantId || where.tenantId !== this.tenantId) {
      // 404-over-403: a tenant asking about another tenant learns nothing.
      throw new NotFoundException('Resource not found');
    }
    return this.actionRepository.findAll({ filters: where as never, sort: [{ createdAt: 'desc' }], limit });
  }

  /** Acting outside their own tenant? SYSTEM is the platform's own tier; a home-less super admin is SYSTEM-homed. */
  private reasonRequired(actor: GovernanceActor | null | undefined, targetTenantId: string): boolean {
    if (targetTenantId === SYSTEM_TENANT_ID) return false;
    const home = actor?.tenantId || (isSuperAdmin(actor) ? SYSTEM_TENANT_ID : null);
    return targetTenantId !== home;
  }

  private validReason(reason: string | null | undefined): string {
    const trimmed = typeof reason === 'string' ? reason.trim() : '';
    if (trimmed.length < GOVERNANCE_REASON_MIN_LENGTH || trimmed.length > GOVERNANCE_REASON_MAX_LENGTH) {
      throw new BadRequestException({
        code: GOVERNANCE_ERROR_CODES.REASON_REQUIRED,
        message: `A reason of ${GOVERNANCE_REASON_MIN_LENGTH} to ${GOVERNANCE_REASON_MAX_LENGTH} characters is required when the platform acts on a tenant’s endpoint. The tenant’s admins will see it.`,
      });
    }
    return trimmed;
  }

  private actorDisplayName(): string {
    const user = this.requestUser;
    const name = [user?.firstName, user?.lastName]
      .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
      .map((part) => part.trim())
      .join(' ');
    return name || user?.email || FALLBACK_ACTOR_NAME;
  }

  private toResult(
    row: AiProviderConnectionEntity,
    changed: boolean,
    action: AiProviderConnectionActionEntity | null,
  ): AiProviderConnectionGovernanceResponse {
    return {
      service: row.service,
      slug: row.slug,
      tenantId: row.tenantId,
      status: row.resourceStatus === ResourceStatusType.SUSPENDED ? 'SUSPENDED' : 'ENABLED',
      changed,
      action: action ? AiProviderConnectionGovernanceDtoMapper.toActionResponse(action) : null,
    };
  }

  /** Same lane as `AiProviderConnectionService.crossTenantLane`: unscoped only for a super admin on a foreign tenant. */
  private crossTenantLane(targetTenantId: string): CoreDatabaseService['baseClient'] | undefined {
    if (targetTenantId !== this.tenantId && isSuperAdmin(this.requestUser)) return this.databaseService.baseClient;
    return undefined;
  }
}
