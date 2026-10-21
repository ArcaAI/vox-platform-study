import { Module } from '@nestjs/common';

import { PriceBookServiceModule } from '../priceBook/price-book.service.module';
import { RunMetricsService } from './run-metrics.service';

/** Server-measured test-run metrics (TASK-1083). Prices through the COST-plane price book. */
@Module({
  imports: [PriceBookServiceModule],
  providers: [RunMetricsService],
  exports: [RunMetricsService],
})
export class RunMetricsServiceModule {}
