import { Module } from '@nestjs/common';

import { TenantWideDepartmentAdminGuard } from './department-admin-guard.stub';
import { IDepartmentAdminGuard } from './personalization.contract';

/**
 * TASK-1102 stage C. Provides the department-admin guard every W2 admin service
 * injects. L-ROLE replaces `useClass` with the real guard; no caller changes.
 */
@Module({
  providers: [{ provide: IDepartmentAdminGuard, useClass: TenantWideDepartmentAdminGuard }],
  exports: [IDepartmentAdminGuard],
})
export class PersonalizationContractsModule {}
