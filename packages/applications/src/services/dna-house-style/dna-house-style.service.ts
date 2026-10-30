import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  CoreDatabaseService,
  DepartmentRepository,
  DnaHouseStyleEntity,
  DnaHouseStyleFactory,
  DnaHouseStyleRepository,
  PipelinePolicyScope,
  ResourceType,
  SysEventType,
} from '@arcaai/domains';

import { BaseService, encryptPhiFields } from '../../common';
import { IActiveUserContext } from '../../interfaces';
import { SecretsService } from '../baseServices/_meta/secrets';
import { validateRedactionRuleSet } from '../dna-writing-style/redaction-rules';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { IDepartmentAdminGuard, PersonalizationErrorCode } from '../personalization/contracts';
import { decryptHouseStyleFields, encryptHouseStyleFields } from './dna-house-style.encryption';
import { DnaHouseStyleDtoMapper } from './dna-house-style.dto.mapper';
import { CreateDnaHouseStyleRequest, DnaHouseStyleContentResponse, DnaHouseStyleResponse, UpdateDnaHouseStyleRequest } from './dto';

const OWNER_SCOPES: ReadonlySet<PipelinePolicyScope> = new Set([PipelinePolicyScope.DEPARTMENT, PipelinePolicyScope.TENANT]);

/**
 * TASK-1102 (AC-8, AC-13, OD-8, OD-10 c) — department and tenant ("hospital") house styles.
 *
 * A house style is a writing-style PROFILE whose owner is a department or the tenant; the owner
 * is the tier `WritingStyleResolutionService` walks, so there is no binding row. Each owner has at
 * most one ACTIVE profile (a partial unique index); `activate` swaps it in one transaction.
 *
 * The style text and rules are PHI-adjacent and handled like `DnaWritingStyleReport`'s: Vault-
 * Transit ciphertext on write (fail-closed under `SECRETS_PROVIDER=vault`), never on a response
 * unless `includeContent`, never on a sys-event, never in a log.
 *
 * Authorization: the route carries `@CanManage('DnaWritingStyleReport')`. A DEPARTMENT row is
 * additionally narrowed by `IDepartmentAdminGuard` (AC-12) — row-dependent, so it runs AFTER the
 * lookup that turns another tenant's id into a 404.
 */
@Injectable()
export class DnaHouseStyleService extends BaseService {
  private readonly logger = new Logger(DnaHouseStyleService.name);

  constructor(
    private readonly houseStyleRepository: DnaHouseStyleRepository,
    private readonly departmentRepository: DepartmentRepository,
    @Inject(IDepartmentAdminGuard) private readonly departmentGuard: IDepartmentAdminGuard,
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
  ) {
    super(eventEmitter, clsService, ResourceType.DnaHouseStyle);
  }

  // ── Reads ──────────────────────────────────────────────────────

  /**
   * W4 (R-2) — a department admin sees only the DEPARTMENT rows of the departments they administer;
   * a tenant-wide caller (`managedDepartmentIds` → null) sees every row, as before.
   */
  async list(): Promise<DnaHouseStyleResponse[]> {
    const tenantId = this.requireTenant();
    const rows = await this.houseStyleRepository.findAllForTenant(tenantId);
    const managed = await this.departmentGuard.managedDepartmentIds(tenantId);
    const visible = managed === null ? rows : rows.filter((row) => isManagedDepartmentRow(row, managed));
    return visible.map((row) => DnaHouseStyleDtoMapper.toResponse(row));
  }

  async getById(id: string): Promise<DnaHouseStyleResponse>;
  async getById(id: string, options: { includeContent: true }): Promise<DnaHouseStyleContentResponse>;
  async getById(id: string, options?: { includeContent?: boolean }): Promise<DnaHouseStyleResponse | DnaHouseStyleContentResponse>;
  async getById(id: string, options?: { includeContent?: boolean }): Promise<DnaHouseStyleResponse | DnaHouseStyleContentResponse> {
    const row = await this.loadOwned(id);
    // W4 (R-2) — existence first (404), then the read scope (403); metadata and content alike.
    await this.assertMayReadRow(row);
    if (!options?.includeContent) return DnaHouseStyleDtoMapper.toResponse(row);

    // The text is the narrower read: the department admin guard applies, as for a write.
    await this.assertMayManageRow(row);
    const content = await this.decrypt(row);
    // Reading PHI-adjacent content is audited (`forceAuditLog`, as on other secret/content reveals).
    const viewed = { resourceId: row.id, forceAuditLog: true, data: { kind: 'dna-house-style-content-read' } };
    this.broadcastSysEvent(SysEventType.ResourceViewed, viewed);
    return DnaHouseStyleDtoMapper.toContentResponse(row, content);
  }

  // ── Writes ─────────────────────────────────────────────────────

  async create(dto: CreateDnaHouseStyleRequest): Promise<DnaHouseStyleResponse> {
    const tenantId = this.requireTenant();
    const { scope } = dto;
    if (!OWNER_SCOPES.has(scope)) {
      throw new BadRequestException('A house style is owned by a DEPARTMENT or the TENANT, never a DOCTOR.');
    }
    if (scope === PipelinePolicyScope.DEPARTMENT && !dto.departmentId) {
      throw new BadRequestException('A DEPARTMENT house style requires departmentId.');
    }
    if (scope === PipelinePolicyScope.TENANT && dto.departmentId) {
      throw new BadRequestException('A TENANT house style must not name a department.');
    }
    const departmentId = scope === PipelinePolicyScope.DEPARTMENT ? (dto.departmentId as string) : null;

    // Existence first (404 for another tenant's department), privilege second.
    if (departmentId) {
      const department = await this.departmentRepository.findByIdOrNull(departmentId);
      if (!department || department.tenantId !== tenantId) throw new NotFoundException('Department not found');
      await this.departmentGuard.assertMayManageDepartment(tenantId, departmentId);
    } else {
      // The hospital style applies in every department: never a department admin's (AC-12).
      await this.departmentGuard.assertMayManageTenantTier(tenantId);
    }

    const redactionRules =
      dto.redactionRules !== undefined ? (validateRedactionRuleSet(dto.redactionRules) as unknown as Record<string, unknown>) : undefined;

    const entity = DnaHouseStyleFactory.CreateDnaHouseStyle({
      tenantId,
      scope,
      departmentId,
      name: dto.name.trim(),
      isActive: false,
      createdBy: this.requestUserId ?? null,
    });
    entity.validate();
    await this.encrypt(entity, { styleText: dto.styleText, redactionRules });

    const saved = await this.houseStyleRepository.create(entity);
    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: saved.id,
      data: { kind: 'dna-house-style-created', scope, departmentId },
    });
    return DnaHouseStyleDtoMapper.toResponse(saved);
  }

  async update(id: string, dto: UpdateDnaHouseStyleRequest, expectedVersion?: number): Promise<DnaHouseStyleResponse> {
    const row = await this.loadOwned(id);
    await this.assertMayManageRow(row);

    const version = expectedVersion ?? dto.expectedVersion;
    this.assertExpectedVersion(row, version, 'dnaHouseStyle');

    const redactionRules =
      dto.redactionRules === undefined
        ? undefined
        : dto.redactionRules === null
          ? null
          : (validateRedactionRuleSet(dto.redactionRules) as unknown as Record<string, unknown>);

    if (dto.name !== undefined && dto.name.trim() !== row.name) row.name = dto.name.trim();
    await this.encrypt(row, { styleText: dto.styleText, redactionRules });

    if (!row.hasChanges) return DnaHouseStyleDtoMapper.toResponse(row);
    row.updatedBy = this.requestUserId ?? null;
    row.validate();

    const casVersion = version ?? row.version;
    const updated = await this.houseStyleRepository.updateWithVersion(row.id, row, casVersion);
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: row.id,
      data: {
        kind: 'dna-house-style-updated',
        previousVersion: casVersion,
        newVersion: updated.version,
        // which payloads changed — never their content
        styleTextChanged: dto.styleText !== undefined,
        redactionRulesChanged: dto.redactionRules !== undefined,
      },
    });
    return DnaHouseStyleDtoMapper.toResponse(updated);
  }

  /** Soft delete. A deleted active row stops resolving at once; the owner then falls through. */
  async remove(id: string, expectedVersion?: number): Promise<DnaHouseStyleResponse> {
    const row = await this.loadOwned(id);
    await this.assertMayManageRow(row);
    this.assertExpectedVersion(row, expectedVersion, 'dnaHouseStyle');

    await this.houseStyleRepository.softDelete(row.id, this.requestUserId ?? undefined);
    this.broadcastSysEvent(SysEventType.ResourceDeleted, {
      resourceId: row.id,
      data: { kind: 'dna-house-style-deleted', scope: row.scope, departmentId: row.departmentId ?? null, wasActive: row.isActive },
    });
    return DnaHouseStyleDtoMapper.toResponse(row);
  }

  /**
   * Make this the owner's active profile. The previous active row of the SAME owner is demoted
   * first, inside the same transaction — the partial unique index would refuse the promotion
   * otherwise, and a crash between the two must never leave the owner with none or two.
   */
  async activate(id: string, expectedVersion?: number): Promise<DnaHouseStyleResponse> {
    const row = await this.loadOwned(id);
    await this.assertMayManageRow(row);
    this.assertExpectedVersion(row, expectedVersion, 'dnaHouseStyle');
    if (row.isActive) return DnaHouseStyleDtoMapper.toResponse(row);

    const current = await this.houseStyleRepository.findActive(row.tenantId, row.scope, row.departmentId ?? null);
    const previous = current && current.id !== row.id ? current : null;
    const casVersion = expectedVersion ?? row.version;
    const actor = this.requestUserId ?? null;

    // W4 A6 — the demote is version-checked as well: a concurrent activate of another row of the
    // same owner loses that CAS (or the one-active index) and gets a 409, never a raw 23505.
    let demoting = false;
    let activated: DnaHouseStyleEntity;
    try {
      activated = await this.databaseService.baseClient.$transaction(async (tx) => {
        if (previous) {
          previous.deactivate();
          previous.updatedBy = actor;
          demoting = true;
          await this.houseStyleRepository.updateWithVersion(previous.id, previous, previous.version, tx);
          demoting = false;
        }
        row.activate();
        row.updatedBy = actor;
        return this.houseStyleRepository.updateWithVersion(row.id, row, casVersion, tx);
      });
    } catch (error) {
      if ((demoting && error instanceof OptimisticConcurrencyException) || isUniqueViolation(error)) {
        this.logger.warn({ message: 'DNA house style activation lost a concurrent activation', tenantId: row.tenantId, houseStyleId: row.id });
        throw new ConflictException({
          code: 'HOUSE_STYLE_ACTIVATION_CONFLICT',
          message: 'Another house style of this owner was activated at the same time. Refetch and retry.',
        });
      }
      throw error;
    }

    this.logger.log({
      message: 'DNA house style activated',
      tenantId: row.tenantId,
      houseStyleId: row.id,
      scope: row.scope,
      departmentId: row.departmentId ?? null,
    });
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: row.id,
      data: { kind: 'dna-house-style-activated', deactivatedId: previous?.id ?? null, previousVersion: casVersion, newVersion: activated.version },
    });
    return DnaHouseStyleDtoMapper.toResponse(activated);
  }

  // ── Internals ──────────────────────────────────────────────────

  private requireTenant(): string {
    const tenantId = this.tenantId;
    if (!tenantId) throw new BadRequestException('Tenant ID is required');
    return tenantId;
  }

  /** 404-over-403: another tenant's id is indistinguishable from a missing one. */
  private async loadOwned(id: string): Promise<DnaHouseStyleEntity> {
    const tenantId = this.requireTenant();
    const row = await this.houseStyleRepository.findByIdOrNull(id);
    if (!row || row.tenantId !== tenantId) throw new NotFoundException('House style not found');
    return row;
  }

  /**
   * W4 (R-2) — the READ scope, row-dependent (call it after `loadOwned`): a department-limited
   * caller may read only the DEPARTMENT rows of their departments; anything else is 403.
   */
  private async assertMayReadRow(row: DnaHouseStyleEntity): Promise<void> {
    const managed = await this.departmentGuard.managedDepartmentIds(row.tenantId);
    if (managed === null || isManagedDepartmentRow(row, managed)) return;
    throw new ForbiddenException({
      code: PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE,
      message: 'This house style is outside the departments you administer.',
    });
  }

  /** Row-dependent (AC-12): only DEPARTMENT rows are narrowed; call it after `loadOwned`. */
  private async assertMayManageRow(row: DnaHouseStyleEntity): Promise<void> {
    if (row.scope === PipelinePolicyScope.DEPARTMENT && row.departmentId) {
      await this.departmentGuard.assertMayManageDepartment(row.tenantId, row.departmentId);
    } else {
      await this.departmentGuard.assertMayManageTenantTier(row.tenantId);
    }
  }

  private async encrypt(
    entity: DnaHouseStyleEntity,
    fields: { styleText?: string | null; redactionRules?: Record<string, unknown> | null },
  ): Promise<void> {
    if (fields.styleText === undefined && fields.redactionRules === undefined) return;
    await encryptPhiFields(this.secretsService, 'DnaHouseStyle', () => encryptHouseStyleFields(entity, this.secretsService!, fields), this.logger);
  }

  private async decrypt(row: DnaHouseStyleEntity): Promise<{ styleText: string | null; redactionRules: Record<string, unknown> | null }> {
    if (!this.secretsService) {
      return { styleText: row.styleText ?? null, redactionRules: (row.redactionRules as Record<string, unknown> | null | undefined) ?? null };
    }
    const plaintext = await decryptHouseStyleFields(row, this.secretsService);
    return { styleText: plaintext.styleText, redactionRules: (plaintext.redactionRules as Record<string, unknown> | null) ?? null };
  }
}

/** A DEPARTMENT row of one of `managed`. A TENANT row is never a department admin's. */
function isManagedDepartmentRow(row: DnaHouseStyleEntity, managed: readonly string[]): boolean {
  return row.scope === PipelinePolicyScope.DEPARTMENT && !!row.departmentId && managed.includes(row.departmentId);
}

/** Prisma's unique-constraint violation (P2002) — here, the one-active-per-owner partial index. */
function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';
}
