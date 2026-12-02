import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { ConfigModule } from '../../baseServices/_meta/config';
import { EntitlementsServiceModule } from '../../entitlements/entitlements.service.module';
import { ProviderCapacityServiceModule } from '../../provider-capacity/provider-capacity.service.module';
import { UsageLedgerServiceModule } from '../../usageLedger';
import { VoiceProfileServiceModule } from '../../user/voiceProfile/voiceProfile.service.module';
import { TranscriptionJobServiceModule } from '../job/transcriptionJob.service.module';
import { StreamingSessionService } from './streamingSession.service';
import { StreamingAudioBridgeService } from './streamingAudioBridge.service';
import { ISttSessionStateStore, SttSessionStateStore } from './session-state';
import { SttOwnerRouter } from './stt-owner-router';
import { SttStoreMemoryAdmission } from './stt-store-memory-admission';

/**
 * Streaming Session Service Module
 *
 * Provides WebSocket streaming session management for STT.
 * Brand-new module — does NOT reuse or touch the old STT v1 gateway.
 *
 * Imports:
 * - HttpModule: HTTP client for calling STT internal API
 * - ConfigModule: Access to STT_URL and Redis config
 * - UsageLedgerServiceModule: `IUsageLedgerService` for the
 *   `transcribe.stream` emission on session teardown.
 * - EntitlementsServiceModule: `IEntitlementsService` for the TASK-890
 *   `monthlySttSessionSeconds` check at session OPEN — the allowance was
 *   recorded against and never enforced.
 *
 * Providers:
 * - StreamingSessionService: Session lifecycle via STT HTTP API
 * - StreamingAudioBridgeService: Audio forwarding via Redis Streams
 */
@Module({
  imports: [
    HttpModule.register({
      timeout: 10000,
      maxRedirects: 0,
    }),
    ConfigModule,
    UsageLedgerServiceModule,
    EntitlementsServiceModule,
    // TASK-998 OD-4 — `IProviderCapacityService` for the per-provider
    // concurrent-stream allocation taken at session OPEN and given back at
    // teardown. The vendor's socket cap, not the tenant's monthly allowance.
    ProviderCapacityServiceModule,
    // TASK-887 — `IVoiceProfileService.listForRuntime` supplies the enrolled profiles the
    // session pushes to apps/stt so diarization can label a matched speaker.
    VoiceProfileServiceModule,
    // TASK-999 (D-5(a)) — `TranscriptionJobService` writes the `jobType = STREAMING`
    // row at session open and closes it at teardown, so a realtime session appears
    // in the admin job list and outlives the 24 h Redis TTL that used to be its
    // only trace.
    TranscriptionJobServiceModule,
  ],
  // TASK-1184 W3 — the realtime gateway's session state store (resume on any pod, fenced owner).
  // TASK-1184 W8 — `SttOwnerRouter`: owner routing, P2C placement and the epoch check, read from
  // what apps/stt publishes in Redis. Internal to this module: callers go through the session service.
  // TASK-1184 W8 F9 — `SttStoreMemoryAdmission`: samples the store's INFO memory and refuses NEW
  // sessions near maxmemory. Internal like the router: only `createSession` consults it.
  providers: [
    StreamingSessionService,
    StreamingAudioBridgeService,
    SttOwnerRouter,
    SttStoreMemoryAdmission,
    { provide: ISttSessionStateStore, useClass: SttSessionStateStore },
  ],
  exports: [StreamingSessionService, StreamingAudioBridgeService, ISttSessionStateStore],
})
export class StreamingSessionServiceModule {}
