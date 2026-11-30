// stt tuning knobs — the ~68 keys that used to be environment variables.
//
// lane C. `service-runtime.descriptors.ts` already carries stt's four
// CAPACITY knobs (`stt.modelCache.*`, `stt.workers.concurrency`,
// `stt.streaming.maxConcurrent`); this file carries everything else the service
// tunes at runtime — VAD, streaming geometry and timeouts, transcription
// chunking, punctuation, semantic endpointing, worker/threading, and the
// non-secret halves of the cloud engine connections.
//
// WHY THEY ARE HERE AND NOT IN `service-runtime.descriptors.ts`
// -------------------------------------------------------------
// That file's family is deliberately uniform: every key is a number, every key
// is `<service>.modelCache.*`-shaped capacity, and its descriptors are GENERATED
// from one defaults map with one metadata generator. These are not — they span
// booleans, strings, enums and floats, several are kill-switches, and each needs
// its own description. Folding them in would have forced that generator to grow
// a per-key exception table, which is the shape the registry exists to avoid.
// The two files share the tier, the scope and the `consumedBy` mechanism; they
// differ only in how their metadata is authored.
//
// EVERY `default` BELOW IS TRANSCRIBED VERBATIM FROM THE PYTHON FIELD
// -------------------------------------------------------------------
// Emitted from `Settings.model_fields[...].default` rather than retyped, and
// asserted against the Python side by `stt-runtime.descriptors.test.ts` +
// `apps/stt/tests/unit/test_task799_control_plane.py`. That is what makes this
// change BEHAVIOUR-NEUTRAL on an empty `GlobalSetting` table: with no row,
// `EffectiveSettingsService` resolves the descriptor default and labels it
// `source: 'env-fallback'`, so the service runs on exactly the values it ran on
// before. No seeding is required for this to land safely.
//
// THE `''` CONVENTION FOR NULLABLE STRINGS
// -----------------------------------------
// Five keys back a Python `str | None` field (`stt.azureSpeech.region`,
// `stt.azureFoundry.endpoint`, `stt.parakeetCpp.libraryPath`,
// `stt.vad.modelPath`, `stt.punctuation.modelCacheDir`). A `string` descriptor
// has no null literal, so their default is `''` and the consuming client reads
// an empty string as "no opinion — keep `None`". Adopting `''` as a real value
// would replace "unset, resolve it yourself" with an empty path.
//
// WHAT IS DELIBERATELY *NOT* HERE
// --------------------------------
//  • Credentials. Azure Speech, Azure Foundry, Sarvam and OpenAI ASR are all
//    BYOK: the key is resolved per request from `AiProviderConnection` and has
//    no settings field at all. Only the non-secret region/endpoint/base-URL is
//    below, and `sensitivity` stays `internal` throughout — the read service
//    filters `secret` off this route unconditionally.
//  • Anything that can vary BY TENANT. Owner decision D-1: the pull route is
//    PLATFORM scope, one cached snapshot per process forever, so every key here
//    is `maxScope: 'system'` + `globalOnly`. A tenant-varying value travels the
//    PUSH channel (per-request gateway injection) instead.
//  • `STORAGE_PROVIDER` and the `AZURE_STORAGE_*` companions. Their home is the
//    `storage.platformDefault.*` cascade (`tier: 'db-config'`, backed by the
// SYSTEM `TenantStorageConfig` row), and as of A.1 that tier IS
//    resolvable on the pull route — `storage.platformDefault.provider` now
//    declares `consumedBy: ['stt']` and `stt`'s `storage_provider` env path is
//    closed. Duplicating it as an `stt.storage.provider` key here would be the
//    second-home failure D-2 forbids, so it stays where it is.
//    (Historical note, because it explains the shape of this file: until that
//    lane existed, declaring `consumedBy` on a `db-config` key compiled,
//    deployed and served `null` forever — `resolveKey` catches the "no resolver"
//    throw and degrades to `env-fallback`. That is assessment RC-5, now closed.)

import { STT_DIARIZATION_DEFAULT_EMBEDDING_MODEL_SETTING_KEY, STT_RECORDING_DEFAULT_CAPTURE_MODE_SETTING_KEY } from '@arcaai/types';
import { SettingDescriptor } from '../registry.types';

/**
 * Registry key → the consuming Python field's CURRENT default, and the metadata
 * that makes the key legible to an admin.
 *
 * `killSwitch` marks the enforcing gates. The registry refuses to assemble a
 * kill-switch that defaults ON, which is exactly why `stt.pubsub.enabled` is
 * NOT marked as one — see its entry.
 */
type SttKnob = {
  dataType: 'boolean' | 'number' | 'string';
  default: boolean | number | string;
  label: string;
  description: string;
  category: string;
  killSwitch?: boolean;
  validate?: (value: unknown) => string | void;
};

/** TASK-1184 W8 — a whole number of seconds, at least `min`. */
function wholeSecondsAtLeast(min: number): (value: unknown) => string | void {
  return (value: unknown) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
      return `Must be a whole number of seconds, at least ${min}.`;
    }
  };
}

/** TASK-1184 W8 A6 — a whole number in `[min, max]`. */
function wholeNumberBetween(min: number, max: number): (value: unknown) => string | void {
  return (value: unknown) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      return `Must be a whole number from ${min} to ${max}.`;
    }
  };
}

const KNOBS: Record<string, SttKnob> = {
  // ── cloud engine connections: NOTHING is declared here any more ──────────
  // TASK-880 removed `stt.azureSpeech.region`, `stt.azureFoundry.{enabled,endpoint}`,
  // `stt.sarvam.baseUrl` and `stt.openai.baseUrl`.
  //
  // Their KEYS never lived here — every cloud STT engine is BYOK and its credential is
  // resolved per request from `AiProviderConnection`. These were the non-secret halves,
  // and they are properties of the CONNECTION: a connection reaches a loader only as a
  // `provider_overrides` entry, which exists only behind an ENABLED, KEYED row — the
  // same row that carries `baseUrl` and `region`. So a platform key could only ever
  // patch a row that forgot to set its own, while making a PUBLIC vendor endpoint the
  // silent default on a PHI platform.
  //
  // `stt.azureFoundry.enabled` was this file's only kill-switch. Its replacement is not
  // another flag: the row's three states ARE the gate — no row / disabled / keyless =
  // no entry = the engine cannot load — seeded OFF on the SYSTEM row, and now decidable
  // PER TENANT rather than once for the whole platform. Foundry also has its own
  // `azure-foundry` row now instead of aliasing `azure-speech`, so a tenant enabling
  // Speech no longer enables a PREVIEW service for its PHI.

  // ── local ggml runtimes ──────────────────────────────────────────────────
  'stt.parakeetCpp.libraryPath': {
    dataType: 'string',
    default: '',
    label: 'parakeet.cpp library path',
    description:
      'Filesystem path to libparakeet. Empty = the loader lazy-imports a Python binding module if ' +
      'one is present. No official upstream bindings exist, so this is how a deployment points at ' +
      'its own build.',
    category: 'STT Engines',
  },
  'stt.parakeetCpp.numThreads': {
    dataType: 'number',
    default: 4,
    label: 'parakeet.cpp CPU threads',
    description: 'CPU threads used for parakeet.cpp inference.',
    category: 'STT Engines',
  },
  'stt.whisperCpp.numThreads': {
    dataType: 'number',
    default: 8,
    label: 'whisper.cpp CPU threads',
    description: 'CPU threads used for whisper.cpp inference.',
    category: 'STT Engines',
  },
  // TASK-1009 — cross-stream batching for the faster-whisper (CTranslate2) engine.
  // HOST knobs: they size a batch for the device this stt process owns, which is
  // why they sit here (platform scope) and not on the agent. Off by default, and
  // with it off every decode takes the per-call path exactly as before.
  'stt.fasterWhisper.batch.enabled': {
    dataType: 'boolean',
    default: false,
    label: 'faster-whisper cross-stream batching',
    description:
      'Decode windows from concurrent streaming sessions on one faster-whisper model as one batch ' +
      '(one encoder pass for the whole batch). Applies to sessions started after the change; ' +
      'running sessions keep the mode they started with.',
    category: 'STT Engines',
  },
  'stt.fasterWhisper.batch.maxBatchSize': {
    dataType: 'number',
    default: 8,
    label: 'faster-whisper batch size',
    description:
      'Most windows one cross-stream batch decodes at once. Bounded by device memory: each window ' +
      'is a full 30 s encoder input whatever its length.',
    category: 'STT Engines',
  },
  'stt.fasterWhisper.batch.maxWaitMs': {
    dataType: 'number',
    default: 25,
    label: 'faster-whisper batch wait (ms)',
    description:
      'Longest a window waits for batch-mates before a partial batch decodes. Added latency for a ' +
      'lone stream; under load batches fill while the previous one decodes.',
    category: 'STT Engines',
  },
  'stt.fasterWhisper.batch.maxQueue': {
    dataType: 'number',
    default: 256,
    label: 'faster-whisper batch queue bound',
    description:
      'Windows allowed to wait for a batch per model. Beyond it a decode fails fast instead of ' +
      'building a backlog no session will live to read; admission control stays with the stream cap.',
    category: 'STT Engines',
  },
  // TASK-880 removed `stt.whisperCpp.maxAudioSeconds` and
  // `stt.whisperCpp.consultationPromptEnabled`.
  //
  // The first is the MODEL's decode window, not the box's: it applied one number to every
  // whisper.cpp row, including rows with a 30s context that never needed splitting. It is
  // `AiModel._metadata.asr.maxDecodeWindowSec`, so a fallback chain decodes on its own
  // window. The second gated two HARDCODED consultation lines the adapter prepended — but
  // WHAT prior context a decode gets is the agent's `instruction.initialPrompt`, which
  // already reached the adapter by another route, so the flag could only ever add a second
  // platform-authored prompt in front of the agent's own.

  // ── VAD (Silero v5) ──────────────────────────────────────────────────────
  // NOTHING is left here. `stt.vad.threshold`, `stt.vad.minSpeechDurationMs` and
  // `stt.vad.minSilenceDurationMs` went in TASK-872 (shadowed by the spec's own VAD
  // parameters), and TASK-880 took the last two:
  //
  //  • `stt.vad.modelPath` named the ONNX weights. The weights are an `AiModel`
  //    (`VOICE_ACTIVITY_DETECTION`) row whose `localPath` ALREADY travels on every
  //    session as `ResolvedAsrSpec.models.vad.localPath` — the platform key was a
  //    second way to say the same thing, and the only one the loader read.
  //  • `stt.vad.speechPadMs` is segment padding: a tuning choice beside the three
  //    knobs above it, all of which the agent has owned since TASK-861. It is
  //    `audioFrontEnd.vad.speechPadMs` now.

  // ── diarization / voice profiles ─────────────────────────────────────────
  // TASK-887 (owner decision, target model item 8) — `stt.diarization.hfModelId` and
  // `stt.voiceProfile.minSimilarity` are GONE. Diarization is a declared ASR-agent option:
  // the agent names the speaker-embedding model (`audioFrontEnd.diarization.embeddingModelSlug`,
  // resolved to the spec's `models.embedding`) and the confidence floor for attaching an
  // enrolled label (`audioFrontEnd.diarization.matchThreshold`). There is no platform embedding
  // SPACE any more: a `UserVoiceProfile` records the model that embedded it and matching only
  // considers profiles from that same model, so the platform has nothing left to declare.
  // What stays here is process placement, which is a property of the box, not of the agent.
  'stt.diarization.device': {
    dataType: 'string',
    default: 'auto',
    label: 'Diarization device',
    description: 'Device for pyannote inference: auto | cuda | cpu.',
    category: 'STT Audio',
  },
  // ── worker + runtime threading ───────────────────────────────────────────
  'stt.workers.pollTimeoutMs': {
    dataType: 'number',
    default: 1000,
    label: 'Worker poll max-backoff (ms)',
    description: 'Dramatiq consumer poll interval max-backoff.',
    category: 'STT Runtime',
  },
  'stt.workers.maxRetries': {
    dataType: 'number',
    default: 3,
    label: 'Worker max retries',
    description: 'Maximum retry attempts for a batch transcription job.',
    category: 'STT Runtime',
  },
  'stt.runtime.onnxNumThreads': {
    dataType: 'number',
    default: 0,
    label: 'ONNX Runtime intra-op threads',
    description:
      'Threads for ONNX Runtime intra-op parallelism. 0 = auto (recommended): the runtime sizes to ' +
      'physical core count with proper thread affinity. Set explicitly only when profiling shows a gain.',
    category: 'STT Runtime',
  },
  'stt.runtime.torchNumThreads': {
    dataType: 'number',
    default: 0,
    label: 'PyTorch intra-op threads',
    description:
      'Threads for PyTorch intra-op parallelism. 0 = auto (physical core count). In Kubernetes set ' +
      'this to match the CPU request/limit, or the process will over-subscribe the cores it was given.',
    category: 'STT Runtime',
  },
  'stt.runtime.torchNumInteropThreads': {
    dataType: 'number',
    default: 1,
    label: 'PyTorch inter-op threads',
    description:
      'Threads for PyTorch inter-op parallelism. 1 is optimal for single-request inference; raise it ' + 'only for concurrent batch processing.',
    category: 'STT Runtime',
  },
  'stt.gateway.timeoutSeconds': {
    dataType: 'number',
    default: 30,
    label: 'Gateway call timeout (s)',
    description:
      'Timeout for outbound calls to the API gateway. The gateway URL and key stay in env — they ' +
      'are bootstrap TRANSPORT, the means by which this process reaches the config source, so they ' +
      'cannot themselves come from it.',
    category: 'STT Runtime',
  },

  // ── batch transcription geometry ─────────────────────────────────────────
  'stt.transcription.timeoutSeconds': {
    dataType: 'number',
    default: 600,
    label: 'Transcription job timeout (s)',
    description: 'Maximum wall-clock time for one batch transcription job.',
    category: 'STT Transcription',
  },
  // TASK-880 removed `stt.transcription.chunkLengthS` and `.strideLengthS`. TASK-877
  // had already put both on the agent (`decoding.{chunkLengthSec,strideLengthSec}`,
  // owner decision #9) and made ONE of the two batch readers prefer the spec — leaving
  // the platform keys as a fallback that applied on the other path only. Both readers
  // now take the spec, and an agent that says nothing gets `InferenceConfig`'s own
  // defaults: the same 15s and `[4, 2]`, declared where every other engine default lives
  // instead of in two places at once.
  'stt.segmentMerge.gapThresholdS': {
    dataType: 'number',
    default: 2.0,
    label: 'VAD segment merge gap (s)',
    description:
      'Largest gap between adjacent VAD speech segments that still merges them into one inference ' +
      'chunk. Merging cuts the number of Whisper generate() calls, each of which carries ~6s of ' +
      'encoder overhead on CPU. 0 disables merging.',
    category: 'STT Transcription',
  },

  // ── fleet capacity (TASK-1184 W4) ─────────────────────────────────────────
  // The live-session limit of the WHOLE STT fleet, enforced by Redis leases every worker
  // shares (`apps/stt/src/stt/streaming/fleet_admission.py`). 0 is "no fixed number": the
  // fleet admits up to the sum of the capacities its LIVE workers declare (each worker's
  // execution profile, or `stt.streaming.maxConcurrent`), so it grows and shrinks with the
  // pods. A number belongs here only once measured (the §5.6 knee at 70–80 %), never guessed.
  'stt.capacity.maxStreams': {
    dataType: 'number',
    default: 0,
    label: 'Live transcription: fleet session limit',
    description:
      'The most live-transcription sessions the whole speech service fleet admits at once. A new session past it is ' +
      'refused (HTTP 429 with Retry-After; on the socket, close 1013). 0 = no fixed limit: the fleet admits up to the ' +
      'sum of what its running workers declare they can hold. Set it from a measured load test, at 70–80 % of the ' +
      'point where latency breaks down.',
    category: 'STT Streaming',
  },

  // ── streaming ────────────────────────────────────────────────────────────
  'stt.streaming.maxBatchSize': {
    dataType: 'number',
    default: 0,
    label: 'Streaming batch size',
    description: 'Maximum batch size for the dynamic batch scheduler (GPU inference). 0 = auto-detect from the ' + 'hardware execution profile.',
    category: 'STT Streaming',
  },
  // `stt.streaming.batchWaitMs` was here (TASK-872): the batch scheduler takes
  // its wait from the hardware execution profile, and no code read the knob.
  // `stt.streaming.embeddingDevice` and `stt.streaming.multiGpuStrategy` were
  // here (TASK-872). Device placement is decided by the hardware execution
  // profile and, for the embedding model, by the `ResolvedAsrSpec`; neither
  // string reached a reader.
  'stt.streaming.sessionPersistIntervalS': {
    dataType: 'number',
    default: 5.0,
    label: 'Session metadata persist interval (s)',
    description: 'How often streaming session metadata is written to Redis.',
    category: 'STT Streaming',
  },
  'stt.streaming.snapshotIntervalS': {
    dataType: 'number',
    default: 30.0,
    label: 'Audio snapshot interval (s)',
    description: 'Interval between audio snapshot uploads to object storage during an active session.',
    category: 'STT Streaming',
  },
  'stt.streaming.maxAudioBufferBytes': {
    dataType: 'number',
    default: 500000000,
    label: 'Per-session audio buffer cap (bytes)',
    description:
      'Hard cap on the in-memory audio buffer per session; past it new frames are dropped with a ' +
      'warning. ~500MB is about 87 minutes of 16kHz mono s16le audio.',
    category: 'STT Streaming',
  },
  'stt.streaming.sessionTimeoutS': {
    dataType: 'number',
    default: 60,
    label: 'Session inactivity timeout (s)',
    description: 'Inactivity before the reaper auto-finalizes a streaming session.',
    category: 'STT Streaming',
  },
  'stt.streaming.audioIdleTimeoutS': {
    dataType: 'number',
    default: 300,
    label: 'Audio idle timeout (s)',
    description: 'Time with no audio data before the service auto-stops a streaming session.',
    category: 'STT Streaming',
  },
  'stt.streaming.reaperIntervalS': {
    dataType: 'number',
    default: 300,
    label: 'Reaper scan interval (s)',
    description: 'Interval between background reaper scans for expired sessions.',
    category: 'STT Streaming',
  },
  'stt.streaming.pauseMaxSeconds': {
    dataType: 'number',
    default: 600,
    label: 'Capture pause limit (s)',
    description: 'Seconds a streaming session may stay capture-paused before the service publishes pause_expired and finalizes it.',
    category: 'STT Streaming',
  },

  'stt.streaming.transcriptPersistMaxAttempts': {
    dataType: 'number',
    default: 3,
    label: 'Transcript persist attempts',
    description:
      'Attempts to persist the durable streaming transcript to the gateway during finalize. The ' +
      'transcript is the clinical system of record AND the harness auto-draft trigger, so a ' +
      'transient blip is retried rather than swallowed; the endpoint is idempotent, so a retry never ' +
      'double-creates it. Must be >= 1.',
    category: 'STT Streaming',
  },
  'stt.streaming.transcriptPersistBackoffS': {
    dataType: 'number',
    default: 0.5,
    label: 'Transcript persist backoff (s)',
    description: 'Base backoff between durable-transcript persist retries; the delay scales with attempt number. ' + '0 disables the wait.',
    category: 'STT Streaming',
  },
  'stt.streaming.transcriptOutboxMaxAttempts': {
    dataType: 'number',
    default: 10,
    label: 'Transcript outbox re-drive attempts',
    description:
      'Re-drive attempts for a transcript in the durable Redis outbox before it is dropped with a ' +
      'loud alert. A PERMANENT (4xx) error is dropped immediately instead of consuming attempts.',
    category: 'STT Streaming',
  },
  'stt.streaming.inferenceDrainTimeoutS': {
    dataType: 'number',
    default: 60.0,
    label: 'Finalize drain timeout (s)',
    description:
      'How long finalize waits for the inference queue to drain before building the transcript. On ' +
      'timeout the still-queued tail utterances are transcribed inline rather than dropped, so the ' +
      'last utterance is never lost.',
    category: 'STT Streaming',
  },
  'stt.streaming.inferenceQueueMaxsize': {
    dataType: 'number',
    default: 64,
    label: 'Per-session inference queue bound',
    description:
      'Bound on the per-session in-process inference queue. Once full past the bounded wait the ' +
      'utterance is DROPPED with a counter rather than blocking the single ingestion dispatch loop — ' +
      'blocking there would stop acknowledging Redis audio frames and let the stream trim unread audio.',
    category: 'STT Streaming',
  },
  'stt.streaming.inferenceStopTimeoutS': {
    dataType: 'number',
    default: 30.0,
    label: 'Inference worker stop timeout (s)',
    description: "How long to wait for a session's inference worker to drain and stop, on both graceful removal " + 'and force-finalize.',
    category: 'STT Streaming',
  },
  // TASK-1184 W8 (OD-W7-24a) — the heartbeat also renews every session's fenced lease, whose TTL
  // is the heartbeat TTL. TTL >= 3 x interval: a descriptor validates one value, so apps/stt
  // raises a smaller TTL to 3 x the interval at start (the cross-field half of the rule).
  'stt.streaming.workerHeartbeatS': {
    dataType: 'number',
    default: 5,
    label: 'Worker heartbeat interval (s)',
    description:
      'How often a speech worker renews its session leases, refreshes its heartbeat key and re-asserts its admission slots. ' +
      'The heartbeat TTL must stay at least 3 times this value.',
    category: 'STT Streaming',
    validate: wholeSecondsAtLeast(1),
  },
  'stt.streaming.workerHeartbeatTtlS': {
    dataType: 'number',
    default: 15,
    label: 'Worker heartbeat TTL (s)',
    description:
      'TTL of the worker heartbeat key and of every session lease it holds: a worker silent this long is presumed dead and ' +
      'its sessions are taken over. Must be at least 3 times the heartbeat interval; a smaller value is raised to that.',
    category: 'STT Streaming',
    validate: wholeSecondsAtLeast(3),
  },
  'stt.streaming.orphanSweepIntervalS': {
    dataType: 'number',
    default: 10,
    label: 'Orphan sweep interval (s)',
    description:
      'How often a speech worker runs its maintenance: it looks for sessions whose worker is gone and takes over its fair ' +
      'share, frees leaked capacity slots, and reports teardown summaries nobody collected. Runs apart from the heartbeat.',
    category: 'STT Streaming',
    validate: wholeSecondsAtLeast(1),
  },
  // TASK-1184 W8 A6 (#74) — an orphan no worker can rebuild is retried with a back-off that
  // doubles from the sweep interval up to this cap, and ended as unrecoverable at the bound.
  'stt.streaming.recoveryMaxAttempts': {
    dataType: 'number',
    default: 5,
    label: 'Orphan rebuild attempts',
    description:
      'How many failed rebuilds of an orphaned streaming session are allowed before it is ended as unrecoverable ' +
      '(its keys then expire). Between attempts the wait doubles from the orphan sweep interval.',
    category: 'STT Streaming',
    validate: wholeNumberBetween(1, 50),
  },
  'stt.streaming.recoveryBackoffCapS': {
    dataType: 'number',
    default: 300,
    label: 'Orphan rebuild back-off cap (s)',
    description: 'The longest wait between two rebuild attempts of an orphaned streaming session.',
    category: 'STT Streaming',
    validate: wholeNumberBetween(10, 3600),
  },
  // TASK-1184 W8 A7 (#77) — the sweep reads the open-session index; the full keyspace pass is
  // the slow safety net for sessions the index lacks.
  'stt.streaming.recoveryFullScanIntervalS': {
    dataType: 'number',
    default: 600,
    label: 'Recovery full-scan interval (s)',
    description:
      'How often a speech worker walks every session key, not only the open-session index, to find orphaned sessions the ' +
      'index lacks (for example ones created before it existed). Every sweep in between reads the index only.',
    category: 'STT Streaming',
    validate: wholeNumberBetween(60, 86400),
  },
  'stt.streaming.audioStreamMaxlen': {
    dataType: 'number',
    default: 10000,
    label: 'Audio stream MAXLEN',
    description:
      'Approximate MAXLEN for the per-session Redis audio stream. The SINGLE source of truth for that ' +
      "bound — it is kept equal to the gateway bridge's XADD MAXLEN, which is the only production " +
      'writer. At 30-80ms per frame this retains minutes of audio.',
    category: 'STT Streaming',
  },
  'stt.streaming.resultStreamMaxlen': {
    dataType: 'number',
    default: 10000,
    label: 'Result stream MAXLEN',
    description:
      'Approximate MAXLEN for the per-session Redis result stream. High enough that a keeping-up ' +
      'consumer never misses a result; overflowed finals remain in the durable transcript.',
    category: 'STT Streaming',
  },
  'stt.streaming.audioTrimIntervalS': {
    dataType: 'number',
    default: 30.0,
    label: 'Audio stream trim interval (s)',
    description:
      'Minimum interval between XTRIM MINID calls on the consumed portion of the audio stream. ' +
      '0 disables consumed-portion trimming; the MAXLEN bound still applies.',
    category: 'STT Streaming',
  },
  'stt.streaming.initRetryIntervalS': {
    dataType: 'number',
    default: 5.0,
    label: 'Streaming start retry interval (s)',
    description:
      'Seconds before the first retry of a streaming-module start that failed at boot (Redis ' +
      'unreachable). Doubles after each failed retry up to the retry ceiling. Retrying stops once ' +
      'streaming is up.',
    category: 'STT Streaming',
  },
  'stt.streaming.initRetryMaxIntervalS': {
    dataType: 'number',
    default: 60.0,
    label: 'Streaming start retry ceiling (s)',
    description:
      'Ceiling on the delay between streaming-module start retries. It also bounds how often the ' +
      'stt.streaming.init_retry event is logged while streaming is down.',
    category: 'STT Streaming',
  },
  'stt.streaming.extraFillerPatterns': {
    dataType: 'string',
    default: '',
    label: 'Extra hallucination filler patterns',
    description:
      'Pipe-separated extra regex alternates appended to the streaming hallucination filler pattern. ' +
      'Empty = the built-in English + Malayalam filler forms only.',
    category: 'STT Streaming',
  },
  'stt.streaming.punctuationTimeoutS': {
    dataType: 'number',
    default: 0.4,
    label: 'Streaming punctuation timeout (s)',
    description:
      'How long a streaming FINAL waits for Cadence-Fast punctuation before the raw text is published ' +
      '(0.3-0.5s recommended). Applies only when the punctuation model resolves to cadence-fast.',
    category: 'STT Streaming',
  },
  // TASK-880 removed `stt.streaming.partialWindowS`. Its own description said to set it to
  // "the whisper.cpp force-emit window" — i.e. it was a property of the ASR MODEL, applied
  // as one number to every engine on the box. It is now
  // `AiModel._metadata.asr.partialWindowSec`, carried per chain on the spec.
  'stt.streaming.resultStreamExpireS': {
    dataType: 'number',
    default: 3600,
    label: 'Result stream TTL after close (s)',
    description: 'TTL for the Redis result-stream key once the session closes.',
    category: 'STT Streaming',
  },
  'stt.streaming.sessionMetadataExpireS': {
    dataType: 'number',
    default: 86400,
    label: 'Session metadata TTL after close (s)',
    description: 'TTL for the Redis session-metadata key once the session closes.',
    category: 'STT Streaming',
  },

  // TASK-877 removed the whole `stt.semanticEndpoint.*` family (enabled, minSilenceMs,
  // maxSilenceMs, confidenceThreshold, minWords, modelId) and `stt.streaming.partialIntervalS`.
  // Each duplicated a concept the ASR AGENT owns, and the owner's rule is that a redundant
  // setting from the old architecture is removed COMPLETELY, not dual-homed: endpointing mode,
  // its four tuning knobs, the end-of-utterance model and the partial cadence all arrive per
  // session on `ResolvedAsrSpec` (`streaming.{partialIntervalMs,endpointing,semantic}` plus the
  // new `endpointing` model role).
  //
  // `stt.semanticEndpoint.enabled` carried `killSwitch: true`. Its replacement is NOT a flag:
  // an agent selects `streaming.endpointing`, and the platform's veto is refusing to publish
  // an `endpointing` model row — the same shape the rest of the agent's model chain already
  // has. Nothing can turn semantic endpointing on behind the agent's back any more.

  // ── real-time event publishing ───────────────────────────────────────────
  'stt.pubsub.channelPrefix': {
    dataType: 'string',
    default: 'stt:transcription:',
    label: 'Transcription pub/sub channel prefix',
    description:
      'Redis pub/sub channel prefix for real-time transcription events; the full channel is ' +
      '{prefix}{jobId}. The gateway subscriber listens on the same channel to relay events over SSE, ' +
      'so the two must agree — changing this alone silently stops the relay.',
    category: 'STT Runtime',
  },
  'stt.pubsub.enabled': {
    dataType: 'boolean',
    default: true,
    // DELIBERATELY NOT `killSwitch: true`.
    //
    // The registry enforces that a kill-switch defaults OFF, and this one
    // defaults ON — correctly. Turning it off does not disable an enforcement
    // gate; it stops the real-time transcription event feed the clinician-facing
    // SSE relay is built on, so a "fail-safe" default of OFF would silently take
    // live transcription off the air on first deploy. The precedent for flipping
    // a default while migrating (`consultation.ocr.enabled`) applies to gates
    // that ENFORCE something, not to a data path.
    label: 'Transcription pub/sub enabled',
    description:
      'Publishes real-time transcription events to Redis pub/sub. When off the worker still calls the ' +
      'gateway for job lifecycle updates, but the live SSE relay receives nothing — turn it off only ' +
      'to shed load from the event path deliberately.',
    category: 'STT Runtime',
  },

  // ── punctuation restoration (Cadence) ────────────────────────────────────
  // TASK-877 removed `stt.punctuation.enabled` and `stt.punctuation.modelName`.
  // The first was a boot gate that returned early and so VETOED
  // `postProcessing.punctuation.enabled` on every agent's spec (and defaulted OFF,
  // meaning punctuation was globally unreachable); the second duplicated
  // `models.punctuation.slug`. Both are agent decisions now.
  //
  // The kill-switch is not needed to contain the loader hazard it cited: only the
  // legacy `cadence` wrapper fails under the pinned transformers 5.x (the exact name
  // `cadence-fast` loads fine), and the service latches off after ONE failed load,
  // degrading to passthrough with a single warning.
  //
  // The three below are KEPT: device placement, cache directory and window width
  // describe the HOST, not the agent's behaviour.
  'stt.punctuation.modelCacheDir': {
    dataType: 'string',
    default: '',
    label: 'Punctuation model cache dir',
    description: 'Cache directory for punctuation model weights. Empty = the default HuggingFace cache.',
    category: 'STT Transcription',
  },
  'stt.punctuation.device': {
    dataType: 'string',
    default: 'auto',
    label: 'Punctuation device',
    description: 'Device for punctuation inference: cpu | cuda | auto.',
    category: 'STT Transcription',
  },
  'stt.punctuation.maxLength': {
    dataType: 'number',
    default: 300,
    label: 'Punctuation max sequence length',
    description: 'Maximum sequence length / sliding-window width for the punctuation model.',
    category: 'STT Transcription',
  },
};

/** The knobs above, as descriptors — every one of them rides the stt PULL route (`consumedBy: ['stt']`). */
export const STT_RUNTIME_PULL_SETTINGS: SettingDescriptor[] = Object.entries(KNOBS).map<SettingDescriptor>(([key, knob]) => ({
  key,
  // D-2: `global-kv` is the one tier with a complete read + write + cascade +
  // invalidate loop. Every migrated Python knob defaults to it.
  tier: 'global-kv',
  dataType: knob.dataType,
  // Never `secret` — the read service filters secrets off this route
  // unconditionally, and no credential appears in this file by construction.
  sensitivity: 'internal',
  // D-1: PLATFORM scope. One cached snapshot per stt process, forever.
  maxScope: 'system',
  editableBy: 'all',
  globalOnly: true,
  // TUNING, so an unwritten row degrades to the descriptor default rather than
  // failing the pull. `resolveKey` already turns a control-plane miss into
  // `env-fallback` with a null value, which the Python client reads as "keep my
  // bootstrap value" — `open-to-default` keeps that contract exact.
  failMode: 'open-to-default',
  // The ONE wiring step: this is what puts the key on
  // `GET /internal/effective-config?service=stt`.
  consumedBy: ['stt'],
  category: knob.category,
  ...(knob.killSwitch ? { killSwitch: true } : {}),
  ...(knob.validate ? { validate: knob.validate } : {}),
  label: knob.label,
  description: knob.description,
  default: knob.default,
}));

/** A registry model slug: lower/upper alphanumerics, then `.`, `_`, `-` — what `AiModel.slug` admits. */
const MODEL_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

/**
 * TASK-1048 (owner decision OD-2, 2026-10-06) — the platform default speaker-embedding model.
 *
 * NOT a pull-route knob, which is why it sits outside `KNOBS`: it is read by the GATEWAY
 * (`AsrAgentResolverService`), per session, for the session's TENANT — consulted only when an ASR
 * agent enables diarization and names no `audioFrontEnd.diarization.embeddingModelSlug`. The slug
 * is then resolved exactly like an agent-named one (a SPEAKER_EMBEDDING `AiModel` visible to the
 * tenant). Unresolvable ⇒ diarization is switched off for that session with a
 * `DIARIZATION_MODEL_MISSING` warning; it never refuses the session.
 *
 * - tenant → SYSTEM, widened on ABSENCE only (`maxScope: 'tenant'`) — a tenant may choose its own
 *   default space; the SYSTEM row is the fallback for tenants with no opinion.
 * - MODEL SELECTION, so `failMode: 'closed'` with NO code default (rule 09): the platform value is
 *   the SEEDED SYSTEM row (`seed/11d-stt-diarization-default-setting.ts`, `wespeaker-voxceleb-resnet34`).
 *   A literal here would re-hardcode the selection the seed exists to own.
 * - No `consumedBy`: a tenant-varying key must never ride the platform-scope pull snapshot (D-1).
 *
 * The key is the frozen contract constant (`@arcaai/types`), not a literal, so the descriptor and
 * every reader name one string.
 */
export const STT_DIARIZATION_DEFAULT_EMBEDDING_MODEL_SETTING: SettingDescriptor = {
  key: STT_DIARIZATION_DEFAULT_EMBEDDING_MODEL_SETTING_KEY,
  tier: 'global-kv',
  dataType: 'string',
  sensitivity: 'internal',
  maxScope: 'tenant',
  editableBy: 'GlobalSetting',
  failMode: 'closed',
  category: 'STT Audio',
  label: 'Default speaker-embedding model',
  description:
    'The speaker-embedding model (an AiModel slug of task SPEAKER_EMBEDDING) a speech-to-text agent diarizes with when it ' +
    'enables speaker diarization but names no `audioFrontEnd.diarization.embeddingModelSlug` of its own. Resolved tenant first, ' +
    'then the platform value. It is also the vector space voice profiles enrolled against such an agent are stored in, so ' +
    'changing it makes earlier enrolments stop matching. When it is unset, or names a model this tenant cannot see, ' +
    'diarization is switched off for the session and the session reports DIARIZATION_MODEL_MISSING — transcription still runs.',
  validate: (value: unknown) => {
    if (typeof value !== 'string' || !MODEL_SLUG.test(value)) {
      return 'must be the slug of a SPEAKER_EMBEDDING model, for example wespeaker-voxceleb-resnet34';
    }
  },
};

/** TASK-1184 W4 — the fleet session limit (a pull-route knob above, read by `apps/stt`). */
export const STT_CAPACITY_MAX_STREAMS_KEY = 'stt.capacity.maxStreams';

/** TASK-1184 W4 — one tenant's share of the fleet (tenant → SYSTEM, resolved by the gateway). */
export const STT_CAPACITY_PER_TENANT_MAX_STREAMS_KEY = 'stt.capacity.perTenantMaxStreams';

/**
 * TASK-1184 W4 (OD-4 / OD-19) — how many live-transcription sessions ONE tenant may hold across
 * the whole STT fleet.
 *
 * - tenant → SYSTEM, widened on ABSENCE only (`maxScope: 'tenant'`): a tenant row is that tenant's
 *   share; the SYSTEM row is the share of every tenant with no row of its own.
 * - `globalOnly`: the fleet is shared GPU capacity, so a tenant's share is the PLATFORM admin's
 *   to set, per tenant. A tenant admin raising its own share would take it from every other tenant.
 * - No `consumedBy` (D-1): a tenant-varying key never rides the platform pull snapshot. The gateway
 *   resolves it per session (`resolveSttTenantMaxStreams`) and pushes it on the STT create body
 *   (`tenant_max_streams`).
 * - `default: 0` = no per-tenant cap (the fleet limit alone binds). No number is guessed here: the
 *   platform default comes from measurement (§5.6), written as the SYSTEM row.
 * - `open-to-default`: an unreadable value admits under the fleet limit rather than refusing every
 *   session of the tenant.
 */
export const STT_CAPACITY_PER_TENANT_MAX_STREAMS_SETTING: SettingDescriptor = {
  key: STT_CAPACITY_PER_TENANT_MAX_STREAMS_KEY,
  tier: 'global-kv',
  dataType: 'number',
  sensitivity: 'internal',
  maxScope: 'tenant',
  editableBy: 'GlobalSetting',
  globalOnly: true,
  failMode: 'open-to-default',
  default: 0,
  category: 'STT Streaming',
  label: 'Live transcription: sessions per tenant',
  description:
    "The most live-transcription sessions one tenant may hold at once across the whole speech service fleet. A tenant's " +
    'own value wins; tenants without one get the platform value. 0 = no per-tenant limit (only the fleet limit applies). ' +
    'A session past it is refused (HTTP 429 with Retry-After; on the socket, close 1013), and other tenants are not affected.',
  validate: (value: unknown) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      return 'Must be a whole number of 0 or more (0 = no per-tenant limit).';
    }
  },
};

/** TASK-1184 W8 F9 (OD-W7-47) — the store-memory admission threshold (read by the gateway). */
export const STT_CAPACITY_STORE_MEMORY_FRACTION_KEY = 'stt.capacity.storeMemoryMaxFraction';

/** The bounds a platform admin may set the threshold within (inclusive). */
export const STT_CAPACITY_STORE_MEMORY_FRACTION_BOUNDS = { min: 0.5, max: 0.95 } as const;

/** Whether `value` is a threshold the gateway may apply. */
export function isSttStoreMemoryFraction(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= STT_CAPACITY_STORE_MEMORY_FRACTION_BOUNDS.min &&
    value <= STT_CAPACITY_STORE_MEMORY_FRACTION_BOUNDS.max
  );
}

/**
 * TASK-1184 W8 F9 (OD-W7-47, E-9 r2) — refuse NEW live-transcription sessions while the realtime
 * store (Valkey/Redis) has used this fraction of its `maxmemory` or more.
 *
 * - SYSTEM only (`maxScope: 'system'`, `globalOnly`): the store is shared by every tenant, so its
 *   head-room is the platform admin's to set; a per-tenant value would let one tenant fill it.
 * - Read by the GATEWAY on every create (`SttStoreMemoryAdmission`), so no `consumedBy`.
 * - `open-to-default`: an unreadable or out-of-bounds row is the default, never "refuse everyone".
 * - Default 0.8 (owner, OD-W7-47): room for the backlog of the sessions already admitted to keep
 *   growing while the consumers catch up, without reaching noeviction OOM.
 */
export const STT_CAPACITY_STORE_MEMORY_FRACTION_SETTING: SettingDescriptor = {
  key: STT_CAPACITY_STORE_MEMORY_FRACTION_KEY,
  tier: 'global-kv',
  dataType: 'number',
  sensitivity: 'internal',
  maxScope: 'system',
  editableBy: 'GlobalSetting',
  globalOnly: true,
  failMode: 'open-to-default',
  default: 0.8,
  category: 'STT Streaming',
  label: 'Live transcription: store memory limit for new sessions',
  description:
    'New live-transcription sessions are refused (HTTP 429 STT_CAPACITY_EXCEEDED, scope store_memory, with Retry-After) while ' +
    'the realtime store has used this fraction of its maxmemory or more. Sessions already running, and resumes, are never ' +
    'refused. A store with no maxmemory, or one whose memory cannot be read, never refuses. From 0.5 to 0.95.',
  validate: (value: unknown) => {
    if (!isSttStoreMemoryFraction(value)) {
      return `Must be a number from ${STT_CAPACITY_STORE_MEMORY_FRACTION_BOUNDS.min} to ${STT_CAPACITY_STORE_MEMORY_FRACTION_BOUNDS.max}.`;
    }
  },
};

const CAPTURE_MODES: readonly unknown[] = ['RAW_AND_PROCESSED', 'RAW_ONLY', 'PROCESSED_ONLY', 'NONE'];

/**
 * TASK-1151 (OD-1) — the capture mode of a tenant with no opinion. `maxScope: 'system'` because the
 * tenant half already has a home, `TenantFrontendConfig.captureMode`; a tenant row here would be a
 * second control over one value. Read by the gateway, so it declares no `consumedBy`.
 */
export const STT_RECORDING_DEFAULT_CAPTURE_MODE_SETTING: SettingDescriptor = {
  key: STT_RECORDING_DEFAULT_CAPTURE_MODE_SETTING_KEY,
  tier: 'global-kv',
  dataType: 'string',
  sensitivity: 'internal',
  maxScope: 'system',
  editableBy: 'GlobalSetting',
  failMode: 'open-to-default',
  default: 'RAW_AND_PROCESSED',
  category: 'STT Audio',
  label: 'Default consultation recording capture',
  description:
    'Which audio a streaming session stores and registers as the consultation recording, for a tenant whose own capture mode is ' +
    'unset: RAW_AND_PROCESSED, RAW_ONLY, PROCESSED_ONLY or NONE. A tenant that set its capture mode is never affected, NONE included. ' +
    'The audio is PHI, and a change applies to the next session; audio already stored is not touched.',
  validate: (value: unknown) => {
    if (!CAPTURE_MODES.includes(value)) return 'must be one of RAW_AND_PROCESSED, RAW_ONLY, PROCESSED_ONLY, NONE';
  },
};

/**
 * Everything this file declares: the pull-route knobs, plus the four gateway-read keys above.
 * `registry.ts` assembles THIS list; the pull-route governance asserts on
 * {@link STT_RUNTIME_PULL_SETTINGS}.
 */
// ── TASK-1184 W5 — the batch-STT Temporal worker's governed values ─────────────────────
// Read once at worker start over the stt pull route (`stt/transcription/temporal/client.py`).
// The Transit mount + key name are CONFIGURATION, not a literal or an env var (rule 00): only what
// AUTHENTICATES to Vault (`VAULT_ADDR`, the `hope-stt` AppRole) stays in env. A worker that cannot
// resolve them with encryption on refuses to start; the shutdown budget is tuning and fails safe.
export const STT_BATCH_TEMPORAL_TRANSIT_MOUNT_KEY = 'stt.batch.temporal.transitMount';
export const STT_BATCH_TEMPORAL_TRANSIT_KEY_NAME_KEY = 'stt.batch.temporal.transitKeyName';
export const STT_BATCH_TEMPORAL_GRACEFUL_SHUTDOWN_SECONDS_KEY = 'stt.batch.temporal.gracefulShutdownSeconds';

/** One Vault path segment: no slash, no dot-dot, so a value can never point outside its mount. */
const VAULT_PATH_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const vaultSegmentProblem = (value: unknown): string | void =>
  typeof value === 'string' && VAULT_PATH_SEGMENT.test(value) ? undefined : 'Letters, digits, "_" and "-" only (one Vault path segment).';

const batchTemporalPull = (
  entry: Pick<SettingDescriptor, 'key' | 'dataType' | 'label' | 'description' | 'default' | 'validate'>,
): SettingDescriptor => ({
  ...entry,
  tier: 'global-kv',
  sensitivity: 'internal',
  maxScope: 'system',
  editableBy: 'all',
  globalOnly: true,
  failMode: 'open-to-default',
  consumedBy: ['stt'],
  category: 'STT Transcription',
});

export const STT_BATCH_TEMPORAL_PULL_SETTINGS: SettingDescriptor[] = [
  batchTemporalPull({
    key: STT_BATCH_TEMPORAL_TRANSIT_MOUNT_KEY,
    dataType: 'string',
    label: 'Batch transcription: Vault Transit mount',
    description:
      'The Vault Transit mount the batch Temporal worker envelope-encrypts its workflow payloads with. The worker’s ' +
      'AppRole (`hope-stt`) must be granted `datakey/wrapped` and `decrypt` on the key below under this mount. Read at ' +
      'worker start.',
    default: 'transit',
    validate: vaultSegmentProblem,
  }),
  batchTemporalPull({
    key: STT_BATCH_TEMPORAL_TRANSIT_KEY_NAME_KEY,
    dataType: 'string',
    label: 'Batch transcription: Vault Transit key',
    description:
      'The Transit key that wraps the batch worker’s payload data keys. Defaults to `hope-temporal`, the key the ' +
      'harness already uses, so one Temporal namespace and one codec server cover both. Read at worker start.',
    default: 'hope-temporal',
    validate: vaultSegmentProblem,
  }),
  batchTemporalPull({
    key: STT_BATCH_TEMPORAL_GRACEFUL_SHUTDOWN_SECONDS_KEY,
    dataType: 'number',
    label: 'Batch transcription: worker shutdown grace (seconds)',
    description:
      'How long a stopping batch worker lets running jobs finish before it stops them at a chunk boundary; another ' +
      'worker then resumes them from their checkpoint. The pod’s termination grace period must be longer. Read at ' +
      'worker start.',
    default: 120,
    validate: (value: unknown) =>
      typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 3_600 ? undefined : 'Must be a whole number from 0 to 3600.',
  }),
];

export const STT_RUNTIME_SETTINGS: SettingDescriptor[] = [
  ...STT_RUNTIME_PULL_SETTINGS,
  STT_DIARIZATION_DEFAULT_EMBEDDING_MODEL_SETTING,
  STT_RECORDING_DEFAULT_CAPTURE_MODE_SETTING,
  STT_CAPACITY_PER_TENANT_MAX_STREAMS_SETTING,
  STT_CAPACITY_STORE_MEMORY_FRACTION_SETTING,
  ...STT_BATCH_TEMPORAL_PULL_SETTINGS,
];
