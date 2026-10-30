import { Module } from '@nestjs/common';

import { DepartmentAdminGuardModule } from '../../../authorization/department-admin.guard';

/**
 * TASK-1102 stage C. Provides the department-admin guard every W2 admin service
 * injects. Integration: the stage-C stub (`TenantWideDepartmentAdminGuard`) is
 * replaced by L-ROLE's `DepartmentAdminGuard`; no caller changes.
 */
@Module({
  imports: [DepartmentAdminGuardModule],
  exports: [DepartmentAdminGuardModule],
})
export class PersonalizationContractsModule {}
