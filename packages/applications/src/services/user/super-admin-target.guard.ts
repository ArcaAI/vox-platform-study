import { ForbiddenException } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { UserRoleAssignmentRepository } from '@arcaai/domains';
import { IActiveUserContext } from '../../interfaces';
import { SUPER_ADMIN_ROLE } from '../tenant/constants';

/**
 * Only a human SUPER_ADMIN may change a SUPER_ADMIN holder's credentials or identity.
 *
 * Tenant scope does not protect a holder. A platform account with no working tenant acts on
 * SYSTEM, where a super admin's row lives, and a holder may also have a row in a customer tenant.
 * Whoever can set the password, or the email a reset link goes to, owns the account, and the
 * account reaches every tenant it has a row in.
 *
 * A machine is refused even with the `superAdmin` flag or an elevated `user` session beside it.
 * A human's own account is not refused, and a path with no principal at all (federated login,
 * registration) keeps its behaviour. The holder check reads every tenant, so it answers the same
 * under any working tenant, and an unwired repository refuses rather than skips.
 *
 * The same takeover reaches another tenant through a shared user, so a caller below SUPER_ADMIN may
 * not change the identity of someone who administers a tenant other than the working one.
 */
export async function assertMayChangeUserIdentity(
  cls: ClsService<IActiveUserContext>,
  repository:
    | Pick<UserRoleAssignmentRepository, 'hasEnabledSuperAdminAssignmentUnscoped' | 'hasEnabledAdminAssignmentOutsideTenantUnscoped'>
    | undefined,
  targetUserId: string,
): Promise<void> {
  const user = cls.get('user');
  const isMachine = Boolean(cls.get('serviceAccount') ?? cls.get('apiKey'));
  if (!isMachine) {
    if (!user) return;
    if (Array.isArray(user.roles) && user.roles.includes(SUPER_ADMIN_ROLE)) return;
    if (user.id === targetUserId) return;
  }

  if (!repository || (await repository.hasEnabledSuperAdminAssignmentUnscoped(targetUserId))) {
    throw new ForbiddenException("Only a SUPER_ADMIN may change a SUPER_ADMIN's credentials or identity");
  }
  if (await repository.hasEnabledAdminAssignmentOutsideTenantUnscoped(targetUserId, cls.get('tenantId') ?? null)) {
    throw new ForbiddenException("Only a SUPER_ADMIN may change the credentials or identity of another tenant's admin");
  }
}
