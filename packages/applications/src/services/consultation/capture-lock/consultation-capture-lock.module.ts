import { Module } from '@nestjs/common';
import { RedisCacheModule } from '../../baseServices/redis';
import { EffectiveSettingsModule } from '../../settings-registry/effective-settings.module';
import { StreamingSessionServiceModule } from '../../stt/streaming/streamingSession.service.module';
import { IConsultationCaptureLockServiceToken } from './consultation-capture-lock.interface';
import { ConsultationCaptureLockService } from './consultation-capture-lock.service';

/**
 * TASK-1105 — the exclusive capture lease. Imported by the lifecycle module (claim on `start`,
 * release on stop / close / approve) and by the WS gateway's module (renew, release on finalize).
 * It depends on nothing consultation-specific, so either can import it without a cycle.
 */
@Module({
  imports: [RedisCacheModule.register(), EffectiveSettingsModule, StreamingSessionServiceModule],
  providers: [ConsultationCaptureLockService, { provide: IConsultationCaptureLockServiceToken, useExisting: ConsultationCaptureLockService }],
  exports: [IConsultationCaptureLockServiceToken, ConsultationCaptureLockService],
})
export class ConsultationCaptureLockModule {}
