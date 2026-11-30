import {
  AgentServiceModule,
  AiInferenceAttemptServiceModule,
  AiProviderConnectionServiceModule,
  AsrAgentResolverServiceModule,
  ComposedPromptServiceModule,
  EffectiveConfigServiceModule,
  EntitlementsServiceModule,
  ModelServingSpecServiceModule,
  RunAudioServiceModule,
  SttInternalServiceModule,
  StreamingSessionServiceModule,
  TranscriptionRealtimeServiceModule,
} from '@arcaai/applications';
import { TenantLockModule, TranscriptRecordServiceModule } from '@arcaai/applications';
import { CoreDatabaseModule } from '@arcaai/domains';
import { Module } from '@nestjs/common';
import { AgentInternalController } from './agent-internal.controller';
import { AgentVersionInternalController } from './agent-version-internal.controller';
import { ComposedPromptInternalController } from './composed-prompt-internal.controller';
import { EffectiveConfigController } from './effective-config.controller';
import { InferenceAttemptInternalController } from './inference-attempt-internal.controller';
import { InternalServiceTokenGuard } from './internal-service-token.guard';
import { ModelRegistryInternalController } from './model-registry-internal.controller';
import { ModelServingInternalController } from './model-serving-internal.controller';
import { SttInternalController } from './stt-internal.controller';
import { SttSessionTranscriptInternalController } from './stt-session-transcript-internal.controller';
import { HarnessServiceTokenGuard } from '../consultation/harness-service-token.guard';

@Module({
  // EffectiveConfigServiceModule backs the per-service config pull.
  // AsrAgentResolverServiceModule backs the batch-worker BYO override pull
  // (TASK-861 follow-up: through TASK-862's ProviderCredentialResolver).
  // StreamingSessionServiceModule backs the reaper usage push-back.
  // AiProviderConnectionServiceModule backs `model-registry-credential` — both
  // the generic `ModelRegistryInternalController` route ( follow-on)
  // and the superseded STT-specific one on `SttInternalController` — the
  // weight fetcher's route to the HF token and the model-store S3 pair.
  imports: [
    // `internal/stt/segments` ingest.
    TranscriptRecordServiceModule,
    TenantLockModule,
    SttInternalServiceModule,
    EffectiveConfigServiceModule,
    AsrAgentResolverServiceModule,
    StreamingSessionServiceModule,
    AiProviderConnectionServiceModule,
    // TASK-863 — `AgentInternalController` (`/internal/agents/resolve`) resolves through the ONE agent resolver.
    AgentServiceModule,
    // TASK-890 — `IEntitlementsService` for the workflow-step `monthlyLlmTokens`
    // gate on that same route (§3.13): the harness calls TEXT directly, so this
    // resolution is the only gateway touch a durable `core.agent` step makes.
    EntitlementsServiceModule,
    // TASK-1021 — `ModelServingInternalController` (`/internal/models/:slug/serving-spec`), apps/vllm's engine-build contract.
    ModelServingSpecServiceModule,
    // `ComposedPromptInternalController` (`/internal/composed-prompts`) — the harness's composed-prompt records (OD-9).
    ComposedPromptServiceModule,
    // TASK-1150 — `InferenceAttemptInternalController` (`/internal/inference-attempts`), the per-attempt inference record.
    AiInferenceAttemptServiceModule,
    // TASK-1038 — `AgentRepository` for the pinned-version lookup.
    CoreDatabaseModule,
    // TASK-1042 (C5) — `RunAudioTranscriptService` for `GET internal/stt/sessions/:sessionId/transcript`.
    RunAudioServiceModule,
    // TASK-1184 W5 — `TranscriptionRealtimeService` for `GET internal/stt/jobs/:id/dispatch`, the
    // Temporal batch worker's claim-check pull.
    TranscriptionRealtimeServiceModule,
  ],
  controllers: [
    SttInternalController,
    EffectiveConfigController,
    ModelRegistryInternalController,
    AgentInternalController,
    // TASK-1038 — GET internal/agents/:slug/versions/:versionNumber/resolved (the harness's pinned version).
    AgentVersionInternalController,
    ModelServingInternalController,
    ComposedPromptInternalController,
    InferenceAttemptInternalController,
    // TASK-1042 (C5) — the harness's read of a standalone run's bound live STT session.
    SttSessionTranscriptInternalController,
  ],
  // Applied via `@UseGuards` on the controller, but provided here so Nest can
  // inject SecretsService into it.
  providers: [InternalServiceTokenGuard, HarnessServiceTokenGuard],
})
export class InternalModule {}
