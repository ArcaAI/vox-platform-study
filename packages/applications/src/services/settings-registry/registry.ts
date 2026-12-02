// The assembled HOPE settings catalog.
//
// Feature modules contribute descriptor arrays; this is the single queryable
// registry, seeded with the verified, admin-controllable settings across the
// tiers (pipeline config, TTS BYO secrets, entitlements). Consumers include
// the catalog endpoint, server-side categories, and the generalized
// effective-config resolver.

import { AGENTIC_CONTEXT_SETTINGS } from './descriptors/agentic-context.descriptors';
import { AGENTIC_EVAL_SETTINGS } from './descriptors/agentic-eval.descriptors';
import { AGENTIC_FEWSHOT_SETTINGS } from './descriptors/agentic-fewshot.descriptors';
import { AI_READINESS_SETTINGS } from './descriptors/ai-readiness.descriptors';
import { VLLM_SETTINGS } from './descriptors/vllm.descriptors';
import { VLLM_PLACEMENT_SETTINGS } from './descriptors/vllm-placement.descriptors';
import { BATCH_TRANSCRIPTION_SETTINGS } from './descriptors/batch-transcription.descriptors';
import { BOOTSTRAP_ENV_SETTINGS } from './descriptors/bootstrap-env.descriptors';
import { REDIS_TOPOLOGY_SETTINGS } from './descriptors/redis-topology.descriptors';
import { GATEWAY_READINESS_SETTINGS } from './descriptors/gateway-readiness.descriptors';
import { CONSULTATION_APPOINTMENT_DAY_SETTINGS } from './descriptors/consultation-appointment-day.descriptors';
import { CONSULTATION_COMPLETION_TIMEOUT_SETTINGS } from './descriptors/consultation-completion.descriptors';
import { CONSULTATION_ATTACHMENTS_FEEDBACK_SETTINGS } from './descriptors/consultation-attachments-feedback.descriptors';
import { CONSULTATION_NOTE_COMPOSITION_SETTINGS } from './descriptors/consultation-note-composition.descriptors';
import { CONSULTATION_GATE_SETTINGS } from './descriptors/consultation-gates.descriptors';
import { CONSULTATION_LIFECYCLE_SETTINGS } from './descriptors/consultation-lifecycle.descriptors';
import { CONSULTATION_LIVE_SETTINGS } from './descriptors/consultation-live.descriptors';
import { CONSULTATION_NOTE_REQUEST_SETTINGS } from './descriptors/consultation-note-request.descriptors';
import { CONSULTATION_SUMMARY_TRIGGER_SETTINGS } from './descriptors/consultation-summary-trigger.descriptors';
import {
  CONSULTATION_OUTPUT_LANGUAGE_GUARD_SETTINGS,
  CONSULTATION_OUTPUT_LANGUAGE_SETTINGS,
} from './descriptors/consultation-output-language.descriptors';
import { CONSULTATION_PRE_SUMMARY_SETTINGS } from './descriptors/consultation-presummary.descriptors';
import { CONSULTATION_REALTIME_SETTINGS } from './descriptors/consultation-realtime.descriptors';
import { ENTITLEMENT_SETTINGS } from './descriptors/entitlements.descriptors';
import { FEATURE_AVAILABILITY_SETTINGS } from './descriptors/feature-availability.descriptors';
import { ACTION_CONFIRMATION_SETTINGS } from './descriptors/action-confirmation.descriptors';
import { AUTH_IMPERSONATION_SETTINGS } from './descriptors/auth-impersonation.descriptors';
import { GUARDRAIL_JUDGE_SETTINGS } from './descriptors/guardrail-judge.descriptors';
import { HARNESS_LOOP_SETTINGS } from './descriptors/harness-loop.descriptors';
import { HARNESS_CLAIM_CHECK_MIN_BYTES, HARNESS_SENSOR_SETTINGS } from './descriptors/harness-sensor.descriptors';
import { HARNESS_JUDGE_SETTINGS } from './descriptors/harness-judge.descriptors';
import { LM_STUDIO_SERVING_SETTINGS } from './descriptors/lmstudio-serving.descriptors';
import { MODEL_RESIDENCY_SETTINGS } from './descriptors/model-residency.descriptors';
import { TEXT_REASONING_SETTINGS } from './descriptors/text-reasoning.descriptors';
import { MCP_EGRESS_SETTINGS } from './descriptors/mcp-egress.descriptors';
import { INFERENCE_EGRESS_SETTINGS } from './descriptors/inference-egress.descriptors';
import { INFERENCE_RETRY_SETTINGS } from './descriptors/inference-retry.descriptors';
import { PLATFORM_DEFAULTS_SETTINGS } from './descriptors/platform-defaults.descriptors';
import { INFERENCE_HEALTH_SETTINGS } from './descriptors/inference-health.descriptors';
import { METERING_COMPUTE_SETTINGS } from './descriptors/metering-compute.descriptors';
import { METERING_STORAGE_SETTINGS } from './descriptors/metering-storage.descriptors';
import { METERING_SETTINGS } from './descriptors/metering.descriptors';
import { PHI_REDACTION_SETTINGS } from './descriptors/phi-redaction.descriptors';
import {
  LOG_LEVELS_SETTING,
  PLATFORM_KNOB_SETTINGS,
  RATE_LIMIT_LOCKOUT_SETTINGS,
  RATE_LIMIT_PRINCIPAL_SETTINGS,
  RATE_LIMIT_TIER_SETTINGS,
} from './descriptors/platform-knobs.descriptors';
import { GOVERNED_PROMPT_BACKFILL_SETTINGS } from './descriptors/governed-prompt-backfill.descriptors';
import { PLATFORM_OPS_SETTINGS } from './descriptors/platform-ops.descriptors';
import { PLATFORM_SECRET_SETTINGS } from './descriptors/platform-secrets.descriptors';
import { SECURITY_POLICY_SETTINGS } from './descriptors/security-policy.descriptors';
import { HARNESS_CLAIM_CHECK_ENABLED, MODEL_PUBLISHER_STAGING_SETTINGS, SERVICE_RUNTIME_SETTINGS } from './descriptors/service-runtime.descriptors';
import { TEXT_PROVIDER_CONNECTION_SETTINGS } from './descriptors/text-provider-connections.descriptors';
import { TEXT_GENERATION_SETTINGS, TEXT_STREAMING_GATEWAY_SETTINGS } from './descriptors/text-generation.descriptors';
import { TEXT_GUARDRAIL_POLICY_SETTINGS } from './descriptors/text-guardrail-policy.descriptors';
import { STORAGE_SETTINGS } from './descriptors/storage.descriptors';
import { TENANT_STORAGE_LIFECYCLE_SETTINGS } from './descriptors/tenant-storage-lifecycle.descriptors';
import { TENANT_CHECKPOINT_SETTINGS } from './descriptors/tenant-checkpoint.descriptors';
import { COMPOSED_PROMPTS_SETTINGS } from './descriptors/composed-prompts.descriptors';
import { RECORDINGS_SETTINGS } from './descriptors/recordings.descriptors';
import { WORKFLOW_RUNS_SETTINGS } from './descriptors/workflow-runs.descriptors';
import { MEDIA_UPLOAD_SETTINGS } from './descriptors/media-upload.descriptors';
import { WORKFLOW_DEFINITION_SETTINGS } from './descriptors/workflow-definitions.descriptors';
import { STT_GATEWAY_SETTINGS } from './descriptors/stt-gateway.descriptors';
import { STT_STREAMING_TEARDOWN_SETTINGS } from './descriptors/stt-streaming-teardown.descriptors';
import { STT_RUNTIME_SETTINGS } from './descriptors/stt-runtime.descriptors';
import { STT_CAPTURE_GROUP_SETTINGS } from './descriptors/stt-capture-group.descriptors';
import { TTS_RUNTIME_SETTINGS } from './descriptors/tts-runtime.descriptors';
import { TRAINING_CAPTURE_SETTINGS } from './descriptors/training-capture.descriptors';
import { GATE_EDIT_EXEMPLAR_CAPTURE_SETTINGS } from './descriptors/gate-edit-exemplar-capture.descriptors';
import { USER_IDENTITY_SETTINGS } from './descriptors/user-identity.descriptors';
import { DNA_REGEN_SETTINGS } from './descriptors/dna-regeneration.descriptors';
import { DNA_STYLE_SETTINGS } from './descriptors/dna-style-measurement.descriptors';
import { CONSOLE_PUBLIC_URL_SETTINGS } from './descriptors/console-public-url.descriptors';
import { NOTIFICATION_SETTINGS } from './descriptors/notifications.descriptors';
import { SettingsRegistry } from './settings-registry';

export const HOPE_SETTINGS_REGISTRY: SettingsRegistry = new SettingsRegistry().registerAll([
  // The five `pipeline.*` toggles were here. TASK-882 retired `PipelinePolicy`: three were dead,
  // `autoSummaryEnabled` is the workflow generation node's `enabled`, and `dnaStyleEnabled` split
  // into the `agent.dna_style` node (tenant) and a `UserSettings` preference (doctor).
  // Platform storage default: SYSTEM TenantStorageConfig row + Vault kv-v2.
  ...STORAGE_SETTINGS,
  // TASK-1034 — weekly, feedback-gated DNA writing-style regeneration (tenant-overridable).
  ...DNA_REGEN_SETTINGS,
  ...DNA_STYLE_SETTINGS,
  // TASK-1056 — admin-console public origin for out-of-console links (tenant → SYSTEM).
  ...CONSOLE_PUBLIC_URL_SETTINGS,
  // TASK-1104 — the clinician notification inbox (note-ready producer switch + retention window).
  ...NOTIFICATION_SETTINGS,
  // TASK-1025 — deleted-tenant bucket retention + purge schedule.
  ...TENANT_STORAGE_LIFECYCLE_SETTINGS,
  ...TENANT_CHECKPOINT_SETTINGS,
  // TASK-1057 — platform-only policy for every reason / evidence / typed-confirmation prompt.
  ...ACTION_CONFIRMATION_SETTINGS,
  ...AUTH_IMPERSONATION_SETTINGS,
  // Composed-prompt incident records (OD-9) — retention of the encrypted per-call prompt copy.
  ...COMPOSED_PROMPTS_SETTINGS,
  // TASK-1153 — how long stored session audio is kept.
  ...RECORDINGS_SETTINGS,
  // TASK-1038 — run event/result retention and the delivery plane's tuning knobs.
  ...WORKFLOW_RUNS_SETTINGS,
  // TASK-1038 (F1) — `POST /media` size ceilings (attachment / audio).
  ...MEDIA_UPLOAD_SETTINGS,
  // TASK-1036 — the compiler's data-contract release switch (`workflows.emitDataContract`).
  ...WORKFLOW_DEFINITION_SETTINGS,
  // `TTS_SETTINGS` was spread here — one key, `tts.defaultVoiceEn`. TASK-879
  // deleted the file: a tenant's default voice is `Agent.parameters.voice` on the
  // TEXT_TO_SPEECH agent the assignment cascade selects, and the gateway pushes it
  // in the resolved spec on every synthesis request. There is no per-tenant tts
  // settings surface left; what a tenant owns is its agent and its BYO connection
  // row.
  //
  // tts PLATFORM knobs — four process-level settings on the pull route. The model
  // ids, mirrors, artifacts, voices, vendor endpoints, regions, timeouts and
  // engine enable-flags that used to be here moved to the AiModel /
  // AiProviderConnection / Agent rows that own them (TASK-879). The two cloud
  // credentials appear in NEITHER: they have no env path at all by construction.
  ...TTS_RUNTIME_SETTINGS,
  // `STT_FALLBACK_SETTINGS` was spread here — the per-tenant fallback pipeline
  // pointer plus three BYO provider credentials. TASK-872 deleted the file: the
  // credentials are owned end to end by `TenantSttConfigService` (its own DTOs,
  // its own Vault-Transit column) and the settings write lane refuses a
  // `db-secret` tier, while the three `stt.fallback.*` knobs are read from
  // `TenantSttConfig` by that same service and never through this registry.
  // Batch (pre-recorded file) upload ceilings — recordings per batch, minutes
  // per recording, size, in-flight jobs per user.
  ...BATCH_TRANSCRIPTION_SETTINGS,
  ...ENTITLEMENT_SETTINGS,
  // Outbox-drain schedule (handoff) + the
  // TenantUsageMeter reconcile-sweep kill-switch + its seed-time-only default.
  ...METERING_SETTINGS,
  // TASK-959 — which DEVICE each self-hosted LLM server runs on, which is what
  // decides whether a call's occupancy seconds are metered as GPU_SECOND or
  // CPU_SECOND. Its own file, and NOT part of the family above: every key there
  // is `globalOnly` platform plumbing at `maxScope: 'system'`, while this one is
  // tenant-overridable and deliberately tenant-visible — a tenant that brings
  // its own self-hosted server is the only party who knows its hardware.
  ...METERING_COMPUTE_SETTINGS,
  // TASK-959 §5.2 — the nightly storage snapshot's schedule and master switch.
  // Its own file, and NOT part of the family above, for one reason: those
  // sweeps persist figures a live aggregate can recompute and therefore
  // default OFF, while a storage LEVEL is observable only on the day it is
  // taken — so this one defaults ON. See the descriptor file's header.
  ...METERING_STORAGE_SETTINGS,
  // AI task-model defaults (guardrail/NLP/TEXT).
  // `GUARDRAIL_POLICY_SETTINGS` (13 `guardrail.policy.*` keys) was here. Every
  // one was UNREAD — nothing on any path resolved them — so they were removed
  // by TASK-872 rather than left as a control surface an admin could set with
  // no effect. Their CONCEPTS are not lost: the four thresholds and the four
  // label taxonomies belong to the MODEL that produces the scores, so they ride
  // `AiModel._metadata` (`policy` / `labelTaxonomy`) and are resolved by the
  // same cascade that chose the model — a threshold calibrated for one
  // checkpoint is meaningless against another. The two judge hyper-parameters
  // and the judge timeout got their homes in wave 2 (TASK-878): the two
  // hyper-parameters are MODEL-COUPLED and ride `AiModel._metadata.policy`
  // (fail-closed, resolved by the cascade that chose the model), and the timeout
  // is the platform-scope peer-call budget below.
  ...GUARDRAIL_JUDGE_SETTINGS,
  // `consultation.visitTypes` was here. TASK-882 retired it: there are no tenant-managed
  // conditions (owner #6); the two visit types are platform data derived from the parent link,
  // and the `(task, visitType) -> prompt` binding is replaced by `Agent.tags` (TASK-884).
  // agentic context-management strategy knobs.
  ...AGENTIC_CONTEXT_SETTINGS,
  // agentic eval promotion-gate mode (block | warn | off).
  ...AGENTIC_EVAL_SETTINGS,
  // `agentic.revisit.carryForwardEnabled` was here. TASK-882 moved the decision onto the
  // assigned graph (`carryForward` on the prompt-composition / agent node).
  // Few-shot exemplar curation gate (default off).
  ...AGENTIC_FEWSHOT_SETTINGS,
  // The formerly orphaned platform-ops keys (rate limiting, audit
  // retention, agent-trajectory retention). Registered at their CURRENT runtime
  // defaults, so cataloging them changes no behaviour.
  ...PLATFORM_OPS_SETTINGS,
  // TASK-1079 r17 — the governed-prompt backfill's throttle and live-path priority.
  ...GOVERNED_PROMPT_BACKFILL_SETTINGS,
  // Stt-v2/nlp service-runtime knobs, consumed over the internal
  // effective-config route. Registered at their current Python defaults, so
  // cataloging them changes no behaviour.
  ...SERVICE_RUNTIME_SETTINGS,
  // The harness worker's Temporal-history protection. Still `env` (its reader is
  // pydantic-settings inside the worker), re-categorised out of the dissolved
  // "Feature Flags" bucket — see the descriptor.
  HARNESS_CLAIM_CHECK_ENABLED,
  // The model-publisher worker's staging path and budget. `env`, but beyond the
  // bootstrap floor — see the descriptor.
  ...MODEL_PUBLISHER_STAGING_SETTINGS,
  // The rest of stt's runtime tuning — VAD, streaming geometry and timeouts,
  // transcription chunking, punctuation, semantic endpointing, worker/threading
  // and the non-secret halves of the cloud engine connections. All were
  // environment variables until lane C; every `default` is transcribed
  // verbatim from the Python field it replaces, so registering them changes no
  // behaviour and needs no seeded rows.
  ...STT_RUNTIME_SETTINGS,
  // TASK-944 — the GATEWAY's own budget for opening an stt streaming session.
  // Deliberately not part of the family above: that one is `consumedBy: ['stt']`
  // and travels the pull route to the Python process, while this is read by the
  // gateway about its own outbound hop and `apps/stt` never sees it.
  ...STT_GATEWAY_SETTINGS,
  // TASK-1184 W12 (F-E14-8) — the gateway's budget for tearing an stt streaming session down.
  ...STT_STREAMING_TEARDOWN_SETTINGS,
  // Gateway-side PHI-redaction call budget (companion to the guardrail-side
  // chunk budget in SERVICE_RUNTIME_SETTINGS). Registered at the redactor's own
  // code default, so cataloging it changes no behaviour.
  ...PHI_REDACTION_SETTINGS,
  // TEXT cloud-provider (openai/anthropic/vertex) platform CONNECTION config —
  // tier `env`, read by apps/text. Registered at their config.py defaults, so
  // cataloging them changes no behaviour.
  ...TEXT_PROVIDER_CONNECTION_SETTINGS,
  // TEXT's per-tenant moderation policy — the PUSH half of the guardrail
  // posture. Deliberately NOT `consumedBy`: it varies by tenant, so it travels
  // per-request injection, never the platform-scope pull snapshot (D-1).
  ...TEXT_GUARDRAIL_POLICY_SETTINGS,
  // TEXT's platform generation profile (temperature/maxTokens/topP, plus the
  // TASK-1001 frequency/presence penalties at their neutral 0), registered
  // verbatim at `GENERATION_FLOOR`, so cataloging them changes no behaviour.
  ...TEXT_GENERATION_SETTINGS,
  // TASK-1184 W8 F6 — the gateway's idle-read budget on the text SSE relay. Read by the gateway
  // about its own hop, so not `consumedBy` and not part of the pulled family above.
  ...TEXT_STREAMING_GATEWAY_SETTINGS,
  // TASK-1184 W10b (F-E6-3) — how long the stream-ticket store may be down before the gateway is unready.
  ...GATEWAY_READINESS_SETTINGS,

  // ── Taxonomy coverage ────────────────────────────────────────────────────
  // Platform secrets (Vault kv-v2). Every one is `failMode: 'closed'`, enforced
  // by `SettingsRegistry.register`.
  ...PLATFORM_SECRET_SETTINGS,
  // The bootstrap floor: the variables required to REACH the database or
  // AUTHENTICATE to Vault. Not admin-editable (`editableBy: 'none'`) — declared
  // so the catalog is complete and the schema generator can emit the per-deployable schema.
  ...BOOTSTRAP_ENV_SETTINGS,
  // TASK-1184 W1 — Redis topology (sentinel/cluster), env tier beyond the floor.
  ...REDIS_TOPOLOGY_SETTINGS,
  // Operational knobs still read from env, carrying `targetTier: 'global-kv'`.
  ...PLATFORM_KNOB_SETTINGS,
  // TASK-1180 TS-1 — per-logger log levels (never env-sourced, so not in the seeded list above).
  LOG_LEVELS_SETTING,
  // Rate-limit TIER policy — genuinely `global-kv` today (RateLimitSettingsService
  // already resolves them from GlobalSetting); they were simply never cataloged.
  ...RATE_LIMIT_TIER_SETTINGS,
  // The per-principal lane (TASK-993 OD-2) — level two of the two-level
  // bucketing model, resolved by the same service from the same cache.
  ...RATE_LIMIT_PRINCIPAL_SETTINGS,
  // What a BREACH costs (TASK-993 D-2). Beside the two above because it is the
  // third axis of the same policy: how many (tier), per whom (principal), and
  // for how long after overshooting (this).
  ...RATE_LIMIT_LOCKOUT_SETTINGS,
  // Feature availability — the ONE surface a platform admin uses to decide
  // which features exist, per tenant (TASK-932 R-8). Replaces
  // `FEATURE_FLAG_SETTINGS`, whose file is deleted: the four console visibility
  // gates are new, three of its five keys migrated from `env` to `global-kv`
  // with their readers, and `harness.claimCheck.enabled` was never a feature at
  // all — it is a Python worker knob and now sits with the service runtime.
  ...FEATURE_AVAILABILITY_SETTINGS,
  // Credential policy — password complexity/rotation (readers already existed
  // and already preferred the stored row; they were simply never cataloged, so
  // no admin could reach them) and the issued-secret strength policy behind
  // service-account client secrets and API keys.
  ...SECURITY_POLICY_SETTINGS,
  // SSRF egress allow-list for tenant-authored `McpServer.baseUrl`.
  // Sits beside the credential policy for the same reason: it is a floor the
  // PLATFORM owes every tenant, against a party that is now the tenant itself.
  ...MCP_EGRESS_SETTINGS,
  // TASK-1150 — the per-tenant private-endpoint allow-list for tenant self-hosted inference.
  ...INFERENCE_EGRESS_SETTINGS,
  ...INFERENCE_RETRY_SETTINGS,
  // TASK-1168 (OD-2) — whether the platform default may serve a tenant, tenant-wide and per task.
  ...PLATFORM_DEFAULTS_SETTINGS,
  ...INFERENCE_HEALTH_SETTINGS,

  // ── Configuration-tier compliance ────────────────────────────────────────
  // The two consultation-pipeline `@OnEvent(ContextAdded)` kill-switches,
  // MIGRATED off `process.env` in the same commit (so `tier` is already
  // `global-kv`, with no `targetTier` pending). NOTE: `consultation.ocr.enabled`
  // carries a deliberate BEHAVIOUR CHANGE — `OCR_ENABLED` defaulted ON, and a
  // kill-switch must default OFF.
  ...CONSULTATION_GATE_SETTINGS,
  ...CONSULTATION_ATTACHMENTS_FEEDBACK_SETTINGS,
  ...CONSULTATION_NOTE_COMPOSITION_SETTINGS,
  // TASK-891 B1 — the realtime scribe's own runtime budget. `LIVE_DOC_TEXT_TIMEOUT_MS`
  // was a raw env read whose hard-coded 20 s default sat below the measured p50 of the
  // generation it bounded, so every realtime flush timed out.
  ...CONSULTATION_REALTIME_SETTINGS,
  // TASK-982 §3.4.5 — the warm-start pre-summary's bounded retry (not the realtime flush lane
  // above; `LivePreSummaryAdapter` runs once, at recording start).
  ...CONSULTATION_PRE_SUMMARY_SETTINGS,
  // TASK-1001 (owner decision 2026-09-23) — the platform-default language every native note is
  // WRITTEN in when the tenant's output-language policy fragment states none. Never derived from
  // the consultation's declared (source) language.
  ...CONSULTATION_OUTPUT_LANGUAGE_SETTINGS,
  // TASK-1181 — the note output-language guard `apps/text` runs on every note-writing generation.
  ...CONSULTATION_OUTPUT_LANGUAGE_GUARD_SETTINGS,
  // TASK-1001 wave 6 (owner decision 2026-09-23) — minutes a consultation that is ready to complete
  // (recording stopped, final note generated) waits for the clinician's approval before it is closed
  // unsigned. Tenant-editable; the platform value is the fallback. Enforced by the harness clinician gate.
  ...CONSULTATION_COMPLETION_TIMEOUT_SETTINGS,
  // TASK-1020 (OD-8) — the IANA zone a consultation DAY is read in: `open`'s default
  // appointmentDate, and the day same-day visits are matched and chained on. Tenant → SYSTEM; UTC default.
  ...CONSULTATION_APPOINTMENT_DAY_SETTINGS,
  // TASK-1045 — the one auto-close policy (idle | daily), reopen of a completed consultation, and the stop's
  // final-transcript wait. Replaces the open / review / session / completion clocks above.
  ...CONSULTATION_LIFECYCLE_SETTINGS,
  // TASK-1143 (OD-6) — when the live monitor calls a recording session silent. Tenant → SYSTEM; 3 minutes default.
  ...CONSULTATION_LIVE_SETTINGS,
  // BUG-412 (OD-1) — how long a Generate sent before the stop's session final waits for it.
  ...CONSULTATION_NOTE_REQUEST_SETTINGS,
  // TASK-1101 (OD-1) — whether a stop writes the note (`auto_on_stop`) or the note waits for a request (`manual`, default).
  ...CONSULTATION_SUMMARY_TRIGGER_SETTINGS,
  // `consultation.endpoint.actions` was here. TASK-882 moved the stage onto the assigned graph
  // (endpoint nodes, presence + `enabled`, in edge order).

  // ── Consultation-loop lifecycle bounds ───────────────────────────────────
  // The loop's IDLE bound. A tuning knob rather than a kill-switch, and PINNED
  // at workflow start rather than re-read per signal — see the descriptor.
  ...HARNESS_LOOP_SETTINGS,

  // ── Clinical-assurance gate thresholds ────────────────────
  // The PLATFORM defaults for the harness sensor gates, served on the pull route.
  // The per-tenant lane is `HarnessPolicy` (PUSH), not an override here — see the
  // descriptor file for why the split falls that way (D-1).
  ...HARNESS_SENSOR_SETTINGS,
  HARNESS_CLAIM_CHECK_MIN_BYTES,

  // ── Judge reasoning posture ──────────────────────────────────────────────
  // TASK-968 — the two levers that decide how hard the assurance judge thinks,
  // moved off `HARNESS_JUDGE_*` env and defaulted OFF. The wire lever is NOT
  // eval-only: it rides every judge call, the live inferential pass included.
  ...HARNESS_JUDGE_SETTINGS,

  // ── Default reasoning posture for the TEXT plane ─────────────────────────
  // TASK-968 — the SECOND tier of the reasoning cascade. An agent that authored
  // no posture used to resolve to the ENGINE's default; it now resolves here.
  // Fills absence only: an agent with an opinion still wins outright.
  ...TEXT_REASONING_SETTINGS,

  // ── Context-schema user identity ─────────────────────────────────────────
  // TASK-950 D-9 — whether HOPE may provision a tenant user for an unrecognised
  // staff id, and the role + department it is given. CONFIGURATION, not schema
  // content: a schema version is CLONED from SYSTEM into every tenant, so a
  // department id could never ride inside it. Tenant → SYSTEM, like every other
  // per-tenant knob.
  ...USER_IDENTITY_SETTINGS,

  // ── Inference readiness ──────────────────────────────────────────────────
  // The readiness sweep's three knobs plus the two `modelRegistry.inventory.*`
  // keys the inventory cron has read since TASK-860 with no descriptor behind
  // them. Registering them is what makes them reachable from an admin surface —
  // there is no per-key allow-list anywhere else.
  ...AI_READINESS_SETTINGS,

  // ── Training capture ─────────────────────────────────────────────────────
  // TASK-972 Lane 2 (OD-4) — the TENANT half of the gate-edit training-capture
  // gate; the clinician's own half is a `UserSettings` row. Appended LAST on
  // purpose: a sibling lane appending its own block conflicts here trivially
  // rather than by re-indenting the whole array.
  ...TRAINING_CAPTURE_SETTINGS,
  ...GATE_EDIT_EXEMPLAR_CAPTURE_SETTINGS,

  // ── LM Studio serving control ────────────────────────────────────────────
  // TASK-996 Phase 2b (owner decision D-7) — the PLATFORM tier of the serving
  // profile: the context window and decode slots a model is LOADED with, flash
  // attention, KV-cache quantization, the default GPU split strategy, and the
  // two JIT defaults (D-4) that govern the models NOT in `LMS_LOAD` — today the
  // guardrail LLM. All of it is `LMS_*` env on the Deployment right now, so
  // every change is a manifest edit plus a pod restart; registering these is
  // what makes them reachable without one. The PER-MODEL half lives on
  // `AiModel._metadata.serving`, because "this model on that GPU" is a
  // statement about a model and no flat key can express it.
  ...LM_STUDIO_SERVING_SETTINGS,

  // ── Model residency control ──────────────────────────────────────────────
  // TASK-1005 §5.2 — the residency controller's SYSTEM knobs (shadow/enforce,
  // headroom, anti-thrash floors, WARM promotion hysteresis, admission wait)
  // and `stt.warmDefaultAsrOnBoot`, which STT has read off its effective-config
  // pull since TASK-985 with no descriptor behind it.
  ...MODEL_RESIDENCY_SETTINGS,

  // ── vLLM inference service ───────────────────────────────────────────────
  // TASK-1021 (C-4) — `apps/vllm`'s GPU pools and truncation-heuristic knobs, served on its
  // effective-config pull. They replace TASK-1010's `asrVllm.*` family; engine SIZING moved to the
  // model row (`AiModel._metadata.serving`). Platform-only: a pool is a GPU slice every tenant
  // shares. No model selection here — the model arrives per request in the agent-resolved spec.
  ...VLLM_SETTINGS,
  // TASK-1165 — gateway-only: per-card headroom, the GPU placement and where it is committed.
  ...VLLM_PLACEMENT_SETTINGS,

  // ── Multi-microphone capture groups ──────────────────────────────────────
  // TASK-1100 — group size, the speaker-role display labels (OD-3), cross-mic duplicate removal
  // and the client capture-clock skew bound (OD-6). Gateway-read; never on the pull route.
  ...STT_CAPTURE_GROUP_SETTINGS,
]);

// TASK-969 WS-1 — the one CROSS-descriptor invariant, run once the whole catalog
// exists. `register()` sees a single descriptor at a time, so it cannot check
// that `text.guardrailPolicy.includeReasoning`'s declared platform tier
// (`text.externalGuardrail.includeReasoning`) exists and agrees with it on
// maxScope / dataType / globalOnly. Run HERE it throws at MODULE LOAD, so a
// mispaired declaration can never reach a request — it cannot even boot the
// gateway. A separate STATEMENT rather than a chained call deliberately: the
// registry is already exported as this const, and chaining would re-indent the
// whole two-hundred-line array for no gain.
// See `SettingsRegistry.assertPlatformTierPairs`.
HOPE_SETTINGS_REGISTRY.assertPlatformTierPairs();
