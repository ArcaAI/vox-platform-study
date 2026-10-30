import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';

import { IEffectiveDepartmentService } from '../../personalization/contracts';
import { EffectiveDepartmentService } from './effective-department.service';

/** TASK-1102 AC-10 — provides `IEffectiveDepartmentService` (UserDepartment + Department repositories). */
@Module({
  imports: [CoreDatabaseModule],
  providers: [EffectiveDepartmentService, { provide: IEffectiveDepartmentService, useExisting: EffectiveDepartmentService }],
  exports: [IEffectiveDepartmentService, EffectiveDepartmentService],
})
export class EffectiveDepartmentServiceModule {}
