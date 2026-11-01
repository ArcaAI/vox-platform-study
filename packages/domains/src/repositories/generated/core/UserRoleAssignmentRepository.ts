import { Inject, Injectable } from '@nestjs/common';

import { Repository } from '../../../common';
import { CoreDatabaseService } from '../../../common/databaseServices/core/core.database.service';
import { UserRoleAssignmentEntityMapper } from '../../../mappers';
import { UserRoleAssignmentEntity } from '../../../entities';
import { UserRoleAssignment } from '../../../models';
import { CoreUnitOfWorkService } from '../../../common/unitsOfWork/core';

// Eager-load the Role relation so the DTO layer can surface
// `roleName` (the admin console renders role names, not raw UUIDs). The mapper
// projects the singular `Role` relation into the entity's `Roles` array; `User`
// is intentionally NOT included (unneeded here and heavy). Repositories carry no
// CI drift gate; hand-maintained includes mirror `UserRepository`'s precedent.
const USER_ROLE_ASSIGNMENT_INCLUDES = { Role: true } as const;

@Injectable()
export class UserRoleAssignmentRepository extends Repository<UserRoleAssignmentEntity, UserRoleAssignment> {
  constructor(
    private readonly unitOfWorkService: CoreUnitOfWorkService,
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
  ) {
    super(unitOfWorkService, 'userRoleAssignment', UserRoleAssignmentEntityMapper.getInstance(), USER_ROLE_ASSIGNMENT_INCLUDES);
  }

  /**
   * TASK-1114 OD-14 — does THIS user hold an ENABLED `SUPER_ADMIN` assignment in ANY tenant?
   *
   * It reads the UNSCOPED base client on purpose, and it is the only method here that does.
   * `UserRoleAssignment` is tenant-scoped (`tenant-scope.ts`) and a super admin's row lives in the
   * SYSTEM tenant, so under a WORKING tenant the scoped client can never see it. A ticket-restored
   * SSE request carries no roles (the stream ticket stores `{userId, tenantId, scope, exp}` only),
   * which made the run-trace audience check refuse every super admin.
   *
   * Narrow by construction: one user's own rows, one role name, a count — no row, no other user,
   * no other role ever leaves this method. Precedent: `RbacRoleRepository.unscopedDelegate`,
   * `WorkflowWebhookSecretRepository.findByHookIdUnscoped`.
   */
  async hasEnabledSuperAdminAssignmentUnscoped(userId: string): Promise<boolean> {
    if (!userId) return false;
    const delegate = (this.databaseService.baseClient as unknown as Record<string, { count: (args: unknown) => Promise<number> }>).userRoleAssignment;
    const count = await delegate.count({ where: { userId, resourceStatus: 'ENABLED', Role: { name: 'SUPER_ADMIN' } } });
    return count > 0;
  }
}
