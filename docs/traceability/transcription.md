# Traceability — Transcription (live, batch, recordings, voice profiles, ASR selection)

Speech-to-text across all its shapes: live streaming transcription (WS bridge → Redis →
STT), batch transcription jobs (Dramatiq worker), speaker voice-profile enrollment +
diarization, and agent-driven ASR selection with fallback (R4). ASR is configured only through a
published `SPEECH_TO_TEXT` `Agent` and its own `AgentModelFallback` chain; the model registry is in
[`ai-models-providers.md`](./ai-models-providers.md).

Last verified: 2026-11-30 against hope-v2@9454ba28f

Route paths are relative to the global prefix `/api/v1`. Test shorthand is defined in
[`index.md`](./index.md#test-location-shorthand). `—` means verified-absent.

Architecture: browsers never call `apps/stt` directly. Live audio bridges through the
gateway WS gateway into a Redis-Streams session that STT consumes; batch audio uploads
create a `TranscriptionJob` the Dramatiq worker processes, with progress/results posted
back to the gateway on internal service-token callbacks.

## Capabilities

### R1 — Live transcription (streaming STT) — legacy row 10

| Field | Value |
|---|---|
| App / service | `apps/api` + `apps/stt` (port 8861) + Redis |
| Key modules | `apps/api/src/modules/streaming` (`stt-ws.gateway.ts`, `transcription-job.controller.ts` stream-session routes, `session-removal-retry.service.ts`); `packages/applications/src/services/stt/streaming` (`streamingSession.service.ts`, `streamingAudioBridge.service.ts`), `packages/applications/src/services/stt/realtime`; `apps/stt/src/stt/streaming` |
| Prisma models | `TranscriptionJob` (`db_main/stt.prisma`), `TranscriptSegment` (`db_main/consultation.prisma`) |
| Key API endpoints | `POST /audio/transcription-jobs/stream/session` (open session + ticket), `DELETE /audio/transcription-jobs/stream/session/:sessionId`, `POST /audio/transcription-jobs/stream/session/:sessionId/refresh-ticket`; WS gateway `@WebSocketGateway({ path: '/ws/stt/stream' })` → WS `/ws/stt/stream`; STT internal (`streaming/api/routes.py`, `APIRouter(prefix="/internal/streaming")`) → `POST /internal/streaming/sessions`, `GET /internal/streaming/sessions/active`, `GET/DELETE /internal/streaming/sessions/:session_id`, `POST /internal/streaming/sessions/:session_id/end` |
| Console | `apps/admin-console` feature `playground-live-transcription` (`live-transcription-screen`, `streaming-tab`); route `/playground/live-transcription` (tier 50–59 playground, nav-gated under `(tenant)`) |
| Tests | unit(app): `stt/streaming/__tests__/{streamingSession.service,streamingAudioBridge.service,speaker-label}.test.ts`; unit(console): `playground-live-transcription/components/__tests__/{live-transcription-screen,streaming-tab}.test.tsx`, `playground-live-transcription/api/__tests__/{use-live-stt-session.test.tsx,live-transcription-api.test.ts}`; contract: `stt.contract.test.ts` (+ `tests/contracts/stt-transcript-segments/`); e2e: `transcription-job-cross-tenant.spec.ts`; py(stt): `unit/streaming/*` |

### R2 — Batch transcription jobs — legacy row 11

| Field | Value |
|---|---|
| App / service | `apps/api` + `apps/stt` (Dramatiq worker `worker.py`) |
| Key modules | `apps/api/src/modules/streaming` (`transcription-job.controller.ts`, `admin-transcription-job.controller.ts`); `apps/api/src/modules/internal` (`stt-internal.controller.ts` — job callbacks); `packages/applications/src/services/stt/job`; `apps/stt/src/stt/transcription` |
| Prisma models | `TranscriptionJob` (`db_main/stt.prisma`), `Media` (`db_main/media.prisma`) |
| Key API endpoints | `@Controller('audio/transcription-jobs')`: `POST ''`, `POST /batch`, `POST /streaming`, `POST /transcribe`, `GET /stats`, `GET /status/:status`, `GET /consultation/:consultationId`, `GET :id`, SSE `GET :id/stream`, `POST :id/cancel`, `POST :id/retry`, `GET ''` (list). `@Controller('admin/audio/transcription-jobs')`: `GET ''`, `GET /stats`, `GET /status/:status`. Internal callbacks `@Controller('internal/stt')` → `POST /internal/stt/transcripts`, `PATCH /internal/stt/jobs/:id/{start,progress,complete,fail}`, `GET /internal/stt/jobs/:id/status`. (STT's own `POST /api/v1/transcribe` and `POST /api/v1/pipelines/validate` were removed by [TASK-1006](../archive/TASK-1006-Legacy-And-Compat-Removal-Agents-Workflows-Only/README.md) along with the optional STT database layer.) |
| Console | `apps/admin-console` feature `transcription-jobs` (`transcription-jobs-screen`); route `/audio/transcription-jobs` (tier 30–49, tenant-scoped) |
| Tests | unit(app): `stt/job/__tests__/{transcriptionJob.service,transcriptionJob.service.encryption}.test.ts`; unit(console): `transcription-jobs/components/__tests__/transcription-jobs-screen.test.tsx`, `transcription-jobs/api/__tests__/transcription-jobs-api.test.ts`; py(stt): `unit/test_batch_service.py`, `unit/test_broker.py`, `unit/test_job_concurrency.py`, `integration/*` |

### R3 — Voice profiles / speaker enrollment — legacy row 13

| Field | Value |
|---|---|
| App / service | `apps/api` + `apps/stt` + Qdrant (embedding store) |
| Key modules | `apps/api/src/modules/voice-profile` (`voice-profile.controller.ts`); `apps/stt/src/stt/voice_profile`, `apps/stt/src/stt/diarization` (`embedding_service.py`, `pyannote_embedding.py`, `speechbrain_embedding.py`) |
| Prisma models | `UserVoiceProfile` (`db_main/user.prisma`) |
| Key API endpoints | `@Controller('voice-profiles')`: `POST /voice-profiles/enroll`, `GET /voice-profiles`, `GET /voice-profiles/enrollment-target`, `PATCH /voice-profiles/:id/activate`, `PATCH /voice-profiles/:id/deactivate`, `DELETE /voice-profiles/:id`; STT internal (`voice_profile/api/routes.py`, `APIRouter(prefix="/internal/voice-profile")`) → `POST /internal/voice-profile/extract` |
| Console | `apps/admin-console` feature `playground-voice-profiles` (`voice-profiles-screen`); route `/playground/voice-profiles` (tier 50–59 playground) |
| Tests | unit(api): `voice-profile/__tests__/voice-profile.controller.test.ts`; unit(console): `playground-voice-profiles/components/__tests__/voice-profiles-screen.test.tsx`, `playground-voice-profiles/api/__tests__/voice-profiles-api.test.ts`; e2e: `voice-profile-cross-tenant.spec.ts`; py(stt): `unit/test_diarization.py`, `unit/diarization/*` |

### R4 — ASR agent selection, fallback & BYO credentials

| Field | Value |
|---|---|
| App / service | `apps/api` → `apps/stt` |
| Key modules | `packages/applications/src/services/stt/agent-resolver` (`AsrAgentResolverService` — resolves the assigned `SPEECH_TO_TEXT` `Agent` through `AgentAssignment` department → tenant, plus its `AgentModelFallback` chain, into a `ResolvedAsrSpec` handed to `apps/stt` at session-create / batch-dispatch); `apps/stt/src/stt/streaming` (engine switch) |
| Prisma models | `Agent`, `AgentModelFallback`, `AgentAssignment`, `AiProviderConnection` (`service='stt'`, BYO credential) |
| Key API endpoints | `POST audio/transcription-jobs/stream/session/{sessionId}/switch-to-fallback` (409 when the session has no fallback); internal `GET internal/stt/provider-overrides` (batch-worker credential pull) |
| Console | `features/agents` (task `SPEECH_TO_TEXT`), `features/ai-providers` |
| Tests | unit(app): `stt/agent-resolver/__tests__/{asr-agent-resolver.chain.task1150,asr-agent-resolver.availability.task1166,asr-agent-resolver.degrade.task1048}.test.ts`; py(stt): `unit/streaming/{test_engine_switch,test_engine_switch_exhausted_task1169}.py` |

Design background: [`docs/architecture/model-and-config-plane.md`](../architecture/model-and-config-plane.md).

## Honest notes / gaps

- **The `AiModel` registry is not here.** The model registry / discovery / routing policy live in [`ai-models-providers.md`](./ai-models-providers.md).
- **`TranscriptSegment` (`db_main/consultation.prisma`) is a transcription-owned model on the consultation schema file.** It is populated by the streaming/batch path here, not by the consultation service.
- **No dedicated live-DB streaming e2e for the WS bridge.** R1 has unit + contract + cross-tenant-job coverage; the full browser-WS live-transcription round-trip is env-gated (playground manual pass), not an `apps/api/tests/e2e` spec.
