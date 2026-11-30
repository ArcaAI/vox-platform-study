import { Module } from '@nestjs/common';
import { CoreDatabaseModule, ProviderSpendReadRepository } from '@arcaai/domains';
import { PriceBookServiceModule } from '../priceBook/price-book.service.module';
import { ProviderSpendMeter } from './provider-spend-meter';

/**
 * TASK-1188 C-4 — the month-to-date spend meter behind provider spend caps. A LEAF module (database +
 * price book only), so the credential resolver's module and the AI-model module can import it without
 * a cycle. ONE meter instance per process, so its per-tenant cache and invalidation are shared by the
 * gate, the catalogue, the cap CRUD and the notices.
 *
 * `ProviderSpendReadRepository` is hand-written raw SQL, provided here (like the usage-analytics
 * aggregate repository) rather than in `CoreDatabaseModule`.
 */
@Module({
  imports: [CoreDatabaseModule, PriceBookServiceModule],
  providers: [ProviderSpendReadRepository, ProviderSpendMeter],
  exports: [ProviderSpendMeter],
})
export class ProviderSpendMeterModule {}
