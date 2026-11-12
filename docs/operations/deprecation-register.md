# Deprecation register

| | |
|---|---|
| **Owner** | Platform / Architecture |
| **Introduced** | 2026-09-04 (TASK-859) |
| **Policy** | An item is *marked* deprecated in the release named in **Marked in** and *removed* in the release named in **Remove in** — "after the next two releases" (owner directive 2026-09-04). Removal releases are placeholders (`R1`, `R2`, …) until the owner names the tags (TASK-859 OD-2). A CI check (first implementing ticket) fails when a `@deprecated TASK-` marker in code has no row here, or when a row's removal release has shipped and the code still exists. |

Status values: `planned` (ticket not started) · `marked` (marker landed) · `removed`.

**R1 = `ALL-2.2.0`** (tagged 2026-09-11). The removals R1 carried have landed and shipped; they are written up in [`release-notes/ALL-2.2.0.md`](./release-notes/ALL-2.2.0.md) §7. The `ALL-4.0.0.md` that used to draft R1 was a working name, never a tag, and is now a [superseded stub](./release-notes/ALL-4.0.0.md).

**`R2`..`R4` are still unnamed** — that half of TASK-859 OD-2 remains open, so the `Remove in` cells below stay placeholders until the owner names them.

## Wave 3a (TASK-879..883, 887, 888) — what was removed outright vs. deprecated

One entry for the whole wave, because the split is a POSTURE, not a per-item
judgement. HOPE is pre-production: there is no customer data behind any of these
surfaces, so a redundant old-architecture setting is removed COMPLETELY rather
than dual-homed behind a flag (owner directive, target model item 7). The two
exceptions below are deprecated rather than removed because something OUTSIDE
the platform still points at them.

**Removed outright in wave 3a** — descriptor, reader, `Settings` field, seed and
console reader in the same change, with no deprecation window:

| Removed | Ticket |
|---|---|
| 18 `tts.*` descriptors (7 to the agent, 8 to `AiProviderConnection`, 3 to `AiModel._metadata`) and the five TTS engine kill-switches | TASK-879 |
| 12 `stt.*` descriptors (5 to the agent, 5 to `AiProviderConnection`, 2 to `AiModel._metadata`) | TASK-880 |
| the whole `models.*` family (12 keys) with the `AiTaskDefault` table, service, routes, scope and domain trio | TASK-881 |
| `pipeline.{autoNerEnabled,harnessEnabled,dnaRedactionEnabled,autoSummaryEnabled,dnaStyleEnabled}`, `consultation.visitTypes`, `agentic.revisit.carryForwardEnabled`, `consultation.endpoint.actions`, `harness.{warmStartEnabled,nerPriorsEnabled,atomicFactEnabled}`, and `PipelinePolicy` + `PipelinePolicyChange` | TASK-882 |
| `TenantFrontendConfig.{asrModel,noiseCancel,vad,voiceEnrollment,diarization}`, `PlanEntitlement.{featureDnaReports,featureVoiceEnrollment,featureMonitoringAccess}` + their `TenantEntitlement` twins, the 11 `nlp.logging.*` keys | TASK-883 |
| `stt.diarization.hfModelId`, `stt.voiceProfile.minSimilarity` | TASK-887 |
| `TenantTtsConfig` (model, service, routes, scope, seed, console feature); `text.serviceToken` / `TEXT_SERVICE_TOKEN` (descriptor, 13 gateway readers, warm list, both secret scripts) | TASK-888 |

**Deprecated, not removed** — kept a window because a consumer the wave
does not own still reaches it. The `pipeline.templateResync.{enabled,cron}` row is now
fully removed (TASK-1006); the `/harness/pipeline-policy` redirect still comes out in
**R4**:

| Deprecated | Ticket | Why it is not removed with the rest |
|---|---|---|
| `pipeline.templateResync.{enabled,cron}` | TASK-882 | **REMOVED — TASK-1006** (2026-09-25): `pipeline-template-resync.cron.service.ts` and the whole `stt/pipeline` service directory it lived in were deleted with the rest of the app-layer pipeline stack — nothing is deprecated-but-live here any more |
| the `/harness/pipeline-policy` console redirect page | TASK-882 | A retired route keeps a `redirect()` for one release so a bookmark does not 404. (TASK-882's handoff also named `apps/admin-console/tests/e2e/pipeline-policy.spec.ts` — verified 2026-09-06: that spec is already gone, so only the page is left to remove.) |

Two more items look like exceptions and are not: `ResourceType.AiTaskDefault`
and `ResourceType.TenantTtsConfig` stay in both enums permanently, because a
Postgres enum value cannot be dropped in place and historical `AuditLog` rows
name them. They are tombstones, not deprecations.

## Data model

| Item | Ticket | Marked in | Remove in | Replacement | Status |
|---|---|---|---|---|---|
| `AsrPipeline`, `AsrPipelineVersion` (Prisma, domain trio, `PipelineService`, `admin/audio/pipelines/**`, `audio/pipelines/**`) | TASK-861 | R2 | **REMOVED (app layer) — TASK-1006; DB drop pending wave 2** | `Agent` (task `SPEECH_TO_TEXT`) + gateway-resolved `ResolvedAsrSpec` | REMOVED 2026-09-25 at the application layer: `apps/api/src/modules/pipeline/**` (`AudioPipelineController`, `AudioPipelineCatalogController`), `PipelineService`/`IPipelineService`, the `admin/audio/pipelines/**` and `audio/pipelines/**` routes, and the console's `features/audio-pipelines` are all gone — every route now answers 404. The Prisma models, domain trio and `TranscriptionJob.pipelineId` FK STAY until TASK-1006 wave 2 (L-DB) drops them on a shadow-DB-authored migration after a cluster backup |
| `TranscriptionJob.pipelineId` | TASK-861 | R2 | **column drop pending wave 2 (TASK-1006)** | `TranscriptionJob.agentVersionId` + `resolvedSpec` | app layer fully off it since TASK-1006 (2026-09-25): `pipelineId` is no longer an accepted request field anywhere (`CreateStreamSessionRequest` rejects it — 400 "should not exist"), the batch worker's Dramatiq message ignores its dead positional slot, and `TranscriptionJobService.create` reads only `agentVersionId`/`resolvedSpec`. The column itself is nullable and unread, pending the TASK-1006 wave-2 (L-DB) drop migration alongside `AsrPipeline` |
| `TenantSttConfig` (+ `admin/stt-config/**`, `/ai-configuration` Speech tab) | TASK-861 | R2 | **REMOVED (app layer) — TASK-1006; DB drop pending wave 2** | ASR Agent `fallback` block | REMOVED 2026-09-25 at the application layer: `TenantSttConfigAdminController` and the `admin/stt-config/**` routes, `TenantSttConfigService`/`ITenantSttConfigService`/module, and the console's `features/tenant-stt-config` (Speech tab) are all gone — every route now answers 404. The batch worker's credential pull is repointed: `resolveProviderOverrides` now resolves `AiProviderConnection` (tenant → SYSTEM), not `TenantSttConfig`/`TenantSttProviderCredential`. `seedTenantSttConfig` was already gone; the Prisma model itself STAYS until TASK-1006 wave 2 (L-DB) drops it |
| `PipelinePolicy`, `PipelinePolicyChange` (+ `admin/harness/pipeline-policy`, `/harness/pipeline-policy`) | TASK-861 | R2 | **REMOVED — TASK-882** | `agent.dna_style` / `agent.dna_redaction` node presence + the doctor's `UserSettings` preference; auto-summary = the workflow generation node's `enabled` | REMOVED 2026-09-06 (owner: redundant old-architecture settings are removed completely, not dual-homed). Models, both domain trios, `PipelinePolicyService` + module, the 3 `admin/harness/pipeline-policy` routes, the CASL rows, the `admin:pipeline-policy:manage` scope and the five `pipeline.{autoSummaryEnabled,autoNerEnabled,harnessEnabled,dnaStyleEnabled,dnaRedactionEnabled}` descriptors are gone; `PipelinePolicyScope` STAYS (assignment tables). The console `/harness/pipeline-policy` redirect page is the one surviving surface (R4). Migration SQL: `DROP TABLE core."PipelinePolicyChange"; DROP TABLE core."PipelinePolicy";` (orchestrator-authored) |
| `Tenant.transcriptionMode`, `Tenant.captureMode` | TASK-861 (OD-13) | R2 | R4 | — (local transcription no longer exists) | planned (untouched by the TASK-861 branch — OD-13 still open) |
| `AiTaskDefault` (table, `AiTaskDefaultService`, `admin/ai-task-defaults`, `vox-node` admin resource) | TASK-862 | R1 | R3 | `AiRoutingPolicy.resolveDefault` (non-agent task defaults) + `Agent.modelId` | **removed (TASK-881, 2026-09-06)** — every reader repointed to `IAiRoutingPolicyService.resolveDefault`, the `models.*` descriptor family deleted with the facade, the routes/scope/CASL grant/domain trio gone, the table drop in the orchestrator's wave-3a migration; the generated `vox-node` admin resource follows the next `gen:admin` |
| `AiRuntimeProfile` (all layers, `/ai-runtime-profiles`) | TASK-862 | R1 (**removed outright** — deviation 2) | — | `Agent.parameters` (hyper-parameters) + `AiProviderConnection` ceilings | removed (`ResourceType.AiRuntimeProfile` enum member left in place) |
| `TenantTtsConfig` (+ `admin/tts-config/**`, `/ai-configuration` Voice tab) | TASK-862 / 863 | R1 | **REMOVED — TASK-888** | TTS Agent + `AgentAssignment` (`ResolvedTtsSpec`); BYO keys on `AiProviderConnection(service='tts')` | REMOVED 2026-09-06 (pre-production posture: a redundant old-architecture surface is removed completely, not dual-homed). The Prisma model, the domain trio, the `CoreDatabaseModule` registration, both tenant-scope allow-list entries, `TenantTtsConfigService` + DTOs + module, the 4 `admin/tts-config` routes, the `admin:tenant-tts-config:manage` scope, the CASL grant, `seed/19-tenant-tts-config.ts` and the console feature are gone. `ResourceType.TenantTtsConfig` STAYS in both enums (a Postgres enum value cannot be dropped; historical AuditLog rows name it). At the time (2026-09-06), `/ai-configuration` was NOT retired — its Speech tab still read the live `TenantSttConfig` — so the screen moved into `features/tenant-stt-config` and the Voice tab became the links to `/agents?task=TEXT_TO_SPEECH`; TASK-1006 (2026-09-25) then removed `/ai-configuration` and `features/tenant-stt-config` outright too (see below). Migration SQL: `DROP TABLE core."TenantTtsConfig";` (orchestrator-authored) |
| `AiRoutingPolicy.candidatesJson` | TASK-862 | R1 | R3 | candidate rows | planned (untouched by the TASK-862 wave — already `@deprecated` on the entity) |
| `AiModel.downloadStatus`, `downloadedAt`, `fileSizeMb`, free-text `localPath` (4 columns) + the `AiModelDownloadStatus` enum type | TASK-860 | R1 | R3 (**brought forward**) | `availability` / `availabilityCheckedAt` / `availabilityDetail`; `localPath` DERIVED from `bucketPrefix` (`derived-local-path.task890.test.ts`) | **removed (TASK-890 wave 2a, 2026-09-06)** — migration `20260906101622_task_890_context_schema_byo_model_provenance` (`ALTER TABLE core."AiModel" DROP COLUMN "downloadStatus", "downloadedAt", "fileSizeMb", "localPath"` then `DROP TYPE core."AiModelDownloadStatus"`). Applied to dev and test; `prisma migrate diff` printed the empty migration. The Prisma fields, the domain trio fields, the DTO fields and the console download panel are gone with them; no reader remained at the drop (grep pasted in the TASK-890 wave-2a close) |
| `AiModelFormat` cloud pseudo-values (`CLOUD_API`, `AZURE_SPEECH`, `AZURE_FOUNDRY`, `SARVAM`, `OPENAI`); `AiModelSource.MLFLOW`, `GITHUB` | TASK-860 | R1 | R3 | `deploymentKind = CLOUD` + `libraryName` (+ `wireModelId` for the vendor wire id) | marked — the `/// @deprecated TASK-860` markers are in place on all seven members (`enums.prisma`). Unlike the columns above these are Postgres ENUM VALUES, so removal is a schema rewrite, not a column drop, and the STT pipeline surface still binds engines by the format values until TASK-861's `AsrPipeline` retirement lands in R4 |
| Customer-tenant clones of the model catalogue (`backfillCustomerTenantAiModels`) | TASK-860 | R1 (deleted — seed data) | — | SYSTEM-only catalogue with shared read | removed |
| `ProviderReconciliationRun` + `provider-reconciler*` + `admin/usage/reconciliation` + `/ai-operations/reconciliation` | TASK-862 | R1 (**removed outright**, owner directive) | — | — | removed (route keeps a one-release redirect to `/ai-operations/consumption`) |

## Data retirements applied by migration

| Item | Ticket | Applied in | Status |
|---|---|---|---|
| The five stale `text.*` `AiRoutingPolicy` rows (`text.live`, `text.finalize`, `text.test`, `text.live.fallback`, `text.finalize.fallback`) | TASK-881 retired the keys; TASK-941 R1 retired the ROWS | `20260910053048_task_941_soft_retire_stale_text_routing_rows` | **applied.** Soft delete (`resourceStatus = 'DELETED'`, `resourceStatusUpdatedAt` stamped, `_version` incremented), so the extended client filters them from every read and the rows survive for audit. Idempotent — the statement excludes rows already `DELETED`, so a replay is `UPDATE 0` rather than a second version bump. Proven on a throwaway shadow with the full ledger replayed: the two seeded `text.*` rows went `ENABLED`→`DELETED` at `_version` 2 while a `guardrail.validate` control row was untouched, and `prisma migrate diff` printed the empty migration. **No local data change was needed** — the dev DB was reset on 2026-09-06 and the seed no longer writes these keys, so this migration exists for environments deployed before TASK-881 |

**Note on the commented original.** The same statement was authored COMMENTED in
`20260905192057_task_870_wave3a_schema_retirement` (lines 77-82), whose text says
"Soft-retire is an OWNER decision, so it is recorded here and NOT run". That block is
deliberately **left in place**: `02-database-prisma.md` forbids editing a committed
migration, and Prisma stores a SHA-256 checksum of each one in `_prisma_migrations`.
(Measured on Prisma 7: neither `migrate deploy` nor `migrate status` actually flags a
comment-only edit to an applied migration — so the risk is latent rather than
immediate, which is a reason to respect the rule rather than to test it.) Its sentence
stays true of that file; this table is where a reader learns the action has since been
executed.

## API routes

| Item | Ticket | Marked in | Remove in | Replacement | Status |
|---|---|---|---|---|---|
| `admin/ai-providers/**` (llm-only alias) | TASK-862 | R1 (**removed** — no caller remained) | — | `admin/providers/:service/:provider` | removed |
| `admin/tts-config/credentials/**`, `admin/stt-config/credentials/**` | TASK-862 | R1 (**removed** — console hooks were dead) | — | `admin/providers/**` + `POST …/test` | removed |
| `POST admin/ai-models/discovery/register` | TASK-860 | R1 | R3 | registry inventory "register from bucket" | marked |
| `pipelineId` on `POST audio/transcription-jobs/stream/session`, `POST …/transcribe` | TASK-861 | R2 | **REMOVED — TASK-1006** | `agentSlug` | REMOVED 2026-09-25: `pipelineId` is no longer accepted on either route — the field is undeclared on the request DTOs, so the global whitelist pipe rejects it (400 "property pipelineId should not exist"; see `transcription-job.pipeline-id-rejected.task1006.test.ts`). `agentSlug` (absent = the tenant's assigned ASR agent via the `AgentAssignment` cascade) resolving a `ResolvedAsrSpec` through `AsrAgentResolverService` is now the ONLY selector. `apps/api/src/common/pipeline-id-deprecation.ts` (the shared deprecation-header literal) is deleted with it. This row originally covered a third route, `POST api/stt/start_session` — TASK-1004 removed that route (and the whole v1 compat surface) outright, see the row below |
| `TextCompatController` (`POST api/smr/api/v1/{summary/sync,presummary}`), `SttCompatController` (`POST api/stt/{start_session,switch,stop_session}`), `SttCompatGateway` (`ws /stt`) — the entire v1 compat surface | TASK-1004 | — | removed immediately, no window | `POST consultations/:id/summary[/pre-summary][/async]` / `POST text-generations/generate` (text); `POST audio/transcription-jobs/stream/session` + `/ws/stt/stream` (STT) | removed — owner decision 2026-09-24 supersedes OD-704 (2026-08-17, "kept deliberately, no removal date"; see `docs/programs/agentic-workflow-platform/owner-decisions-2026-08-17.md:76`, now marked SUPERSEDED there). Zero requests in the 10 days measured before removal, no in-repo consumers. The `stt:stream:write` / `svc:stt:stream:write` API-key and service-account scopes that gated it were retired in the same change |
| `POST /workflows/:slug/invoke` (alias) | already deprecated in code | — | R3 | `POST /workflows/:slug/runs` | marked |

## Workflow contract

| Item | Ticket | Marked in | Remove in | Replacement | Status |
|---|---|---|---|---|---|
| `stt` palette (8 node types), `WF-STT-*` rules, `stt-pipeline.compiler.ts`, `stt-pipeline-resolver.service.ts`, `stt_placeholder.py` | TASK-861 (node types marked by TASK-864; step 10 closed by TASK-867) | R2 | R4 | ASR Agent | **removed (TASK-893 Phase 4, 2026-09-08; `stt-pipeline.compiler.ts`/`stt-pipeline-resolver.service.ts` removed TASK-1006, 2026-09-25)** — the eight descriptors, their `NODE_CONFIG_SCHEMAS` / `NODE_PORTS` entries and their Python specs are DELETED. Nothing is `implemented: false` any longer, so the deliberate TS/Python asymmetry TASK-867 documented is CLOSED and both parity guards now assert its inverse. `stt-pipeline.compiler.ts` and `stt-pipeline-resolver.service.ts` were NOT in the TASK-893 lane's ownership and survived it, but TASK-1006 deleted both (the workflow-definition STT pipeline compiler/resolver) along with the rest of the pre-agent pipeline stack — the ASR agent node is the only reference a workflow graph carries now |
| `summarization`, `consultation`, `agentic` palettes + the palette-less `noop`/`passthrough`/`core.start`/`core.end`/`guard.*` (50 node types) | TASK-864 | R2 | R4 | `core.*` vocabulary (+ the `core.action` catalogue, seeded Agents) | **removed (TASK-893 Phase 4, 2026-09-08)** — `WORKFLOW_NODE_REGISTRY` is the eleven `core.*` types (72 → 11) and `registry.py` the eleven matching `NodeSpec`s (64 → 11); `grep "deprecated: true"` returns 0. Seventeen of the retired types SURVIVE AS ACTIONS behind `core.action` (`action-catalogue.ts` / `action_catalogue.py`) with their descriptors, ports, schemas and activity callables copied verbatim — they are no longer node types, and their `mandatory` / `redaction` / `activity` classes reach a rule or a finding through `classesOf(type, config)`. `WF-CONS-*` and `WF-SUMM-*` are deleted from `rule-catalogue.ts`; the worker's served activity list is derived from the catalogue and is now exactly what is dispatched (65 → 29). **Deploy precondition: in-flight harness workflows must be DRAINED first** — a history recorded against a legacy node type no longer replays (see the R4 note below) |
| `EXPOSURE_ALLOWED_PALETTES` | TASK-864 | R2 | R4 | class-based exposure boundary (`clinicalWriteViolation`) — the palette sets now admit `core` and are consulted only for legacy graphs | marked |
| Harness `_llm_policy.get_policy(task_key)` over `AiTaskDefault` | TASK-863 | R1 | R3 | `/internal/agents/resolve` + `AiRoutingPolicy` | planned |
| `HarnessPolicy.textProvider`, `textModel` | TASK-863 | R1 | R3 | Agent binding | **removed (TASK-881, 2026-09-06)** — columns dropped (migration by the orchestrator), PATCH fields and console controls gone; the response fields stay, derived from the assigned TEXT_GENERATION agent (TASK-876) |


### TASK-893 Phase 4 — replay compatibility is a DEPLOY PRECONDITION, not a code gap (2026-09-08)

Deleting a node type from `NODE_REGISTRY` changes what the interpreter SCHEDULES for a graph that
used it: the type resolves to no spec, the walk records an observable `SKIPPED(unsupported_node_type)`
step, and no activity is dispatched. A Temporal history recorded when that node DID dispatch then
replays against a command sequence that no longer issues the activity, which is a
`NondeterminismError` — measured, not predicted:

```
TMPRL1100 Nondeterminism error: Complete workflow machine does not handle this event:
HistoryEvent(id: 11, ActivityTaskScheduled)
```

Six backward-guard replay tests failed for exactly this reason. They are now RESOLVED under the
owner ruling of 2026-09-08 (`docs/implementation/TASK-930-Agent-Workflow-Platform-Commitments/README.md`
§4.5): a recorded history stops being evidence once the vocabulary it replays is retired by
decision, so the fixtures are **re-captured onto `core.*` graphs** and the suite proves replay
compatibility of the CURRENT vocabulary. `_capture_interpreter_replay_fixture.py` builds the same
three command shapes (multi-stage walk, fan-out stage, one DEGRADED node settling alongside
SUCCEEDED siblings) out of `core.trigger` / `core.agent` / `core.output`.

Two consequences worth recording, because neither is visible from the test names:

* **The pre-stream era is now SYNTHESISED, not historical.** The shipped interpreter emits a
  run-completed event on every run, so no capture of it can omit the `task-849-run-event-stream`
  marker. `--no-stream` suppresses the mirror for the capture only (unsandboxed runner); replay
  always runs against the real method, so the guard — "a history with no marker still replays with
  the emits skipped" — is unchanged. It is synthesised because the genuine pre-stream recordings
  walked the retired `noop`/`passthrough` seed types.
* **`TestCoreVocabularyReplayCompatibility`'s backward guard is re-stated, not weakened.** It used
  to read "no history recorded before this ticket carries a `core.*` node". Every fixture is a
  `core.*` graph now, but `_CORE_PATCH` is consulted only for `core.humanReview` and `core.loop` —
  the two types dispatched as CHILD WORKFLOWS — and neither interpreter fixture carries one, which
  is exactly what the cheap-operand-first gate promises.

A `workflow.patched` marker cannot rescue an in-flight run, because a patch needs the OLD path to
still exist and the old path IS the deleted registry entries. So the mitigation is operational and
**stands unchanged**:

> **Drain in-flight harness workflows before deploying the Phase-4 image.** Any run still executing
> against a legacy-vocabulary definition must complete (or be terminated) first.

### TASK-893 fix-up — the agentic-loop subsystem, removed (2026-09-08)

`agentic.loop` was the only dispatcher of `AgenticLoopWorkflow` / `AgenticSubAgentWorkflow`, and it
left `NODE_REGISTRY` in Phase 4. Under OD-2 (a deprecated thing is removed completely) the orphaned
subsystem is deleted rather than left as unreachable workflow types the worker still registers:

| Removed | Note |
|---|---|
| `interpreter/loop_workflow.py` (`AgenticLoopWorkflow`, `AgenticSubAgentWorkflow`, their ids, `exhausted_bound`, `_result`) | `exhausted_bound` MOVED into `core_loop_workflow.py` and re-typed on `CoreLoopState` / `CoreLoopBounds`; `core.loop` reused it |
| `AgenticLoopBounds` / `AgenticLoopNodeSpec` / `AgenticLoopState` / `AgenticLoopInput` / `AgenticLoopResult` / `AgenticSubAgentInput` (`interpreter/models.py`) | `LoopStopReason`, `LoopCheckpointInput` and `LoopStateCheckpoint` are KEPT — `core.loop` uses all three |
| `_LOOP_PATCH` (`task-848-agentic-loop-child`), `_LOOP_NODE_TYPE`, `_loop_node_spec`, `_run_loop`, the loop-body index and its `SKIPPED(loop_body)` preflight (`interpreter/workflow.py`) | — |
| Both workflow registrations in `temporal/worker.py` | — |
| `interpreter/nodes/agentic.py` (all eight `interpreter.agentic_*` activities) | Dead since Phase 4: none was in `NODE_REGISTRY` OR `NODE_ACTIVITIES`. `interpreter_agentic_data` was its one live entry point (delegated to by `core.data`) and its body moved verbatim into `interpreter_core_data` |
| Tests: `test_agentic_loop_task848.py`, `test_task849_loop_iteration_emitter.py`, `_agentic_loop_stubs.py`, `_capture_loop_replay_fixture.py`, `fixtures/interpreter_loop_v1_history.json`, `test_agentic_nodes_task847.py`, `test_task849_agentic_tts.py`, `test_io_schema_tier3_task848c.py` | The data-reshape and TTS cases were RETARGETED (`test_core_data_reshape.py`, `test_core_agent_speech.py`), not dropped |

**`interpreter/loop_activities.py` is NOT deleted**, contrary to the first reading of the ruling:
`core.loop`'s `LoopWorkflow` schedules `interpreter.loop_state_checkpoint` on every iteration, so
the module is a live part of the SHIPPED vocabulary. Only its docstrings were re-keyed off the
agentic loop.

**Replay implication of dropping `_LOOP_PATCH`.** The marker existed because pre-TASK-848 histories
recorded `agentic.loop` as an ACTIVITY while the shipped code dispatched it as a CHILD WORKFLOW.
Removing the gate means neither shape replays any more — both are the deleted node type. This adds
no NEW deploy risk: it is the same drain precondition above, for the same reason, and a history
carrying an `agentic.loop` node is already unreplayable through `NODE_REGISTRY` alone.

**One behaviour was rescued rather than deleted.** `agentic.tts` streamed every synthesis frame on
the delta lane (`run_event_producer().emit_token_delta`); `core.agent`'s `_run_speech`, which
replaced it, stored the artifact but streamed nothing — so the audio half of the two-lane split had
been silently lost with the node type. The emission is ported into `_run_speech` and measured by
`test_task849_audio_two_lane_split.py`.

### TASK-980 — the `sortformer` diarization backend, removed (2026-09-16)

| Item | Where | Status |
|---|---|---|
| `audioFrontEnd.diarization.backend: 'sortformer'` | `AGENT_PARAMETER_SCHEMAS` (enum now `['embedding']`), `AsrSpecDiarizationBackend`, `apps/stt` `spec.py` / `dto.py` Literals | **removed** — a stored agent version whose ENABLED stage names it gets 409 `ASR_AGENT_DIARIZATION_BACKEND_UNSUPPORTED` (primary and fallback chain); a disabled stage resolves to `embedding` |
| `StreamingSortformerDiarizer`, `diarization/streaming_sortformer.py`, `DiarizationConfig.sortformer_{model_id,revision,threshold,frame_shift_s}` | `apps/stt` | **removed**; the `nemo` optional extra STAYS (`models/nemo_loader.py`, the NeMo ASR engine) |
| `backend: sortformer` in a legacy pipeline YAML | `yaml_parser.py` | **refused** by name (`UnsupportedDiarizationBackendError`), never mapped |

**Deploy precondition (not a code gap).** Order: gateway → drain → `apps/stt`. Before the gateway deploys, audit the
target database for enabled sortformer agents (dev `hope`: 0 on 2026-09-16; the cluster was not audited). Then let
Redis-persisted streaming sessions and queued Dramatiq batch jobs carrying a sortformer spec drain: the narrowed
`apps/stt` Literal rejects them — a recovered session is skipped with a logged reason, a queued job fails
validation and spends its retries (`max_retries=3`).

### TASK-1036 / TASK-1038 — legacy data-flow and delivery shapes, deprecated (2026-10-04)

Each item stays readable for **one release** after the TASK-1036 programme ships, then is removed in a follow-up ticket.

| Item | Where | Status |
|---|---|---|
| Flat `context.<name>` platform variables (`safe_age`, `safe_gender`, `safe_dob`, `safe_vitals`, `formatted_test_results`, `formatted_previous_visits`, `current_department`, `visit_type`, `language_name`, `dna_style_text`, `dna_redaction_rules_text`) | `platform-context-variables.ts`; gateway prompt assembly, realtime lane and durable handoff | **deprecated**. The replacement is `consultation.*` declared reads (`CONSULTATION_READ_SCHEMA_V1`; aliases in `PLATFORM_CONTEXT_ALIASES`). Until removal the aliases keep riding the legacy gateway injection and are NOT declared reads. |
| `nodes.<id>.<key>` (raw activity-output keys) | harness run scope; `{{…}}` templates and CEL | **deprecated**. Use `nodes.<id>.outputs.<field>` (NodeIO). Both are served for one release. |
| Edge-implied port bindings (`fromPort → toPort` carrying data) | `compiler.ts` legacy translation; graphs without node `inputs` | **deprecated**. Use node `inputs` bindings (`from` / `value` / `template` / `firstOf`). The compiler translates legacy graphs; publish warns for one release. |
| `core.trigger.config.kinds` and `core.output.config.protocols` as the source of connection/source settings | `node-config-schemas.ts`; gateway exposure gate | **deprecated**. Use `graph.settings.connections` / `graph.settings.sources`; `effectiveSettings()` falls back to the legacy fields for one release. |
| The six legacy stream frame shapes (workflow SSE/WS envelope, text-agent SSE, transcription-job SSE, consultation-job SSE, STT WS, TTS WS) | gateway streams; vox-node / vox clients | **deprecated** in favour of run protocol v2 (`packages/async-contract/src/run-protocol.ts`; selected by `x-hope-run-protocol: 2` or `?protocol=2`). SDK 5.0 (TASK-1039) normalises both for one release. |
| Text agent input field `text` | `AGENT_IO_DEFAULTS`, agent invocation | **deprecated alias** of `message` (OD-8) |
| Node-level `documentTemplate*` and `dna` on `core.agent` | `node-config-schemas.ts` | **deprecated**. The agent's `instruction.documentTemplate` / `parameters.dna` take over (OD-7); node fields act as overrides for one release. |

### TASK-1050 — drain in-flight harness workflows before deploy (guardrail hold patch) (2026-10-07)

The interpreter walk gained a node-level **guardrail hold** behind
`workflow.patched("task-1050-guardrail-hold")` (`apps/harness/src/harness/temporal/interpreter/workflow.py`,
README §9.8.1 of TASK-1050). A node whose generation guardrail refused (a `block` verdict, or
`EGRESS_REDACTION_UNAVAILABLE`) no longer just degrades: the walk emits `guardrail.notice` + `run.paused`,
waits on the `guardrail_resolution` signal (bounded by `limits.guardrailHoldTimeoutSeconds`), and re-executes
that node. Those are NEW commands (two `emit_run_events`, a timer, a second node activity).

The gate is cheap-operand-first — it is consulted only when a recorded node result CARRIES a
`guardrail_hold`, a field no result recorded before the change can have — so a history recorded before it
replays without the marker. The new fixtures `interpreter_task1050_guardrail_hold_{resumed,timed_out}_history`
are the forward guard (`test_task1050_guardrail_hold_replay.py`). Even so, the precondition is operational:

> **Drain in-flight harness workflows before deploying the TASK-1050 harness image.** A run that is mid-node
> when the worker swaps can execute its next node activity on the new worker (which reports holds) and take
> the hold path half-way through a walk that started on the old one. Let in-flight interpreter runs complete
> (or terminate them) first, then deploy. Order: drain → `apps/harness` → gateway. The harness goes FIRST:
> its run-start `limits` refuses unknown keys (`extra="forbid"`), so a gateway that already injects
> `guardrailHoldTimeoutSeconds` (W2h) would 422 every start against the old harness, and W2e's
> `guardrail-hold/resume` calls `POST internal/workflow-runs/{runId}/guardrail-resolution`, which only the new
> harness serves.

## Environment variables (TASK-940, TASK-870 item 12)

| Item | Ticket | Marked in | Remove in | Replacement | Status |
|---|---|---|---|---|---|
| `LIVE_DOC_TEXT_PROVIDER`, `LIVE_DOC_TEXT_MODEL` | TASK-940 | — (**removed outright**) | — | the tenant's assigned `TEXT_GENERATION` agent, via `HarnessPolicyService.resolveTextSelection` | **REMOVED 2026-09-10.** Not deprecated, because there was nothing live to deprecate: all three TEXT call sites overwrote both values from `resolveTextSelection`, and `live-documentation.service.module.ts` imports `HarnessPolicyServiceModule`, so the `@Optional()` resolver was always present and the env seed was unreachable in every deployed path. They also contradicted TASK-876's rule (and `09-infrastructure-devops.md` §"No hardcoded configuration") that an engine or model id is not an env var. Pinned by `live-documentation.dead-provider-env.task940.test.ts` from both directions — the retired names are never consulted, and the surviving neighbours still are |
| `LIVE_DOC_HEARTBEAT_MS` | TASK-940 | — (**removed outright**) | — | `consultation.realtime.heartbeatMs` (`global-kv`) | **REMOVED 2026-09-10.** No deployment set it (`.env.dev` / `.env.test` / every `.env.sample`, and `hope-v2-deployment`'s `base/config/api.env` + dev overlay, which set exactly one `LIVE_DOC_*` and it is `LIVE_DOC_TEXT_TIMEOUT_MS`) and no test fixture set it either, so there was no value to migrate. NOTE the governed granularity: read once per SSE subscription in `subscribeToLiveSummary` (synchronous, no tenant in hand), so a registry write reaches subscriptions opened after the next flush refreshes the mirror — governed, but not per-flush, and the descriptor says so |
| `LIVE_DOC_STATS_TTL_SEC` | TASK-940 | — (**removed outright**) | — | `consultation.realtime.statsTtlSec` (`global-kv`) | **REMOVED 2026-09-10.** Same evidence as `LIVE_DOC_HEARTBEAT_MS`: unset in every deployment and every fixture. Resolved per flush |
| `LIVE_DOC_DURABLE_SNAPSHOT_MS`, `LIVE_DOC_TEXT_MAX_TOKENS`, `LIVE_DOC_GROUNDEDNESS_TIMEOUT_MS`, `LIVE_DOC_GROUNDEDNESS_MAX_RETRIES`, `LIVE_DOC_GROUNDEDNESS_RETRY_BACKOFF_MS` | TASK-940 | R3 | R4 | `consultation.realtime.{durableSnapshotMs,textMaxTokens,groundedness.timeoutMs,groundedness.maxRetries,groundedness.retryBackoffMs}` | **marked** — each is declared as `SettingDescriptor.envOverride` on its governing descriptor and still honoured as a PRE-RESOLUTION seed (stored row wins, env loses), the same contract `consultation.realtime.textTimeoutMs` has carried since TASK-891. `LIVE_DOC_DURABLE_SNAPSHOT_MS` was slated for outright removal and kept on evidence: three test fixtures set it — one to `0`, a meaningful value that disables periodic durable writes — through a harness that wires NO settings facade, so retiring it would have left the knob with no lane at all rather than one fewer. `envOverride` is what makes this list queryable instead of a comment in a constructor, so removal in R4 is a deliberate act rather than an archaeology exercise |
| `TENANT_IDP_GOOGLE_DIRECTORY_ENABLED`, `TENANT_IDP_MS_GRAPH_ENABLED` | TASK-870 item 12 | R3 | R4 | `tenantIdp.googleDirectory.enabled` / `tenantIdp.msGraph.enabled` (`FEATURE_AVAILABILITY_SETTINGS`, `maxScope: 'tenant'`, `globalOnly: true`) | **marked** — each is declared as `SettingDescriptor.envOverride` on its new descriptor and still honoured as a pre-resolution seed. The MIGRATION was not a retiering but a rescoping: both were platform-wide switches frozen in a provider CONSTRUCTOR, gating work that is inherently per-tenant (directory sync runs on credentials the tenant provisions itself), so a tenant that had done that work still could not sync until the platform flipped one global switch for everyone. Now resolved per tenant at BOTH `DirectorySyncService.enqueueSync` (a 400, not a job that fails later) and `DirectorySyncProcessor` (so disabling it stops work already queued). Owner rule (2026-09-10): only a platform admin manages per-tenant feature availability — which is this family's `globalOnly: true` × `maxScope: 'tenant'`, not a bespoke guard |
| `HARNESS_JUDGE_REASONING_MODE`, `HARNESS_JUDGE_SUPPRESS_REASONING`, `HARNESS_JUDGE_EXTRA_BODY` | TASK-968 | — (**removed outright**) | — | `harness.judge.reasoningMode` / `harness.judge.reasoningEffort` (`global-kv`, `globalOnly`, `consumedBy: ['harness']`) | **REMOVED 2026-09-13.** Removed rather than deprecated for the `LIVE_DOC_TEXT_PROVIDER` reason and one more. First: nothing sets them — unset in `.env.dev` / `.env.test` / every `.env.sample` and in `hope-v2-deployment`'s `base/config/*.env`, so there was no value to migrate. Second, and the reason a window would have been actively wrong: the state they encoded is the DEFECT. `reasoning_mode: "auto"` and an absent `extra_body` both mean *let the engine decide*, which TASK-891 measured at 5168 ms / 184 reasoning tokens against 1237 ms / 30 at `minimal` — and `extra_body` is not eval-only, it is baked into `JudgeClient.complete()` so it rode the groundedness + citation-verify sensors on EVERY consultation. Keeping the names alive for two releases would have kept an env var deciding a live clinical pass's token budget. `suppress_reasoning` also collapsed into `reasoningMode: 'none'`: `resolve_prompt` already read the two as one (`if suppress_reasoning or reasoning_mode == "none"`), so it was a second name for one state. The env path is closed STRUCTURALLY, not by convention — dead `validation_alias` names (`…__ENV_REMOVED`), the `apps/tts` pattern the judge CREDENTIAL fields already use — and pinned from both directions by `test_judge_config.py::test_env_cannot_set_the_reasoning_posture` |
| `LIVE_DOC_SEGMENT_THRESHOLD`, `LIVE_DOC_DEBOUNCE_MS`, `LIVE_DOC_MIN_INTERVAL_MS`, `AGENTIC_CONTEXT_LIVE_DELTA_MAX_CHARS`, `AGENTIC_CONTEXT_TOKEN_BUDGET_PER_RUN`, `AGENTIC_CONTEXT_TRANSCRIPT_MODE`, `LIVE_DOC_TEXT_TIMEOUT_MS`, `LIVE_DOC_GROUNDEDNESS_ENABLED` | TASK-891 / 932 / 939, declared TASK-940 | R3 | R4 | the `agentic.context.*` / `consultation.realtime.*` / `liveDoc.groundedness.*` descriptors that already govern them | **marked** — these were already overrides before TASK-940; what it added is the DECLARATION (`envOverride`), because a `global-kv` descriptor's env name previously reached `turbo.json#globalEnv` by no mechanism at all and so invalidated no cached task |

| `OTEL_ENABLED` / `OTEL_EXPORTER_ENDPOINT` (stt), `GUARDRAIL_V2_OTEL_ENABLED` / `GUARDRAIL_V2_OTEL_EXPORTER_ENDPOINT`, `NLP_OTEL_ENABLED`, `HARNESS_OTEL_ENABLED` / `HARNESS_OTEL_EXPORTER_ENDPOINT`, `TTS_OTEL_ENABLED` / `TTS_OTEL_EXPORTER_ENDPOINT` | TASK-987 | R3 | R4 | `OTEL_EXPORTER_OTLP_ENDPOINT` — **its presence is the enable signal; there is no boolean** (R-2) | **marked.** Six services carried six shapes of enable flag and four shipped with tracing OFF in the only live environment. NLP was the proof that a flag beside an endpoint eventually contradicts it: `hope-platform-config` supplied `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_TRACES_ENABLED=true` AND `OTEL_METRICS_ENABLED=true`, and NLP exported nothing because it read only `NLP_OTEL_ENABLED`. Each name is honoured for one release as an explicit **OFF-veto only** — setting it `true` is a no-op, `false` still forces tracing off — and each service emits a `DeprecationWarning` plus a structured log line when it is set at all. Not removed outright, because `hope-v2-dev` set several of them at the time of the change; removing them silently would have turned telemetry off for four services that had just got it |
| `TTS_OTEL_LOGS_ENABLED` | TASK-987 | — (**dead on arrival**) | R4 | — | **marked.** It gated the OTLP log-export path, and R-5 deletes that path from every service: stdout → Alloy → Loki is the one log path, so exporting over OTLP was a second copy of every line with a different shape. There is nothing left for the flag to switch |
| `STT_WS_EGRESS_HIGH_WATERMARK_BYTES`, `STT_WS_RESUME_GRACE_MS` | TASK-985 | R3 | R4 | `sttStreaming.egressHighWatermarkBytes` / `sttStreaming.resumeGraceMs` (`global-kv`, `maxScope: 'system'`, `globalOnly: true`, `failMode: 'open-to-default'`) | **marked** — each is declared as `SettingDescriptor.envOverride` on its new descriptor and still honoured as a PRE-RESOLUTION seed (stored row wins, env loses), the same contract the `consultation.realtime.*` family has carried since TASK-891. Both were `process.env` reads evaluated at MODULE SCOPE in `stt-ws.gateway.ts`, so the value was fixed for the process lifetime and an operator's change needed a pod RESTART, while `turbo.json#globalEnv` and `.env.sample` declared them as ordinary runtime config — a mutability the code did not have (D8 §8 N-7). Neither is part of the bootstrap floor, which disqualifies them as env vars under `09-infrastructure-devops.md` §Configuration Tiers corollary L1. The watermark's DEFAULT changed with the move, 512 KiB → 32 KiB: half a megabyte is ~50 s of captions in flight to a client already behind. **The retiering was initially INCOMPLETE and shipped a defect (fixed in the same ticket):** the env-tier twins `stt.ws.egressHighWatermarkBytes` / `stt.ws.resumeGraceMs` were left standing in `apps/api/src/config/env.descriptors.ts`, and an `env` descriptor is RENDERED into `.env.sample` with its `default` — so every generated `.env.dev`/`.env.test` carried `STT_WS_EGRESS_HIGH_WATERMARK_BYTES=524288`, the retired value written out as an explicit operator setting, which then beat the new code default through the seed. The re-tune could not take effect in any environment; the gateway's own back-pressure suite was the only thing that noticed. Both env-tier descriptors, both `.env.sample` blocks and both `env-surface.generated.md` rows are now gone; the NAMES stay in `turbo.json#globalEnv` as READS, which is what keeps `scripts/start-test-app.sh`'s isolated-e2e `=1` override working. **Operator action:** an existing `.env.dev`/`.env.test` still pins 524288 until regenerated — run `pnpm env:sync` (and delete the stale line) or the running gateway keeps the old watermark |
| `TTS_OTEL_INSECURE` | TASK-987 | — (**dead on arrival**) | R4 | derived from the endpoint's URL scheme | **marked.** `ObservabilityConfig.insecure` is now a property of the endpoint (`not endpoint.startswith("https://")`), so there is nowhere left to pass a separate value. A boolean that can contradict the URL it describes is the same defect as the enable flags above, one layer down |

**Why env names are in a deprecation register at all.** An undeclared env read is not a
dormant surface, it is a live one with no gate over it: `turbo.json#globalEnv` hashes each
declared name's VALUE into every task's cache key, so a read nobody declared means changing
that value rebuilds nothing. TASK-940 found 21 such reads across three subsystems while
`pnpm env:sync --check` reported OK. Retiring a name is therefore a cache-key change as well
as an API change, and belongs on the same ledger as any other removal.

## TASK-1180 — logging gold standard (merged to `dev-2.3` 2026-11-12)

Retired by [TASK-1180](../implementation/TASK-1180-Logging-Gold-Standard/README.md), reconciled
against the merged lanes on 2026-11-12. Shape: one stdout JSON line
per [`log-line-contract.md`](./observability/log-line-contract.md), one pipeline (stdout → node agent
→ OTel Collector → Loki), levels from `LOG_LEVEL` plus live `logLevel` / `logLevels`.

| Item | Ticket | Marked in | Remove in | Replacement | Status |
|---|---|---|---|---|---|
| Gateway env `LOG_FILE_*` | TASK-1180 | — (removed outright) | — | stdout only; the node agent ships it | removed |
| Gateway env `LOKI_*` | TASK-1180 | — (removed outright) | — | none; the app has no Loki transport, the collector exports | removed |
| Gateway env `HIGHLIGHT_PROJECT_ID`, `AGENTIC_HIGHLIGHT_PROJECT_ID`, `HIGHLIGHT_*` | TASK-1180 | — (removed outright) | — | none; Highlight is no longer a log destination | removed |
| Gateway env `OTEL_LOGS_ENABLED`, `OTEL_LOG_BRIDGE`, `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`, `OTEL_INJECT_TRACE_CONTEXT` | TASK-1180 | — (removed outright) | — | none; apps do not export logs over OTLP | removed |
| Gateway env `LOG_CONSOLE_ENABLED`, `LOG_CONSOLE_JSON`, `LOG_CONSOLE_PRETTY`, `LOG_CONSOLE_COLORIZE` | TASK-1180 | — (removed outright) | — | `LOG_FORMAT` (`json` or `pretty`) | removed |
| Python env `TEXT_LOG_LEVEL`, `GUARDRAIL_V2_LOG_LEVEL`, `HARNESS_LOG_LEVEL`, `TTS_LOG_LEVEL`, `STT_LOG_LEVEL`, `NLP_LOG_LEVEL` | TASK-1180 | — (no longer read) | — | shared `LOG_LEVEL` (each settings `log_level` field now reads it by validation alias) plus live platform settings `logLevel` / `logLevels` | removed |
| Log-line keys `event`, `context`, `request_id`, `tenant_id`, `timestampMs` | TASK-1180 | — (removed outright) | — | `message`, `logger`, `requestId`, `tenantId`, `timestamp` (contract §2). Dashboards and alerts written against the old keys must be updated | removed |

## Python observability modules (TASK-987)

Every service kept a thin re-export shim at its historical import path rather than rewriting every
call site for a package relocation with no behavioural difference. Each shim is a one-release
migration aid; new code imports from `hope_obs` directly.

| Shim | Ticket | Marked in | Remove in | Replacement |
|---|---|---|---|---|
| `stt.core.logging.get_logger`, `stt.core.telemetry.get_tracer` | TASK-987 | R3 | R4 | `hope_obs.get_logger` / `hope_obs.get_tracer` |
| `text.core.logging.get_logger`, `text.core.telemetry.get_tracer` | TASK-987 | R3 | R4 | same. `text.core.telemetry.set_generation_span_attributes` is NOT a shim — the `gen_ai.*` stamper is text-owned and stays |
| `guardrail.core.logging.{get_logger,setup_logging}`, `guardrail.core.observability.shutdown_opentelemetry` | TASK-987 | R3 | R4 | `hope_obs.{get_logger,configure_logging,shutdown_observability}`. `setup_logging` is kept because `scripts/loadtest.py` calls it directly and never goes through `create_app` |
| `nlp.core.logging.{get_logger,setup_logging}`, `nlp.core.observability.{setup_opentelemetry,shutdown_opentelemetry}` | TASK-987 | R3 | R4 | `hope_obs` equivalents. The `nlp.core.observability` pair are not pure re-exports — they also own NLP's `MeterProvider` lifecycle, which stays |
| `harness.core.logging.get_logger` | TASK-987 | R3 | R4 | `hope_obs.get_logger` |
| `tts.core.logging.{get_logger,setup_logging}` | TASK-987 | R3 | R4 | `hope_obs.{get_logger,configure_logging}` |

Each service additionally keeps a `build_observability_config(settings)` adapter. Those are **not**
deprecated: translating a service's own `Settings` into the shared `ObservabilityConfig` is exactly
the service-specific part, and keeping it means the single `Settings` object an operator already
knows to check stays the source of truth.

## STT batch-job claim classification (TASK-992)

The STT worker used to decide whether a refused `PATCH /internal/stt/jobs/:id/start` was final by
substring-matching the prose of a generic `500 DOMAIN.BUSINESS` body. That could not see WHICH
status refused, so a recoverable `PROCESSING` row — the broker correctly redelivering a message
whose worker had died — was classified terminal, ACKed, and orphaned. The gateway now answers
`409 DOMAIN.INVALID_STATE_TRANSITION` with `metadata.terminal`, and the worker reads the flag.

| Item | Ticket | Marked in | Remove in | Replacement |
|---|---|---|---|---|
| The substring branch of `APIGatewayClient._classify_state_conflict` (`_LEGACY_STATE_REFUSAL`, matching `"Cannot … job in <STATUS> status"` on a `DOMAIN.BUSINESS` body) | TASK-992 | R3 | R4 | The structured branch: `code == DOMAIN.INVALID_STATE_TRANSITION` + `metadata.terminal` |

**Why it survives one release at all.** The gateway and the worker deploy from the same pipeline but
not in the same instant, so a rolling update has a window in which a NEW worker talks to an OLD
gateway. Without the fallback, every refusal in that window is unclassifiable and retried until the
broker gives up.

**Read the branch before deleting it — it is deliberately not symmetric with the structured one.**
It treats `FAILED` as TERMINAL, where the new gateway re-attempts a `FAILED` job while retries
remain. That is correct for what it models: an old gateway genuinely cannot restart a failed job, so
calling it retryable would spin the worker through its whole backoff for a claim that cannot
succeed. `PROCESSING` is absent from its terminal set, and that omission is the fix.

Removed alongside it in R4: nothing. `JobConflictError`, `TERMINAL_JOB_STATUSES` and
`STATE_TRANSITION_CODE` are all part of the replacement and stay.

### TASK-1045 — consultation lifecycle simplification, deprecated (2026-10-05)

Twelve statuses became seven plus an orthogonal `processing` marker. Every item below stays for **one release**, then is removed. **Owner-confirmed (TASK-1045 D-37, 2026-10-05):** Sunset `Sun, 31 Jan 2027 00:00:00 GMT` (the RFC 8594 `Sunset` header on the deprecated routes) and removal in `R5` — **and** a route is removed only after 30 consecutive days with zero requests on the gateway counter `hope_api_deprecated_requests_total{route, removeIn}` (incremented by `@ApiDeprecated`). Check it before the removal PR: `sum by (route) (increase(hope_api_deprecated_requests_total{removeIn="R5"}[30d]))` must be 0 for every route. In practice that means after ALaaS runs on the vox-node 5.x adapter (`HOPE_CONSULTATION_ADAPTER=vox-node5`) in every environment.

| Item | Where | Replacement | Remove in | Status |
|---|---|---|---|---|
| `POST consultations/:id/recording/start` | `consultation.controller.ts` | `POST consultations/:id/start` | R5 + 30 days zero traffic | marked — `@ApiDeprecated`, `Sunset` header, counted |
| `POST consultations/:id/recording/stop` (never waits for the final transcript) | same | `POST consultations/:id/stop` (waits by default; `waitForFinal`) | R5 + 30 days zero traffic | marked |
| `POST consultations/:id/prime` (a no-op: there is no `PRIMED` state, an open consultation is ready to record) | same | `POST consultations/:id/start` | R5 + 30 days zero traffic | marked |
| `POST consultations/:id/summary/:contextItemId/approve` (now approves the whole consultation, exactly as the route below) | same | `POST consultations/:id/approve` | R5 + 30 days zero traffic | marked |
| The twelve-value consultation status (`PRIMED`, `DRAINING`, `DRAFT_PENDING_SENSORS`, `PENDING_REVIEW`, `SIGNED`, `TIMED_OUT`, `REOPENED`, `CLOSED`, plus the four shared values) in API responses | `ConsultationLifecycleVocabularyInterceptor` on `ConsultationController`; `projectLegacyConsultationStatus` | Send `X-Hope-Lifecycle: 2` to receive the seven real values; the real pair is always also under `lifecycle: { status, processing }` | R5 + 30 days zero traffic | marked — served by projection whenever the header is absent; responses carry `Vary: x-hope-lifecycle` |
| Settings `consultation.state.sessionTimeoutMinutes`, `…reviewTimeoutMinutes`, `…openTimeoutMinutes`, `…requirePrimedBeforeRecording`, `consultation.session.completionTimeoutMinutes` | settings-registry descriptors | `consultation.autoClose`, `consultation.reopen.allowClosedComplete`, `consultation.stop.finalTranscriptTimeoutSeconds`, `stt.streaming.pauseMaxSeconds` | R5 + 30 days zero traffic | marked — labelled `(Deprecated)`, no longer read |
| `@arcaai/vox-node` `consultations.recording.{start,stop}`, `consultations.waitForFinalNote`, and the `(id, request, { ifMatch })` signature of `consultations.close` | `packages/vox-node/src/resources/consultations.ts` | `ConsultationHandle` from `open()` / `attach()` | release after 5.0 | marked `@deprecated` |
| `@arcaai/vox` twelve-value `ConsultationStatus`; `audio.start` / `audio.stop`; the per-summary approve in `useArcaSummary` | `types/consultation.ts`, `hooks/useArca.ts`, `hooks/useArcaSummary.ts` | `ConsultationLifecycleStatus` + `toLifecycleState`; `useConsultation().start/stop/approve` | release after 5.0 | marked `@deprecated` |

### TASK-1047 — raw caller `system_prompt`, deprecated (2026-10-06)

Governed prompts (TASK-1047 OD-3): a caller-supplied system prompt carries no governance, so apps/text screens it as untrusted. Same Sunset / removal policy as the TASK-1045 D-37 block above.

| Item | Where | Replacement | Remove in | Status |
|---|---|---|---|---|
| Field `system_prompt` on `POST text-generations/generate` (still forwarded; answers `Deprecation: true`, `Sunset: Sun, 31 Jan 2027 00:00:00 GMT`, `X-Deprecation-Notice`) | `text-proxy.controller.ts` + `system-prompt-deprecation.ts`; SDK `TEXT_ENDPOINTS.GENERATE` JSDoc | `POST text-generations/generate/assembled` with `prompt_template_id`, or invoke an agent by `agentSlug` | R5 + 30 days zero traffic | marked — counted on `hope_api_deprecated_requests_total{route="/api/v1/text-generations/generate#system_prompt", removeIn="R5"}` |
| Caller-supplied `system_governance` (any spelling) on the same route | same | none — governance is attached only by the gateway composer | stripped immediately (never forwarded) | stripped |

Removal gate: `sum(increase(hope_api_deprecated_requests_total{route="/api/v1/text-generations/generate#system_prompt"}[30d]))` must be 0.

### TASK-1102 — tiered personalization, deprecated (2026-10-30)

The writing style and document template of a note are chosen by one tier chain (doctor, department, tenant, default), so the per-call and per-department style/template inputs have no effect. Each item is ignored today and stays accepted for one release. Same Sunset / removal policy as the TASK-1045 D-37 block above.

| Item | Where | Replacement | Remove in | Status |
|---|---|---|---|---|
| `dnaStyleId` (summary and pre-summary requests) and `dna_writing_style_id` (sync text generation) | `GenerateSummaryRequest`, `GeneratePreSummaryRequest` (`deprecated: true` in OpenAPI), text generate body; SDK `dnaStyleId` fields | none — the tier chain decides; read it with `GET consultations/:id/writing-style` | R5 + 30 days zero traffic | marked — accepted, ignored |
| `template` (legacy summary template field) | `GenerateSummaryRequest`, SDK `GenerateSummaryRequest.template` | `documentTemplateSlug` | R5 + 30 days zero traffic | marked — accepted, ignored |
| `isTenantDefault` on the workflow picker | `GET consultations/workflows`, `SelectableConsultationWorkflow` | `isDefault` + `tier` | R5 | marked — `@deprecated`, still sent |
| `Department.dnaWritingStylePromptId` | `DepartmentResponse.dnaWritingStylePromptId` (`deprecated: true`), department create/update DTOs | the department's own DNA report (scoped by `departmentId`) in the tier chain | R5 | marked — accepted, no longer read |

## Admin console routes and features

| Item | Ticket | Marked in | Remove in | Replacement | Status |
|---|---|---|---|---|---|
| `/ai-platform` (hub) + `features/ai-platform` | TASK-862 | R1 (redirect) | R3 | `/ai-providers`, `/ai-models`, `/agents`, `/ai-services/*` | marked — `redirect('/ai-providers')` stub; feature folder deleted |
| `/ai-task-defaults` redirect stub | TASK-862 | — | R1 | — | removed |
| `/ai-runtime-profiles` | TASK-862 | R1 | R1 (no nav entry) | — | removed |
| `/ai-configuration` (Speech & Voice) | TASK-861/862 | R2 (redirect) | **REMOVED — TASK-1006** | `/agents` | REMOVED 2026-09-25: the `SpeechAndVoiceScreen` route and its Speech tab (which read the now-gone `TenantSttConfig`) are deleted outright, not even kept as a one-release redirect — TASK-1006 removes every pre-agent compat path outright rather than extending the grace period again |
| `/ai-operations/reconciliation` | TASK-862 | R1 (redirect) | R3 | `/ai-operations/consumption` | marked — redirect stub |
| `/audio/pipelines`, `features/audio-pipelines` | TASK-861 | R2 (redirect) | **REMOVED — TASK-1006** | `/agents?task=SPEECH_TO_TEXT` | REMOVED 2026-09-25: the `page.tsx` redirect stub and the whole `features/audio-pipelines` folder are deleted outright (past their stated grace period, and TASK-1006 removes every pre-agent compat path rather than extending it again). The two playgrounds now select an ASR agent directly instead of going through `useAudioPipelines` |
| `/harness/pipeline-policy`, `features/pipeline-policy` | TASK-861 | R2 (redirect) | R4 | workflow assignments | marked — `page.tsx` is `redirect('/workflow-studio/assignments')` (`loading.tsx` deleted), nav entry removed; feature folder kept with `@deprecated` on the api index + screen |
| `features/tenant-stt-config` | TASK-861/862 | R1–R2 | **REMOVED — TASK-1006** | agents | REMOVED 2026-09-25: the whole `features/tenant-stt-config` folder is deleted along with the `/ai-configuration` Speech tab it backed and the `admin/stt-config/**` routes it called. `features/tenant-tts-config` was already **REMOVED (TASK-888)** |
| `/agents` redirect to `/prompt-templates` | TASK-863 | — | R1 (route becomes the Agents screen) | `/agents` Agents screen (`features/agents`); prompt-template components live under `features/prompt-templates` | removed |
| `/prompt-studio`, `/pstudio` redirect stubs | pre-existing | — | R1 | — | marked |
| `/ai-model-defaults` redirect stub | pre-existing | — | **REMOVED — TASK-1006** | — | REMOVED 2026-09-25: the redirect stub page was past its stated grace period and was deleted outright with the other retired ASR-pipeline/Speech-config redirect stubs |

## SDK

| Item | Ticket | Marked in | Remove in | Replacement | Status |
|---|---|---|---|---|---|
| `@arcaai/vad`, `@arcaai/noise-filter`, `@arcaai/stt` (browser Whisper), `@arcaai/med-ner`, `@arcaai/vox/plugins/med-ner` | TASK-865 | R2 | R4 | server-side VAD/denoise/ASR/NER via the ASR Agent and realtime lane | removed (TASK-1006) — the three packages are deleted outright; `@arcaai/stt` keeps only the capture helpers (`createAudioCapture`, `float32ToInt16`) and the backend streaming transport |
| `useLocalVoiceEmbedding` | TASK-865 (OD-11) | R2 | R4 | `useVoiceEmbedding` | removed (TASK-1006) |
| `AudioStartOptions.pipelineId`, `usePipelines`, `useArcaPipelines`, `selectedPipelineId` user setting, `useSttProviderToggle`, compat `sttPipelineId` | TASK-865 | R2 | R4 | `AudioStartOptions.agentSlug`, `useSelectableAsrAgents` | removed (TASK-1006) — `StreamingSessionManager`'s `pipelineId` request path is gone too; response-echo `pipelineId` fields (which ASR pipeline actually served a session) are unaffected |
| `TranscriptionPipeline` local stages, `LOCAL_TRANSCRIPTION_ENABLED`, `DEFAULT_LOCAL_CONFIG` model pins | TASK-865 | R2 | R4 | — | removed (TASK-1006) |
| `audio.clientInference: { allow }` (the client-stage escape hatch, deprecated on arrival) | TASK-865 | R2 | R4 | — | removed (TASK-1006) |
| compat `V1SdkConfig.sttPipelineId` | TASK-865 | R2 | R4 | `V1SdkConfig.sttAgentSlug` | removed (TASK-1006) — moot: the `./compat` entry point itself was removed outright in TASK-1004 |
| `BatchTranscriptionOptions.pipelineId`, `FileTranscribeOptions.pipelineId` (`useBatchTranscription` / `BatchTranscriptionQueue` / `FileTranscriptionService`) | `FileTranscribeOptions.pipelineId` marked TASK-861/TASK-991 (`@deprecated`); `BatchTranscriptionOptions.pipelineId` was REQUIRED, not deprecated, until this ticket — `BatchTranscriptionQueue` refused to upload a file locally without one | R2 (file), none (batch) | R4 | `agentSlug`, or neither (the gateway resolves the tenant assignment cascade) | removed (TASK-1006, lane L-BATCH) — the last request-side surfaces still sending `pipelineId`; the local "no pipelineId" refusal in `BatchTranscriptionQueue.runItem` is gone, an item uploads regardless. Response-echo `TranscriptionJobResponse.pipelineId` (SDK type) is unaffected in kind but made optional — the gateway's response DTO (`packages/applications/src/services/stt/job/dto/job.response.ts`) never sent it |
| `@arcaai/vox-node`: `consultations.summaries.generate()`/`.generatePreSummary()` (synchronous), `SYNC_GENERATION_TIMEOUT_MS`, `GenerateSummaryOptions`; `CreateStreamSessionRequest.pipelineId` | TASK-946 / TASK-865 | R2 | R4 | `generateAsync()`/`generatePreSummaryAsync()` + `hope.jobs.waitFor()`; `agentSlug` | removed (TASK-1006) — the gateway routes behind the synchronous methods were retired in the same sweep (lane L-SUM) |
| `hope.admin.audioPipeline.*` (generated) | TASK-861 | R2 | R4 | `hope.admin.agent.*` (generated) | planned (the route markers it will pick up are in place; regeneration — `pnpm --filter @arcaai/vox-node gen:admin` with the other four artifacts — is owed post-merge, TASK-861 step 13) |
| `AgentSummaryResponse.protocols` (gateway), `AgentSummary.protocols` (`@arcaai/vox`, `@arcaai/vox-node`), `AGENT_PROTOCOLS`/`AgentProtocol` (`@arcaai/workflow-contract`) | TASK-983 (OD-6) | — | removed immediately, no window | `task` (an agent's own task already implies its transport; a NER agent's one-shot posture is enforced in `AgentController.invokeNer`, not read from this field) | removed — HOPE is pre-production, and the field was a static per-task constant (`SPEECH_TO_TEXT: ['http','socket']`, …) that no reader ever enforced (owner: "remove it if it does not take any effect"). Rows published before this ticket still carry `compiledConfig.protocols` in the database; nothing reads it, so the extra key is harmless and no migration is needed |
| `@arcaai/vox` `HighlightTransport` + `LoggingHighlightConfig` / `HighlightTransportConfig` (`logging.highlight`) | TASK-1071 (OD-4) | R5 | R7 | `logging.otel` with no `endpoint` — the gateway's first-party OTLP ingest `POST /api/v1/telemetry/v1/logs`, same credentials as the client | marked — `@deprecated TASK-1071` JSDoc on the class and both config types; the transport still works and logs ONE `console.warn` per page on first construction (`core/logger/deprecation.ts`). Reason: third-party SaaS egress from a PHI application. Removal also drops the optional `highlight.run` peer |
| `@arcaai/vox` `ClarityTransport` + `LoggingClarityConfig` / `ClarityTransportConfig` (`logging.clarity`) | TASK-1071 (OD-4) | R5 | R7 | none in the SDK — RUM is the host's choice (Grafana Faro is the documented option, OD-3) | marked — same one-time warning and JSDoc. Reason: DOM session replay to a vendor with no HIPAA BAA. Removal also drops the optional `@microsoft/clarity` peer |
| `@arcaai/vox` `LokiTransport` + `LoggingLokiConfig` / `LokiTransportConfig` (`logging.loki`, direct browser → Loki push) | TASK-1071 (OD-4) | R5 | R7 | `logging.otel` (gateway ingest, as above) | marked — same one-time warning and JSDoc. Reason: Loki has no public, CORS-enabled, authenticated ingest, so a browser push needs a credential in the page |
| `@arcaai/vox` `OTelTransportConfig.samplingRatio` | TASK-1071 | R5 | R7 | `sampleRatio` (`logging.otel.sampleRatio`, default `0.1`) | marked — still honoured when `sampleRatio` is unset; unlike before, it no longer drops `error`/`fatal` entries |
| `@arcaai/vox` behaviour: `logging.capture.globalErrors` defaulting to `true` | TASK-1071 (OD-5) | R5 | changed immediately | set `logging.capture.globalErrors: true` explicitly to keep capturing the host page's uncaught errors and unhandled rejections | **changed** — the default is now `false` (a library must not capture its host's errors unless asked). Not a deprecation window: a behaviour change, hence the minor bump of the SDK family |
| `@arcaai/vox` behaviour: `traceparent` derived from the logger's correlation id; `req_<n>_<ts>` request ids | TASK-1071 | R5 | changed immediately | `traceparent` from `propagation.inject` of a host-registered `@opentelemetry/api` (optional peer); UUIDv7 `X-Request-ID` per logical call, the gateway-echoed id on `AgenticError.context.requestId` | **changed** — without a host OTel API no `traceparent` is sent at all; `X-Correlation-ID` is unchanged |
| `POST admin/inference-engines/lm-studio/models/:identifier/unload` (gateway route, `LmStudioServingService.unload`, `UnloadLmStudioModelResponse`) and its generated `hope.admin.aiModel.unload()` | TASK-1089 | — | removed immediately, no window | `POST admin/model-residency/unload` (`hope.admin.modelResidency.unload`) — the one guarded path (in-flight, live-path reason, audited reason, cooldown checks); the legacy route skipped them and could empty the `hope-lmstudio` Service. No console caller since TASK-1080 C4 | removed 2026-10-21 |

## Seeds (deleted immediately — no production data)

| Item | Ticket |
|---|---|
| `14-pipeline-policy.ts`, `23a-realtime-transcription-agent{,.generated}.ts`, regen script + their seed tests — DONE; `06-stt.ts` pipeline half (`DEFAULT_ASR_PIPELINES`, the four per-tenant / Global sets, `seedAsrPipelines`, `switchDefaultSttPipelineToGgufTurbo`, `retireRetiredAsrPipelines`) + `seedTenantSttConfig` — DONE (step 11 follow-up, after the TASK-860 file split; `06-stt.ts` now seeds STT Global Settings only). The six seeded `TranscriptionJob` rows are re-keyed to `agentVersionId` (`09-consultation.ts`); `seed.test.ts`, `managed-asr-addon-posture.test.ts` (now asserts the SYSTEM-assigned ASR agent is self-hosted, fallbacks included) and `ai-model-registry-seed.test.ts` re-pointed; e2e `pipeline-template-governance` / `pipeline-clone-resync-cross-tenant` DELETED 2026-09-05 (they probed only the seeded template copies, so once those went they asserted nothing). The code they covered (`packages/applications/src/services/stt/pipeline`, its unit suites, and `apps/api/src/modules/pipeline/**`) was itself removed by TASK-1006 (2026-09-25) | TASK-861 |
| `16-ai-task-default.ts` (replaced by `16-ai-routing-policy.ts`), `18-ai-runtime-profile.ts`, `llm:sarvam` connection row — DONE; `19-tenant-tts-config.ts` + `tenant-tts-config-seed.test.ts` — DONE (TASK-888) | TASK-862 |
| 10 catalogue rows not in the owner's list; `RETIRED_AI_MODEL_SLUGS` ledger extended | TASK-860 |
| `21`, `23`, `24` workflow seeds — **removed 2026-09-08**, and REBUILT in `core.*` from scratch rather than migrated (owner directive TASK-930 D-8; TASK-893 Phase 3 superseded). The owner question this row recorded ("the consultation rule set `CR-*` keys on `consultation.*` types, so a `core.action` rewrite needs the rules retargeted first") is answered: `WF-CONS-*` is deleted and the clinical steps carry their classes in the action catalogue, so a rule written against a class still fires on a migrated node. Deleted with them: `07e-consultation-loop-defaults.ts`, `07g-consultation-legacy-context-schema.ts` and both regen scripts; the replacements are `07e-consultation-note-context-schema.ts` (the ONE trigger context schema), `28-workflow-library{,.generated}.ts` (Global + SYSTEM) and `29-arcaai-agents-and-workflows{,.generated}.ts` | TASK-864 → TASK-893 / TASK-930 |
