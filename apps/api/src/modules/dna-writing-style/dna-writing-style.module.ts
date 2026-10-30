import { Module } from '@nestjs/common';
import { DnaHouseStyleServiceModule, DnaWritingStyleServiceModule } from '@arcaai/applications';
import { DnaWritingStyleController } from './dna-writing-style.controller';
import { DnaWritingStyleAdminController } from './dna-writing-style-admin.controller';
import { DnaWritingStyleIngestController } from './dna-writing-style-ingest.controller';
import { DnaWritingStyleMemoryAdminController } from './dna-writing-style-memory-admin.controller';
import { DnaHouseStyleController } from './house-style.controller';

@Module({
  imports: [DnaWritingStyleServiceModule, DnaHouseStyleServiceModule],
  // TASK-974 D-4 — the ingest surface is its own controller so the personal DNA routes keep
  // their `@ForbidApiKey()` exemption. Order matters to NOTHING here (Nest matches on path), but
  // the more specific prefix `dna-writing-styles/ingest` is declared before the catch-all
  // `dna-writing-styles/:reportId` routes so a reader sees the specificity.
  // TASK-1034 — the memory/schedule admin routes (literal `memory` / `schedule` segments).
  // TASK-1102 — the house-style routes (literal `house-styles` segment), before the admin controller's `:reportId`.
  controllers: [
    DnaWritingStyleIngestController,
    DnaWritingStyleController,
    DnaWritingStyleMemoryAdminController,
    DnaHouseStyleController,
    DnaWritingStyleAdminController,
  ],
})
export class DnaWritingStyleModule {}
