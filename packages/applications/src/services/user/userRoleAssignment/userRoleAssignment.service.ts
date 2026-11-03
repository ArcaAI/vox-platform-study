import { ForbiddenException, NotFoundException, Inject, Injectable, Optional } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  CoreDatabaseService,
  ResourceType,
  ResourceStatusType,
  SysEventType,
  EntityId,
  UserRoleAssignmentEntity,
  UserRoleAssignmentFactory,
  UserRoleAssignmentRepository,
  SYSTEM_TENANT_ID,
} from '@arcaai/domains';
import { InternalServerErrorException, ArgumentInvalidException, DataNotFoundException } from '@arcaai/exceptions';
import {
  ActiveUserRoleAssignmentRow,
  AuthRoleSummary,
  IUserRoleAssignmentService,
  RoleMemberRow,
  RoleMembersResult,
} from './IUserRoleAssignmentService';
import { CreateUserRoleAssignmentRequest, RoleAssignmentScopeOverridesRequest, UpdateUserRoleAssignmentRequest } from './dto';
import { BaseService, FetchResponse, PaginatedQuery, withFormattedCountProps, withFormattedPaginatedProps } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { IEntitlementsService } from '../../entitlements/IEntitlementsService';
import { SUPER_ADMIN_ROLE } from '../../tenant/constants';
import { PolicyEngine, rolesReachingDepartmentAdminPolicy, rolesReachingPlatformOnlyPolicy } from '../../../authorization/policy.engine';

/** Raw joined shape of the members query (module-private). */
interface RoleMemberJoinRow {
  id: string;
  userId: string;
  roleId: string;
  tenantId: string;
  resourceStatus: string;
  createdAt: Date;
  User: {
    id: string;
    username: string;
    resourceStatus: string;
    UserProfile: { firstName: string | null; lastName: string | null; email: string | null } | null;
    UserDepartments: { tenantId: string; isPrimary: boolean; Department: { name: string | null } | null }[];
  } | null;
}

@Injectable()
export class UserRoleAssignmentService extends BaseService implements IUserRoleAssignmentService {
  constructor(
    private readonly userRoleAssignmentRepository: UserRoleAssignmentRepository,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    // Prisma access at the service layer is legitimate; the
    // controllers that previously did this directly now route
    // through here. The two read methods below need a join (`include: Role`)
    // and a `select` projection that the generated `Repository<E,M>` base
    // class cannot express, so we fall back to the raw client at this single
    // boundary — same precedent as `TenantService.getTenantUsage`.
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    // Optional (append-only DI); enforces the plan
    // `maxUsers` SEAT quota when an assignment adds a NEW distinct member to the
    // tenant (kill-switch-gated, no-op when OFF).
    @Optional() @Inject(IEntitlementsService) private readonly entitlements?: IEntitlementsService,
    // TASK-1102 (D-W0-1 c) — every assignment write drops the user's cached abilities so a grant
    // or revocation is not stale for the 300 s ability TTL. Optional only for the positional
    // append; `AuthorizationModule` is global in the gateway, so it always resolves there.
    @Optional() private readonly policyEngine?: PolicyEngine,
  ) {
    super(eventEmitter, clsService, ResourceType.UserRoleAssignment);
  }

  /**
   * Count a tenant's occupied SEATS: distinct users
   * with at least one ENABLED role-assignment (mirrors
   * `TenantService.getUsageStats().totalUsers`).
   */
  private async countTenantSeats(tenantId: string): Promise<number> {
    const rows = await this.databaseService.baseClient.userRoleAssignment.findMany({
      where: { tenantId, resourceStatus: ResourceStatusType.ENABLED },
      select: { userId: true },
      distinct: ['userId'],
    });
    return rows.length;
  }

  async findActiveAssignmentForUserInTenant(userId: string, tenantId: string): Promise<ActiveUserRoleAssignmentRow | null> {
    // BaseClient (tenant-scope bypass). This is a pre-auth identity
    // lookup: the login flow calls it BEFORE any tenant context exists in CLS,
    // so the scoped client would throw "tenant context required for model
    // UserRoleAssignment". The tenant boundary is enforced explicitly by the
    // `tenantId` filter in the WHERE below, not by the `$extends`.
    const row = await this.databaseService.baseClient.userRoleAssignment.findFirst({
      where: {
        userId,
        tenantId,
        resourceStatus: ResourceStatusType.ENABLED,
      },
    });
    return (row as ActiveUserRoleAssignmentRow | null) ?? null;
  }

  async findActiveTenantIdsForUser(userId: string): Promise<string[]> {
    // BaseClient (tenant-scope bypass). This resolves EVERY tenant
    // the user is assigned to (impersonation target resolution); scoping it to
    // a single CLS tenant would defeat its purpose and it also runs in flows
    // without a tenant context. Cross-tenant by design.
    // `tenantId` is a non-nullable column (there is no NULL =
    // global semantics), so a `{ not: null }` filter is both invalid in
    // Prisma 7 ("Argument `not` must not be null") and redundant — the loop
    // below already skips empty/blank tenantIds.
    const rows = await this.databaseService.baseClient.userRoleAssignment.findMany({
      where: {
        userId,
        resourceStatus: ResourceStatusType.ENABLED,
      },
      select: { tenantId: true },
      orderBy: { createdAt: 'asc' },
    });

    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const row of rows as Array<{ tenantId: string | null }>) {
      const tenantId = row.tenantId;
      if (typeof tenantId !== 'string' || tenantId.length === 0) continue;
      if (seen.has(tenantId)) continue;
      seen.add(tenantId);
      ordered.push(tenantId);
    }
    return ordered;
  }

  async findActiveRolesForUser(userId: string): Promise<AuthRoleSummary[]> {
    // BaseClient (tenant-scope bypass). Runs at login BEFORE the
    // user/tenant is in CLS (and for /me, /refresh, impersonation), so the
    // scoped client throws "tenant context required for model
    // UserRoleAssignment". Identity resolution is inherently cross-tenant: we
    // need ALL of the user's roles to determine SUPER_ADMIN and build claims.
    const rows = await this.databaseService.baseClient.userRoleAssignment.findMany({
      where: {
        userId,
        resourceStatus: ResourceStatusType.ENABLED,
      },
      include: { Role: true },
    });

    const result: AuthRoleSummary[] = [];
    for (const row of rows as Array<{ Role: { id: string; name: string; permissions?: string[] } | null }>) {
      const role = row.Role;
      if (!role) continue;
      result.push({
        id: role.id,
        name: role.name,
        permissions: role.permissions,
      });
    }
    return result;
  }

  async create(request: CreateUserRoleAssignmentRequest): Promise<UserRoleAssignmentEntity> {
    if (!request.userId || !request.roleId) {
      throw new ArgumentInvalidException('userId and roleId are required');
    }

    // Defense-in-depth role-tier
    // + cross-tenant-target guard against privilege escalation. A machine principal and an
    // authenticated NON-super-admin are constrained; a human SUPER_ADMIN and a system/bootstrap
    // path (no principal in CLS at all) keep the existing cross-tenant behaviour. Runs BEFORE any
    // factory/repository call so a rejected attempt never touches the write path.
    const isMachine = this.isMachinePrincipal();
    if (isMachine) {
      this.assertMachineWorkingTenant();
    }
    if (isMachine || (this.requestUser && !this.isSuperAdmin())) {
      await this.assertAssignableRoleTier(request.roleId);
      await this.assertTargetUserInCallerTenant(request.userId);
    }

    // Pin the working tenantId to the caller's CLS
    // context. The only legitimate cross-tenant create is when the caller
    // explicitly passes `request.tenantId` AND holds the SUPER_ADMIN role
    // (used by onboarding/bootstrap flows). Otherwise an explicit mismatch
    // is a privilege-escalation attempt and must be rejected before any
    // repository or factory call runs.
    const callerTenantId = this.tenantId ?? null;
    const requestedTenantId = request.tenantId;
    const isExplicitCrossTenant = requestedTenantId !== undefined && requestedTenantId !== null && requestedTenantId !== callerTenantId;

    let effectiveTenantId: string | null;
    if (isExplicitCrossTenant) {
      if (!this.isSuperAdmin()) {
        throw new ForbiddenException('Cross-tenant assignment is not permitted');
      }
      effectiveTenantId = requestedTenantId;
    } else {
      effectiveTenantId = callerTenantId;
    }

    // TASK-1102 — reject a department outside the assignment tenant BEFORE any write.
    const departmentIds = await this.validateDepartmentIds(request.scopeOverrides, effectiveTenantId, request.roleId);

    // A "seat" = a distinct user with an ENABLED
    // assignment in the tenant. Adding an assignment for a user who is NOT yet
    // an active member consumes a new seat; granting an additional role to an
    // existing member does not. Enforce the plan `maxUsers` quota only for the
    // new-member case. Kill-switch-gated, no-op for unlimited tenants.
    if (effectiveTenantId && this.entitlements?.isEnforcementEnabled()) {
      const alreadyMember = await this.findActiveAssignmentForUserInTenant(request.userId, effectiveTenantId);
      if (!alreadyMember) {
        const seats = await this.countTenantSeats(effectiveTenantId);
        await this.entitlements.assertQuantityQuota(effectiveTenantId, 'maxUsers', seats);
      }
    }

    try {
      const existing = await this.userRoleAssignmentRepository.findFirst({
        where: {
          userId: request.userId,
          roleId: request.roleId,
          tenantId: effectiveTenantId,
          resourceStatus: ResourceStatusType.DELETED,
        },
      });
      const restored = await this.userRoleAssignmentRepository.restore(existing.id, this.requestUser?.id);
      if (departmentIds) await this.writeDepartmentIds(restored.id, departmentIds);
      this.broadcastSysEvent(SysEventType.ResourceCreated, {
        resourceId: restored.id,
        createdAt: restored.createdAt,
        data: { ...(restored.toObject() as object), ...(departmentIds ? { scopeOverrides: { departmentIds } } : {}) },
      });
      await this.invalidateAbilities(restored.userId);
      return restored;
    } catch (e) {
      if (!(e instanceof DataNotFoundException)) throw e;
    }

    const { scopeOverrides: _scopeOverrides, ...assignmentProps } = request;
    const newUserRoleAssignment = UserRoleAssignmentFactory.CreateUserRoleAssignment({
      ...assignmentProps,
      tenantId: effectiveTenantId,
      userId: request.userId,
      roleId: request.roleId,
      createdBy: this.requestUser?.id,
    });

    const userRoleAssignment = await this.userRoleAssignmentRepository.create(newUserRoleAssignment);

    if (!userRoleAssignment) {
      throw new InternalServerErrorException(`Failed to create UserRoleAssignmentEntity: ${request}`);
    }

    if (departmentIds) await this.writeDepartmentIds(userRoleAssignment.id, departmentIds);

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: userRoleAssignment.id,
      createdAt: userRoleAssignment.createdAt,
      data: { ...(userRoleAssignment.toObject() as object), ...(departmentIds ? { scopeOverrides: { departmentIds } } : {}) },
    });
    await this.invalidateAbilities(request.userId);
    return userRoleAssignment;
  }

  /**
   * True when the active request user carries the `SUPER_ADMIN` role.
   * Mirrors the pattern in `TenantService.isSuperAdmin()` — falls back to
   * `false` whenever the CLS context is missing or the role list is
   * undefined, so the strictest behaviour applies by default.
   *
   * Always `false` for a machine principal, even a platform account whose persisted
   * `superAdmin` flag is in `principal.roles`, or with the elevated `user` session tenant
   * onboarding sets beside it: granting a role is a human super-admin action.
   */
  private isSuperAdmin(): boolean {
    if (this.isMachinePrincipal()) {
      return false;
    }
    const roles = this.requestUser?.roles;
    return Array.isArray(roles) && roles.includes(SUPER_ADMIN_ROLE);
  }

  /**
   * True when a service account or an API key made this request. Each sits on its own CLS key,
   * and a service account (or an unbound key) leaves `user` empty, so `requestUser` alone cannot
   * tell it apart from a system/bootstrap path with no principal.
   */
  private isMachinePrincipal(): boolean {
    return Boolean(this.requestServiceAccount ?? this.clsService.get('apiKey'));
  }

  /**
   * A machine principal manages role assignments only inside a customer tenant. A SYSTEM row is
   * loaded by `PolicyEngine` in EVERY tenant, so it is not "its own tenant" even when SYSTEM is
   * the working tenant, which is what a platform account with no working tenant resolves to.
   * The answer does not vary by row, so this may run before any row is read.
   */
  private assertMachineWorkingTenant(): void {
    const tenantId = this.tenantId;
    if (!tenantId || tenantId === SYSTEM_TENANT_ID) {
      throw new ForbiddenException('A machine principal may manage role assignments only inside a tenant');
    }
  }

  /**
   * Reject a non-SUPER_ADMIN caller's attempt to grant SUPER_ADMIN, or any role that reaches a
   * platform-only policy whatever it is called, directly or through its parents. The name stays a
   * check of its own because `isSuperAdmin` is name-based, so the name grants the tier by itself.
   * Every other role is tenant-scoped and a TENANT_ADMIN may legitimately delegate it within their
   * tenant. Reads through the unscoped `baseClient`, because a parent may live in SYSTEM. A
   * missing/unknown role is left for the downstream create/FK path to reject.
   */
  private async assertAssignableRoleTier(roleId: string): Promise<void> {
    await this.assertRoleVisibleToCaller(roleId);
    if (await this.isSuperAdminRole(roleId)) {
      throw new ForbiddenException('Only a SUPER_ADMIN may assign the SUPER_ADMIN role');
    }
    const reaching = await rolesReachingPlatformOnlyPolicy(this.databaseService.baseClient, [roleId]);
    if (reaching.has(roleId)) {
      throw new ForbiddenException('Only a SUPER_ADMIN may assign a role that reaches a platform-only policy');
    }
  }

  /** A role is a built-in (SYSTEM) or the caller's own; another tenant's custom role reads as absent. */
  private async assertRoleVisibleToCaller(roleId: string): Promise<void> {
    const role = (await this.databaseService.baseClient.role.findUnique({
      where: { id: roleId },
      select: { tenantId: true },
    })) as { tenantId?: string } | null;
    if (role?.tenantId && role.tenantId !== SYSTEM_TENANT_ID && role.tenantId !== this.tenantId) {
      throw new NotFoundException('Role not found');
    }
  }

  private async isSuperAdminRole(roleId: string): Promise<boolean> {
    const role = (await this.databaseService.baseClient.role.findUnique({
      where: { id: roleId },
      select: { name: true },
    })) as { name: string } | null;
    return role?.name === SUPER_ADMIN_ROLE;
  }

  /**
   * What a non-SUPER_ADMIN caller may remove. Existence first, privilege second: a row in another
   * tenant, or of another user than the path names, is the same 404 as an unknown id, and only a
   * row the caller can already see can answer 403. The tenant comparison holds even if the scoped
   * read ever returns a foreign row. Only the SUPER_ADMIN row is protected here: taking away a role
   * that merely reaches a platform-only policy lowers a grant, and it is how such a role gets cleaned up.
   */
  private async assertMayRemove(id: EntityId, expectedUserId: string | undefined): Promise<void> {
    const assignment = await this.userRoleAssignmentRepository.findById(id);
    if (assignment.tenantId !== this.tenantId || (expectedUserId !== undefined && assignment.userId !== expectedUserId)) {
      throw new DataNotFoundException('UserRoleAssignment', id);
    }
    if (await this.isSuperAdminRole(assignment.roleId)) {
      throw new ForbiddenException('Only a SUPER_ADMIN may remove the SUPER_ADMIN role');
    }
  }

  /**
   * Reject a non-SUPER_ADMIN caller's attempt to assign a role to
   * a user that belongs to a DIFFERENT tenant. A user with no ENABLED
   * membership yet (a fresh account being onboarded into the caller's tenant)
   * is allowed; a user whose memberships are all in other tenants is not.
   * Skipped when the caller has no concrete tenant context (system/global path).
   */
  private async assertTargetUserInCallerTenant(userId: string): Promise<void> {
    const callerTenantId = this.tenantId;
    if (!callerTenantId) {
      return;
    }
    const tenantIds = await this.findActiveTenantIdsForUser(userId);
    if (tenantIds.length > 0 && !tenantIds.includes(callerTenantId)) {
      throw new NotFoundException('User not found');
    }
  }

  async fetchAll(props: PaginatedQuery): Promise<FetchResponse<UserRoleAssignmentEntity>> {
    const { limit, page } = props;
    const userRoleAssignments = await this.userRoleAssignmentRepository.findAll(withFormattedPaginatedProps(props));

    const count = await this.userRoleAssignmentRepository.count(withFormattedCountProps(props));

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: {
        items: userRoleAssignments.map((userRoleAssignment: UserRoleAssignmentEntity) => userRoleAssignment.id),
      },
    });
    return new FetchResponse<UserRoleAssignmentEntity>({
      data: userRoleAssignments,
      count,
      limit,
      page,
    });
  }

  async fetchAllByTenantId(props: PaginatedQuery & { tenantId: string }): Promise<FetchResponse<UserRoleAssignmentEntity>> {
    const { tenantId, limit, page } = props;
    const userRoleAssignments = await this.userRoleAssignmentRepository.findAll({
      ...withFormattedPaginatedProps(props),
      where: {
        tenantId,
      },
    });
    const count = await this.userRoleAssignmentRepository.count({
      ...withFormattedCountProps(props),
      where: {
        tenantId,
      },
    });

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: {
        tenantId,
        items: userRoleAssignments.map((userRoleAssignment: UserRoleAssignmentEntity) => userRoleAssignment.id),
      },
    });
    return new FetchResponse<UserRoleAssignmentEntity>({
      data: userRoleAssignments,
      count,
      limit,
      page,
    });
  }

  async fetchAllCreatedByUser(props: PaginatedQuery & { userId: string }): Promise<FetchResponse<UserRoleAssignmentEntity>> {
    const { userId, limit, page } = props;
    const userRoleAssignments = await this.userRoleAssignmentRepository.findAll({
      ...withFormattedPaginatedProps(props),
      where: {
        createdBy: userId,
      },
    });
    const count = await this.userRoleAssignmentRepository.count({
      ...withFormattedCountProps(props),
      where: {
        createdBy: userId,
      },
    });

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: {
        createdBy: userId,
        items: userRoleAssignments.map((userRoleAssignment: UserRoleAssignmentEntity) => userRoleAssignment.id),
      },
    });
    return new FetchResponse<UserRoleAssignmentEntity>({
      data: userRoleAssignments,
      count,
      limit,
      page,
    });
  }

  async fetchAllByUserId(props: PaginatedQuery & { userId: string }): Promise<FetchResponse<UserRoleAssignmentEntity>> {
    const { userId, limit, page } = props;
    const userRoleAssignments = await this.userRoleAssignmentRepository.findAll({
      ...withFormattedPaginatedProps(props),
      where: {
        userId,
      },
    });
    const count = await this.userRoleAssignmentRepository.count({
      ...withFormattedCountProps(props),
      where: {
        userId,
      },
    });

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: {
        userId,
        items: userRoleAssignments.map((userRoleAssignment: UserRoleAssignmentEntity) => userRoleAssignment.id),
      },
    });
    return new FetchResponse<UserRoleAssignmentEntity>({
      data: userRoleAssignments,
      count,
      limit,
      page,
    });
  }

  async fetchAllByRoleId(props: { page: number; pageSize: number; roleId: string }): Promise<RoleMembersResult> {
    const { page, pageSize, roleId } = props;
    const skip = (page - 1) * pageSize;

    // The members listing needs a `User` + profile + department
    // join the generic `Repository<E,M>` base cannot express, so it uses the
    // raw client at this service's sanctioned Prisma boundary (same precedent
    // as the reads above). Unlike those pre-auth identity reads it goes
    // through the SCOPED extended client (`client`, NOT `baseClient`): the
    // tenant-scope `$extends` injects the caller's CLS tenant so a tenant
    // admin sees only their tenant's members, an unscoped platform admin
    // (no CLS tenant + SUPER_ADMIN) passes through and sees all assignments,
    // and the soft-delete extension filters DELETED rows — the same posture
    // as `fetchAll`. Nested reads (`User`, `UserDepartments`) are NOT
    // intercepted by the extension; `User` is a global model, and the
    // department is matched to the ASSIGNMENT's tenant at mapping time.
    const [rows, total] = await Promise.all([
      this.databaseService.client.userRoleAssignment.findMany({
        where: { roleId },
        include: {
          User: {
            select: {
              id: true,
              username: true,
              resourceStatus: true,
              UserProfile: { select: { firstName: true, lastName: true, email: true } },
              UserDepartments: {
                where: { resourceStatus: ResourceStatusType.ENABLED },
                select: { tenantId: true, isPrimary: true, Department: { select: { name: true } } },
              },
            },
          },
        },
        orderBy: { createdAt: 'asc' },
        skip,
        take: pageSize,
      }),
      this.databaseService.client.userRoleAssignment.count({ where: { roleId } }),
    ]);

    const data = (rows as unknown as RoleMemberJoinRow[]).map((row) => this.toRoleMemberRow(row));

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      data: {
        roleId,
        items: data.map((member) => member.assignmentId),
      },
    });
    return { data, total };
  }

  /** Project a joined assignment row onto the public member shape. */
  private toRoleMemberRow(row: RoleMemberJoinRow): RoleMemberRow {
    const profile = row.User?.UserProfile ?? null;
    const displayName = [profile?.firstName, profile?.lastName].filter(Boolean).join(' ') || row.User?.username || row.userId;
    // The user is global; pick the department membership that belongs to the
    // ASSIGNMENT's tenant (primary preferred) so cross-tenant departments of
    // the same user never leak into another tenant's members view.
    const departments = (row.User?.UserDepartments ?? []).filter((membership) => membership.tenantId === row.tenantId);
    const department = departments.find((membership) => membership.isPrimary) ?? departments[0] ?? null;
    return {
      assignmentId: row.id,
      userId: row.userId,
      tenantId: row.tenantId,
      username: row.User?.username ?? row.userId,
      displayName,
      email: profile?.email ?? null,
      department: department?.Department?.name ?? null,
      resourceStatus: row.resourceStatus,
      userResourceStatus: row.User?.resourceStatus ?? row.resourceStatus,
      assignedAt: row.createdAt,
    };
  }

  async fetchById(id: EntityId): Promise<UserRoleAssignmentEntity> {
    const userRoleAssignment = await this.userRoleAssignmentRepository.findById(id);

    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      resourceId: userRoleAssignment.id,
      data: userRoleAssignment.toObject() as object,
    });
    return userRoleAssignment;
  }

  async update(id: EntityId, request: UpdateUserRoleAssignmentRequest): Promise<UserRoleAssignmentEntity> {
    const userRoleAssignment = await this.userRoleAssignmentRepository.findById(id);
    const previousUserId = userRoleAssignment.userId;

    // `scopeOverrides` is not an entity field (the entity does not surface the JSON column), so it
    // is validated and written separately; the rest goes through change tracking as before.
    const { scopeOverrides, ...entityChanges } = request;
    const departmentIds = await this.validateDepartmentIds(scopeOverrides, userRoleAssignment.tenantId, userRoleAssignment.roleId);

    const previousData = userRoleAssignment.toObject();
    await this.updateEntity(userRoleAssignment, entityChanges);

    if (!userRoleAssignment.hasChanges && !departmentIds) {
      throw new ArgumentInvalidException(`No changes to write to.`);
    }
    const updatedUserRoleAssignment = userRoleAssignment.hasChanges
      ? await this.userRoleAssignmentRepository.update(id, userRoleAssignment)
      : userRoleAssignment;
    if (departmentIds) await this.writeDepartmentIds(id, departmentIds);

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: updatedUserRoleAssignment.id,
      data: { ...userRoleAssignment.changes, ...(departmentIds ? { scopeOverrides: { departmentIds } } : {}) },
      previousData,
    });
    await this.invalidateAbilities(previousUserId, updatedUserRoleAssignment.userId);
    return updatedUserRoleAssignment;
  }

  async deleteById(id: EntityId, expectedUserId?: string): Promise<UserRoleAssignmentEntity> {
    const isMachine = this.isMachinePrincipal();
    if (isMachine) {
      this.assertMachineWorkingTenant();
    }
    if (isMachine || (this.requestUser && !this.isSuperAdmin())) {
      await this.assertMayRemove(id, expectedUserId);
    }
    const userRoleAssignment = await this.userRoleAssignmentRepository.softDelete(id);

    this.broadcastSysEvent(SysEventType.ResourceDeleted, {
      resourceId: userRoleAssignment.id,
      data: userRoleAssignment.toObject() as object,
    });
    await this.invalidateAbilities(userRoleAssignment.userId);
    return userRoleAssignment;
  }

  /**
   * TASK-1102 (D-W0-1 c) — every `scopeOverrides.departmentIds` entry must be a LIVE department of
   * the assignment's tenant. Unknown and foreign ids are both a 400 (the caller named them; there
   * is no existence to hide in its own write). Returns the deduplicated list, or null when the
   * request does not touch `departmentIds`.
   *
   * W4 C2b — a non-empty list is accepted only on a role that reaches the department-admin policy
   * (directly or through its parent chain), the rule the guard and the ability context apply; on any
   * other role it would be dead data at best, so it is a 400. A role-graph read error propagates.
   */
  private async validateDepartmentIds(
    scopeOverrides: RoleAssignmentScopeOverridesRequest | undefined,
    tenantId: string | null,
    roleId: string,
  ): Promise<string[] | null> {
    const requested = scopeOverrides?.departmentIds;
    if (requested === undefined || requested === null) return null;
    const ids = Array.from(new Set(requested));
    if (ids.length === 0) return ids;
    if (!tenantId) {
      throw new ArgumentInvalidException('scopeOverrides.departmentIds requires a tenant-scoped assignment.');
    }
    const reaching = await rolesReachingDepartmentAdminPolicy(this.databaseService.baseClient, [roleId]);
    if (!reaching.has(roleId)) {
      throw new ArgumentInvalidException('scopeOverrides.departmentIds is accepted only on a department-admin role.');
    }
    const live = (await this.databaseService.baseClient.department.findMany({
      where: { id: { in: ids }, tenantId, resourceStatus: ResourceStatusType.ENABLED },
      select: { id: true },
    })) as Array<{ id: string }>;
    const found = new Set(live.map((department) => department.id));
    const unknown = ids.filter((departmentId) => !found.has(departmentId));
    if (unknown.length > 0) {
      throw new ArgumentInvalidException(`scopeOverrides.departmentIds names departments that are not live in this tenant: ${unknown.join(', ')}`);
    }
    return ids;
  }

  /**
   * Merge `departmentIds` into the row's `scopeOverrides` JSON, keeping its other keys. The entity
   * does not carry the column, so this is a direct write on a row the caller already resolved
   * through the tenant-scoped repository.
   */
  private async writeDepartmentIds(id: EntityId, departmentIds: string[]): Promise<void> {
    const current = (await this.databaseService.baseClient.userRoleAssignment.findUnique({
      where: { id },
      select: { scopeOverrides: true },
    })) as { scopeOverrides: unknown } | null;
    const existing = current?.scopeOverrides;
    const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? (existing as Record<string, unknown>) : {};
    const scopeOverrides = { ...base, departmentIds };
    await this.databaseService.baseClient.userRoleAssignment.update({ where: { id }, data: { scopeOverrides } });
  }

  /** Drop the cached abilities of every user the write touched (TASK-1102). */
  private async invalidateAbilities(...userIds: Array<string | null | undefined>): Promise<void> {
    if (!this.policyEngine) return;
    const unique = Array.from(new Set(userIds.filter((userId): userId is string => typeof userId === 'string' && userId.length > 0)));
    await Promise.all(unique.map((userId) => this.policyEngine!.invalidateUser(userId)));
  }
}
