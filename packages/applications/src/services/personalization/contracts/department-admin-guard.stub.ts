import { Injectable } from '@nestjs/common';

import { IDepartmentAdminGuard } from './personalization.contract';

/**
 * TASK-1102 stage C stub for `IDepartmentAdminGuard`, bound until L-ROLE swaps in
 * the real implementation.
 *
 * Passing every caller is correct until then, not a hole: department-limited
 * abilities do not exist before `DEPARTMENT_ADMIN` lands, so every caller that
 * reaches this point is tenant-wide and already passed the route's permission
 * decorator. L-ROLE's tests (T9) cover the narrowing.
 */
@Injectable()
export class TenantWideDepartmentAdminGuard extends IDepartmentAdminGuard {
  async assertMayManageDepartment(_tenantId: string, _departmentId: string): Promise<void> {
    // No department-limited principals exist yet; see the class comment.
  }

  async assertMayManageTenantTier(_tenantId: string): Promise<void> {
    // Same reasoning: nobody is department-limited without the real guard.
  }

  async managedDepartmentIds(_tenantId: string): Promise<string[] | null> {
    return null; // not department-limited
  }
}
