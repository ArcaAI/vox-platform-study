export * from './dto';
export * from './speaker-label';
// TASK-951 R2 — the per-audio-span metadata timeline (pure; the gateway owns the clock).
export * from './stream-metadata-timeline';
export * from './IStreamingSessionService';
export * from './streamingSession.service';
// TASK-1126 — the typed "STT streaming module not started" 503 (distinct from "at capacity").
export * from './stt-streaming-unavailable';
export * from './stt-capacity';
// TASK-1184 W8 F9 — memory-based admission of new sessions (and its two metric names).
export * from './stt-store-memory-admission';
export * from './streamingAudioBridge.service';
// TASK-1184 W2c — the audio-writer topology (`sttStreaming.audioWriter.*`) and session pinning.
export * from './stt-audio-writer-topology';
// TASK-985 (M-03 / BP-5) — the gateway's Prometheus contract for realtime STT. Exported so
// `apps/api`'s WS gateway emits the SAME series definitions the bridge and the session service
// do, rather than a second set that drifts.
export * from './stt-gateway.metrics';
// TASK-985 ST-5 — the gateway-side WS transport budgets.
//
// They are declared in `settings-registry/descriptors/stt-gateway.descriptors.ts`, whose own
// barrel deliberately does not `export *` every descriptor file, so `apps/api`'s WS gateway —
// which already imports this streaming surface — reaches the keys and the code defaults through
// here. NAMED, not `export *`: adding a descriptor to that file must not silently widen this
// package's public API.
export {
  STT_AUDIO_ACK_INTERVAL_MS_KEY,
  STT_AUDIO_DURABILITY_DEFAULTS,
  STT_AUDIO_DURABILITY_LEVEL_KEY,
  STT_AUDIO_DURABILITY_LEVELS,
  STT_AUDIO_DURABILITY_TIMEOUT_MS_KEY,
  STT_AUDIO_DURABILITY_WAITAOF,
  type SttAudioDurabilityLevel,
  STT_AUDIO_IN_FLIGHT_MAX_BYTES_KEY,
  STT_AUDIO_SHED_RETRY_AFTER_MS_KEY,
  STT_AUDIO_WRITER_DEFAULTS,
  STT_AUDIO_WRITER_MODE_KEY,
  STT_AUDIO_WRITER_MODES,
  STT_AUDIO_WRITER_POOL_SIZE_KEY,
  type SttAudioWriterMode,
  STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY,
  STT_CLIENT_CONNECT_TIMEOUT_MS_KEY,
  STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY,
  STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY,
  STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY,
  STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY,
  STT_DRAIN_TIMEOUT_MS_KEY,
  STT_EGRESS_HIGH_WATERMARK_BYTES_KEY,
  STT_GATEWAY_DEFAULTS,
  STT_RESUME_GRACE_MS_KEY,
  STT_RESUME_MAX_REPLAY_AGE_MS_KEY,
  STT_SESSION_CREATE_TIMEOUT_MS_KEY,
  STT_WS_PING_INTERVAL_MS_KEY,
  STT_WS_PING_MISSES_KEY,
} from '../../settings-registry/descriptors/stt-gateway.descriptors';
// BUG-066 OD-2 — the tenant-resolved reconnect policy served on stream-session create.
export * from './stt-reconnect-policy';
export * from './streamingSession.service.module';
// TASK-1184 W3 — the gateway's session state outside pod memory (resume on any pod, fencing).
export * from './session-state';
