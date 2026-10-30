import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  DepartmentRepository,
  DocumentTemplateAssignmentEntity,
  DocumentTemplateAssignmentFactory,
  DocumentTemplateAssignmentRepository,
  PipelinePolicyScope,
  ResourceStatusType,
  ResourceType,
  SysEventType,
  UserDepartmentRepository,
  UserRepository,
  UserRoleAssignmentRepository,
} from '@arcaai/domains';
import { DataNotFoundException } from '@arcaai/exceptions';
import { BaseService } from '../../common';
import { assertUserBelongsToTenant } from '../../common/tenant-guards';
import { IActiveUserContext } from '../../interfaces';
import { IDocumentTemplateService } from '../document-template/IDocumentTemplateService';
import { CONSULTATION_VISIT_TYPES_DEFAULT } from '../consultation/visit-type/visit-type.catalogue';
import {
  IDepartmentAdminGuard,
  IDocumentTemplateResolutionService,
  PersonalizationErrorCode,
  type PersonalizationSubject,
} from '../personalization/contracts';
import {
  CreateDocumentTemplateAssignmentRequest,
  DocumentTemplateAssignmentResolutionResponse,
  DocumentTemplateAssignmentResponse,
  ListDocumentTemplateAssignmentsQuery,
  ResolveDocumentTemplateAssignmentQuery,
  UpdateDocumentTemplateAssignmentRequest,
} from './dto';
import { DocumentTemplateAssignmentDtoMapper } from './document-template-assignment.dto.mapper';
import { IDocumentTemplateAssignmentService } from './IDocumentTemplateAssignmentService';

/** The visit-type keys an assignment may carry: the catalogue's keys, plus `''` = any. */
const VISIT_TYPE_KEYS: ReadonlySet<string> = new Set(CONSULTATION_VISIT_TYPES_DEFAULT.map((type) => type.key));

const DUPLICATE_CODE = 'DOCUMENT_TEMPLATE_ASSIGNMENT_EXISTS';
const VISIT_TYPE_CODE = 'VISIT_TYPE_INVALID';
const ASSIGNMENT_SHAPE_CODE = 'ASSIGNMENT_KEY_INVALID';

/**
 * TASK-1102 (AC-1, AC-13) — the ADMIN CRUD over `DocumentTemplateAssignment`, plus the `resolve`
 * dry run.
 *
 * ## Identity versus edit
 * `(scope, scopeId, departmentId, visitTypeKey)` is the row's identity (a partial unique index
 * holds it); only `documentTemplateSlug` is editable. Changing a key means delete + create.
 *
 * ## Gate order
 * Every id-scoped path resolves EXISTENCE first (cross-tenant and unknown ids are the same 404),
 * and only then asks `IDepartmentAdminGuard.assertMayManageDepartment` — that guard's answer varies
 * by row, so running it first would hand a caller an existence oracle over the id space.
 *
 * ## Resolver seam
 * `resolve` calls the template resolver (L-RES) through its token, looked up lazily from the
 * container: this module deliberately imports no resolver module, so it cannot close a module cycle
 * and works whichever module the host app registers the resolver in.
 */
@Injectable()
export class DocumentTemplateAssignmentService extends BaseService implements IDocumentTemplateAssignmentService {
  constructor(
    private readonly assignmentRepository: DocumentTemplateAssignmentRepository,
    private readonly departmentRepository: DepartmentRepository,
    private readonly userRoleAssignmentRepository: UserRoleAssignmentRepository,
    private readonly userDepartmentRepository: UserDepartmentRepository,
    private readonly userRepository: UserRepository,
    @Inject(IDocumentTemplateService) private readonly templates: Pick<IDocumentTemplateService, 'resolveForGeneration'>,
    @Inject(IDepartmentAdminGuard) private readonly departmentAdminGuard: IDepartmentAdminGuard,
    private readonly moduleRef: ModuleRef,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.DocumentTemplateAssignment);
  }

  // ---------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------

  async list(query: ListDocumentTemplateAssignmentsQuery = {}): Promise<DocumentTemplateAssignmentResponse[]> {
    const tenantId = this.requireTenant();
    // AUTH-NOTE: a department admin sees only the rows of the departments it administers (W4 C3) —
    // DEPARTMENT rows of those departments and DOCTOR rows bound to them; TENANT rows and doctors'
    // general rows apply in every department and are hidden. `null` = not department-limited.
    const managed = await this.departmentAdminGuard.managedDepartmentIds(tenantId);
    const scope = managed === null ? null : new Set(managed);
    const rows = (await this.assignmentRepository.findAllForTenant(tenantId)).filter(
      (row) =>
        row.tenantId === tenantId &&
        (scope === null || this.isInDepartmentScope(row, scope)) &&
        (query.scope === undefined || row.scope === query.scope) &&
        (query.scopeId === undefined || row.scopeId === query.scopeId) &&
        (query.departmentId === undefined || row.departmentId === query.departmentId) &&
        (query.visitTypeKey === undefined || (row.visitTypeKey ?? '') === query.visitTypeKey),
    );
    this.broadcastSysEvent(SysEventType.ResourceViewed, { data: { count: rows.length } });
    return rows.map(DocumentTemplateAssignmentDtoMapper.toResponse);
  }

  async getById(id: string): Promise<DocumentTemplateAssignmentResponse> {
    const entity = await this.loadOwned(id);
    // AUTH-NOTE: row-DEPENDENT read gate (W4 C3), AFTER the lookup: a row outside the departments a
    // department admin administers is 403 `DEPARTMENT_ADMIN_SCOPE`; an unknown or foreign id stays 404.
    await this.assertMayManageRow(entity);
    this.broadcastSysEvent(SysEventType.ResourceViewed, { resourceId: entity.id });
    return DocumentTemplateAssignmentDtoMapper.toResponse(entity);
  }

  // ---------------------------------------------------------------------
  // Writes
  // ---------------------------------------------------------------------

  async create(dto: CreateDocumentTemplateAssignmentRequest): Promise<DocumentTemplateAssignmentResponse> {
    const tenantId = this.requireTenant();
    const { scope } = dto;
    const scopeId = dto.scopeId ?? null;
    const departmentId = dto.departmentId ?? null;
    const visitTypeKey = this.normalizeVisitTypeKey(dto.visitTypeKey);

    this.assertKeyShape(scope, scopeId, departmentId);

    // Referenced rows first (existence → 404), then privilege (403), then the doctor's membership
    // (400), then the slug. Privilege precedes membership (W4 C4): otherwise a department admin could
    // learn whether a doctor belongs to a SIBLING department from a 400-versus-403 answer.
    if (scope === PipelinePolicyScope.DEPARTMENT) {
      await this.assertDepartmentInTenant(scopeId as string, tenantId);
    } else if (scope === PipelinePolicyScope.DOCTOR) {
      await assertUserBelongsToTenant(
        this.userRoleAssignmentRepository,
        this.userDepartmentRepository,
        this.userRepository,
        scopeId as string,
        tenantId,
      );
      if (departmentId) await this.assertDepartmentInTenant(departmentId, tenantId);
    }
    await this.assertMayManage(tenantId, scope, departmentId, scopeId);
    if (scope === PipelinePolicyScope.DOCTOR && departmentId) await this.assertDoctorHasDepartment(scopeId as string, departmentId, tenantId);
    await this.assertServable(tenantId, dto.documentTemplateSlug);

    if (await this.assignmentRepository.findLiveForKey(tenantId, scope, scopeId, departmentId, visitTypeKey)) {
      throw this.duplicate();
    }

    const entity = DocumentTemplateAssignmentFactory.CreateDocumentTemplateAssignment({
      tenantId,
      scope,
      scopeId,
      departmentId,
      visitTypeKey,
      documentTemplateSlug: dto.documentTemplateSlug,
      createdBy: this.requestUserId ?? null,
    });
    entity.validate();

    let created: DocumentTemplateAssignmentEntity;
    try {
      created = await this.assignmentRepository.create(entity);
    } catch (error) {
      // A raced insert past the pre-check: the partial unique index is the authority.
      if ((error as { code?: string } | null)?.code === 'P2002') throw this.duplicate();
      throw error;
    }

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: created.id,
      data: { scope, scopeId, departmentId, visitTypeKey, documentTemplateSlug: created.documentTemplateSlug },
    });
    return DocumentTemplateAssignmentDtoMapper.toResponse(created);
  }

  async update(id: string, dto: UpdateDocumentTemplateAssignmentRequest, expectedVersion?: number): Promise<DocumentTemplateAssignmentResponse> {
    const tenantId = this.requireTenant();
    const entity = await this.loadOwned(id);
    await this.assertMayManageRow(entity);
    // OCC precondition BEFORE the no-change short-circuit: a stale client gets 412, not a silent 200.
    this.assertExpectedVersion(entity, expectedVersion);

    const beforeSlug = entity.documentTemplateSlug;
    if (dto.documentTemplateSlug === beforeSlug) return DocumentTemplateAssignmentDtoMapper.toResponse(entity);
    await this.assertServable(tenantId, dto.documentTemplateSlug);

    entity.documentTemplateSlug = dto.documentTemplateSlug;
    entity.updatedBy = this.requestUserId ?? null;
    entity.validate();

    const casVersion = expectedVersion ?? entity.version;
    const updated = await this.assignmentRepository.updateWithVersion(entity.id, entity, casVersion);

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: updated.id,
      data: { previousVersion: casVersion, newVersion: updated.version, beforeSlug, afterSlug: updated.documentTemplateSlug },
    });
    return DocumentTemplateAssignmentDtoMapper.toResponse(updated);
  }

  async remove(id: string, expectedVersion?: number): Promise<DocumentTemplateAssignmentResponse> {
    const entity = await this.loadOwned(id);
    await this.assertMayManageRow(entity);
    this.assertExpectedVersion(entity, expectedVersion);

    const deleted = await this.assignmentRepository.softDelete(entity.id, this.requestUserId ?? undefined);

    this.broadcastSysEvent(SysEventType.ResourceDeleted, {
      resourceId: entity.id,
      data: { expectedVersion: expectedVersion ?? null, documentTemplateSlug: entity.documentTemplateSlug },
    });
    return DocumentTemplateAssignmentDtoMapper.toResponse(deleted ?? entity);
  }

  // ---------------------------------------------------------------------
  // Dry run
  // ---------------------------------------------------------------------

  async resolve(query: ResolveDocumentTemplateAssignmentQuery): Promise<DocumentTemplateAssignmentResolutionResponse> {
    const tenantId = this.requireTenant();
    const visitTypeKey = this.normalizeVisitTypeKey(query.visitTypeKey);

    if (query.doctorId) {
      await assertUserBelongsToTenant(
        this.userRoleAssignmentRepository,
        this.userDepartmentRepository,
        this.userRepository,
        query.doctorId,
        tenantId,
      );
    }
    if (query.departmentId) await this.assertDepartmentInTenant(query.departmentId, tenantId);
    // AUTH-NOTE: row-DEPENDENT read gate (W4 C3), AFTER the existence checks: a department admin may
    // dry-run only a department it administers; a run with no department resolves just the tenant and
    // doctor-general tiers, which it may not see either.
    if (query.departmentId) await this.departmentAdminGuard.assertMayManageDepartment(tenantId, query.departmentId);
    else await this.departmentAdminGuard.assertMayManageTenantTier(tenantId);

    let resolver: IDocumentTemplateResolutionService;
    try {
      resolver = this.moduleRef.get(IDocumentTemplateResolutionService, { strict: false });
    } catch {
      throw new ServiceUnavailableException('The document-template resolver is not available.');
    }
    // A synthetic subject: no consultation exists, so there is no sticky choice (no metadata)
    // and no governing workflow (`workflowTier: null`) — the workflow steps of the chain are skipped.
    const subject: PersonalizationSubject = {
      consultationId: 'dry-run',
      tenantId,
      doctorId: query.doctorId ?? null,
      departmentId: query.departmentId ?? null,
      visitTypeKey,
      workflowTier: null,
    };
    return DocumentTemplateAssignmentDtoMapper.toResolution(await resolver.resolveForConsultation(subject));
  }

  // ---------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------

  private requireTenant(): string {
    const tenantId = this.tenantId;
    if (!tenantId) throw new BadRequestException('Tenant ID is required');
    return tenantId;
  }

  /** 404-over-403: a foreign tenant's id is indistinguishable from a missing one. */
  private async loadOwned(id: string): Promise<DocumentTemplateAssignmentEntity> {
    const tenantId = this.requireTenant();
    let entity: DocumentTemplateAssignmentEntity | null = null;
    try {
      entity = await this.assignmentRepository.findById(id);
    } catch (error) {
      if (!(error instanceof DataNotFoundException)) throw error;
    }
    if (!entity || entity.tenantId !== tenantId || entity.resourceStatus === ResourceStatusType.DELETED) {
      throw new NotFoundException('Document template assignment not found');
    }
    return entity;
  }

  /** `''` = any. Anything else must be a catalogue key (exact, not an alias — the key is persisted). */
  private normalizeVisitTypeKey(raw: string | undefined | null): string {
    const key = raw ?? '';
    if (key !== '' && !VISIT_TYPE_KEYS.has(key)) {
      throw new BadRequestException({
        message: `visitTypeKey must be one of ${[...VISIT_TYPE_KEYS].join(', ')}, or empty for any visit type.`,
        code: VISIT_TYPE_CODE,
      });
    }
    return key;
  }

  private assertKeyShape(scope: PipelinePolicyScope, scopeId: string | null, departmentId: string | null): void {
    const bad = (message: string): never => {
      throw new BadRequestException({ message, code: ASSIGNMENT_SHAPE_CODE });
    };
    if (scope === PipelinePolicyScope.TENANT) {
      if (dtoHasValue(scopeId) || dtoHasValue(departmentId)) bad('A TENANT assignment carries neither scopeId nor departmentId.');
      return;
    }
    if (!scopeId) bad(`A ${scope} assignment requires scopeId.`);
    if (scope === PipelinePolicyScope.DEPARTMENT && departmentId) bad('departmentId is meaningful on DOCTOR assignments only.');
  }

  private async assertDepartmentInTenant(departmentId: string, tenantId: string): Promise<void> {
    let department: { tenantId: string } | null = null;
    try {
      department = await this.departmentRepository.findById(departmentId);
    } catch (error) {
      if (!(error instanceof DataNotFoundException)) throw error;
    }
    if (!department || department.tenantId !== tenantId) throw new NotFoundException('Department not found');
  }

  /** AC-1: a DOCTOR row's `departmentId` must be one of THAT doctor's own departments (400, not 404). */
  private async assertDoctorHasDepartment(doctorId: string, departmentId: string, tenantId: string): Promise<void> {
    let membership: unknown = null;
    try {
      membership = await this.userDepartmentRepository.findFirst({
        where: { userId: doctorId, departmentId, tenantId, resourceStatus: ResourceStatusType.ENABLED },
      });
    } catch (error) {
      if (!(error instanceof DataNotFoundException)) throw error;
    }
    if (!membership) {
      throw new BadRequestException({
        message: 'departmentId is not one of the doctor’s departments.',
        code: PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED,
      });
    }
  }

  /**
   * The slug must name a template the tenant can actually SERVE. `resolveForGeneration` never
   * throws and answers the platform shape with `templateId: null` for anything unservable, so a
   * hit is exactly "a row of this tenant with that slug that is published/approved and pinned".
   */
  private async assertServable(tenantId: string, slug: string): Promise<void> {
    const resolved = await this.templates.resolveForGeneration(tenantId, slug);
    if (resolved.templateId === null || resolved.slug !== slug) {
      throw new BadRequestException({
        message: `No servable document template with slug '${slug}' in this tenant.`,
        code: PersonalizationErrorCode.DOCUMENT_TEMPLATE_NOT_SERVABLE,
      });
    }
  }

  /** The department a row is administered under: its own (DEPARTMENT) or the doctor's bound one (DOCTOR). */
  private ownerDepartmentOf(scope: PipelinePolicyScope, scopeId: string | null | undefined, departmentId: string | null | undefined): string | null {
    if (scope === PipelinePolicyScope.DEPARTMENT) return scopeId ?? null;
    if (scope === PipelinePolicyScope.DOCTOR) return departmentId ?? null;
    return null;
  }

  /** W4 C3: a row is in a department admin's scope when the department it is administered under is managed. */
  private isInDepartmentScope(row: DocumentTemplateAssignmentEntity, managed: ReadonlySet<string>): boolean {
    const department = this.ownerDepartmentOf(row.scope, row.scopeId, row.departmentId);
    return department !== null && managed.has(department);
  }

  // AUTH-NOTE: row-DEPENDENT privilege. The route decorator (`@CanManage('DocumentTemplate')`) cannot say
  // "only the departments you administer"; IDepartmentAdminGuard does, and it must run AFTER the
  // row/department lookup so an unknown or foreign id stays a 404 for everyone.
  private async assertMayManage(tenantId: string, scope: PipelinePolicyScope, departmentId: string | null, scopeId: string | null): Promise<void> {
    const department = this.ownerDepartmentOf(scope, scopeId, departmentId);
    if (department) await this.departmentAdminGuard.assertMayManageDepartment(tenantId, department);
    // TENANT rows and a doctor's general row apply in every department: never a department admin's.
    else await this.departmentAdminGuard.assertMayManageTenantTier(tenantId);
  }

  private async assertMayManageRow(entity: DocumentTemplateAssignmentEntity): Promise<void> {
    await this.assertMayManage(entity.tenantId, entity.scope, entity.departmentId ?? null, entity.scopeId ?? null);
  }

  private duplicate(): ConflictException {
    return new ConflictException({
      message: 'A live assignment already exists for this scope, department and visit type.',
      code: DUPLICATE_CODE,
    });
  }
}

function dtoHasValue(value: string | null | undefined): boolean {
  return value !== null && value !== undefined && value !== '';
}
