/**
 * TASK-1188 C-4 (P3-OD-3) — CRUD for provider spend caps.
 *
 * The cap is CONFIGURATION the PLATFORM governs (like the entitlements): only a platform administrator
 * writes one, for a customer tenant, and the row is owned by that tenant (`tenantId`) so the tenant
 * reads its own caps and the resolver reads them on the tenant's own scope. Every step that touches the
 * target tenant's rows runs in that tenant's scope (`runInTenantContext`), so the tenant-scope extension
 * filters and asserts it like an ordinary single-tenant request, and the sys-event is attributed to the
 * capped tenant.
 *
 * Gates, in order:
 *  1. writes: `isSuperAdmin` (403 `SPEND_CAP_PLATFORM_ADMIN_ONLY`). Row-INDEPENDENT, so it runs first
 *     and leaks no existence oracle (rule 05 §Imperative Privilege Checks).
 *  2. the SYSTEM tenant is a configuration tier and is never capped (403 `SPEND_CAP_SYSTEM_TENANT`).
 *  3. an unknown tenant, or a cap that is not that tenant's, is 404 (404-over-403).
 */
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  AiProviderConnectionRepository,
  ProviderSpendCapEntity,
  ProviderSpendCapFactory,
  ProviderSpendCapRepository,
  ResourceStatusType,
  ResourceType,
  SYSTEM_TENANT_ID,
  SysEventType,
  TenantRepository,
} from '@arcaai/domains';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import { BaseService } from '../../common/base.service';
import { isSuperAdmin } from '../../common/tenant-guards';
import { IActiveUserContext } from '../../interfaces';
import { runInTenantContext } from '../agentPromotion/tenant-context';
import { isKnownProvider } from '../usageLedger/vocabulary';
import { CreateProviderSpendCapRequest, ProviderSpendCapResponse, UpdateProviderSpendCapRequest } from './dto';
import { IProviderSpendCapService } from './IProviderSpendCapService';
import { ProviderSpendCapDtoMapper } from './provider-spend-cap.dto.mapper';
import { SPEND_CAP_ERROR_CODES } from './provider-spend-cap.constants';
import { ProviderSpendMeter, spendPeriodOf, type TenantSpendSnapshot } from './provider-spend-meter';

interface ConnectionRow {
  id: string;
  tenantId: string;
  service?: string;
  provider?: string;
}

@Injectable()
export class ProviderSpendCapService extends BaseService implements IProviderSpendCapService {
  constructor(
    eventEmitter: EventEmitter2,
    clsService: ClsService<IActiveUserContext>,
    private readonly caps: ProviderSpendCapRepository,
    private readonly connections: AiProviderConnectionRepository,
    private readonly tenants: TenantRepository,
    @Inject(ProviderSpendMeter) private readonly meter: ProviderSpendMeter,
  ) {
    super(eventEmitter, clsService, ResourceType.ProviderSpendCap);
  }

  // ── reads ──────────────────────────────────────────────────────────────────

  async listForTenant(tenantId: string): Promise<ProviderSpendCapResponse[]> {
    this.assertMayRead(tenantId);
    return this.inTenant(tenantId, () => this.listIn(tenantId));
  }

  async getForTenant(tenantId: string, capId: string): Promise<ProviderSpendCapResponse> {
    this.assertMayRead(tenantId);
    return this.inTenant(tenantId, async () => {
      const cap = await this.requireCap(tenantId, capId);
      return this.respond(tenantId, cap, await this.meter.snapshot(tenantId));
    });
  }

  async listMine(): Promise<ProviderSpendCapResponse[]> {
    const tenantId = this.tenantId;
    if (!tenantId) throw new BadRequestException('Tenant context is required.');
    return this.listIn(tenantId);
  }

  // ── writes (platform administrators only) ──────────────────────────────────

  async create(tenantId: string, dto: CreateProviderSpendCapRequest): Promise<ProviderSpendCapResponse> {
    this.assertPlatformAdmin();
    this.assertCustomerTenant(tenantId);
    const connectionId = dto.connectionId ?? null;
    return this.inTenant(tenantId, async () => {
      if (!(await this.tenants.findByIdOrNull(tenantId))) throw new NotFoundException('Tenant not found');
      await this.assertTarget(dto.service, dto.provider, connectionId);

      const existing = await this.caps.findByKey(tenantId, dto.service, dto.provider, connectionId);
      if (existing && existing.resourceStatus !== ResourceStatusType.DELETED) {
        throw new ConflictException({
          code: SPEND_CAP_ERROR_CODES.DUPLICATE,
          message: connectionId
            ? `A cap on connection '${connectionId}' already exists for this tenant. Edit it instead.`
            : `A provider-wide cap on '${dto.service}/${dto.provider}' already exists for this tenant. Edit it instead.`,
          capId: existing.id,
        });
      }

      const saved = existing ? await this.restoreWith(existing, dto) : await this.caps.create(this.newCap(tenantId, dto, connectionId));
      this.broadcastSysEvent(SysEventType.ResourceCreated, {
        resourceId: saved.id,
        createdAt: saved.createdAt,
        data: {
          service: saved.service,
          provider: saved.provider,
          connectionId: saved.connectionId,
          monthlyCapMicros: saved.monthlyCapMicros.toString(),
          notifyAtPct: saved.notifyAtPct,
          ...(existing ? { restored: true } : {}),
        },
      });
      this.meter.invalidate(tenantId);
      return this.respond(tenantId, saved, await this.meter.snapshot(tenantId));
    });
  }

  async update(tenantId: string, capId: string, dto: UpdateProviderSpendCapRequest): Promise<ProviderSpendCapResponse> {
    this.assertPlatformAdmin();
    return this.inTenant(tenantId, async () => {
      const cap = await this.requireCap(tenantId, capId);
      const previousData = cap.toObject();
      const { expectedVersion, monthlyCapMicros, ...rest } = dto;
      await this.updateEntity(cap, {
        ...rest,
        ...(monthlyCapMicros !== undefined ? { monthlyCapMicros: BigInt(monthlyCapMicros) } : {}),
      });
      // OCC precondition before the no-changes check: a stale client is told it is stale (412).
      this.assertExpectedVersion(cap, expectedVersion);
      if (!cap.hasChanges) throw new ArgumentInvalidException('No changes to write to.');
      cap.validate();

      const previousVersion = cap.version;
      const updated = await this.caps.updateWithVersion(capId, cap, expectedVersion);
      this.broadcastSysEvent(SysEventType.ResourceUpdated, {
        resourceId: capId,
        data: { ...(serialisable(cap.changes) as Record<string, unknown>), previousVersion, newVersion: updated.version },
        previousData: serialisable(previousData) as object,
      });
      this.meter.invalidate(tenantId);
      return this.respond(tenantId, updated, await this.meter.snapshot(tenantId));
    });
  }

  async remove(tenantId: string, capId: string): Promise<void> {
    this.assertPlatformAdmin();
    await this.inTenant(tenantId, async () => {
      await this.requireCap(tenantId, capId);
      const deleted = await this.caps.softDelete(capId, this.requestUserId ?? undefined);
      this.broadcastSysEvent(SysEventType.ResourceDeleted, { resourceId: capId, data: serialisable(deleted.toObject()) as object });
      this.meter.invalidate(tenantId);
    });
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  private async listIn(tenantId: string): Promise<ProviderSpendCapResponse[]> {
    const [rows, snapshot] = await Promise.all([
      this.caps.findAll({ filters: { tenantId, resourceStatus: { not: ResourceStatusType.DELETED } }, sort: [{ createdAt: 'asc' }] } as never),
      this.meter.snapshot(tenantId),
    ]);
    return rows.filter((cap) => cap.tenantId === tenantId).map((cap) => this.respond(tenantId, cap, snapshot));
  }

  private respond(tenantId: string, cap: ProviderSpendCapEntity, snapshot: TenantSpendSnapshot | null | undefined): ProviderSpendCapResponse {
    const period = snapshot?.period ?? spendPeriodOf(new Date());
    const spend = snapshot?.tenantId === tenantId ? snapshot.caps.find((entry) => entry.cap.id === cap.id) : undefined;
    return ProviderSpendCapDtoMapper.toResponse(cap, period, spend);
  }

  /** The cap, in the target tenant, not deleted — or 404 (another tenant's id included). */
  private async requireCap(tenantId: string, capId: string): Promise<ProviderSpendCapEntity> {
    const cap = await this.caps.findByIdOrNull(capId);
    if (!cap || cap.tenantId !== tenantId || cap.resourceStatus === ResourceStatusType.DELETED) {
      throw new NotFoundException('Spend cap not found');
    }
    return cap;
  }

  /**
   * `connectionId` set: a SYSTEM connection of exactly this (service, provider) — a cap never names a
   * tenant's own (BYO) connection, whose spend never counts. Unset: the provider has a platform
   * connection, or is in the metering vocabulary (a legacy engine provider with no connection row).
   */
  private async assertTarget(service: string, provider: string, connectionId: string | null): Promise<void> {
    const rows = (await this.connections.findAll({
      filters: connectionId ? { tenantId: SYSTEM_TENANT_ID, id: connectionId } : { tenantId: SYSTEM_TENANT_ID, service, provider },
    } as never)) as unknown as ConnectionRow[];
    const system = rows.filter((row) => row.tenantId === SYSTEM_TENANT_ID);
    if (connectionId) {
      const row = system.find((r) => r.id === connectionId);
      if (!row || row.service !== service || row.provider !== provider) {
        throw new BadRequestException({
          code: SPEND_CAP_ERROR_CODES.INVALID_CONNECTION,
          message: `Connection '${connectionId}' is not a platform connection of '${service}/${provider}'.`,
        });
      }
      return;
    }
    if (system.length === 0 && !isKnownProvider(provider)) {
      throw new BadRequestException({
        code: SPEND_CAP_ERROR_CODES.UNKNOWN_PROVIDER,
        message: `No platform connection serves '${service}/${provider}', and '${provider}' is not a known provider.`,
      });
    }
  }

  private newCap(tenantId: string, dto: CreateProviderSpendCapRequest, connectionId: string | null): ProviderSpendCapEntity {
    try {
      return ProviderSpendCapFactory.CreateProviderSpendCap({
        tenantId,
        service: dto.service,
        provider: dto.provider,
        connectionId,
        monthlyCapMicros: BigInt(dto.monthlyCapMicros),
        notifyAtPct: dto.notifyAtPct,
        createdBy: this.requestUserId ?? undefined,
      });
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Invalid spend cap');
    }
  }

  /** A soft-deleted row still owns its key in the unique index: bring it back with the new values. */
  private async restoreWith(existing: ProviderSpendCapEntity, dto: CreateProviderSpendCapRequest): Promise<ProviderSpendCapEntity> {
    const restored = await this.caps.restore(existing.id, this.requestUserId ?? undefined);
    restored.monthlyCapMicros = BigInt(dto.monthlyCapMicros);
    restored.notifyAtPct = dto.notifyAtPct ?? [80, 100];
    restored.validate();
    return restored.hasChanges ? this.caps.updateWithVersion(restored.id, restored, restored.version) : restored;
  }

  private assertPlatformAdmin(): void {
    // AUTH-NOTE: the routes carry `@CanManage('ProviderSpendCap')`, which only `manage all` (the
    // platform policy) grants today. This keeps the cap platform-governed even if a tenant policy is
    // ever granted that subject: a tenant must never lift its own cap.
    if (!isSuperAdmin(this.requestUser)) {
      throw new ForbiddenException({
        code: SPEND_CAP_ERROR_CODES.PLATFORM_ONLY,
        message: 'Only a platform administrator may write a provider spend cap.',
      });
    }
  }

  private assertCustomerTenant(tenantId: string): void {
    if (tenantId === SYSTEM_TENANT_ID) {
      throw new ForbiddenException({
        code: SPEND_CAP_ERROR_CODES.SYSTEM_TENANT,
        message: 'The SYSTEM tenant is a configuration tier; the platform is never capped.',
      });
    }
  }

  /** Admin-plane reads: a platform admin reads any tenant; anyone else only its own (else 404). */
  private assertMayRead(tenantId: string): void {
    if (isSuperAdmin(this.requestUser)) return;
    const own = this.tenantId ?? this.requestUser?.tenantId ?? null;
    if (!own || own !== tenantId) throw new NotFoundException('Spend cap not found');
  }

  private inTenant<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
    return runInTenantContext(this.clsService, tenantId, work);
  }
}

/** BigInt is not JSON: the audit payload carries micros as a string. */
function serialisable(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(serialisable);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, serialisable(entry)]));
  }
  return value;
}
