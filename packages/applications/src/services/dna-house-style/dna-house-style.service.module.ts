import { Module } from '@nestjs/common';
import { CoreDatabaseModule } from '@arcaai/domains';

import { CommonServiceModule } from '../baseServices';
import { PersonalizationContractsModule } from '../personalization/contracts';
import { DnaHouseStyleService } from './dna-house-style.service';

/**
 * TASK-1102 — department / tenant house styles.
 *
 * - CommonServiceModule → `CORE_DATABASE_SERVICE` (the activate swap's transaction) + `SecretsService`.
 * - CoreDatabaseModule → `DnaHouseStyle` + `Department` repositories.
 * - PersonalizationContractsModule → `IDepartmentAdminGuard` (stub until L-ROLE).
 */
@Module({
  imports: [CommonServiceModule, CoreDatabaseModule, PersonalizationContractsModule],
  providers: [DnaHouseStyleService],
  exports: [DnaHouseStyleService],
})
export class DnaHouseStyleServiceModule {}
