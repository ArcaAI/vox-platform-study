import { Global, Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';

import { CommonServiceModule } from '../../baseServices';
import { IWritingStyleResolutionService } from '../../personalization/contracts';
import { WritingStyleResolutionService } from './writing-style-resolution.service';

/**
 * TASK-1102 — provides `IWritingStyleResolutionService` (the AC-9 chain). Imported by the DNA
 * service module (sync text-proxy path) and by the harness/summary composition (L-RES).
 * `CommonServiceModule` supplies `SecretsService`; `CoreDatabaseModule` both repositories.
 */
// TASK-1102 integration: @Global so the harness, ConsultationController and the override service
// (optional injections) resolve this token wherever they live, as DocumentTemplateResolutionModule does.
@Global()
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule],
  providers: [WritingStyleResolutionService, { provide: IWritingStyleResolutionService, useExisting: WritingStyleResolutionService }],
  exports: [IWritingStyleResolutionService, WritingStyleResolutionService],
})
export class WritingStyleResolutionModule {}
