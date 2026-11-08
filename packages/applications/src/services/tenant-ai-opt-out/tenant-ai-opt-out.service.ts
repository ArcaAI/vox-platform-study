import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  AiModelRepository,
  AiProviderConnectionRepository,
  ResourceType,
  SYSTEM_TENANT_ID,
  SysEventType,
  TenantAiOptOutEntity,
  TenantAiOptOutFactory,
  TenantAiOptOutRepository,
} from '@arcaai/domains';
import { BaseService } from '../../common';
import { isSuperAdmin } from '../../common/tenant-guards';
import { IActiveUserContext } from '../../interfaces';
import { isCloudByoProvider, type ProviderService } from '../ai-provider-connection/constants';
import { ITenantAiOptOutService } from './ITenantAiOptOutService';
import { SetTenantAiOptOutRequest, TenantAiOptOutResponse } from './dto';
import { TenantAiOptOutDtoMapper } from './tenant-ai-opt-out.dto.mapper';

/** The services a built-in provider can be switched off on. */
const OPT_OUT_SERVICES: ReadonlySet<string> = new Set(['llm', 'stt', 'tts']);

/**
 * TASK-1166 (D-3, OD-11) — a tenant switches a built-in model, or a built-in SELF-HOSTED provider,
 * off for itself. The inference resolver and the catalogue read these rows through
 * `ModelAvailabilityReader`; nothing here decides availability.
 *
 * Rules:
 *  - the tenant is the caller's own (CLS `tenantId`); no tenant context, or the SYSTEM tenant, has
 *    nothing to switch off (400);
 *  - a platform admin acting on ANOTHER tenant may read but not write: switching off on a
 *    tenant's behalf would need the D-2 reason flow, which this route does not have (403);
 *  - targets are SYSTEM rows only. Anything else — a tenant's own model, another tenant's row, an
 *    unknown id — is 404 (404-over-403). A cloud SYSTEM provider is refused (400): a tenant vetoes
 *    a cloud vendor by disabling its own connection, which also blocks the platform credential;
 *  - one row per target, flipped by `optedOut`; switching on a target never switched off writes
 *    nothing. Every write broadcasts a sys-event.
 */
@Injectable()
export class TenantAiOptOutService extends BaseService implements ITenantAiOptOutService {
  constructor(
    private readonly optOuts: TenantAiOptOutRepository,
    private readonly models: AiModelRepository,
    private readonly connections: AiProviderConnectionRepository,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.TenantAiOptOut);
  }

  async list(): Promise<TenantAiOptOutResponse[]> {
    const tenantId = this.callerTenant();
    const rows = await this.optOuts.findAll({ filters: { tenantId } as never, sort: [{ createdAt: 'asc' }] as never });
    return rows.filter((row) => row.tenantId === tenantId).map((row) => TenantAiOptOutDtoMapper.toResponse(row));
  }

  async set(dto: SetTenantAiOptOutRequest): Promise<TenantAiOptOutResponse> {
    const tenantId = this.callerTenant();
    if (!dto.modelId === !dto.connectionId) {
      throw new BadRequestException({ code: 'OPT_OUT_TARGET_REQUIRED', message: 'Name exactly one of `modelId` or `connectionId`.' });
    }
    // Row-independent, so it runs before any lookup (rule 05 §Imperative Privilege Checks).
    if (isSuperAdmin(this.requestUser) && this.requestUser?.tenantId !== tenantId) {
      throw new ForbiddenException({
        code: 'OPT_OUT_TENANT_ADMIN_ONLY',
        message: "Only the tenant's own administrators may switch a built-in model or provider off. A platform administrator cannot do it on a tenant's behalf.",
      });
    }
    if (dto.modelId) await this.assertBuiltInModel(dto.modelId);
    else await this.assertBuiltInSelfHostedConnection(dto.connectionId as string);

    const target = dto.modelId ? { modelId: dto.modelId } : { connectionId: dto.connectionId as string };
    const [existing] = await this.optOuts.findAll({ filters: { tenantId, ...target } as never });

    if (!existing) {
      if (!dto.optedOut) return { id: null, tenantId, modelId: dto.modelId ?? null, connectionId: dto.connectionId ?? null, optedOut: false, updatedAt: null };
      const created = await this.optOuts.create(
        TenantAiOptOutFactory.CreateTenantAiOptOut({ tenantId, ...target, optedOut: true, createdBy: this.requestUserId ?? undefined }),
      );
      this.broadcast(SysEventType.ResourceCreated, created, null);
      return TenantAiOptOutDtoMapper.toResponse(created);
    }

    if (existing.optedOut === dto.optedOut) return TenantAiOptOutDtoMapper.toResponse(existing);
    const before = existing.optedOut;
    existing.optedOut = dto.optedOut;
    const updated = await this.optOuts.update(existing.id, existing);
    this.broadcast(SysEventType.ResourceUpdated, updated, before);
    return TenantAiOptOutDtoMapper.toResponse(updated);
  }

  /** The tenant a switch-off belongs to. */
  private callerTenant(): string {
    const tenantId = this.tenantId;
    if (!tenantId || tenantId === SYSTEM_TENANT_ID) {
      throw new BadRequestException({ code: 'OPT_OUT_TENANT_REQUIRED', message: 'Switch-offs belong to a tenant. Select a working tenant.' });
    }
    return tenantId;
  }

  private async assertBuiltInModel(modelId: string): Promise<void> {
    const model = await this.models.findById(modelId).catch(() => null);
    if (!model || model.tenantId !== SYSTEM_TENANT_ID) throw new NotFoundException(`Model ${modelId} not found`);
  }

  private async assertBuiltInSelfHostedConnection(connectionId: string): Promise<void> {
    const [connection] = await this.connections.findAll({ filters: { id: connectionId, tenantId: SYSTEM_TENANT_ID } as never });
    if (!connection || connection.tenantId !== SYSTEM_TENANT_ID) throw new NotFoundException(`Provider connection ${connectionId} not found`);
    if (!OPT_OUT_SERVICES.has(connection.service) || isCloudByoProvider(connection.service as ProviderService, connection.provider)) {
      throw new BadRequestException({
        code: 'OPT_OUT_TARGET_NOT_SELF_HOSTED',
        message: 'Only a built-in self-hosted provider can be switched off here. Disable your own connection to block a cloud vendor.',
      });
    }
  }

  private broadcast(type: SysEventType, row: TenantAiOptOutEntity, before: boolean | null): void {
    this.broadcastSysEvent(type, {
      resourceId: row.id,
      data: {
        targetTenantId: row.tenantId,
        modelId: row.modelId ?? null,
        connectionId: row.connectionId ?? null,
        optedOut: row.optedOut,
        ...(before === null ? {} : { previousOptedOut: before }),
      },
    });
  }
}
