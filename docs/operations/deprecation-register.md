# Deprecation register

Purpose: the ledger of surfaces that are deprecated and still present in the code, with their replacement and removal release. Removed items are not listed here (git history is the archive).
Last verified: 2026-11-30 against hope-v2@dev-2.3: every item below was confirmed to still exist by searching `apps/`, `packages/`, `scripts/` and `tests/` for its identifier; per-item behaviour (headers, counters, warnings) was not re-tested.
See also: [versioning.md](versioning.md) · [`ALL-2.2.0` release note](release-notes/ALL-2.2.0.md) · [`05-nestjs-api.md`](../../.claude/rules/05-nestjs-api.md)

Policy (owner directive 2026-09-04, TASK-859, [README](../archive/TASK-859-Ai-Platform-Consolidation-Program/README.md)): an item is marked deprecated in the release named in **Marked in** and removed two releases later, in **Remove in**.
Removal releases are placeholders (`R1`, `R2`, ...) until the owner names tags; **R1 = `ALL-2.2.0`** (tagged 2026-09-11, its removals have shipped) and `R2` to `R4` are still unnamed. For HTTP routes
deprecated under TASK-1045 the owner fixed `R5` with Sunset `Sun, 31 Jan 2027 00:00:00 GMT`, and a route is removed only after 30 consecutive days with zero requests on the gateway counter
`hope_api_deprecated_requests_total{route, removeIn}` (incremented by `@ApiDeprecated`): `sum by (route) (increase(hope_api_deprecated_requests_total{removeIn="R5"}[30d]))` must be 0 before the removal PR.
Status values: `planned`, `marked`.

Contents: [Data model](#data-model) · [API routes](#api-routes) · [Workflow contract](#workflow-contract) · [Consultation lifecycle](#consultation-lifecycle-task-1045) · [Text and personalization](#text-and-personalization) · [Environment variables](#environment-variables) · [Python observability shims](#python-observability-shims-task-987) · [STT claim classification](#stt-batch-job-claim-classification-task-992) · [Console routes](#admin-console-routes) · [SDK](#sdk)

Why env names are on the ledger: an undeclared env read has no gate over it, and `turbo.json#globalEnv` hashes each declared name's value into every task's cache key, so retiring a name is a cache-key change as well as an API change.

## Data model

| Item | Ticket | Marked in | Remove in | Replacement | Status |
|---|---|---|---|---|---|
| `Tenant.transcriptionMode`, `Tenant.captureMode` | TASK-861 (OD-13) | R2 | R4 | none (local transcription no longer exists) | planned (OD-13 open) |
| `AiRoutingPolicy.candidatesJson` | TASK-862 | R1 | R3 | candidate rows | planned (`@deprecated` on the entity) |
| `AiModelFormat` cloud pseudo-values (`CLOUD_API`, `AZURE_SPEECH`, `AZURE_FOUNDRY`, `SARVAM`, `OPENAI`); `AiModelSource.MLFLOW`, `GITHUB` | TASK-860 | R1 | R3 | `deploymentKind = CLOUD` + `libraryName` (+ `wireModelId`) | marked (`/// @deprecated TASK-860` in `enums.prisma`; Postgres enum values, so removal needs a migration) |

## API routes

| Item | Ticket | Marked in | Remove in | Replacement | Status |
|---|---|---|---|---|---|
| `POST admin/ai-models/discovery/register` | TASK-860 | R1 | R3 | registry inventory "register from bucket" | marked |
| `POST /workflows/:slug/invoke` (alias) | in code | - | R3 | `POST /workflows/:slug/runs` | marked |

## Workflow contract

| Item | Ticket | Marked in | Remove in | Replacement | Status |
|---|---|---|---|---|---|
| `EXPOSURE_ALLOWED_PALETTES` | TASK-864 | R2 | R4 | class-based exposure boundary (`clinicalWriteViolation`); the palette sets now admit `core` and are consulted only for legacy graphs | marked |
| Harness `_llm_policy.get_policy(task_key)` over `AiTaskDefault` | TASK-863 | R1 | R3 | `/internal/agents/resolve` + `AiRoutingPolicy` | planned |
| Flat `context.<name>` platform variables (`safe_age`, `safe_gender`, `safe_dob`, `safe_vitals`, `formatted_test_results`, `formatted_previous_visits`, `current_department`, `visit_type`, `language_name`, `dna_style_text`, `dna_redaction_rules_text`) in `platform-context-variables.ts` | TASK-1036 | 2026-10-04 | one release after the TASK-1036 programme ships | `consultation.*` declared reads (`CONSULTATION_READ_SCHEMA_V1`; aliases in `PLATFORM_CONTEXT_ALIASES`) | marked |
| `nodes.<id>.<key>` raw activity-output keys in `{{...}}` templates and CEL | TASK-1036 | 2026-10-04 | one release after the TASK-1036 programme ships | `nodes.<id>.outputs.<field>` (NodeIO) | marked |
| Edge-implied port bindings (`fromPort` to `toPort` carrying data); graphs without node `inputs` | TASK-1036 | 2026-10-04 | one release after the TASK-1036 programme ships | node `inputs` bindings (`from` / `value` / `template` / `firstOf`); the compiler translates legacy graphs and publish warns | marked |
| `core.trigger.config.kinds`, `core.output.config.protocols` as the source of connection/source settings | TASK-1036 | 2026-10-04 | one release after the TASK-1036 programme ships | `graph.settings.connections` / `graph.settings.sources` (`effectiveSettings()` falls back to the legacy fields) | marked |
| The six legacy stream frame shapes (workflow SSE/WS, text-agent SSE, transcription-job SSE, consultation-job SSE, STT WS, TTS WS) | TASK-1038 | 2026-10-04 | one release after the TASK-1036 programme ships | run protocol v2 ([`run-protocol.ts`](../../packages/async-contract/src/run-protocol.ts); `x-hope-run-protocol: 2` or `?protocol=2`) | marked |
| Text agent input field `text` | TASK-1036 (OD-8) | 2026-10-04 | one release after the TASK-1036 programme ships | `message` | marked (alias) |
| Node-level `documentTemplate*` and `dna` on `core.agent` | TASK-1036 (OD-7) | 2026-10-04 | one release after the TASK-1036 programme ships | the agent's `instruction.documentTemplate` / `parameters.dna` (node fields act as overrides) | marked |

Deleting a node type from the workflow registry changes what the interpreter schedules for a graph that used it, so a vocabulary removal needs the drain-and-recapture procedure in
[`06-python-services.md`](../../.claude/rules/06-python-services.md) (replay compatibility) rather than a Temporal patch marker.

## Consultation lifecycle (TASK-1045)

Twelve statuses became seven plus an orthogonal `processing` marker. Every item stays until R5 plus 30 days of zero traffic (see the policy above).

| Item | Where | Replacement | Status |
|---|---|---|---|
| `POST consultations/:id/recording/start` | `consultation.controller.ts` | `POST consultations/:id/start` | marked (`@ApiDeprecated`, `Sunset` header, counted) |
| `POST consultations/:id/recording/stop` (never waits for the final transcript) | same | `POST consultations/:id/stop` (waits by default; `waitForFinal`) | marked |
| `POST consultations/:id/prime` (a no-op) | same | `POST consultations/:id/start` | marked |
| `POST consultations/:id/summary/:contextItemId/approve` (approves the whole consultation) | same | `POST consultations/:id/approve` | marked |
| The twelve-value consultation status in API responses | `ConsultationLifecycleVocabularyInterceptor`; `projectLegacyConsultationStatus` | send `X-Hope-Lifecycle: 2` for the seven real values; the real pair is always under `lifecycle: { status, processing }` | marked (projection served whenever the header is absent; `Vary: x-hope-lifecycle`) |
| Settings `consultation.state.sessionTimeoutMinutes`, `...reviewTimeoutMinutes`, `...openTimeoutMinutes`, `...requirePrimedBeforeRecording`, `consultation.session.completionTimeoutMinutes` | settings-registry descriptors | `consultation.autoClose`, `consultation.reopen.allowClosedComplete`, `consultation.stop.finalTranscriptTimeoutSeconds`, `stt.streaming.pauseMaxSeconds` | marked (labelled `(Deprecated)`, no longer read) |
| `@arcaai/vox-node` `consultations.recording.{start,stop}`, `consultations.waitForFinalNote`, the `(id, request, { ifMatch })` signature of `consultations.close` | `packages/vox-node/src/resources/consultations.ts` | `ConsultationHandle` from `open()` / `attach()` | marked `@deprecated` |
| `@arcaai/vox` twelve-value `ConsultationStatus`; `audio.start` / `audio.stop`; per-summary approve in `useArcaSummary` | `types/consultation.ts`, `hooks/useArca.ts`, `hooks/useArcaSummary.ts` | `ConsultationLifecycleStatus` + `toLifecycleState`; `useConsultation().start/stop/approve` | marked `@deprecated` |

## Text and personalization

| Item | Where | Replacement | Remove in | Status |
|---|---|---|---|---|
| Field `system_prompt` on `POST text-generations/generate` (still forwarded; answers `Deprecation: true`, `Sunset`, `X-Deprecation-Notice`) | `text-proxy.controller.ts`, `system-prompt-deprecation.ts` | `POST text-generations/generate/assembled` with `prompt_template_id`, or invoke an agent by `agentSlug` | R5 + 30 days zero traffic | marked (counted on `hope_api_deprecated_requests_total{route="/api/v1/text-generations/generate#system_prompt"}`) |
| Caller-supplied `system_governance` on the same route | same | none (governance is attached only by the gateway composer) | immediately | stripped, never forwarded |
| `dnaStyleId` (summary and pre-summary requests), `dna_writing_style_id` (sync text generation) | `GenerateSummaryRequest`, `GeneratePreSummaryRequest`, text generate body; SDK fields | none: the tier chain decides; read it with `GET consultations/:id/writing-style` | R5 + 30 days zero traffic | marked (accepted, ignored) |
| `template` (legacy summary template field) | `GenerateSummaryRequest`, SDK | `documentTemplateSlug` | R5 + 30 days zero traffic | marked (accepted, ignored) |
| `isTenantDefault` on the workflow picker | `GET consultations/workflows`, `SelectableConsultationWorkflow` | `isDefault` + `tier` | R5 | marked (`@deprecated`, still sent) |
| `Department.dnaWritingStylePromptId` | `DepartmentResponse`, department create/update DTOs | the department's own DNA report in the tier chain | R5 | marked (accepted, no longer read) |

## Environment variables

| Item | Ticket | Marked in | Remove in | Replacement | Status |
|---|---|---|---|---|---|
| `LIVE_DOC_DURABLE_SNAPSHOT_MS`, `LIVE_DOC_TEXT_MAX_TOKENS`, `LIVE_DOC_GROUNDEDNESS_TIMEOUT_MS`, `LIVE_DOC_GROUNDEDNESS_MAX_RETRIES`, `LIVE_DOC_GROUNDEDNESS_RETRY_BACKOFF_MS` | TASK-940 | R3 | R4 | `consultation.realtime.{durableSnapshotMs,textMaxTokens,groundedness.timeoutMs,groundedness.maxRetries,groundedness.retryBackoffMs}` | marked |
| `LIVE_DOC_SEGMENT_THRESHOLD`, `LIVE_DOC_DEBOUNCE_MS`, `LIVE_DOC_MIN_INTERVAL_MS`, `AGENTIC_CONTEXT_LIVE_DELTA_MAX_CHARS`, `AGENTIC_CONTEXT_TOKEN_BUDGET_PER_RUN`, `AGENTIC_CONTEXT_TRANSCRIPT_MODE`, `LIVE_DOC_TEXT_TIMEOUT_MS`, `LIVE_DOC_GROUNDEDNESS_ENABLED` | TASK-891 / 932 / 939 (declared TASK-940) | R3 | R4 | the `agentic.context.*` / `consultation.realtime.*` settings declared in the registry | marked |
| `TENANT_IDP_GOOGLE_DIRECTORY_ENABLED`, `TENANT_IDP_MS_GRAPH_ENABLED` | TASK-870 item 12 | R3 | R4 | `tenantIdp.googleDirectory.enabled` / `tenantIdp.msGraph.enabled` | marked (`SettingDescriptor.envOverride`) |
| `OTEL_ENABLED` / `OTEL_EXPORTER_ENDPOINT` (stt), `GUARDRAIL_V2_OTEL_*`, `NLP_OTEL_ENABLED`, `HARNESS_OTEL_*`, `TTS_OTEL_ENABLED` / `TTS_OTEL_EXPORTER_ENDPOINT` | TASK-987 | R3 | R4 | `OTEL_EXPORTER_OTLP_ENDPOINT`: its presence enables tracing | marked |
| `TTS_OTEL_LOGS_ENABLED`, `TTS_OTEL_INSECURE` | TASK-987 | none (dead on arrival) | R4 | none: logs go stdout to Alloy to Loki; `insecure` is derived from the endpoint's URL scheme | marked |
| `STT_WS_EGRESS_HIGH_WATERMARK_BYTES`, `STT_WS_RESUME_GRACE_MS` | TASK-985 | R3 | R4 | `sttStreaming.egressHighWatermarkBytes` / `sttStreaming.resumeGraceMs` | marked (`SettingDescriptor.envOverride`) |

## Python observability shims (TASK-987)

Each service keeps a thin re-export shim at its historical import path; new code imports from `hope_obs` directly. Each shim is marked in R3 and removed in R4. The per-service
`build_observability_config(settings)` adapters are not deprecated.

| Shim | Replacement |
|---|---|
| `stt.core.logging.get_logger`, `stt.core.telemetry.get_tracer` | `hope_obs.get_logger` / `hope_obs.get_tracer` |
| `text.core.logging.get_logger`, `text.core.telemetry.get_tracer` (`set_generation_span_attributes` is text-owned and stays) | same |
| `guardrail.core.logging.{get_logger,setup_logging}`, `guardrail.core.observability.shutdown_opentelemetry` (`setup_logging` is kept because `apps/guardrail/scripts/loadtest.py` calls it) | `hope_obs.{get_logger,configure_logging,shutdown_observability}` |
| `nlp.core.logging.{get_logger,setup_logging}`, `nlp.core.observability.{setup_opentelemetry,shutdown_opentelemetry}` (the observability pair also owns NLP's `MeterProvider` lifecycle, which stays) | `hope_obs` equivalents |
| `harness.core.logging.get_logger` | `hope_obs.get_logger` |
| `tts.core.logging.{get_logger,setup_logging}` | `hope_obs.{get_logger,configure_logging}` |

## STT batch-job claim classification (TASK-992)

| Item | Marked in | Remove in | Replacement |
|---|---|---|---|
| The substring branch of `APIGatewayClient._classify_state_conflict` (`_LEGACY_STATE_REFUSAL`, matching `"Cannot ... job in <STATUS> status"` on a `DOMAIN.BUSINESS` body) | R3 | R4 | the structured branch: `code == DOMAIN.INVALID_STATE_TRANSITION` + `metadata.terminal` |

It survives one release because a rolling update has a window in which a new worker talks to an old gateway. Read the branch before deleting it: it deliberately treats `FAILED` as terminal
(an old gateway cannot restart a failed job), unlike the structured branch.

## Admin console routes

| Item | Marked in | Remove in | Replacement | Status |
|---|---|---|---|---|
| `/ai-platform` (hub) | R1 (redirect) | R3 | `/ai-providers`, `/ai-models`, `/agents`, `/ai-services/*` | marked (`redirect('/ai-providers')` stub) |
| `/ai-operations/reconciliation` | R1 (redirect) | R3 | `/ai-operations/consumption` | marked (redirect stub) |
| `/harness/pipeline-policy`, `features/pipeline-policy` | R2 (redirect) | R4 | workflow assignments (`/workflow-studio/assignments`) | marked (redirect page; feature folder kept with `@deprecated`) |
| `/prompt-studio`, `/pstudio` redirect stubs | pre-existing | R1 | none | marked |

## SDK

| Item | Ticket | Marked in | Remove in | Replacement | Status |
|---|---|---|---|---|---|
| `hope.admin.audioPipeline.*` (generated) | TASK-861 | R2 | R4 | `hope.admin.agent.*` | planned (regenerate with `pnpm --filter @arcaai/vox-node gen:admin`) |
| `@arcaai/vox` `HighlightTransport` + `LoggingHighlightConfig` / `HighlightTransportConfig` (`logging.highlight`) | TASK-1071 (OD-4) | R5 | R7 | `logging.otel` with no `endpoint` (gateway OTLP ingest) | marked (one `console.warn` per page; reason: third-party egress from a PHI application) |
| `@arcaai/vox` `ClarityTransport` + config types (`logging.clarity`) | TASK-1071 (OD-4) | R5 | R7 | none in the SDK: RUM is the host's choice | marked (reason: DOM session replay to a vendor with no BAA) |
| `@arcaai/vox` `LokiTransport` + config types (`logging.loki`) | TASK-1071 (OD-4) | R5 | R7 | `logging.otel` (gateway ingest) | marked (reason: no public authenticated ingest, so a browser push needs a credential in the page) |
| `@arcaai/vox` `OTelTransportConfig.samplingRatio` | TASK-1071 | R5 | R7 | `sampleRatio` (`logging.otel.sampleRatio`, default `0.1`) | marked (still honoured when `sampleRatio` is unset) |

Tombstones, not deprecations: `ResourceType.AiTaskDefault`, `ResourceType.TenantTtsConfig` and `ResourceType.AiRuntimeProfile` stay in both enums permanently, because a Postgres enum value cannot be dropped
in place and historical audit rows name them.
