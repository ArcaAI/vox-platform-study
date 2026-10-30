import { ForbiddenException, Inject, Injectable, Logger, Module } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { CoreDatabaseModule, CoreDatabaseService, ResourceStatusType } from '@arcaai/domains';
import { IDepartmentAdminGuard, PersonalizationErrorCode } from '../services/personalization/contracts/personalization.contract';
import { rolesReachingDepartmentAdminPolicy } from './policy.engine';

const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';

/** The built-in (SYSTEM-tier) roles whose authority spans the whole tenant; holding one lifts the limit. */
const TENANT_ADMIN_ROLE_NAME = 'TENANT_ADMIN';
const SUPER_ADMIN_ROLE_NAME = 'SUPER_ADMIN';

interface AssignmentRow {
  tenantId: string;
  roleId: string;
  scopeOverrides: unknown;
  Role: { name: string; tenantId: string; resourceStatus: string } | null;
}

/**
 * SUPER_ADMIN (any tier read), or TENANT_ADMIN assigned in `tenantId` — and only the BUILT-IN role
 * (SYSTEM-tier row): a tenant-owned role that merely carries the name never lifts the limit.
 */
function isTenantWide(row: AssignmentRow, tenantId: string): boolean {
  if (!row.Role || row.Role.tenantId !== SYSTEM_TENANT_ID) return false;
  if (row.Role.name === SUPER_ADMIN_ROLE_NAME) return true;
  return row.tenantId === tenantId && row.Role.name === TENANT_ADMIN_ROLE_NAME;
}

/**
 * TASK-1102 — the real `IDepartmentAdminGuard` (replaces `TenantWideDepartmentAdminGuard`).
 *
 * A caller with a live role assignment (in `tenantId`, or the SYSTEM tier whose grants apply in every
 * tenant) whose role reaches the `department-admin-manage` policy — directly or through its parent
 * chain (`rolesReachingDepartmentAdminPolicy`), so a CLONE or a CHILD role of `DEPARTMENT_ADMIN` counts
 * exactly like the original — and who holds no tenant-wide built-in role (SYSTEM-tier TENANT_ADMIN
 * assigned in this tenant, or SUPER_ADMIN), may act only on the departments named in the
 * `scopeOverrides.departmentIds` of those assignments in `tenantId` (D-W0-1 c, the same rule the
 * ability context reads). The decision never keys on the limited role's NAME (W4 C1). Anything
 * else is 403 `DEPARTMENT_ADMIN_SCOPE` — a privilege answer on a row of
 * the caller's own tenant, so existence is not hidden. Callers resolve the row FIRST (it is a
 * row-dependent gate); a foreign-tenant row is their 404 before this ever runs.
 *
 * Roles are read from the tenant-scoped role assignments (this tenant + SYSTEM, where SUPER_ADMIN
 * lives), never from the JWT role list: a user who administers tenant B is nobody in tenant A. A
 * service account passes — it is the admin plane's machine identity, scope-checked at the route
 * (OD-3: "service account, admin scope"). No user, or an unreadable role list, fails closed.
 */
@Injectable()
export class DepartmentAdminGuard extends IDepartmentAdminGuard {
  private readonly logger = new Logger(DepartmentAdminGuard.name);

  constructor(
    // RBAC control-plane read spanning SYSTEM + the request tenant: the tenant-scope `$extends`
    // rejects an `in` list on `tenantId`, so this uses the unscoped client like `PolicyEngine`.
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    private readonly clsService: ClsService,
  ) {
    super();
  }

  async assertMayManageDepartment(tenantId: string, departmentId: string): Promise<void> {
    const scope = await this.departmentScopeOf(tenantId);
    if (scope === null || scope.has(departmentId)) return;

    this.logger.warn({ message: 'personalization.department_admin_guard.refused', tenantId, departmentId });
    this.refuse();
  }

  /**
   * TASK-1102 integration: a department-limited caller may never write a TENANT-tier row (or a
   * doctor's general row, which applies in every department). Row-independent, so it may run first.
   */
  async assertMayManageTenantTier(tenantId: string): Promise<void> {
    if ((await this.departmentScopeOf(tenantId)) === null) return;

    this.logger.warn({ message: 'personalization.department_admin_guard.tenant_tier_refused', tenantId });
    this.refuse();
  }

  /** The departments the caller may see and manage, on the same scope source as both `assert*` methods. */
  async managedDepartmentIds(tenantId: string): Promise<string[] | null> {
    const scope = await this.departmentScopeOf(tenantId);
    return scope === null ? null : [...scope];
  }

  /**
   * The departments the caller is LIMITED to in `tenantId`, or `null` when the caller is not
   * department-limited (a service account, a tenant-wide built-in role, or no live assignment whose
   * role reaches the department-admin policy). No user, or an unreadable role list or role graph,
   * fails closed.
   */
  private async departmentScopeOf(tenantId: string): Promise<Set<string> | null> {
    if (this.clsService.get('serviceAccount')) return null;

    const userId = (this.clsService.get('user') as { id?: string } | null | undefined)?.id;
    if (!userId) this.refuse();

    let live: AssignmentRow[];
    let limitingRoles: Set<string>;
    try {
      const rows = (await this.databaseService.baseClient.userRoleAssignment.findMany({
        where: {
          userId,
          resourceStatus: ResourceStatusType.ENABLED,
          tenantId: { in: [tenantId, SYSTEM_TENANT_ID] },
        },
        select: {
          tenantId: true,
          roleId: true,
          scopeOverrides: true,
          Role: { select: { name: true, tenantId: true, resourceStatus: true } },
        },
      })) as unknown as AssignmentRow[];
      live = rows.filter((row) => row.Role && row.Role.resourceStatus === ResourceStatusType.ENABLED);
      if (live.some((row) => isTenantWide(row, tenantId))) return null;
      limitingRoles = await rolesReachingDepartmentAdminPolicy(
        this.databaseService.baseClient,
        live.map((row) => row.roleId),
      );
    } catch (error) {
      this.logger.warn({
        message: 'personalization.department_admin_guard.roles_unreadable',
        userId,
        tenantId,
        error: error instanceof Error ? error.message : String(error),
      });
      this.refuse();
    }

    const limiting = live.filter((row) => limitingRoles.has(row.roleId));
    if (limiting.length === 0) return null;

    const administered = new Set<string>();
    for (const row of limiting) {
      // A SYSTEM-tier assignment still LIMITS (its grants apply here) but names no department here.
      if (row.tenantId !== tenantId) continue;
      const ids = (row.scopeOverrides as { departmentIds?: unknown } | null)?.departmentIds;
      if (!Array.isArray(ids)) continue;
      for (const id of ids) if (typeof id === 'string' && id.length > 0) administered.add(id);
    }
    return administered;
  }

  private refuse(): never {
    throw new ForbiddenException({
      code: PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE,
      message: 'A department administrator may act only on the departments they administer.',
    });
  }
}

/**
 * Provides `IDepartmentAdminGuard` with the real {@link DepartmentAdminGuard}. The orchestrator
 * swaps this in for the stage-C stub binding in `PersonalizationContractsModule`.
 */
@Module({
  imports: [CoreDatabaseModule],
  providers: [{ provide: IDepartmentAdminGuard, useClass: DepartmentAdminGuard }],
  exports: [IDepartmentAdminGuard],
})
export class DepartmentAdminGuardModule {}
