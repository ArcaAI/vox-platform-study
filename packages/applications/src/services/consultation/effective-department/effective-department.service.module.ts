import { Global, Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';

import { IEffectiveDepartmentService } from '../../personalization/contracts';
import { EffectiveDepartmentService } from './effective-department.service';

/** TASK-1102 AC-10 — provides `IEffectiveDepartmentService` (UserDepartment + Department repositories). */
// TASK-1102 integration: @Global so the harness, ConsultationController and the override service
// (optional injections) resolve this token wherever they live, as DocumentTemplateResolutionModule does.
@Global()
@Module({
  imports: [CoreDatabaseModule],
  providers: [EffectiveDepartmentService, { provide: IEffectiveDepartmentService, useExisting: EffectiveDepartmentService }],
  exports: [IEffectiveDepartmentService, EffectiveDepartmentService],
})
export class EffectiveDepartmentServiceModule {}
