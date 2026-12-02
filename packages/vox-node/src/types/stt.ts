/**
 * TASK-933 — the STT STREAMING-SESSION contract: the three ordinary HTTP routes
 * that open, re-ticket and close a session, plus the `/ws/stt/stream` wire
 * protocol {@link RealtimeSttSocket} speaks.
 *
 * Mirrored from `apps/api/src/modules/streaming/dto/transcription-job.dto.ts`
 * (the session half) and `packages/agentic-sdk-v2/src/types/stt.ts` (the WS
 * half). Hand-mirrored rather than imported: `@arcaai/vox` is a BROWSER package
 * with React and an audio/ML stack as peers, and this package has zero runtime
 * dependencies — importing its types would drag it into this build graph.
 *
 * ## What this is NOT
 *
 * This is a socket client for a wire protocol. It is not an audio pipeline:
 * there is no capture, no VAD, no denoise and no model — the browser rule
 * ("the browser never runs a model") is a statement about where INFERENCE
 * happens, and it holds here too. What a server-side integrator brings is
 * PCM16 frames from wherever they already have them.
 */

import type { LanguageModeId, LanguageResolution } from './language';
import type { AsrCriticalTermFlag, CaptureTranscriptFields, SpeakerRole, SttClockFrame } from '@arcaai/types';

// -----------------------------------------------------------------------------
// Capture groups (TASK-1100). Re-exported from `@arcaai/types` (a `devDependency` the build
// inlines, see `tsup.config.ts`), so the gateway and both SDKs share one definition.
//
// A capture group is N UNMIXED sessions — one per microphone — of one consultation. Each is
// opened with the same `captureGroupId`, its own `micId` and the `speakerRole` of whoever speaks
// into it, sends a `clock` frame before its first audio and after each resume, and the group is
// started with `POST consultations/:id/start { sessionIds }`.
// -----------------------------------------------------------------------------

export {
  CAPTURE_GROUP_ERROR_CODES,
  CAPTURE_GROUP_MAX_MICROPHONES_CEILING,
  MIC_ID_MAX_LENGTH,
  MIC_ID_PATTERN,
  SPEAKER_LABEL_METADATA_KEY,
  SPEAKER_ROLES,
  SPEAKER_ROLE_METADATA_KEY,
  isClockFrame,
  isSpeakerRole,
} from '@arcaai/types';
export type {
  AsrCriticalTermFlag,
  CaptureGroupErrorCode,
  CaptureGroupStartEcho,
  CaptureMember,
  CaptureTranscriptFields,
  SpeakerRole,
  SttClockFrame,
} from '@arcaai/types';

/**
 * The single-session way to say who is speaking (Option C): pass it to
 * `RealtimeSttSocket.setMetadata` whenever the active microphone changes. `speaker_role` (TASK-1100
 * PB-1) is a {@link SpeakerRole}; `speaker_label` is free display text. On every transcript path
 * a declared role wins over a declared label, which wins over the diarizer. Any other key you add
 * is echoed verbatim and never interpreted.
 */
export interface SttSpeakerDeclaration {
  mic_id?: string;
  speaker_role?: SpeakerRole;
  speaker_label?: string;
  [key: string]: unknown;
}

/**
 * Body of `POST /api/v1/audio/transcription-jobs/stream/session`.
 *
 * Every field is optional. Sending `{}` is the intended default: the gateway
 * resolves the ASR agent in order — (1) {@link agentSlug}, when named; (2) if
 * {@link consultationId} is present, the speech-to-text agent named in that
 * consultation's governing workflow — or, if {@link workflowSlug} is present
 * instead (TASK-1042), the single speech-to-text node of that published
 * workflow; (3) the tenant admin's assignment
 * (department first, then tenant default). Which rule won is echoed on
 * {@link StreamSessionResponse.agentSource}.
 */
export interface CreateStreamSessionRequest {
  /**
   * Lineage slug of a published `SPEECH_TO_TEXT` agent visible to the tenant.
   * Omit it and the gateway resolves one — see the resolution order on
   * {@link CreateStreamSessionRequest} above. A slug the tenant cannot see is
   * a 404.
   *
   * This — never a model id, never an engine name — is how ASR is selected.
   */
  agentSlug?: string;
  /**
   * Link the session to a consultation, so its transcript lands on that
   * record. When {@link agentSlug} is absent, a governing workflow that names
   * a speech-to-text agent decides this session's ASR too — see the
   * resolution order on {@link CreateStreamSessionRequest} above.
   */
  consultationId?: string;
  /**
   * Bind the session to a published WORKFLOW instead of a consultation (TASK-1042), so the session
   * can feed a standalone run (`hope.workflows.runWithAudio`). Mutually exclusive with
   * {@link consultationId} — both present is a 400 `STREAM_SESSION_TARGET_CONFLICT`. With no
   * {@link agentSlug}, the ASR agent is the workflow's single `SPEECH_TO_TEXT` node
   * (`agentSource: 'workflow'`); an unknown slug is a 404 and several STT nodes a 409
   * `WORKFLOW_ASR_AGENT_UNAVAILABLE`.
   */
  workflowSlug?: string;
  /** Hz. Default 16000 server-side; the negotiated value is what the gateway forwards to STT. */
  sampleRate?: number;
  /** ISO 639-1 override (`en`, `ml`). {@link languageMode} takes precedence. */
  language?: string;
  /**
   * End-user language mode id — `'en'`, `'ml'`, `'ml-en'` (code-switch),
   * `'auto'`. Resolved by STT against the session engine: a mode no configured
   * engine can serve at all is a 422, not a silent downgrade — a mode the
   * engine can only approximate is applied and reported `degraded: true` on
   * {@link StreamSessionResponse.languageResolution} instead.
   */
  languageMode?: LanguageModeId;
  /** `'fallback'` opens directly on the tenant's default provider. Fail-closed: no fallback configured ⇒ 409. */
  startOn?: 'primary' | 'fallback';
  /**
   * Number of distinct microphone SOURCES mixed into the session (1-8).
   * A usage-repricing signal, NOT a PCM channel count — the uplink is always
   * mono. Default 1.
   */
  channelCount?: number;
  /**
   * Client-owned identification of THIS session, `{ [kindKey]: payload }` —
   * the same envelope shape as `OpenConsultationRequest.context` (TASK-951).
   * At most 4 KB serialized. When the resolved ASR agent binds a context
   * schema (`Agent.contextSchemaId`), each kind is validated against that
   * agent's FROZEN `compiledConfig.contextSchema`: a violation is 400
   * `CONTEXT_SCHEMA_VIOLATION`, oversize is 413 `CONTEXT_TOO_LARGE`. Without a
   * bound schema, any object at or under the size cap is accepted as-is.
   *
   * Echoed VERBATIM on {@link StreamSessionResponse.context} and on every
   * {@link SttTranscriptResult.context} of this session — this is the
   * mechanism for running several UNMIXED sessions (one per microphone) and
   * later re-associating each transcript with the source that produced it,
   * without keeping an out-of-band map.
   */
  context?: Record<string, unknown>;
  /**
   * TASK-1100 — the capture group this session is one microphone of: a platform id (8-4-4-4-12
   * hex) every member session of the group shares. Send it together with {@link micId} (either
   * alone is 400 `CAPTURE_GROUP_INVALID`); consultation sessions only. Omit it and nothing about
   * the session changes.
   */
  captureGroupId?: string;
  /** TASK-1100 — the microphone this session carries, distinct within its group: 1-64 of `[A-Za-z0-9._-]`. */
  micId?: string;
  /**
   * TASK-1100 — who speaks into this microphone. A nurse is `ATTENDANT`, never `CLINICIAN`.
   * Captions show the tenant's label for the role. Accepted without a group too.
   */
  speakerRole?: SpeakerRole;
}

/** Lifecycle of a streaming session. */
export type StreamingSessionStatus = 'active' | 'finalizing' | 'closed' | 'rejected';

// -----------------------------------------------------------------------------
// ASR degradation vocabulary (TASK-1048). Mirrored from `@arcaai/types`
// (`asr-degradation.ts`) — this package inlines its types and takes no dependencies.
// -----------------------------------------------------------------------------

/** One non-fatal warning on a session/job creation response: an optional stage switched OFF, not refused. */
export interface AsrSessionWarning {
  readonly code: 'DIARIZATION_MODEL_MISSING' | 'DIARIZATION_BACKEND_UNSUPPORTED' | 'VAD_MODEL_MISSING' | 'FALLBACK_UNRUNNABLE';
  readonly stage: 'diarization' | 'vad' | 'fallback';
  readonly severity: 'WARNING';
  /** Fixed, PHI-free sentence a UI may show verbatim. */
  readonly message: string;
  readonly agentSlug: string;
  readonly agentVersionNumber?: number;
}

/** The `reason` of a mid-session `status: 'degraded'` frame. `denoise_degraded` keeps its own status. */
export const ASR_RUNTIME_DEGRADED_REASONS = [
  'script_mismatch',
  'diarization_unavailable',
  'voice_profiles_unavailable',
  'vad_unavailable',
  'segmentation_unavailable',
  'lexicon_unavailable',
  'gloss_unavailable',
  // TASK-1184 W8 F1 — a final's decode failed after its bounded re-decode; carries `utterance_index`
  'utterance_failed',
] as const;
export type AsrRuntimeDegradedReason = (typeof ASR_RUNTIME_DEGRADED_REASONS)[number];

/**
 * Response of `POST …/stream/session`. Mirrors `StreamSessionResponse`.
 *
 * `ticket` is SINGLE-USE and consumed at the WebSocket handshake — every
 * reconnect needs a fresh one from {@link SttResource.refreshTicket}. That is
 * the whole reason {@link RealtimeSttSocket} takes a refresher rather than a
 * ticket string.
 */
export interface StreamSessionResponse {
  sessionId: string;
  status: StreamingSessionStatus | string;
  /** Gateway-relative WS path, normally `/ws/stt/stream`. */
  wsUrl: string;
  maxConcurrent: number;
  currentActive: number;
  /** Single-use, consumed on first WS open. */
  ticket: string;
  /** Epoch milliseconds. */
  ticketExpiresAt: number;
  /** The runtime key the session opened with: the ASR agent VERSION id (agent path). */
  pipelineId?: string;
  /** The agent the session resolved to — echoed even when the caller named none. */
  agentSlug?: string;
  agentVersionId?: string;
  /**
   * Which rule picked {@link agentSlug}: `'explicit'` (the request named it),
   * `'workflow'` (the consultation's governing workflow named it),
   * `'department'` or `'tenant'` (the tenant admin's assignment, department
   * first). Absent against a gateway that predates the field.
   */
  agentSource?: 'explicit' | 'workflow' | 'department' | 'tenant';
  /** Engine live at create; `'fallback'` when the primary could not load or was not asked for. */
  activeEngine?: 'primary' | 'fallback';
  voiceProfileSeeded?: boolean;
  /**
   * How the effective language mode was resolved for this session (TASK-1004) — which tier won
   * (request/consultation/agent/default) and what the engine actually applied, including a
   * `degraded` flag when it could not serve the mode natively. Absent against a gateway that
   * predates the field. Re-emitted on the `status`/`ready` socket frames — see
   * {@link SttStatusMessage.languageResolution} and {@link SttReadyMessage.languageResolution}.
   */
  languageResolution?: LanguageResolution;
  /**
   * Non-fatal warnings (TASK-1048): optional ASR stages (diarization, VAD, a fallback) the gateway
   * switched off for this session instead of refusing it. Absent/empty = none.
   */
  warnings?: AsrSessionWarning[];
  /** Echoed verbatim from {@link CreateStreamSessionRequest.context}, when the request carried one. */
  context?: Record<string, unknown>;
  /**
   * Epoch milliseconds at which the gateway attached this session's clock.
   * `sessionEpochMs + segment.startTime * 1000` is the wall-clock anchor for
   * aligning segments across sessions opened moments apart from each other —
   * e.g. several per-microphone sessions for one consultation.
   */
  sessionEpochMs: number;
  /** TASK-1100 — echoed from {@link CreateStreamSessionRequest.captureGroupId}, when the request carried one. */
  captureGroupId?: string;
  /** TASK-1100 — echoed from {@link CreateStreamSessionRequest.micId}, when the request carried one. */
  micId?: string;
  /** TASK-1100 — echoed from {@link CreateStreamSessionRequest.speakerRole}, when the request carried one. */
  speakerRole?: SpeakerRole;
  /** The tenant-resolved reconnect policy (BUG-066, TASK-1184 W8 E1). Absent from a gateway that predates it. */
  reconnectPolicy?: StreamReconnectPolicy;
}

/**
 * TASK-1184 W8 E1 — the reconnect policy the gateway resolves for the caller's tenant (tenant, then
 * platform default) and serves on stream-session create. Mirrors `StreamReconnectPolicyResponse`.
 * {@link RealtimeSttSocket} reads `ackStallTimeoutMs`, `connectTimeoutMs` and `idlePingIntervalMs`; it resumes on its own resume budget.
 */
export interface StreamReconnectPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** How long the gateway keeps a dropped session resumable (ms). */
  resumeGraceMs: number;
  /** With audio unacknowledged, how long a client waits for any inbound frame before it resumes (ms). Absent from a gateway that predates it. */
  ackStallTimeoutMs?: number;
  /**
   * TASK-1184 W8 E2 — how long a connect attempt may take from creating the socket to the gateway's
   * `ready` before the client abandons it (ms). Absent from a gateway that predates it.
   */
  connectTimeoutMs?: number;
  /**
   * TASK-1184 OD-W7-60 — how long a ready socket may receive nothing before the client sends
   * `{"type":"ping"}` and arms the ack-stall window (ms). Absent from a gateway that predates it.
   */
  idlePingIntervalMs?: number;
}

/** Response of `POST …/stream/session/:sessionId/refresh-ticket`. */
export interface StreamTicketRefreshResponse {
  ticket: string;
  /** Epoch milliseconds. */
  ticketExpiresAt: number;
}

// -----------------------------------------------------------------------------
// `/ws/stt/stream` — client → server
// -----------------------------------------------------------------------------

/**
 * A JSON-framed audio chunk. The BINARY frame is the primary path (and what
 * {@link RealtimeSttSocket.sendPcm16} sends): the gateway routes on the
 * WebSocket `isBinary` flag, so a binary frame is audio and a text frame is
 * control, with no ambiguity and no base64 inflation.
 */
export interface SttAudioFrame {
  type: 'audio';
  seq: number;
  /** Base64 PCM16 LE mono. */
  data: string;
  microphoneId?: string;
}

/**
 * Finalize the current utterance — and END THE SESSION (`RealtimeSttSocket.finalize`). The gateway
 * flushes the tail (`status: finalizing`, the last transcripts, `status: closed`); the session
 * cannot be resumed afterwards. It is not a mid-stream punctuation mark.
 */
export interface SttStopMessage {
  type: 'stop';
}

/** End the session. The gateway finalizes upstream immediately — no grace window. */
export interface SttCloseMessage {
  type: 'close';
}

/**
 * The resume handshake, sent on a FRESH socket after a drop.
 * `lastSeq` is the highest transcript `seq` the client actually observed; the
 * server replays everything above it and nothing at or below it.
 */
export interface SttResumeRequest {
  type: 'resume';
  sessionId: string;
  lastSeq: number;
  /**
   * TASK-1184 W2 — the seq of the first audio frame sent after this handshake (the oldest unacked
   * one, or the next new one). Binary frames carry no seq; this re-aligns the gateway's count.
   */
  audioFromSeq?: number;
}

export type SttClientMessage = SttAudioFrame | SttStopMessage | SttCloseMessage | SttResumeRequest | SttClockFrame;

// -----------------------------------------------------------------------------
// `/ws/stt/stream` — server → client
// -----------------------------------------------------------------------------

/** Word-level timing, when the engine reports it. */
export interface SttWordTimestamp {
  word: string;
  start: number;
  end: number;
  confidence: number;
}

/**
 * One transcript segment (or a `gloss` follow-up translating one).
 *
 * TASK-1100 — a segment of a capture-group session also carries the {@link CaptureTranscriptFields}
 * (`speakerRole`, `micId`, `captureGroupId`, `wallStartMs`/`wallEndMs` on the shared capture clock,
 * and `levelDbfs`); a session that declared no group never gets them (`speakerRole` excepted, when
 * the session declared a role, and `levelDbfs`, which every final carries when STT reported it). Sort several sessions' segments by `wallStartMs` to interleave them.
 */
export interface SttTranscriptResult extends CaptureTranscriptFields {
  type: 'transcript';
  text: string;
  /** Suspect spans of `text`, on finals only. They describe `text` and never change it. */
  criticalTermFlags?: AsrCriticalTermFlag[];
  /** Seconds from session start. */
  startTime: number;
  endTime: number;
  /** `false` = a revisable partial. */
  isFinal: boolean;
  /** Committed-prefix length of `text` on a partial: characters before it will not be revised. */
  stableChars?: number;
  utteranceIndex?: number;
  /** Absent means `'segment'`. A `'gloss'` reuses the index of the final it translates. */
  resultType?: 'segment' | 'gloss';
  /** Monotonic server sequence — what {@link SttResumeRequest.lastSeq} is built from. */
  seq?: number;
  englishText?: string;
  /** Per-utterance detected language, when the engine reports one. */
  language?: string;
  speakerId?: string;
  speakerLabel?: string;
  speakerConfidence?: number;
  wordTimestamps?: SttWordTimestamp[];
  inference?: number;
  /** Per-utterance provenance: can differ from the session's after a mid-session engine switch. */
  pipelineId?: string;
  /** Echoed verbatim from the session's {@link CreateStreamSessionRequest.context}, when it carried one. */
  context?: Record<string, unknown>;
  /** This segment's session {@link StreamSessionResponse.sessionEpochMs}, repeated for convenience. */
  sessionEpochMs?: number;
  /**
   * The metadata in force over THIS segment's audio, verbatim and flat (TASK-951) — the
   * object you last passed to `setMetadata` before this stretch of audio, so labelling code
   * reads `t.metadata.mic_id` and nothing more. A declaration is STICKY: audio sent without a
   * new one inherits the last.
   *
   * If you switched mid-segment, this is the value in force over the larger share of it (a tie
   * goes to the earlier); the exact bounds are in {@link SttTranscriptResult.metadataSpans}.
   *
   * ABSENT on a session that never called `setMetadata`. Independent of
   * {@link SttTranscriptResult.context}: `context` is what the session IS, this is what was
   * happening while it recorded.
   */
  metadata?: Record<string, unknown>;
  /**
   * The same declarations time-synced within this segment (TASK-951): each entry covers a stretch
   * of it, `from`/`to` in the same session-relative seconds as `startTime`/`endTime` and already
   * clipped to the segment. ONE entry is the common case; two or more mean you switched
   * mid-utterance, and a consumer that wants to split the segment at the switch can. Present
   * exactly when `metadata` is.
   */
  metadataSpans?: SttMetadataSpan[];
  [key: string]: unknown;
}

/**
 * One stretch of a segment's audio and the metadata that was in force over it.
 *
 * `value` is YOUR object, verbatim — HOPE echoes it and never interprets it. The common shape
 * is `{ mic_id: 'mic-2' }`, but any JSON object under 2 KB is accepted (and, where
 * the session's ASR agent binds a context schema with a stream-identity kind, must satisfy it).
 */
export interface SttMetadataSpan {
  /** Session-relative seconds, clipped to the segment's own `startTime`. */
  from: number;
  /** Session-relative seconds, clipped to the segment's own `endTime`. */
  to: number;
  value: Record<string, unknown>;
}

/**
 * A status update. `provider_switched` is the one to actually branch on — it
 * reports an ASR engine swap mid-session, with the snake_case passthrough
 * fields the gateway relays verbatim.
 */
export interface SttStatusMessage {
  type: 'status';
  /** e.g. `connected`, `finalizing`, `closed`, `provider_switched`. */
  status: string;
  message?: string;
  from_pipeline?: string;
  to_pipeline?: string;
  reason?: string;
  utterance_index?: number | string;
  active?: 'primary' | 'fallback';
  is_fallback?: boolean;
  /**
   * Re-resolved language receipt on a `provider_switched` status — the new engine may apply the
   * session's mode differently than the one it replaced (TASK-1004). See
   * {@link StreamSessionResponse.languageResolution}.
   */
  languageResolution?: LanguageResolution;
  [key: string]: unknown;
}

/**
 * A `status` frame reporting a mid-session degradation of an optional stage (TASK-1048). The
 * session keeps running; `reason` says which stage went off.
 */
export interface SttDegradedStatusMessage extends SttStatusMessage {
  status: 'degraded';
  reason: AsrRuntimeDegradedReason | (string & {});
}

/** Narrow a status frame to {@link SttDegradedStatusMessage} (a `degraded` frame that names a reason). */
export function isSttDegradedStatus(message: SttStatusMessage): message is SttDegradedStatusMessage {
  return message.status === 'degraded' && typeof message.reason === 'string' && message.reason.length > 0;
}

/**
 * A server-side error on the session. Does NOT necessarily close the socket.
 *
 * `code` is deliberately an open string — the wire contract is additive, and a closed union
 * here would make a new server code unrepresentable rather than merely unhandled. The ones a
 * {@link RealtimeSttSocket.setMetadata} caller meets (TASK-951), none of which ends the
 * session:
 *
 * | `code` | Meaning |
 * |---|---|
 * | `METADATA_INVALID` | the frame's `metadata` was not a JSON object |
 * | `METADATA_TOO_LARGE` | over 2048 bytes of JSON — `setMetadata` throws before sending, so this only reaches you from another client on the session |
 * | `METADATA_SCHEMA_VIOLATION` | the object does not satisfy the schema this session's ASR agent binds; the frame additionally carries `problems: string[]` |
 * | `CLOCK_INVALID` | TASK-1100 — a `clock` frame was malformed or further than the platform's `stt.clock.maxSkewMs` from the gateway clock; the gateway aligns on its own marks instead |
 *
 * In each case the frame is IGNORED and the previous metadata stays in force — audio keeps
 * flowing and transcripts keep arriving, because a malformed label must never cost a
 * consultation.
 */
export interface SttErrorMessage {
  type: 'error';
  code: string;
  message: string;
  /** Present on `METADATA_SCHEMA_VIOLATION`: what about the object failed, path by path. */
  problems?: string[];
}

/** The resume was accepted; replay of `seq > lastSeq` follows. */
export interface SttResumedMessage {
  type: 'resumed';
  sessionId: string;
  /** First seq about to be replayed (`lastSeq + 1`). */
  fromSeq: number;
}

/**
 * The resume could NOT be satisfied. `buffer_overflow` means the requested
 * `lastSeq` fell out of the bounded replay buffer — the gap is real and cannot
 * be recovered by asking again.
 */
export interface SttResumeFailedMessage {
  type: 'resume_failed';
  sessionId: string;
  reason: 'buffer_overflow' | 'unknown_session' | string;
  minAvailableSeq?: number;
}

/**
 * The gateway's FIRST frame after a successful handshake (TASK-985 M-22).
 *
 * It is emitted only once the gateway has registered its result-stream handler,
 * so it — not the socket opening — is the signal that audio you send will be
 * transcribed into a stream someone is listening to.
 */
export interface SttReadyMessage {
  type: 'ready';
  sessionId: string;
  /** The next result sequence the server will emit on this connection. */
  fromSeq?: number;
  /** Epoch ms the session's audio clock is anchored to, when the gateway reports one. */
  sessionEpochMs?: number;
  /**
   * The language resolution in force as this session became ready (TASK-1004) — the same receipt
   * as {@link StreamSessionResponse.languageResolution}, repeated here so a socket-only consumer
   * (one that never reads the HTTP create response) still sees it.
   */
  languageResolution?: LanguageResolution;
  /**
   * TASK-1184 W2 — the highest audio seq the gateway knows is durable (0 for a new session). Its
   * presence also says the gateway acknowledges audio at all.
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
 * TASK-1184 W2 (OD-10) — every audio frame at or below `seq` is durable; sent every 100–250 ms
 * while something new became durable.
 */
export interface SttAudioAckMessage {
  type: 'audio_ack';
  seq: number;
}

/**
 * The gateway DISCARDED results it could not deliver (TASK-985 M-43).
 *
 * The downlink counterpart of losing audio on the way up: this is TEXT that was
 * produced and then dropped. A consumer that ignores it presents a transcript
 * with an invisible hole in it.
 */
export interface SttGapMessage {
  type: 'gap';
  /**
   * `egress_partial_dropped` — partials were shed to keep up (finals
   * unaffected). `egress_overflow` — a result was lost outright. Widened
   * because the gateway may add reasons.
   */
  reason: 'egress_partial_dropped' | 'egress_overflow' | (string & {});
  sessionId?: string;
  /** How many partials were shed (reason `egress_partial_dropped`). */
  droppedPartials?: number;
  /** The result sequence lost (reason `egress_overflow`), when the gateway knows it. */
  droppedSeq?: number;
}

export type SttServerMessage =
  SttTranscriptResult | SttStatusMessage | SttErrorMessage | SttResumedMessage | SttResumeFailedMessage | SttReadyMessage | SttGapMessage;
