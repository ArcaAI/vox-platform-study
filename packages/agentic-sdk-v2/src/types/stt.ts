/**
 * @arcaai/vox - STT Types
 *
 * Type definitions for the stt backend integration:
 * - Streaming session management (REST + WebSocket)
 * - Transcription job lifecycle
 * - ASR pipeline configuration
 * - AI model catalog
 *
 * These types align with backend DTOs from:
 * - apps/api/src/modules/stt/dto/
 * - packages/applications/src/services/stt/
 * - packages/domains/src/enums/generated/
 *
 * @see SDK-206 Gap Analysis — Layer 0 Foundation
 */

import type { AsrCriticalTermFlag, AsrSessionWarning, CaptureTranscriptFields, SttClockFrame, SttReconnectPolicyShape } from '@arcaai/types';
import type { LanguageModeId, LanguageResolution } from './language';

/**
 * A runtime degradation reported mid-session by the STT service: a `status` frame with
 * `status: 'degraded'` (reason ∈ `ASR_RUNTIME_DEGRADED_REASONS` of `@arcaai/types`) or
 * `status: 'denoise_degraded'`. De-duplicated by `reason` in the store.
 */
export interface AsrDegradation {
  reason: string;
  /** Epoch ms the SDK received the frame. */
  at: number;
  detail?: string;
}

// =============================================================================
// Enums (mirroring packages/domains/src/enums/generated/)
// =============================================================================

/**
 * Transcription job type
 * @see packages/domains/src/enums/generated/TranscriptionJobType.ts
 */
export enum TranscriptionJobType {
  BATCH = 'BATCH',
  STREAMING = 'STREAMING',
}

/**
 * Transcription job status
 * @see packages/domains/src/enums/generated/TranscriptionJobStatus.ts
 */
export enum TranscriptionJobStatus {
  QUEUED = 'QUEUED',
  PROCESSING = 'PROCESSING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  CANCELLED = 'CANCELLED',
  DEAD = 'DEAD',
}

/**
 * AI model download status
 * @see packages/domains/src/enums/generated/AiModelDownloadStatus.ts
 */
export enum AiModelDownloadStatus {
  NOT_DOWNLOADED = 'NOT_DOWNLOADED',
  DOWNLOADING = 'DOWNLOADING',
  DOWNLOADED = 'DOWNLOADED',
  DOWNLOAD_FAILED = 'DOWNLOAD_FAILED',
}

/**
 * Resource status (shared across pipelines, models, etc.)
 * @see packages/domains/src/enums/generated/ResourceStatusType.ts
 */
export enum ResourceStatus {
  ENABLED = 'ENABLED',
  DISABLED = 'DISABLED',
  ARCHIVED = 'ARCHIVED',
  DELETED = 'DELETED',
}

// =============================================================================
// Streaming Session Types
// =============================================================================

/**
 * Request body for creating a streaming session.
 *
 * @see POST /api/v1/transcription-jobs/stream/session
 * @see apps/api/src/modules/stt/dto/create-streaming-session.request.ts
 */
export interface CreateStreamingSessionRequest {
  /**
   * Slug of the published ASR Agent (task `SPEECH_TO_TEXT`) that should
   * transcribe this session (TASK-865). Optional: absent ⇒ the gateway
   * resolves one in order — if `consultationId` is present, the speech-to-text
   * agent named in that consultation's governing workflow; otherwise the
   * tenant admin's assignment (department first, then tenant default).
   */
  agentSlug?: string;
  /** Optional consultation to link the session to */
  consultationId?: string;
  /**
   * Bind the session to a published workflow instead of a consultation (TASK-1042), so it can
   * feed a standalone run (`useRunAudio`). Mutually exclusive with `consultationId` (both → 400
   * `STREAM_SESSION_TARGET_CONFLICT`). With no `agentSlug` the ASR agent is the workflow's own
   * STT node (`agentSource: 'workflow'`).
   */
  workflowSlug?: string;
  /** Audio sample rate in Hz (8000-48000, default: 16000) */
  sampleRate?: number;
  /** ISO 639-1 language code (e.g., "en", "th") */
  language?: string;
  /**
   * End-user language mode id, e.g. `"en"`, `"ml"`, `"ml-en"`
   * (Malayalam+English code-switch), `"auto"`. POSTed verbatim to the gateway
   * (`languageMode`), which forwards it to STT. STT resolves it against the
   * session engine and returns 422 when no configured engine can serve it at
   * all — a mode the engine can only approximate is applied and reported
   * `degraded: true` on {@link StreamingSessionResponse.languageResolution}
   * instead. Takes precedence over `language`. Selectable modes come from
   * `GET /audio/transcription-jobs/language-modes` (see {@link LanguageMode}).
   */
  languageMode?: LanguageModeId;
  /**
   * Pre-start STT engine selection. Default `'primary'`. POSTed
   * verbatim (camelCase `startOn`) to the gateway; `'fallback'` opens the
   * session on the tenant-admin default provider. Fail-closed on the gateway
   * (409) when no fallback is configured.
   */
  startOn?: 'primary' | 'fallback';
  /**
   * Allow mid-utterance language switching.
   *
   * Maps to `InferenceConfig.code_switching` in stt (default `false`), which is
   * normally resolved from the pipeline YAML rather than per-session.
   *
   * NOTE: the gateway body DTO (`CreateStreamSessionRequest`) does not yet whitelist
   * this field, so a value set here is rejected by the global `forbidNonWhitelisted`
   * validation pipe. Wiring it end-to-end is tracked separately.
   */
  codeSwitching?: boolean;
  /** Microphone device identifier */
  microphoneId?: string;
  /**
   * Number of distinct microphone SOURCES mixed into this session's uplink
   * 1 for a single mic; 2+ for a dual-/multi-mic recording
   * (a secondary device or `additionalDeviceIds`). The audio is always mixed
   * down to ONE mono track, so this is a metadata signal, NOT a PCM channel
   * count: it bills 1× (OQ2) but is kept on the usage row for repricing. POSTed
   * to the gateway (`channelCount`), forwarded to STT, and echoed on teardown.
   * Omitted ⇒ the gateway defaults it to 1.
   */
  channelCount?: number;
}

/**
 * A selectable STT language mode + the catalog-wide set of engines that can
 * serve it. Mirrors an entry of
 * `GET /audio/transcription-jobs/language-modes`. The backend owns this
 * capability matrix; the SDK only renders it (see `useArcaSttLanguageModes`).
 */
export interface LanguageMode {
  /** Stable mode id passed to `audio.start({ languageMode })`. */
  id: string;
  /** Human-readable label, e.g. "Malayalam + English". */
  label: string;
  /** `single` language, bilingual `code_switch`, or `auto`-detect. */
  kind: 'single' | 'code_switch' | 'auto';
  /** ISO 639-1 primary language, or null for auto-detect. */
  primaryLanguage: string | null;
  /** Secondary language for `code_switch` modes (e.g. "en"), else null. */
  secondaryLanguage: string | null;
  /** Engine `format` values (catalog-wide) that can serve this mode. */
  supportedEngines: string[];
}

/** Response of `GET /audio/transcription-jobs/language-modes`.*/
export interface LanguageModeCatalog {
  modes: LanguageMode[];
}

/**
 * Response from creating a streaming session.
 *
 * @see POST /api/v1/transcription-jobs/stream/session
 */
export interface StreamingSessionResponse {
  /** Unique session identifier */
  sessionId: string;
  /** Session status */
  status: StreamingSessionStatus;
  /** Maximum concurrent streaming sessions allowed */
  maxConcurrent: number;
  /** Currently active streaming sessions */
  currentActive: number;
  /** WebSocket URL path for connecting */
  wsUrl: string;
  /**
   * One-shot stream ticket. The SDK appends `?ticket=<value>`
   * to the WebSocket URL; the API gateway consumes it on first WS open and
   * the ticket becomes invalid afterwards. Optional for backward compat with
   * older API revisions that haven't shipped the ticket field yet.
   */
  ticket?: string;
  /** Epoch milliseconds when the stream ticket expires. */
  ticketExpiresAt?: number;
  /**
   * BUG-066 OD-2 — the reconnect policy resolved for the caller's tenant. Absent from a gateway that
   * predates it. Clamped by the client to `STT_RECONNECT_POLICY_BOUNDS` before use.
   */
  reconnectPolicy?: SttReconnectPolicyShape;
  /**
   * The RESOLVED ASR pipeline this session opened with. Differs from
   * the requested id whenever the client sent none — the gateway resolves one,
   * and before this echo existed the SDK had no way to learn which. Optional:
   * absent against a gateway that predates it.
   */
  pipelineId?: string;
  /**
   * The engine live at create: `'primary'`, or `'fallback'` when the session
   * opened on the tenant fallback — by choice (`startOn`) or because the primary
   * ASR failed to load. Optional for the same back-compat reason.
   */
  activeEngine?: 'primary' | 'fallback';
  /**
   * Whether the speaker voice profile was successfully preseeded
   * preseed contract). Surfaced so the SDK can short-circuit an extra
   * voice-enrollment-status round-trip.
   */
  voiceProfileSeeded?: boolean;
  /**
   * Which rule resolved this session's ASR agent: `'explicit'` (the request
   * named `agentSlug`), `'workflow'` (the consultation's governing workflow
   * named it), or `'department'` / `'tenant'` (the tenant admin's assignment,
   * department first). Absent against a gateway that predates the field.
   */
  agentSource?: 'explicit' | 'workflow' | 'department' | 'tenant';
  /**
   * How the effective language mode was resolved for this session (TASK-1004) — which tier won
   * (request/consultation/agent/default) and what the engine actually applied, including a
   * `degraded` flag when it could not serve the mode natively. Absent against a gateway that
   * predates the field. Re-emitted on the `status`/`ready` WS frames — see
   * {@link WsStatusMessage.languageResolution} and {@link WsReadyMessage.languageResolution}.
   */
  languageResolution?: LanguageResolution;
  /**
   * Non-fatal warnings (TASK-1048): optional ASR stages the gateway switched OFF for this session
   * instead of refusing it (diarization, VAD, an unrunnable fallback). The session works; show them.
   * Absent/empty = none, and against a gateway that predates the field.
   */
  warnings?: AsrSessionWarning[];
}

/**
 * Streaming session status values.
 *
 * @see packages/applications/src/services/stt/streaming/dto/streaming-session.dto.ts
 */
export type StreamingSessionStatus = 'active' | 'finalizing' | 'closed' | 'rejected';

// =============================================================================
// WebSocket Protocol Types (Client → Server)
// =============================================================================

/**
 * Audio frame sent from client to server via WebSocket.
 * Alternative to sending raw binary PCM buffers.
 */
export interface WsAudioFrame {
  type: 'audio';
  /** Sequence number for ordering */
  seq: number;
  /** Base64-encoded PCM audio data (int16 LE, mono) */
  data: string;
  /** Optional microphone device identifier */
  microphoneId?: string;
}

/**
 * Stop signal — tells server to finalize current transcription.
 */
export interface WsStopMessage {
  type: 'stop';
}

/**
 * Close signal — tells server to close the session.
 */
export interface WsCloseMessage {
  type: 'close';
}

/**
 * Resume handshake sent by the client immediately after a reconnect
 * The server uses `lastSeq` to decide whether to replay
 * buffered transcripts or respond with `resume_failed`.
 */
export interface WsResumeRequest {
  type: 'resume';
  /** Session that was previously authenticated on this WS. */
  sessionId: string;
  /** Highest transcript `seq` the client successfully observed. 0 = fresh start. */
  lastSeq: number;
  /**
   * TASK-1184 W2 — the seq the client gives the FIRST audio frame it sends after this handshake:
   * its oldest unacked frame, or the next new one. Binary frames carry no seq, so this is how the
   * gateway re-aligns its count with the client's for the replay. Omitted by an older client.
   */
  audioFromSeq?: number;
}

/**
 * Union of all client-to-server WebSocket messages.
 * Note: Binary PCM buffers can also be sent directly (not represented here).
 */
export type WsClientMessage = WsAudioFrame | WsStopMessage | WsCloseMessage | WsResumeRequest;

// =============================================================================
// WebSocket Protocol Types (Server → Client)
// =============================================================================

/**
 * Transcript result from server.
 *
 * @see apps/api/src/modules/stt/dto/streaming-protocol.dto.ts
 */
/**
 * TASK-1100 — a segment of a capture-group session also carries the {@link CaptureTranscriptFields}
 * (`speakerRole`, `micId`, `captureGroupId`, `wallStartMs`/`wallEndMs` on the shared capture clock,
 * `levelDbfs`). All absent on an ungrouped session except `levelDbfs` (on every final STT reported a
 * level for) and `speakerRole` (when an ungrouped session declared one with `setMetadata({ speaker_role })`).
 */
export interface WsTranscriptResult extends CaptureTranscriptFields {
  type: 'transcript';
  /** Transcribed text */
  text: string;
  /** Start time in seconds from session start */
  startTime: number;
  /** End time in seconds from session start */
  endTime: number;
  /** TASK-1124 — suspect spans of `text`, on finals only. They describe `text` and never change it. */
  criticalTermFlags?: AsrCriticalTermFlag[];
  /** Whether this is a final (committed) transcript */
  isFinal: boolean;
  /**
   * Committed-prefix length of `text` on partial results.
   * Characters before this index passed stt's local-agreement gate and
   * will not be revised; the remainder is a tentative tail. Optional for
   * backward compat with older servers that don't emit the field.
   */
  stableChars?: number;
  /**
   * Utterance ordinal stamped on every segment result
   * follow-up). Gloss results reuse the index of the final they translate,
   * which is how clients pair a gloss to its segment. Optional for
   * backward compat with older servers.
   */
  utteranceIndex?: number;
  /**
   * Result kind: 'segment' (default — absence
   * means segment) or 'gloss', a follow-up English translation published
   * after the real final with `englishText` and the same `utteranceIndex`.
   */
  resultType?: 'segment' | 'gloss';
  /**
   * Monotonic server-assigned sequence number. Used by the
   * client to track `lastReceivedSeq` for the resume handshake. Optional for
   * backward compat with older servers that don't tag transcripts.
   */
  seq?: number;
  /** English translation for code-switching output, if available */
  englishText?: string;
  /**
   * Per-utterance detected language (e.g. `ml-IN`) when the ASR engine reports
   * one (Sarvam/OpenAI cloud STT). Absent for engines that don't detect a
   * language; consumers then fall back to the session-configured language.
   */
  language?: string;
  /** Speaker identifier from diarization, if available */
  speakerId?: string;
  /** Human-readable speaker label, if provided by backend */
  speakerLabel?: string;
  /** Speaker identification confidence (0-1) */
  speakerConfidence?: number;
  /** Optional speaker embedding vector (JSON-serializable) */
  speakerEmbedding?: number[];
  /** Optional speaker feature metadata from backend */
  speakerFeatures?: Record<string, unknown>;
  /** Word-level timestamps with confidence scores */
  wordTimestamps?: WsWordTimestamp[];
  /** Backend inference/processing time in seconds */
  inference?: number;
  /**
   * Per-utterance ASR pipeline provenance: the pipeline that
   * actually produced THIS utterance, which can differ from the one the
   * session requested after a mid-session engine switch. The gateway relays
   * it as `pipelineId`. Optional for backward compat with older backends
   * that don't stamp it — consumers then keep their request-derived value.
   */
  pipelineId?: string;
  /**
   * Echoed verbatim from the session's `CreateStreamingSessionRequest`-side
   * `context` (TASK-951), when one was sent at session creation. Optional:
   * absent when the session carried no `context`, and for backward compat
   * with a gateway that predates the echo.
   */
  context?: Record<string, unknown>;
  /**
   * This segment's session epoch (epoch milliseconds at which the gateway
   * attached the session's clock), repeated on every segment for
   * convenience (TASK-951). `sessionEpochMs + startTime * 1000` is the
   * wall-clock anchor for aligning segments across sessions opened moments
   * apart — e.g. several per-microphone sessions for one consultation.
   */
  sessionEpochMs?: number;
  /**
   * The metadata in force over THIS segment's audio, verbatim and flat (TASK-951):
   * the object last passed to `SttWebSocketClient.setMetadata` before this
   * stretch of audio — sticky, so audio sent without a new declaration inherits
   * the last. Labelling code reads `metadata.mic_id`, the v1 shape. If the
   * declaration changed mid-segment this is the value in force over the larger
   * share of it (a tie goes to the earlier); the exact bounds are in
   * {@link WsTranscriptResult.metadataSpans}.
   *
   * Absent on a session that never set any — which is what keeps the wire
   * byte-identical for every existing consumer. Independent of
   * {@link WsTranscriptResult.context}: that is what the session IS, this is
   * what was happening while it recorded.
   */
  metadata?: Record<string, unknown>;
  /**
   * The same declarations time-synced within this segment (TASK-951): each
   * entry covers a stretch of it, with `from`/`to` in the same session-relative
   * seconds as `startTime`/`endTime` and already clipped to it. Two or more
   * entries mean the declaration changed mid-utterance. Present exactly when
   * `metadata` is.
   */
  metadataSpans?: WsMetadataSpan[];
}

/**
 * One stretch of a segment's audio and the client metadata in force over it
 * (TASK-951). `value` is the object the client sent, verbatim.
 */
export interface WsMetadataSpan {
  from: number;
  to: number;
  value: Record<string, unknown>;
}

/** TASK-1100 — client → server capture-clock frame (`{type:'clock', captureMs}`); see `SttWebSocketClient.sendClock`. */
export type WsClockMessage = SttClockFrame;

/**
 * Client → server metadata declaration (TASK-951).
 *
 * Carries no timestamp on purpose: the gateway places it at the session's
 * current audio offset (bytes forwarded ÷ (sampleRate × 2)), which is the only
 * clock that survives buffering and a resume — and the same one the ASR derives
 * segment times from.
 */
export interface WsMetadataMessage {
  type: 'metadata';
  metadata: Record<string, unknown>;
}

/**
 * Shared transcript WIRE CONTRACT.
 *
 * The raw server→client transcript payload exactly as it arrives on the WS,
 * BEFORE normalization into the strict {@link WsTranscriptResult} consumers
 * hold. Every field is optional and each carries BOTH casings
 * (`camelCase` | `snake_case`) because the emitters — the gateway relay and
 * stt — have historically shipped either. Values are typed `unknown`: the
 * parser (`SttWebSocketClient.normalizeTranscript`) is the single tolerant
 * choke point that coerces/defaults them (a numeric `is_final`, an omitted
 * `start_time`, …) instead of dropping the whole caption.
 *
 * Keep this ADDITIVE and back-compatible: never promote a field to required,
 * and add new server fields here in both casings. The index signature keeps a
 * plain `JSON.parse` result assignable so `handleMessage` can hand its parsed
 * object straight in.
 */
export interface WsTranscriptWirePayload {
  /** WS envelope kind ('transcript') OR the wire result-kind ('segment' | 'gloss'). */
  type?: unknown;
  text?: unknown;
  startTime?: unknown;
  start_time?: unknown;
  endTime?: unknown;
  end_time?: unknown;
  isFinal?: unknown;
  is_final?: unknown;
  stableChars?: unknown;
  stable_chars?: unknown;
  utteranceIndex?: unknown;
  utterance_index?: unknown;
  resultType?: unknown;
  seq?: unknown;
  englishText?: unknown;
  english_text?: unknown;
  detectedLanguage?: unknown;
  detected_language?: unknown;
  language?: unknown;
  speakerId?: unknown;
  speaker_id?: unknown;
  speakerLabel?: unknown;
  speaker_label?: unknown;
  speakerConfidence?: unknown;
  speaker_confidence?: unknown;
  speakerEmbedding?: unknown;
  speaker_embedding?: unknown;
  speakerFeatures?: unknown;
  speaker_features?: unknown;
  wordTimestamps?: unknown;
  criticalTermFlags?: unknown;
  word_timestamps?: unknown;
  inference?: unknown;
  inference_time?: unknown;
  pipelineId?: unknown;
  pipeline_id?: unknown;
  /** Echoed session `context` (TASK-951) — no snake_case alias; the shape is an opaque object either way. */
  context?: unknown;
  sessionEpochMs?: unknown;
  session_epoch_ms?: unknown;
  /**
   * Per-span client metadata (TASK-951). Gateway-owned and camelCase only — `apps/stt` never
   * publishes it, so unlike the ASR fields around it there is no second casing to tolerate.
   */
  metadata?: unknown;
  /** Absorbs any not-yet-modelled server field so `Record<string, unknown>` stays assignable. */
  [key: string]: unknown;
}

/**
 * Word-level timestamp from server transcript.
 */
export interface WsWordTimestamp {
  /** The word text */
  word: string;
  /** Start time in seconds from session start */
  start: number;
  /** End time in seconds from session start */
  end: number;
  /** Confidence score (0-1) */
  confidence: number;
}

/**
 * Status update from server.
 */
export interface WsStatusMessage {
  type: 'status';
  /** Status identifier (e.g., 'connected', 'finalizing', 'closed', 'provider_switched') */
  status: string;
  /**
   * Human-readable status message. Optional: structured status results
   * (e.g. `provider_switched`) carry typed fields instead of prose
   * so the gateway forwards them without a `message`.
   */
  message?: string;
  // ---- provider_switched passthrough
  // The backend publishes an ASR engine swap as a `status` result with
  // `status === 'provider_switched'` (zero WS protocol change); the gateway
  // relays these snake_case fields verbatim.
  /** Pipeline switched away from. */
  from_pipeline?: string;
  /** Pipeline now transcribing (the fallback). */
  to_pipeline?: string;
  /**
   * Switch trigger for `provider_switched` (`auto` outage/exception, or `user`). On a
   * `status: 'degraded'` frame (TASK-1048) it is the degradation reason — one of
   * `ASR_RUNTIME_DEGRADED_REASONS` in `@arcaai/types`; on `denoise_degraded` it is the failure reason.
   */
  reason?: string;
  /** `denoise_degraded` only: the failing denoise engine. */
  engine?: string;
  /** `denoise_degraded` only: free-text failure detail. */
  detail?: string;
  /** Utterance ordinal at which the swap happened (string on the wire, coerced by consumers). */
  utterance_index?: number | string;
  /**
   * Engine now transcribing after the swap (bidirectional). Present on
   * a backend that supports the compat pipeline↔default toggle so consumers can
   * tell a switch BACK to primary from the one-way primary→fallback switch.
   */
  active?: 'primary' | 'fallback';
  /** True when the session is now on the fallback engine; false after a switch back to primary. */
  is_fallback?: boolean;
  /**
   * Re-resolved language receipt on a `provider_switched` status — the new engine may apply the
   * session's mode differently than the one it replaced (TASK-1004). See
   * {@link StreamingSessionResponse.languageResolution}.
   */
  languageResolution?: LanguageResolution;
}

/**
 * TASK-1184 W2 (OD-10) — every audio frame at or below `seq` is durable in the platform; the
 * client may forget it. Sent every 100–250 ms while something new became durable.
 */
export interface WsAudioAckMessage {
  type: 'audio_ack';
  seq: number;
}

/**
 * Error message from server.
 */
export interface WsErrorMessage {
  type: 'error';
  /** Machine-readable error code */
  code: string;
  /** Human-readable error description */
  message: string;
}

/**
 * Server acknowledgement that a resume handshake was accepted.
 * After this message the server replays any buffered transcripts whose
 * `seq > lastSeq`.
 */
export interface WsResumedMessage {
  type: 'resumed';
  sessionId: string;
  /** First seq the server is about to replay. */
  fromSeq: number;
}

/**
 * Server response when it cannot satisfy the resume request.
 * Typical reasons: requested `lastSeq` is older than the bounded buffer,
 * the session is unknown, or the session belongs to a different client.
 */
export interface WsResumeFailedMessage {
  type: 'resume_failed';
  sessionId: string;
  reason: 'buffer_overflow' | 'unknown_session';
  /** Lowest seq the server still has in its buffer, if known. */
  minAvailableSeq?: number;
}

/**
 * The gateway's FIRST frame after a successful handshake (TASK-985 M-22).
 *
 * It is emitted only once the gateway has registered its result-stream handler,
 * which makes it the honest "you may send audio now" signal — an open socket is
 * not one. Until this was modelled it fell into `handleMessage`'s `default:`
 * branch and was logged as an unknown message type.
 */
export interface WsReadyMessage {
  type: 'ready';
  sessionId: string;
  /** The next result sequence the server will emit on this connection. */
  fromSeq?: number;
  /** Epoch ms the session's audio clock is anchored to, when the gateway reports one. */
  sessionEpochMs?: number;
  /**
   * The language resolution in force as this session became ready (TASK-1004) — the same receipt
   * as {@link StreamingSessionResponse.languageResolution}, repeated here so a socket-only
   * consumer (one that never reads the HTTP create response) still sees it.
   */
  languageResolution?: LanguageResolution;
  /**
   * TASK-1184 W2 — the highest audio seq the gateway knows is durable for this session (0 for a
   * new one). Carries the ack a dropped socket never delivered.
   */
  audioAckSeq?: number;
  /**
   * TASK-1184 W8 F3 — how long, in ms, a finalize may take: wait this long after `stop` for
   * `status: closed` (the marker that follows the last final). Derived by the gateway from the
   * platform's governed finalize drain bound; absent from a gateway that predates it.
   */
  finalizeTimeoutMs?: number;
}

/**
 * The gateway DISCARDED results it could not deliver (TASK-985 M-43).
 *
 * The downlink counterpart of a backpressure drop: a drop loses AUDIO on the
 * way up, a gap loses TEXT on the way down. Surfacing it is what lets a
 * clinician tell a pause in the room from a hole in the caption stream — before
 * this it, too, fell into the `default:` "unknown message type" branch.
 */
export interface WsGapMessage {
  type: 'gap';
  /**
   * `egress_partial_dropped` — partials were shed to keep up (the finals are
   * unaffected). `egress_overflow` — a result was lost outright.
   * Typed as a widened string because the gateway may add reasons.
   */
  reason: 'egress_partial_dropped' | 'egress_overflow' | (string & {});
  sessionId?: string;
  /** How many partials were shed (reason `egress_partial_dropped`). */
  droppedPartials?: number;
  /** The result sequence lost (reason `egress_overflow`), when the gateway knows it. */
  droppedSeq?: number;
}

/**
 * Union of all server-to-client WebSocket messages.
 */
export type WsServerMessage =
  WsTranscriptResult | WsStatusMessage | WsErrorMessage | WsResumedMessage | WsResumeFailedMessage | WsReadyMessage | WsGapMessage;

// =============================================================================
// Transcription Job Types
// =============================================================================

/**
 * Transcription job response from backend.
 *
 * @see packages/applications/src/services/stt/job/dto/job.response.ts
 */
export interface TranscriptionJobResponse {
  /** Unique job identifier */
  id: string;
  /** Job type (BATCH or STREAMING) */
  jobType: TranscriptionJobType;
  /**
   * ASR pipeline ID used for this job.
   * @deprecated The gateway's `TranscriptionJobResponse` DTO
   * (`packages/applications/src/services/stt/job/dto/job.response.ts`) does
   * not send this field — verified TASK-1006. Kept optional, never read or
   * set by `FileTranscriptionService`/`BatchTranscriptionQueue` any more, so
   * an older cached value a consumer still holds does not fail to type-check.
   */
  pipelineId?: string;
  /** Job status */
  status: TranscriptionJobStatus;
  /** Progress percentage (0-100) */
  progress: number;
  /** Number of retry attempts */
  retryCount: number;
  /** Maximum allowed retries */
  maxRetries: number;
  /** Tenant ID */
  tenantId: string;
  /** Creation timestamp (ISO 8601) */
  createdAt: string;
  /** Last update timestamp (ISO 8601) */
  updatedAt: string;
  /** Linked consultation ID */
  consultationId?: string | null;
  /** Linked context item ID */
  contextItemId?: string | null;
  /** Linked media ID */
  mediaId?: string | null;
  /** When the job was queued (ISO 8601) */
  queuedAt?: string | null;
  /** When the job started processing (ISO 8601) */
  startedAt?: string | null;
  /** When the job completed (ISO 8601) */
  completedAt?: string | null;
  /** Final transcription text */
  resultText?: string | null;
  /** Additional result metadata (e.g., confidence scores) */
  resultMetadata?: Record<string, unknown> | null;
  /** Error message if job failed */
  errorMessage?: string | null;
  /** Error code if job failed */
  errorCode?: string | null;
  /** Worker that processed this job */
  workerId?: string | null;
  /** User who created the job */
  createdBy?: string | null;
  /** Nested pipeline response (if included) */
  pipeline?: AsrPipelineResponse;
}

/**
 * Aggregated job status counts.
 *
 * @see packages/applications/src/services/stt/job/dto/job.response.ts
 */
export interface TranscriptionJobStatusCounts {
  queued: number;
  processing: number;
  completed: number;
  failed: number;
  cancelled: number;
  dead: number;
}

// =============================================================================
// ASR Pipeline Types
// =============================================================================

/**
 * ASR pipeline response from backend.
 *
 * @see packages/applications/src/services/stt/pipeline/dto/pipeline.response.ts
 */
export interface AsrPipelineResponse {
  /** Unique pipeline identifier */
  id: string;
  /** Pipeline display name */
  name: string;
  /** URL-friendly slug */
  slug: string;
  /** Optional description */
  description?: string | null;
  /** YAML configuration content */
  configYaml: string;
  /** Resource status (ENABLED, DISABLED, etc.) */
  resourceStatus: ResourceStatus;
  /** Associated tags */
  tags: string[];
  /** Tenant ID */
  tenantId: string;
  /** Creation timestamp (ISO 8601) */
  createdAt: string;
  /** Last update timestamp (ISO 8601) */
  updatedAt: string;
  /** Created by user ID */
  createdBy?: string | null;
  /** Updated by user ID */
  updatedBy?: string | null;
}

// =============================================================================
// AI Model Types
// =============================================================================

/**
 * AI model response from backend.
 *
 * @see packages/applications/src/services/stt/model/dto/model.response.ts
 */
export interface AiModelResponse {
  /** Unique model identifier */
  id: string;
  /** Model display name */
  name: string;
  /** URL-friendly slug */
  slug: string;
  /** Optional description */
  description?: string | null;
  /** Model category (AUDIO, NLP, VISION, etc.) */
  category: string;
  /** Task type (AUTOMATIC_SPEECH_RECOGNITION, TOKEN_CLASSIFICATION, etc.) */
  taskType: string;
  /** Model type (BASE_MODEL, FINETUNED_MODEL, QUANTIZED_MODEL) */
  modelType: string;
  /** Source registry (HUGGINGFACE, GITHUB, MLFLOW, LOCAL) */
  source: string;
  /** Source URI (e.g., HuggingFace model ID) */
  sourceUri: string;
  /** Source revision / version tag */
  sourceRevision?: string | null;
  /** Model format (SAFETENSOR, ONNX, NEMO, PYTORCH) */
  format: string;
  /** Estimated memory usage in MB */
  memorySizeMb?: number | null;
  /** Compute type requirement (e.g., 'gpu', 'cpu') */
  computeType?: string | null;
  /** Download status */
  downloadStatus: AiModelDownloadStatus;
  /** Local file path (if downloaded) */
  localPath?: string | null;
  /** When the model was downloaded (ISO 8601) */
  downloadedAt?: string | null;
  /** File size in MB */
  fileSizeMb?: number | null;
  /** File checksum */
  checksum?: string | null;
  /** Resource status (ENABLED, DISABLED, etc.) */
  resourceStatus: ResourceStatus;
  /** Associated tags */
  tags: string[];
  /** Tenant ID */
  tenantId: string;
  /** Creation timestamp (ISO 8601) */
  createdAt: string;
  /** Last update timestamp (ISO 8601) */
  updatedAt: string;
  /** Created by user ID */
  createdBy?: string | null;
  /** Updated by user ID */
  updatedBy?: string | null;
}
