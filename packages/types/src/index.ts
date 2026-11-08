/**
 * @arcaai/types
 * Shared TypeScript type definitions for ArcaAI / HOPE application
 */

export * from './meeting.js';
export * from './audio.js';
export * from './transcription.js';
export * from './diarization.js';
export * from './llm.js';
export * from './common.js';
export * from './storage.js';
export * from './cloud-storage.js';
export * from './voice-recognition.js';
export * from './speaker-mapping.js';
export * from './vad.js';
export * from './model-management.js';
export * from './stepper.js';

// TASK-863 — the resolved-agent contract (gateway ↔ harness ↔ SDK).
export * from './agent.js';

// TASK-861 — the gateway-resolved ASR runtime contract (gateway → apps/stt), replacing AsrPipeline.configYaml.
export * from './asr-spec.js';
export * from './asr-degradation.js';
// BUG-066 — the live-transcription reconnect policy shape and its bounds, shared by the gateway and both SDKs.
export * from './stt-reconnect-policy.js';

// TASK-934 — the per-model ASR decode profile (`AiModel._metadata.asr`) the spec builder folds in.
export * from './asr-model-profile.js';

// TASK-996 — the per-model LM Studio serving profile (`AiModel._metadata.serving`): the context
// window and decode slots the engine is LOADED with, flash attention, KV-cache quantization, and
// per-model GPU assignment.
export * from './lmstudio-serving-profile.js';

// TASK-879 — the gateway-resolved TTS runtime contract (gateway → apps/tts), replacing the TenantTtsConfig fold.
export * from './tts-spec.js';
export * from './inference-retry.js';

// TASK-1021 — the gateway-resolved engine-build contract for one `AiModel` row (gateway → apps/vllm).
export * from './serving-spec.js';

// TASK-1023 — the model-registry contract (bucket + mount, access, publisher jobs, local-path registration).
export * from './model-registry.js';

// The consultation-context contract: open refusal codes and the governing-run summary shape,
// shared by the gateway, both SDKs, and codegen.
export * from './consultation-context.js';

// API-key scope presets — the console's "Purpose" radio cards and the seed's day-1 scope set.
export * from './api-key-presets.js';

// The LLM egress wire contract (`apps/text` `/generate`): provider locality, known PHI, the
// internal medical-judge exemption and the response's `egress` report.
export * from './llm-egress.js';

// Consultation lifecycle vocabulary: seven-value status + processing marker, lifecycle events,
// capture/stop results, feedback, attachments and the activity (history) read model.
export * from './consultation-lifecycle.js';

// TASK-1143 — the admin read plane behind the consultation session detail.
export * from './consultation-admin-read.js';

// TASK-1143 — the tenant live monitor: active list and state-only change stream.
export * from './consultation-live.js';
export * from './citation-labels.js';

// TASK-1057 — action confirmations: catalogue of reason / evidence / typed-confirmation prompts and their platform policy.
export * from './action-confirmations.js';

// TASK-1050 — the guardrail contract: check/decision vocabulary and correlation headers, the
// `GuardrailNotice` v1 client message, the `internal/guardrail/evaluations` record, hold / resume /
// one-action approve, tenant policy v2 (normalizer + field guard), the judge-prompt template, and the
// judge-model capability declaration (`AiModel._metadata.judge`).
export * from './guardrail-vocabulary.js';
export * from './guardrail-notice.js';
export * from './guardrail-evaluation.js';
export * from './guardrail-hold.js';
export * from './guardrail-policy.js';
export * from './guardrail-judge-template.js';
export * from './guardrail-judge-model.js';

// TASK-1102 — tiered personalization: tier vocabulary, error codes, resolution read models.
export * from './personalization.js';

// TASK-1100 — multi-microphone capture groups: the SpeakerRole protocol enum, mic-id grammar, the
// in-band clock frame, transcript capture fields and the capture-group error codes.
export * from './speaker-role.js';

// TASK-1166 — the self-hosted provider TYPES (ollama, lm-studio, hope-vllm, hope-llama-cpp, custom) and
// the engine provider ids every TS list derives from.
export * from './ai-provider-types.js';
