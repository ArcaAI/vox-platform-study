import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  DocumentTemplateAssignmentEntity,
  DocumentTemplateAssignmentFactory,
  DocumentTemplateAssignmentRepository,
  DocumentTemplateRepository,
  PipelinePolicyScope,
  ResourceStatusType,
  ResourceType,
  SysEventType,
  UserDepartmentRepository,
  UserRepository,
  UserRoleAssignmentRepository,
} from '@arcaai/domains';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { BaseService, assertUserBelongsToTenant } from '../../common';
import { IActiveUserContext } from '../../interfaces';
import { DEFAULT_VISIT_TYPE_SERVICE } from '../consultation/visit-type/visit-type.service';
import { PersonalizationErrorCode } from '../personalization/contracts';
import type {
  MyDocumentTemplateAssignmentQuery,
  MyDocumentTemplateAssignmentResponse,
  PutMyDocumentTemplateAssignmentRequest,
} from '../document-template-override/dto';

/** WHICH credential is calling — read off the request by the controller (the DNA-ingest shape). */
export interface SelfServiceCaller {
  credentialClass: 'jwt' | 'api-key' | 'service-account';
  /** The CREDENTIAL's id; for a JWT, the human. */
  principalId: string;
  /** API keys only: the human the key is bound to, `null` for an unbound key. */
  boundUserId?: string | null;
}

export const IDocumentTemplateAssignmentSelfService = Symbol('IDocumentTemplateAssignmentSelfService');

export interface IDocumentTemplateAssignmentSelfService {
  list(caller: SelfServiceCaller, query: MyDocumentTemplateAssignmentQuery): Promise<MyDocumentTemplateAssignmentResponse[]>;
  get(caller: SelfServiceCaller, visitTypeKey: string, query: MyDocumentTemplateAssignmentQuery): Promise<MyDocumentTemplateAssignmentResponse>;
  put(
    caller: SelfServiceCaller,
    visitTypeKey: string,
    query: MyDocumentTemplateAssignmentQuery,
    dto: PutMyDocumentTemplateAssignmentRequest,
    expectedVersion?: number,
  ): Promise<MyDocumentTemplateAssignmentResponse>;
  remove(
    caller: SelfServiceCaller,
    visitTypeKey: string,
    query: MyDocumentTemplateAssignmentQuery,
    expectedVersion?: number,
  ): Promise<MyDocumentTemplateAssignmentResponse>;
}

/** The path spelling of the "any visit type" key (`''` cannot be a path segment). */
export const ANY_VISIT_TYPE_PATH_KEY = 'any';

/** May name another clinician from behind an API key (the human the key is bound to). */
const ADMIN_ROLES = ['SUPER_ADMIN', 'TENANT_ADMIN'];
/** May HOLD a doctor binding (OD-3: doctor ✅, nurse ❌). Mirrors `DNA_CLINICIAN_ROLES`. */
const CLINICIAN_ROLES = ['DOCTOR', 'SPECIALIST', 'CONSULTANT'];

/**
 * TASK-1102 (L-AUTHZ, AC-13 / OD-3 row 1) — a clinician's OWN DOCTOR-tier document-template
 * bindings, per visit type, general or per department.
 *
 * Who the binding belongs to depends on the CREDENTIAL, which no `action + subject` pair expresses
 * (the route declares `read:DocumentTemplate`; the real gate is here):
 *   · a human acts as themselves (naming anyone else is 400 — the admin route exists for that);
 *   · a service account MUST name `clinicianUserId` (400) of its working tenant (404 otherwise);
 *   · an API key acts for its bound human, and may name another clinician only when that human is
 *     SUPER_ADMIN / TENANT_ADMIN in THIS tenant (403) — read from the tenant-scoped role
 *     assignments, never the JWT's cross-tenant role list (the DNA-ingest rule).
 * Writes additionally require the target to hold a clinical role in the tenant (403).
 */
@Injectable()
export class DocumentTemplateAssignmentSelfService extends BaseService implements IDocumentTemplateAssignmentSelfService {
  private readonly logger = new Logger(DocumentTemplateAssignmentSelfService.name);

  constructor(
    private readonly assignmentRepository: DocumentTemplateAssignmentRepository,
    private readonly documentTemplateRepository: DocumentTemplateRepository,
    private readonly userRoleAssignmentRepository: UserRoleAssignmentRepository,
    private readonly userDepartmentRepository: UserDepartmentRepository,
    private readonly userRepository: UserRepository,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.DocumentTemplateAssignment);
  }

  async list(caller: SelfServiceCaller, query: MyDocumentTemplateAssignmentQuery): Promise<MyDocumentTemplateAssignmentResponse[]> {
    const { tenantId, clinicianId, departmentId } = await this.resolveScope(caller, query, false);
    const rows = await this.assignmentRepository.findCandidates(tenantId, { doctorId: clinicianId, departmentId: null });
    return rows
      .filter((row) => row.scope === PipelinePolicyScope.DOCTOR && row.scopeId === clinicianId)
      .filter((row) => query.departmentId === undefined || (row.departmentId ?? null) === departmentId)
      .map(toResponse);
  }

  async get(
    caller: SelfServiceCaller,
    visitTypeKey: string,
    query: MyDocumentTemplateAssignmentQuery,
  ): Promise<MyDocumentTemplateAssignmentResponse> {
    const key = parseVisitTypeKey(visitTypeKey);
    const scope = await this.resolveScope(caller, query, false);
    return toResponse(await this.findOrThrow(scope, key));
  }

  async put(
    caller: SelfServiceCaller,
    visitTypeKey: string,
    query: MyDocumentTemplateAssignmentQuery,
    dto: PutMyDocumentTemplateAssignmentRequest,
    expectedVersion?: number,
  ): Promise<MyDocumentTemplateAssignmentResponse> {
    const key = parseVisitTypeKey(visitTypeKey);
    const scope = await this.resolveScope(caller, query, true);
    await this.assertServable(scope.tenantId, dto.documentTemplateSlug);

    const existing = await this.assignmentRepository.findLiveForKey(
      scope.tenantId,
      PipelinePolicyScope.DOCTOR,
      scope.clinicianId,
      scope.departmentId,
      key,
    );

    if (!existing) {
      // `"0"` is the create-intent precondition; any other version names a row that is not there.
      if (expectedVersion !== undefined && expectedVersion !== 0) {
        throw new OptimisticConcurrencyException('DocumentTemplateAssignment', `${scope.clinicianId}:${scope.departmentId ?? ''}:${key}`, {
          expectedVersion,
          currentVersion: 0,
        });
      }
      const entity = DocumentTemplateAssignmentFactory.CreateDocumentTemplateAssignment({
        tenantId: scope.tenantId,
        scope: PipelinePolicyScope.DOCTOR,
        scopeId: scope.clinicianId,
        departmentId: scope.departmentId,
        visitTypeKey: key,
        documentTemplateSlug: dto.documentTemplateSlug,
        createdBy: this.actorId(),
      });
      entity.validate();
      const saved = await this.assignmentRepository.create(entity);
      this.broadcastSysEvent(SysEventType.ResourceCreated, {
        resourceId: saved.id,
        createdAt: saved.createdAt,
        data: this.auditData(scope, key, dto.documentTemplateSlug),
      });
      return toResponse(saved);
    }

    requireIfMatch(expectedVersion);
    this.assertExpectedVersion(existing, expectedVersion, 'DocumentTemplateAssignment');
    if (existing.documentTemplateSlug === dto.documentTemplateSlug) return toResponse(existing);

    const previousVersion = existing.version;
    existing.documentTemplateSlug = dto.documentTemplateSlug;
    existing.updatedBy = this.actorId();
    const saved = await this.assignmentRepository.updateWithVersion(existing.id, existing, expectedVersion as number);
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: saved.id,
      data: { ...this.auditData(scope, key, dto.documentTemplateSlug), previousVersion, newVersion: saved.version },
    });
    return toResponse(saved);
  }

  async remove(
    caller: SelfServiceCaller,
    visitTypeKey: string,
    query: MyDocumentTemplateAssignmentQuery,
    expectedVersion?: number,
  ): Promise<MyDocumentTemplateAssignmentResponse> {
    const key = parseVisitTypeKey(visitTypeKey);
    const scope = await this.resolveScope(caller, query, true);
    const existing = await this.findOrThrow(scope, key);

    requireIfMatch(expectedVersion);
    this.assertExpectedVersion(existing, expectedVersion, 'DocumentTemplateAssignment');

    const deleted = await this.assignmentRepository.softDelete(existing.id, this.actorId());
    this.broadcastSysEvent(SysEventType.ResourceDeleted, {
      resourceId: existing.id,
      data: this.auditData(scope, key, existing.documentTemplateSlug),
    });
    return toResponse(deleted ?? existing);
  }

  // ── who / which department ───────────────────────────────────────────────────

  private async resolveScope(
    caller: SelfServiceCaller,
    query: MyDocumentTemplateAssignmentQuery,
    write: boolean,
  ): Promise<{ tenantId: string; clinicianId: string; departmentId: string | null }> {
    // Row-independent refusals first: they do not depend on any id existing.
    const clinicianId = this.targetOf(caller, query.clinicianUserId);

    const tenantId = this.tenantId;
    if (!tenantId) throw new BadRequestException('Tenant ID is required');

    // Existence before privilege: a clinician outside the tenant is 404 for every caller.
    await assertUserBelongsToTenant(this.userRoleAssignmentRepository, this.userDepartmentRepository, this.userRepository, clinicianId, tenantId);

    if (caller.credentialClass === 'api-key' && clinicianId !== caller.boundUserId) {
      const roles = caller.boundUserId ? await this.rolesInTenant(caller.boundUserId, tenantId) : [];
      if (!roles.some((role) => ADMIN_ROLES.includes(role))) {
        throw new ForbiddenException({
          code: 'CLINICIAN_NOT_ALLOWED',
          message:
            'This API key may manage only the bindings of the clinician it is bound to. A key bound to a tenant or super administrator may name any clinician of its tenant.',
        });
      }
    }

    if (write) {
      const roles = await this.rolesInTenant(clinicianId, tenantId);
      if (!roles.some((role) => CLINICIAN_ROLES.includes(role))) {
        throw new ForbiddenException({
          code: 'CLINICIAN_ROLE_REQUIRED',
          message: 'Document-template bindings belong to clinicians; this user holds no clinical role in the tenant.',
        });
      }
    }

    const departmentId = query.departmentId ?? null;
    if (departmentId !== null) await this.assertDepartmentMember(clinicianId, departmentId, tenantId);
    return { tenantId, clinicianId, departmentId };
  }

  private targetOf(caller: SelfServiceCaller, named: string | undefined): string {
    if (caller.credentialClass === 'jwt') {
      if (named && named !== caller.principalId) {
        throw new BadRequestException({
          code: 'CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER',
          message:
            '`clinicianUserId` is honoured only for a machine caller; a person manages their own bindings. Administrators use admin/document-template-assignments.',
        });
      }
      return caller.principalId;
    }
    const target = named ?? (caller.credentialClass === 'api-key' ? caller.boundUserId : null);
    if (!target) {
      throw new BadRequestException({
        code: 'CLINICIAN_REQUIRED',
        message: 'A machine credential is never a clinician. Name the clinician these bindings belong to with `clinicianUserId`.',
      });
    }
    return target;
  }

  private async assertDepartmentMember(userId: string, departmentId: string, tenantId: string): Promise<void> {
    let membership: unknown = null;
    try {
      membership = await this.userDepartmentRepository.findFirst({
        where: { userId, departmentId, tenantId, resourceStatus: ResourceStatusType.ENABLED },
      } as never);
    } catch {
      membership = null;
    }
    if (membership) return;
    throw new BadRequestException({
      code: PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED,
      message: "departmentId is not one of the clinician's departments.",
      departmentId,
    });
  }

  /** Role NAMES in this tenant. Fails closed: an unreadable list grants nothing. */
  private async rolesInTenant(userId: string, tenantId: string): Promise<string[]> {
    try {
      const assignments: Array<{ Roles?: Array<{ name: string }> | null }> = await this.userRoleAssignmentRepository.findAll({
        where: { userId, tenantId, resourceStatus: ResourceStatusType.ENABLED },
      } as never);
      return assignments.flatMap((assignment) => (assignment.Roles ?? []).map((role) => role.name));
    } catch (error) {
      this.logger.warn({ message: 'Role read failed; treating the user as holding no role', userId, tenantId, error: (error as Error)?.message });
      return [];
    }
  }

  // ── rows ─────────────────────────────────────────────────────────────────────

  private async assertServable(tenantId: string, slug: string): Promise<void> {
    const template = await this.documentTemplateRepository.findByTenantAndSlug(tenantId, slug);
    if (template?.isServable) return;
    throw new BadRequestException({
      code: PersonalizationErrorCode.DOCUMENT_TEMPLATE_NOT_SERVABLE,
      message: `'${slug}' is not a published, pinned document template of this tenant.`,
      documentTemplateSlug: slug,
    });
  }

  private async findOrThrow(
    scope: { tenantId: string; clinicianId: string; departmentId: string | null },
    key: string,
  ): Promise<DocumentTemplateAssignmentEntity> {
    const row = await this.assignmentRepository.findLiveForKey(
      scope.tenantId,
      PipelinePolicyScope.DOCTOR,
      scope.clinicianId,
      scope.departmentId,
      key,
    );
    if (!row) throw new NotFoundException('No binding for this visit type and department');
    return row;
  }

  private actorId(): string | undefined {
    return this.requestServiceAccount?.id ?? this.requestUserId ?? undefined;
  }

  /** Ids, keys and the slug only (PHI-free). */
  private auditData(scope: { clinicianId: string; departmentId: string | null }, key: string, slug: string): Record<string, unknown> {
    return {
      scope: PipelinePolicyScope.DOCTOR,
      clinicianUserId: scope.clinicianId,
      departmentId: scope.departmentId,
      visitTypeKey: key,
      documentTemplateSlug: slug,
    };
  }
}

/** `any` → `''`; a known visit-type key or alias → its canonical key; else 400. */
function parseVisitTypeKey(raw: string): string {
  if (raw === ANY_VISIT_TYPE_PATH_KEY) return '';
  const match = DEFAULT_VISIT_TYPE_SERVICE.match(null, raw);
  if (match) return match.key;
  throw new BadRequestException({
    code: 'VISIT_TYPE_INVALID',
    message: `'${raw}' is not a visit type. Use 'new-visit', 'revisit' or '${ANY_VISIT_TYPE_PATH_KEY}'.`,
  });
}

/** An existing row is a conditional write: 428 without If-Match (RFC 6585 §3). */
function requireIfMatch(expectedVersion: number | undefined): void {
  if (expectedVersion !== undefined) return;
  throw new HttpException(
    {
      statusCode: HttpStatus.PRECONDITION_REQUIRED,
      code: 'HTTP.PRECONDITION_REQUIRED',
      message: 'If-Match header is required to change an existing binding.',
    },
    HttpStatus.PRECONDITION_REQUIRED,
  );
}

function toResponse(row: DocumentTemplateAssignmentEntity): MyDocumentTemplateAssignmentResponse {
  return {
    id: row.id,
    clinicianUserId: row.scopeId as string,
    departmentId: row.departmentId ?? null,
    visitTypeKey: row.visitTypeKey ?? '',
    documentTemplateSlug: row.documentTemplateSlug,
    version: row.version,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

function iso(value: Date | string | undefined | null): string {
  if (!value) return '';
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
