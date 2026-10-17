import { Module } from '@nestjs/common';
import { TelemetryController } from './telemetry.controller';
import { TelemetryIngestService } from './telemetry-ingest.service';

/**
 * `POST /telemetry/v1/{traces,logs}` — SDK OTLP/HTTP JSON ingest, relayed to the collector at
 * `OTEL_COLLECTOR_HTTP_URL`. `IConfigService` and `ClsService` are global; the 256 KiB body
 * limit is mounted in `main.ts` (`applyTelemetryBodyLimit`), since a body parser has to run
 * before Nest's own.
 */
@Module({
  controllers: [TelemetryController],
  providers: [TelemetryIngestService],
})
export class TelemetryModule {}
