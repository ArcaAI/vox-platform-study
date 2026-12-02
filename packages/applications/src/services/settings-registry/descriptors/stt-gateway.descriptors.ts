// TASK-944 lane A — the GATEWAY-side budget for opening an STT streaming session.
//
// ## Why this key exists
//
// `StreamingSessionService.createSession` carried `timeout: 15000` as a literal on the
// gateway → `POST /internal/streaming/sessions` hop. Measured on `hope-v2-dev`
// (2026-09-10 09:37Z), the FIRST session after an STT pod restart:
//
//     stt.access  POST /internal/streaming/sessions  status_code 201  duration_ms 16870.07
//     api         StreamingSessionService  "Failed to create streaming session"
//                 error: "timeout of 15000ms exceeded"  (ECONNABORTED)
//     api         POST audio/transcription-jobs/stream/session -> 503 in 15027ms
//
// STT SUCCEEDED, 1 870 ms after the gateway had already given up and 503'd the
// clinician. A warm session is 0.1–0.5 s, so the literal failed on exactly one request
// per deploy — the first one — and never in a test.
//
// ## Why it is a descriptor and not a bigger literal
//
// A cold-start budget moves whenever the model set, the GPU contention profile or the
// weight cache changes. `09-infrastructure-devops.md` §Configuration Tiers corollary L1:
// a value that must change without a restart is not a deploy-time constant. Bumping
// `15000` to `30000` re-creates the same defect the first time a cold start crosses the
// new line, and does so on a platform where the only remedy is a redeploy. Making it
// `global-kv` / `open-to-default` means a super admin's write governs the NEXT session
// open, with no rebuild.
//
// ## Why the default is 60000
//
// The same reasoning as `consultation.realtime.textTimeoutMs`, which fixed the identical
// shape of defect one lane over: a budget must sit ABOVE the tail it protects against, or
// it converts a slow call into no call at all. The measured cold start is 16.87 s on an
// otherwise-idle cluster; whisper + embedding weights load under GPU contention. The
// timeout is not a UX dial — a warm session never reaches it, and the answer to a slow
// cold start is a warmed pod, not an early abort that turns a working STT into a 503.
//
// ## Why it lives HERE and not in `stt-runtime.descriptors.ts`
//
// Every key in that file is `consumedBy: ['stt']` — pulled BY the Python service over
// `GET /internal/effective-config`. This one is read by the GATEWAY, about its own
// outbound call, and `apps/stt` has no use for it. Declaring `consumedBy` on it would put
// a key on the pull route that no Python reader consumes; the naming follows the other
// gateway-side hop budgets (`phiRedaction.requestTimeoutMs`,
// `consultation.realtime.textTimeoutMs`) rather than the `stt.*` pull family, so the two
// namespaces stay legible.

import {
  DEFAULT_STT_ACK_STALL_TIMEOUT_MS,
  DEFAULT_STT_CONNECT_TIMEOUT_MS,
  DEFAULT_STT_IDLE_PING_INTERVAL_MS,
  DEFAULT_STT_RECONNECT_POLICY,
  MAX_TIMER_DELAY_MS,
  sttReconnectPolicyProblem,
} from '@arcaai/types';
import { SettingDescriptor } from '../registry.types';

/** The governed gateway→STT session-create budget (ms). */
export const STT_SESSION_CREATE_TIMEOUT_MS_KEY = 'sttStreaming.sessionCreateTimeoutMs';

/**
 * TASK-985 (ST-5) — the WS egress high watermark, in bytes of `bufferedAmount`.
 *
 * Above it the gateway DROPS partial transcripts and QUEUES finals. It was the module-scope
 * `process.env.STT_WS_EGRESS_HIGH_WATERMARK_BYTES` read at import in `stt-ws.gateway.ts`, i.e.
 * a value that could only change with a pod restart.
 */
export const STT_EGRESS_HIGH_WATERMARK_BYTES_KEY = 'sttStreaming.egressHighWatermarkBytes';

/** TASK-985 (ST-5) — the resume grace window (ms) a transient socket drop keeps the session for. */
export const STT_RESUME_GRACE_MS_KEY = 'sttStreaming.resumeGraceMs';

/**
 * BUG-066 OD-2 — the CLIENT reconnect policy, resolved by the gateway for the request tenant and
 * served on the stream-session create response (`reconnectPolicy`). Tenant → SYSTEM cascade, like
 * the resume grace window it has to fit inside.
 */
export const STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY = 'sttStreaming.clientReconnectMaxAttempts';
export const STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY = 'sttStreaming.clientReconnectBaseDelayMs';
export const STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY = 'sttStreaming.clientReconnectMaxDelayMs';

/**
 * TASK-1184 W8 E1 (OD-W7-34, 2026-11-22) — the CLIENT ack-stall liveness timeout, served beside the
 * reconnect policy (`reconnectPolicy.ackStallTimeoutMs`). Lab E-18: a gateway VM powered off behind a
 * live Traefik left every client socket open and silent, with no close and no reconnect, until the
 * acked audio expired. A client with unacked audio that hears nothing for this long resumes.
 */
export const STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY = 'sttStreaming.clientAckStallTimeoutMs';

/**
 * TASK-1184 W8 E2 (OD-W7-37, 2026-11-23) — the CLIENT connect/handshake timeout, served beside the
 * reconnect policy (`reconnectPolicy.connectTimeoutMs`). Lab E-18 (node repeat): Traefik proxied each
 * WebSocket upgrade to a powered-off pod and failed it only at its 30 s dial timeout, so resumes
 * landed after the replay ring had rolled. A connect attempt with no `ready` this long is abandoned.
 */
export const STT_CLIENT_CONNECT_TIMEOUT_MS_KEY = 'sttStreaming.clientConnectTimeoutMs';

/**
 * TASK-1184 OD-W7-60 (F-E6-11, 2026-11-28) — the CLIENT idle ping interval, served beside the
 * reconnect policy (`reconnectPolicy.idlePingIntervalMs`). Lab E-6 r7: an idle client of a gateway pod
 * lost with its node heard of it only at the ingress idle timeout (~180 s), after its stored session
 * state (160 s) had expired. A ready socket that hears nothing this long pings and arms the ack-stall timer.
 */
export const STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY = 'sttStreaming.clientIdlePingIntervalMs';

/** TASK-985 (ST-5) — the oldest a buffered PARTIAL may be and still be replayed on resume (ms). */
export const STT_RESUME_MAX_REPLAY_AGE_MS_KEY = 'sttStreaming.resumeMaxReplayAgeMs';

/** TASK-985 (M-47) — how often the gateway pings each live STT socket (ms). */
export const STT_WS_PING_INTERVAL_MS_KEY = 'sttStreaming.wsPingIntervalMs';

/** TASK-985 (M-47) — consecutive unanswered pings before the socket is terminated. */
export const STT_WS_PING_MISSES_KEY = 'sttStreaming.wsPingMissesBeforeTerminate';

/**
 * TASK-1184 W2 (OD-10) — how often the gateway tells a client which audio is durable
 * (`{type:'audio_ack', seq}`), in ms. Batched, never per frame: 10–125 frames/s/session.
 */
export const STT_AUDIO_ACK_INTERVAL_MS_KEY = 'sttStreaming.audioAckIntervalMs';

/**
 * TASK-1184 W2 (OD-9, AC-6) — bytes of audio ONE session may have submitted to Redis and not yet
 * seen acknowledged. Above it the gateway sheds the session (close 1013, the client replays).
 */
export const STT_AUDIO_IN_FLIGHT_MAX_BYTES_KEY = 'sttStreaming.audioInFlightMaxBytes';

/** TASK-1184 W2 — the `retryAfterMs` hint on a 1013 shed close (ms). */
export const STT_AUDIO_SHED_RETRY_AFTER_MS_KEY = 'sttStreaming.audioShedRetryAfterMs';

/** TASK-1184 W3 (OD-12) — the longest a SIGTERM drain waits for in-flight audio writes (ms). */
export const STT_DRAIN_TIMEOUT_MS_KEY = 'sttStreaming.drainTimeoutMs';

/**
 * TASK-1184 W2b (§5.3, OD-10) — how durable audio must be before the gateway acks it.
 * `none`: a resolved XADD is the ack (W2). `local`: `WAITAOF 1 0` (fsynced on the primary).
 * `replica`: `WAITAOF 1 N` — fsynced on the primary and on EVERY replica `online` on that primary
 * when the wait is issued (N read from `INFO replication` on the durability connection, per primary
 * in Cluster mode, never below 1) — Profile M. TASK-1184 OD-W7-62 (F-E6-9): it was `WAITAOF 1 1`,
 * which ANY one replica met, so a lagging replica Sentinel promoted lost the audio acked in its lag
 * (E-6 r10). A replica not online at the wait is not counted.
 */
export const STT_AUDIO_DURABILITY_LEVEL_KEY = 'sttStreaming.audioDurabilityLevel';

/** TASK-1184 W2b — the longest one `WAITAOF` may block before the ack interval counts it unmet (ms). */
export const STT_AUDIO_DURABILITY_TIMEOUT_MS_KEY = 'sttStreaming.audioDurabilityTimeoutMs';

/** The three durability levels `sttStreaming.audioDurabilityLevel` may name. */
export const STT_AUDIO_DURABILITY_LEVELS = ['none', 'local', 'replica'] as const;
export type SttAudioDurabilityLevel = (typeof STT_AUDIO_DURABILITY_LEVELS)[number];

/**
 * TASK-1184 OD-W7-62 — the `numReplicas` marker for "every replica `online` on the primary the wait
 * targets, at least 1", resolved by the audio bridge at wait time (not a count known here).
 */
export const STT_AUDIO_DURABILITY_ALL_ONLINE_REPLICAS = 'all-online' as const;

/** What one level asks `WAITAOF` for: a fixed replica count, or {@link STT_AUDIO_DURABILITY_ALL_ONLINE_REPLICAS}. */
export interface SttAudioDurabilityWaitAof {
  numLocal: number;
  numReplicas: number | typeof STT_AUDIO_DURABILITY_ALL_ONLINE_REPLICAS;
}

/** What each level asks `WAITAOF` for; `null` = no wait (today's ack). */
export const STT_AUDIO_DURABILITY_WAITAOF: Readonly<Record<SttAudioDurabilityLevel, SttAudioDurabilityWaitAof | null>> = {
  none: null,
  local: { numLocal: 1, numReplicas: 0 },
  replica: { numLocal: 1, numReplicas: STT_AUDIO_DURABILITY_ALL_ONLINE_REPLICAS },
};

/**
 * TASK-1184 W2c (OD-9, E-2) — the gateway's Redis audio-writer topology: `single` (one connection,
 * today), `autopipeline` (one connection, ioredis auto-pipelining) or `pool` (N connections, each
 * session pinned to one). Read once when the audio bridge connects: a change needs a gateway restart.
 */
export const STT_AUDIO_WRITER_MODE_KEY = 'sttStreaming.audioWriter.mode';

/** TASK-1184 W2c — writer connections in `pool` mode (2–16). Ignored by the other modes. */
export const STT_AUDIO_WRITER_POOL_SIZE_KEY = 'sttStreaming.audioWriter.poolSize';

/** The three writer topologies `sttStreaming.audioWriter.mode` may name. */
export const STT_AUDIO_WRITER_MODES = ['single', 'autopipeline', 'pool'] as const;
export type SttAudioWriterMode = (typeof STT_AUDIO_WRITER_MODES)[number];

/** Bounds of `sttStreaming.audioWriter.poolSize`: a pool of one is `single`; 16 is far above E-2's range. */
export const STT_AUDIO_WRITER_POOL_SIZE_MIN = 2;
export const STT_AUDIO_WRITER_POOL_SIZE_MAX = 16;

/**
 * TASK-1184 W8 (C-W8-5) — where the gateway creates a NEW streaming session. `p2c`: it reads the
 * live STT workers from Redis, takes two at random and calls the less loaded one's pod IP.
 * `service`: the ClusterIP Service picks, as before W8. Read on every create.
 */
export const STT_PLACEMENT_MODE_KEY = 'sttStreaming.placementMode';

/**
 * TASK-1184 W8 (C-W8-5) — whether per-session STT calls (status, switch, teardown) go straight to
 * the worker that holds the session (`X-Hope-Owner-Routed: 1`). Off: every call goes through the
 * Service. Read on every call.
 */
export const STT_OWNER_ROUTING_KEY = 'sttStreaming.ownerRouting';

/** The two placement modes `sttStreaming.placementMode` may name. */
export const STT_PLACEMENT_MODES = ['service', 'p2c'] as const;
export type SttPlacementMode = (typeof STT_PLACEMENT_MODES)[number];

/** TASK-992 — how many times a batch job may be reclaimed from a dead worker before it is marked DEAD. */
export const STT_BATCH_MAX_RECLAIMS_KEY = 'stt.batch.maxReclaims';

/** TASK-992 — how long a PROCESSING batch job may go without a write before the reaper fails it (minutes). */
export const STT_BATCH_STALE_PROCESSING_MINUTES_KEY = 'stt.batch.staleProcessingMinutes';

/** TASK-992 — the reaper's scan cadence. */
export const STT_BATCH_REAPER_CRON_KEY = 'stt.batch.reaper.cron';

/**
 * TASK-1184 W5 — which engine runs batch transcription: `dramatiq` (today) or `temporal`.
 * SYSTEM tier, default `dramatiq`. Dramatiq is removed one stable release after the flip (§5.8).
 */
export const STT_BATCH_ENGINE_KEY = 'stt.batch.engine';

/** TASK-1184 W5 — batch jobs one tenant may have started in Temporal at once (tenant → SYSTEM). */
export const STT_BATCH_PER_TENANT_MAX_IN_FLIGHT_KEY = 'stt.batch.perTenantMaxInFlight';

/** TASK-1184 W5 — the GPU pool batch workflows are started on (task queue `stt-batch-<pool>`). */
export const STT_BATCH_TEMPORAL_POOL_KEY = 'stt.batch.temporal.pool';

/** TASK-1184 W5 — how often the gateway runs a fairness release pass (seconds). */
export const STT_BATCH_RELEASE_INTERVAL_SECONDS_KEY = 'stt.batch.fairness.releaseIntervalSeconds';

/** The two batch engines `stt.batch.engine` may name. */
export const STT_BATCH_ENGINES = ['dramatiq', 'temporal'] as const;

/** Same rule as the Python `task_queue_for_pool`: a Kubernetes-label-shaped name. */
const STT_BATCH_POOL_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
const STT_BATCH_MAX_IN_FLIGHT_CEILING = 1_000;

/** BUG-042 — how old a QUEUED/PROCESSING STREAMING row must be before the reaper asks STT whether its session still exists (minutes). */
export const STT_STREAMING_STALE_MINUTES_KEY = 'stt.streaming.staleMinutes';

/**
 * Code defaults for the gateway-side STT budgets — the single source of truth shared by
 * the descriptor below and `StreamingSessionService`, so the two can never disagree
 * about what "no row" means.
 */
export const STT_GATEWAY_DEFAULTS = {
  [STT_SESSION_CREATE_TIMEOUT_MS_KEY]: 60_000,
  // TASK-985 ST-5. 512 KiB of queued captions is ~50 s of stale transcript in flight to a
  // client that is already not keeping up; by the time it drains, everything in it is
  // clinically useless. 32 KiB bounds the staleness to a few seconds, which is the whole
  // point of dropping under back-pressure rather than queueing.
  [STT_EGRESS_HIGH_WATERMARK_BYTES_KEY]: 32 * 1024,
  // TASK-1184 W2e (OD-W7-19): 60 s, not 15 s, so a session outlasts one Redis restart plus the
  // cache client's reconnect and the SDK's backoff (E-4: at 15 s sessions expired after Redis was back).
  [STT_RESUME_GRACE_MS_KEY]: 60_000,
  [STT_RESUME_MAX_REPLAY_AGE_MS_KEY]: 10_000,
  [STT_WS_PING_INTERVAL_MS_KEY]: 20_000,
  [STT_WS_PING_MISSES_KEY]: 2,
  // BUG-066 OD-2 — the values the admin console hard-coded until now (5 attempts, 1 s base, 15 s cap).
  // TASK-1184 W8 E7 — named once in `@arcaai/types`: the SAME constant vox-node uses when none is served.
  [STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY]: DEFAULT_STT_RECONNECT_POLICY.maxAttempts,
  [STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY]: DEFAULT_STT_RECONNECT_POLICY.baseDelayMs,
  [STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY]: DEFAULT_STT_RECONNECT_POLICY.maxDelayMs,
  // TASK-1184 W8 E1 — 50 ack intervals at the 200 ms default: far past any healthy ack gap, far
  // inside the 60 s resume grace window. The SAME constant is what both SDKs use when none is served.
  [STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY]: DEFAULT_STT_ACK_STALL_TIMEOUT_MS,
  // TASK-1184 W8 E2 — far above a healthy upgrade + `ready` (tens of ms), far below the proxy's 30 s
  // dial timeout. The SAME constant is what both SDKs use when none is served.
  [STT_CLIENT_CONNECT_TIMEOUT_MS_KEY]: DEFAULT_STT_CONNECT_TIMEOUT_MS,
  // TASK-1184 OD-W7-60 — 15 s + the 10 s ack-stall timeout detects a dead pod in ≤ 25 s, far inside
  // the 160 s stored-session TTL. The SAME constant is what both SDKs use when none is served.
  [STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY]: DEFAULT_STT_IDLE_PING_INTERVAL_MS,
  // TASK-1184 OD-10 — inside the owner's 100–250 ms band.
  [STT_AUDIO_ACK_INTERVAL_MS_KEY]: 200,
  // TASK-1184 OD-9 — 160 KiB is 5 s of 16 kHz PCM16: a Redis stall longer than that sheds the
  // session rather than letting the gateway's memory grow; the client's 60 s ring covers it (OD-W7-39).
  [STT_AUDIO_IN_FLIGHT_MAX_BYTES_KEY]: 160 * 1024,
  [STT_AUDIO_SHED_RETRY_AFTER_MS_KEY]: 1_000,
  // TASK-1184 OD-12 — the drain flushes writes and acks, it does not wait out consultations, so it
  // must sit well inside the pod's termination grace (60 s, preStop 10 s).
  [STT_DRAIN_TIMEOUT_MS_KEY]: 10_000,
  // TASK-1184 W2b — `appendfsync everysec` fsyncs within ~1 s and a replica acks its fsync on the
  // next replication ack, so 2 s covers a healthy wait with margin; a wait that hits it is a signal.
  [STT_AUDIO_DURABILITY_TIMEOUT_MS_KEY]: 2_000,
} as const;

/**
 * TASK-1184 W2b — the durability LEVEL's code default. A separate map because
 * {@link STT_GATEWAY_DEFAULTS} is numeric-only (the gateway's `resolveBudget` indexes it as numbers).
 * TASK-1184 W2d — `local` since E-3 (Profile S: same ack latency as `none`, 0 acked frames lost
 * across a Redis kill); Profile M sets `replica`. `none` stays available (Redis without AOF).
 */
export const STT_AUDIO_DURABILITY_DEFAULTS = {
  [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'local' as SttAudioDurabilityLevel,
} as const;

/**
 * TASK-1184 W2c — the audio-writer topology's code defaults. A separate map for the same reason as
 * {@link STT_AUDIO_DURABILITY_DEFAULTS}: the mode is a string. `single` is the writer OD-9 ships;
 * E-2 decides whether another variant replaces it.
 */
export const STT_AUDIO_WRITER_DEFAULTS = {
  [STT_AUDIO_WRITER_MODE_KEY]: 'single' as SttAudioWriterMode,
  [STT_AUDIO_WRITER_POOL_SIZE_KEY]: 2,
} as const;

/**
 * TASK-1184 W8 — the routing switches' code defaults. A separate map because neither is a number
 * (see {@link STT_AUDIO_DURABILITY_DEFAULTS}). Both default to the W8 behaviour; writing
 * `service` / `false` is the rollback.
 */
export const STT_ROUTING_DEFAULTS = {
  [STT_PLACEMENT_MODE_KEY]: 'p2c' as SttPlacementMode,
  [STT_OWNER_ROUTING_KEY]: true,
} as const;

/** TASK-1184 W2c — a pool is a whole number of connections from 2 to 16. */
export function audioWriterPoolSizeProblem(value: unknown): string | void {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < STT_AUDIO_WRITER_POOL_SIZE_MIN ||
    value > STT_AUDIO_WRITER_POOL_SIZE_MAX
  ) {
    return `Must be a whole number of connections from ${STT_AUDIO_WRITER_POOL_SIZE_MIN} to ${STT_AUDIO_WRITER_POOL_SIZE_MAX}.`;
  }
}

/** TASK-1184 OD-10 — the ack cadence is a whole number of ms inside the owner's 100–250 ms band. */
function ackIntervalProblem(value: unknown): string | void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 100 || value > 250) {
    return 'Must be a whole number of milliseconds from 100 to 250 (OD-10).';
  }
}

/**
 * TASK-1184 T-2 (2026-11-30) — the keepalive ping is the only traffic on an idle STT socket, and the
 * Cloudflare / cloudflared edge cuts a stream silent for ~100 s (125 s measured on dev). The ceiling
 * keeps a 10 s margin under the documented 100 s, so an idle socket is never closed by the edge.
 */
const MAX_WS_PING_INTERVAL_MS = 90_000;
function wsPingIntervalProblem(value: unknown): string | void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_WS_PING_INTERVAL_MS) {
    return `Must be a whole number of milliseconds from 1 to ${MAX_WS_PING_INTERVAL_MS} (the edge closes a stream idle for ~100 s).`;
  }
}

/** BUG-066 — the resume grace window is a timer: a positive whole number a `setTimeout` can hold. */
function graceWindowProblem(value: unknown): string | void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_TIMER_DELAY_MS) {
    return `Must be a whole number from 1 to ${MAX_TIMER_DELAY_MS}.`;
  }
}

/**
 * TASK-992 — code defaults for batch-job crash recovery.
 *
 * A SEPARATE map from {@link STT_GATEWAY_DEFAULTS} on purpose. That one is a
 * map of numeric WS/session budgets, and `SttWsGateway.resolveBudget` indexes
 * it generically (`keyof typeof`) while promising a `number` back — so putting
 * the cron STRING in it widens that lookup to `number | string` and breaks the
 * gateway's build. These are not transport budgets anyway; they belong to the
 * batch recovery path and read better owning their own map.
 */
export const STT_BATCH_DEFAULTS = {
  // Mirrors the shape of the per-row `maxRetries` default so the two read
  // alike, but they are deliberately SEPARATE budgets (OD-2).
  [STT_BATCH_MAX_RECLAIMS_KEY]: 3,
  // 2x the actor's own `time_limit` (`transcription_timeout_seconds`, 600 s),
  // so the reaper can never fire while an attempt could legitimately still be
  // running — Dramatiq kills the thread at 600 s, so past 20 minutes with no
  // write there is nothing left alive to interrupt.
  [STT_BATCH_STALE_PROCESSING_MINUTES_KEY]: 20,
  [STT_BATCH_REAPER_CRON_KEY]: '*/5 * * * *',
  // TASK-1184 W5. `dramatiq` until a platform admin flips it: the default changes nothing.
  [STT_BATCH_ENGINE_KEY]: 'dramatiq',
  // A PLACEHOLDER until E-1 measures a pool's job capacity (§5.6: defaults come from the
  // measured knee). Size it against pool slots ÷ tenants expected at once: the cap is not
  // work-conserving, so a lone tenant never uses more than this many slots.
  [STT_BATCH_PER_TENANT_MAX_IN_FLIGHT_KEY]: 4,
  [STT_BATCH_TEMPORAL_POOL_KEY]: 'default',
  [STT_BATCH_RELEASE_INTERVAL_SECONDS_KEY]: 5,
} as const;

/** BUG-042 — code default for the stranded-STREAMING-row check. */
export const STT_STREAMING_DEFAULTS = {
  // A live session is never failed by this check — STT is asked first — so the window only
  // bounds how many rows are polled per tick and how late a stranded one is noticed.
  [STT_STREAMING_STALE_MINUTES_KEY]: 60,
} as const;

export const STT_GATEWAY_SETTINGS: SettingDescriptor[] = [
  {
    key: STT_SESSION_CREATE_TIMEOUT_MS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    // PLATFORM-owned. This budgets the platform's own gateway→STT hop against the
    // platform's own cold-start cost; it is not a clinical preference a tenant holds an
    // opinion about, and a per-tenant row would multiply the resolution cardinality of a
    // value read on every session open.
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    // TUNING: an absent row degrades to the code default, never to an outage.
    // (`failMode` governs an ABSENT VALUE only — a settings-backend error still
    // propagates and is never disguised as "the default".)
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT session-create timeout (ms)',
    description:
      'How long the gateway waits for `POST /internal/streaming/sessions` before aborting and answering the ' +
      'client 503. A WARM STT answers in 0.1–0.5 s; this budget only ever binds on the first session after an ' +
      'STT restart, while the pipeline loads its weights — measured at 16.87 s on an idle dev cluster, which is ' +
      'why the former hard-coded 15 000 ms failed on the first request after every single deploy while STT was ' +
      'busy returning 201. Set it above the slowest cold start you actually run, not tight: an abort here does ' +
      'not make the session faster, it discards a session STT is about to open.',
    default: STT_GATEWAY_DEFAULTS[STT_SESSION_CREATE_TIMEOUT_MS_KEY],
  },
  // ---------------------------------------------------------------------------------------
  // TASK-985 ST-5 — the five WS-transport budgets, moved off `process.env`.
  //
  // ## Why these are a rule violation and not a preference
  //
  // `STT_WS_EGRESS_HIGH_WATERMARK_BYTES` and `STT_WS_RESUME_GRACE_MS` were module-scope
  // `process.env` reads EVALUATED AT IMPORT (`stt-ws.gateway.ts`). Neither is part of the
  // bootstrap floor: neither is needed to reach the database or to authenticate to Vault, and
  // both are exactly the kind of value that must change without a restart
  // (`09-infrastructure-devops.md` §Configuration Tiers, corollary L1 — "env vars are immutable
  // for the process lifetime"). Worse, both were declared in `turbo.json#globalEnv` and
  // `.env.sample`, so the DECLARATION implied a mutability the code did not have: an operator
  // editing the value got nothing until the pod was recycled (D8 §8 N-7).
  //
  // The other three never existed at all — they are the new budgets M-47 and the resume-replay
  // age bound need, registered here rather than added as fresh literals for the same reason.
  //
  // ## Why they share the `sessionCreateTimeoutMs` shape exactly
  //
  // `global-kv` / `maxScope: 'system'` / `globalOnly: true` / `failMode: 'open-to-default'` /
  // no `consumedBy`. Each describes the PLATFORM's own socket transport, not a clinical
  // preference a tenant holds an opinion about; a per-tenant row would multiply the resolution
  // cardinality of a value read on every session open (and, for the watermark, on every
  // transcript). No `consumedBy` because no Python reader pulls them — `apps/stt` never sees
  // the client socket.
  //
  // ## `failMode: 'open-to-default'` is right for all five
  //
  // Every one is a TUNING knob: an absent row degrades to the code default, never to an outage.
  // (`failMode` governs an ABSENT VALUE only — a settings-backend error still propagates.)
  // Contrast provider/model SELECTION, which is `closed`, because substituting a default there
  // would transcribe with an engine nobody chose.
  // ---------------------------------------------------------------------------------------
  {
    key: STT_EGRESS_HIGH_WATERMARK_BYTES_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT WS egress high watermark (bytes)',
    // DEPRECATED ENV OVERRIDE (TASK-985, removed in R4). Honoured for one release as a
    // PRE-RESOLUTION seed — a stored row always wins — so an operator who set the old name in a
    // deployment does not lose their value the moment this lands. Declaring it here is what
    // puts the name into `turbo.json#globalEnv` as a READ (never into any `.env.sample`), which
    // is the mechanism the register row depends on.
    envOverride: ['STT_WS_EGRESS_HIGH_WATERMARK_BYTES'],
    description:
      "Bytes of a client socket's `bufferedAmount` above which the gateway stops sending PARTIAL transcripts " +
      '(dropped, and the client is told once per episode with a `gap` frame) and QUEUES finals until the socket ' +
      'drains. It is a STALENESS bound, not a throughput dial: the old 512 KiB default is roughly 50 seconds of ' +
      'captions in flight to a client that is already not keeping up, all of which is clinically useless by the ' +
      'time it arrives. Raise it only if you would rather deliver old captions than fresh ones. Resolved ONCE per ' +
      'session at the WebSocket handshake, so a change governs the next session to open, not the ones already running.',
    default: STT_GATEWAY_DEFAULTS[STT_EGRESS_HIGH_WATERMARK_BYTES_KEY],
  },
  {
    key: STT_RESUME_GRACE_MS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    // PLATFORM-only (BUG-066 wave-2 review, 2026-10-31): an in-grace session holds GPU slots
    // shared across tenants, so the window is not a tenant preference. It is still SERVED to the
    // client on session create, which starts no reconnect attempt after it.
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    validate: graceWindowProblem,
    category: 'Service Runtime',
    label: 'STT WS resume grace window (ms)',
    // DEPRECATED ENV OVERRIDE (TASK-985, removed in R4) — same contract as the watermark above.
    envOverride: ['STT_WS_RESUME_GRACE_MS'],
    description:
      'How long a TRANSIENT socket drop keeps the session — its resume buffer, its seq counter and its upstream ' +
      'STT session — alive so the same client can reconnect and continue. The cost of a longer window is real: an ' +
      'in-grace session still holds an upstream STT session, a model pin and a GPU slot, and it counts against the ' +
      "tenant's concurrency cap for the whole window. Resolved at the moment the socket drops, so a change reaches " +
      'the next disconnect. Also served to the client on session create: no reconnect attempt starts after it. ' +
      'Default 60 s: long enough to survive a Redis restart or Sentinel failover. Keep the capture lease ' +
      '(consultation.capture.leaseSeconds) at least twice this.',
    default: STT_GATEWAY_DEFAULTS[STT_RESUME_GRACE_MS_KEY],
  },
  {
    key: STT_RESUME_MAX_REPLAY_AGE_MS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT resume max partial replay age (ms)',
    description:
      'The oldest a buffered PARTIAL transcript may be and still be replayed to a client that reconnects inside the ' +
      'grace window. Finals are NEVER aged out — a final is distinct clinical content and is always replayed. A ' +
      'partial older than this has been superseded by the speaker continuing, so replaying it repaints the live ' +
      'region with text the ASR itself no longer believes.',
    default: STT_GATEWAY_DEFAULTS[STT_RESUME_MAX_REPLAY_AGE_MS_KEY],
  },
  {
    key: STT_WS_PING_INTERVAL_MS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    validate: wsPingIntervalProblem,
    category: 'Service Runtime',
    label: 'STT WS keepalive ping interval (ms)',
    description:
      'How often the gateway sends a WebSocket ping to each live STT socket. Detection of a HALF-OPEN client — one ' +
      'whose egress was firewalled, so TCP never closes — takes between one and two intervals. Before this existed ' +
      "such a client held its upstream STT session, its model pin and a GPU slot until STT's own 300 s idle reaper, " +
      'up to ten minutes counting the reaper interval. At most 90 000 ms: the ping is the only traffic on an idle ' +
      'socket, and the Cloudflare edge closes a stream that is silent for about 100 s.',
    default: STT_GATEWAY_DEFAULTS[STT_WS_PING_INTERVAL_MS_KEY],
  },
  {
    key: STT_WS_PING_MISSES_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT WS unanswered pings before terminate',
    description:
      'Consecutive unanswered pings after which the gateway terminates the socket. Terminating routes through the ' +
      'ordinary disconnect path, so a genuinely flaky client still gets its full resume grace window — this setting ' +
      'shortens DETECTION, it does not remove resumability. Below 2 a single lost pong on a congested link ends the ' +
      "socket, so 2 is the floor worth running; 1 is a valid setting only if you are deliberately trading a client's " +
      'reconnect for a GPU slot.',
    default: STT_GATEWAY_DEFAULTS[STT_WS_PING_MISSES_KEY],
  },
  // ── TASK-1184 W2/W3 — zero-loss audio and drain ────────────────────────────
  // Same shape as the TASK-985 transport budgets above: read by the GATEWAY about its own
  // sockets, platform-owned, and an unwritten row degrades to the code default.
  {
    key: STT_AUDIO_ACK_INTERVAL_MS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    validate: ackIntervalProblem,
    category: 'Service Runtime',
    label: 'STT audio ack interval (ms)',
    description:
      'How often the gateway sends `{type:"audio_ack", seq}` — the highest audio frame whose Redis write resolved. ' +
      'The client keeps every unacked frame and resends it after a reconnect, so this bounds how much audio a client ' +
      'replays, never how much is lost. 100–250 ms (OD-10): lower costs a frame per tick per session, higher grows ' +
      'the replay after a failover.',
    default: STT_GATEWAY_DEFAULTS[STT_AUDIO_ACK_INTERVAL_MS_KEY],
  },
  {
    key: STT_AUDIO_IN_FLIGHT_MAX_BYTES_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT audio in-flight cap per session (bytes)',
    description:
      'Audio bytes one session may have submitted to Redis without an acknowledgement. When Redis stalls, writes ' +
      'queue in the gateway; above this the session is shed with close 1013 and a JSON reason, and the client ' +
      'reconnects and replays from its last ack. 160 KiB is 5 s of 16 kHz PCM16, well inside the 30 s client ring. ' +
      'The gateway-wide bound is the audio writer queue (`maxQueuedCommands`).',
    default: STT_GATEWAY_DEFAULTS[STT_AUDIO_IN_FLIGHT_MAX_BYTES_KEY],
  },
  {
    key: STT_AUDIO_SHED_RETRY_AFTER_MS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT audio shed retry hint (ms)',
    description:
      'The `retryAfterMs` the gateway puts in the JSON reason of a 1013 close when it sheds a session whose audio ' +
      'writes are backed up. The SDK waits at least this long, with jitter, before it reconnects.',
    default: STT_GATEWAY_DEFAULTS[STT_AUDIO_SHED_RETRY_AFTER_MS_KEY],
  },
  {
    key: STT_DRAIN_TIMEOUT_MS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT gateway drain timeout (ms)',
    description:
      'On SIGTERM the gateway stops admitting, waits up to this long for in-flight audio writes to resolve and their ' +
      'acks to go out, then closes every socket with 1012 so the client resumes on another pod. It must sit well ' +
      'inside the pod termination grace period minus the preStop sleep.',
    default: STT_GATEWAY_DEFAULTS[STT_DRAIN_TIMEOUT_MS_KEY],
  },
  // ── TASK-1184 W2b — the ack waits for WAITAOF (§5.3 gap) ─────────────────────
  {
    key: STT_AUDIO_DURABILITY_LEVEL_KEY,
    tier: 'global-kv',
    dataType: 'enum',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    // A missing row is the code default `local` (E-3); an unknown value falls back to it too.
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT audio ack durability',
    description:
      'How durable audio must be before the gateway sends `audio_ack` (the client then drops it from its replay buffer). ' +
      '`none`: once the Redis write resolved. `local`: once `WAITAOF` confirms it is fsynced to the primary’s AOF ' +
      '(survives a Redis crash or power loss of that node). `replica`: fsynced on the primary and on every replica ' +
      'online on it when the wait starts, at least one (survives losing the node, whichever replica is promoted; Profile M). `local`/`replica` need `appendonly yes` on Redis, or every wait fails and ' +
      'acks stop until the client replays. Default `local` (experiment E-3: same ack latency as `none`, no acked audio ' +
      'lost); Profile M sets `replica`; set `none` only for a Redis that runs without AOF.',
    validate: (value: unknown) =>
      typeof value === 'string' && (STT_AUDIO_DURABILITY_LEVELS as readonly string[]).includes(value)
        ? undefined
        : `Must be one of: ${STT_AUDIO_DURABILITY_LEVELS.join(', ')}.`,
    default: STT_AUDIO_DURABILITY_DEFAULTS[STT_AUDIO_DURABILITY_LEVEL_KEY],
  },
  {
    key: STT_AUDIO_DURABILITY_TIMEOUT_MS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT audio ack durability wait timeout (ms)',
    description:
      'The longest one `WAITAOF` may wait for the durability level above. A wait that times out or comes back short ' +
      'sends no ack; the next ack interval tries again and the client keeps the audio in its replay buffer meanwhile. ' +
      'Only one wait runs at a time, so this also bounds how late an ack can be. 100–10 000 ms.',
    validate: (value: unknown) =>
      typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 10_000
        ? undefined
        : 'Must be a whole number of milliseconds from 100 to 10000.',
    default: STT_GATEWAY_DEFAULTS[STT_AUDIO_DURABILITY_TIMEOUT_MS_KEY],
  },
  // ── TASK-1184 W2c — the audio-writer topology, switchable for E-2 (OD-9) ────────
  {
    key: STT_AUDIO_WRITER_MODE_KEY,
    tier: 'global-kv',
    dataType: 'enum',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    // A missing or unknown row is `single`, the writer that ran before this key existed.
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT audio writer mode',
    description:
      'How the gateway writes realtime audio to Redis. `single`: one connection, commands sent one by one (OD-9 default). ' +
      '`autopipeline`: one connection with ioredis auto-pipelining (commands issued in the same tick go out in one ' +
      'write). `pool`: several connections (see the pool size), each session pinned to one by a hash of its id, so a ' +
      "session's frames stay in order. Read once when the gateway starts: a change applies after a gateway restart. " +
      'Experiment E-2 compares the three; keep `single` until it shows a gain.',
    validate: (value: unknown) =>
      typeof value === 'string' && (STT_AUDIO_WRITER_MODES as readonly string[]).includes(value)
        ? undefined
        : `Must be one of: ${STT_AUDIO_WRITER_MODES.join(', ')}.`,
    default: STT_AUDIO_WRITER_DEFAULTS[STT_AUDIO_WRITER_MODE_KEY],
  },
  {
    key: STT_AUDIO_WRITER_POOL_SIZE_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT audio writer pool size',
    description:
      'Redis connections the gateway opens for audio when the writer mode is `pool` (ignored otherwise). The audio ' +
      'backlog bound stays one gateway-wide total, shared by the pool. 2–16. Read once when the gateway starts: a ' +
      'change applies after a gateway restart.',
    validate: audioWriterPoolSizeProblem,
    default: STT_AUDIO_WRITER_DEFAULTS[STT_AUDIO_WRITER_POOL_SIZE_KEY],
  },
  // ── TASK-1184 W8 — STT owner routing and placement (C-W8-5) ─────────────────
  {
    key: STT_PLACEMENT_MODE_KEY,
    tier: 'global-kv',
    dataType: 'enum',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    // A missing or unknown row is `p2c`, the W8 placement; `service` is the rollback.
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT session placement',
    description:
      'Where the gateway creates a new live-transcription session. `p2c`: it reads the live, non-draining STT workers ' +
      'from Redis, takes two at random and calls the pod address of the one with fewer sessions per unit of capacity ' +
      '(a worker that is full tries the other; a draining one picks again). With no worker addresses published it ' +
      'uses the STT Service. `service`: the STT Service always picks, as before. Applies to the next session.',
    validate: (value: unknown) =>
      typeof value === 'string' && (STT_PLACEMENT_MODES as readonly string[]).includes(value)
        ? undefined
        : `Must be one of: ${STT_PLACEMENT_MODES.join(', ')}.`,
    default: STT_ROUTING_DEFAULTS[STT_PLACEMENT_MODE_KEY],
  },
  {
    key: STT_OWNER_ROUTING_KEY,
    tier: 'global-kv',
    dataType: 'boolean',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT owner routing',
    description:
      'Whether the gateway sends a session’s status, engine-switch and teardown calls straight to the STT worker that ' +
      'holds it (read from the session lease in Redis). A worker that no longer holds it answers 421 and the gateway ' +
      'looks the owner up once more; when the worker cannot be reached the call goes through the STT Service. Off: ' +
      'every call goes through the Service, as before. Applies to the next call.',
    validate: (value: unknown) => (typeof value === 'boolean' ? undefined : 'Must be true or false.'),
    default: STT_ROUTING_DEFAULTS[STT_OWNER_ROUTING_KEY],
  },
  // ── BUG-066 OD-2 — the client reconnect policy ─────────────────────────────
  // Served to the client on the stream-session create response, resolved for the request tenant.
  // Tenant → SYSTEM: a tenant whose clinicians work on poor networks may give them a longer
  // reconnect budget. Absent everywhere ⇒ the values the console hard-coded until now.
  ...(
    [
      {
        key: STT_CLIENT_RECONNECT_MAX_ATTEMPTS_KEY,
        field: 'maxAttempts',
        label: 'Live transcription: client reconnect attempts',
        description:
          'How many times a live-transcription client tries to reconnect after its socket drops before it stops and ' +
          'asks the user to start a new session. Each attempt mints a fresh single-use ticket. Attempts that start ' +
          'after the resume grace window are answered "session ended" at once, so raising this past what fits in the ' +
          'window buys nothing; lengthen the window instead.',
      },
      {
        key: STT_CLIENT_RECONNECT_BASE_DELAY_MS_KEY,
        field: 'baseDelayMs',
        label: 'Live transcription: client reconnect base delay (ms)',
        description:
          'The wait before the first reconnect attempt; each later attempt doubles it (plus up to 50 % jitter), up to ' + 'the reconnect delay cap.',
      },
      {
        key: STT_CLIENT_RECONNECT_MAX_DELAY_MS_KEY,
        field: 'maxDelayMs',
        label: 'Live transcription: client reconnect delay cap (ms)',
        description: 'The longest wait between two reconnect attempts. A value below the base delay is treated as the base delay.',
      },
      {
        key: STT_CLIENT_ACK_STALL_TIMEOUT_MS_KEY,
        field: 'ackStallTimeoutMs',
        label: 'Live transcription: client ack-stall timeout (ms)',
        description:
          'While a live-transcription client has sent audio the gateway has not yet acknowledged, how long it waits ' +
          'without hearing anything from the gateway before it treats the connection as dead, closes it and ' +
          'reconnects, resending the unacknowledged audio. Catches a gateway that stopped answering without closing ' +
          'the socket. A paused capture with nothing unacknowledged never trips it.',
      },
      {
        key: STT_CLIENT_CONNECT_TIMEOUT_MS_KEY,
        field: 'connectTimeoutMs',
        label: 'Live transcription: client connect timeout (ms)',
        description:
          'How long a live-transcription client waits, on its first connect and on every reconnect, for the gateway to ' +
          'answer that the session is ready. A connection that has not answered by then is dropped and counts as one ' +
          'failed reconnect attempt, so the next attempt starts on the usual backoff instead of waiting out a proxy ' +
          'that is trying to reach a gateway that is gone.',
      },
      {
        key: STT_CLIENT_IDLE_PING_INTERVAL_MS_KEY,
        field: 'idlePingIntervalMs',
        label: 'Live transcription: client idle ping interval (ms)',
        description:
          'How long a connected live-transcription client may hear nothing from the gateway before it sends a ping. ' +
          'If no answer arrives within the ack-stall timeout it treats the connection as dead, closes it and ' +
          'reconnects. Applies while the client is idle or paused too, so a client that is sending nothing still ' +
          'notices a gateway that is gone before its session expires.',
      },
    ] as const
  ).map(({ field, ...entry }): SettingDescriptor => ({
    ...entry,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    globalOnly: false,
    failMode: 'open-to-default',
    // The live-transcription category a TENANT admin sees. Not `Service Runtime`: that category is
    // platform-only in the tenant catalog (every other key in it is `maxScope: 'system'`).
    category: 'STT Streaming',
    // Bounded (wave-2 review): `STT_RECONNECT_POLICY_BOUNDS` — the bounds the resolver and both
    // clients clamp to.
    validate: (value: unknown) => sttReconnectPolicyProblem(field, value),
    default: STT_GATEWAY_DEFAULTS[entry.key],
  })),
  // ── TASK-992 — batch-job crash recovery ────────────────────────────────────
  // All three are PLATFORM-owned (`globalOnly`): they govern the platform's own
  // Dramatiq workers and its own maintenance tick, not a clinical preference a
  // tenant holds an opinion about. All three are TUNING knobs, so an absent row
  // degrades to the code default rather than to an outage — a reaper that
  // refuses to run because a `GlobalSetting` is missing would re-create exactly
  // the stranded-job condition it exists to clear.
  {
    key: STT_BATCH_MAX_RECLAIMS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT batch job max reclaims',
    description:
      'How many times a batch transcription job may be taken over by a NEW worker after the previous one died ' +
      'mid-flight. Counted on the job row as `reclaimCount`, separately from `retryCount`: a crashed worker and a ' +
      'transcription that genuinely failed are different events, and sharing one budget would let an OOM spend the ' +
      'allowance a bad audio file needs. Past this bound the job is marked DEAD rather than reclaimed again, which ' +
      'is what stops a worker that crashes on one specific recording from reclaiming it forever. 0 disables ' +
      'reclaim entirely and restores the pre-TASK-992 behaviour, where such a job stranded in PROCESSING.',
    default: STT_BATCH_DEFAULTS[STT_BATCH_MAX_RECLAIMS_KEY],
  },
  {
    key: STT_BATCH_STALE_PROCESSING_MINUTES_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT batch stale-PROCESSING window (minutes)',
    description:
      'How long a batch job may sit in PROCESSING with no write to its row before the reaper fails it as ' +
      'WORKER_LOST. The signal is `updatedAt`, which the worker refreshes on every progress callback, so a job ' +
      'that is still making progress is never eligible however long it runs. Keep this ABOVE the worker actor ' +
      "time limit (`transcription_timeout_seconds`, 600 s): Dramatiq kills the attempt's thread at that point, so " +
      'anything older has nothing left alive to interrupt. Set it too low and the reaper fails jobs out from under ' +
      'workers that are mid-diarization, a phase that emits no progress at all.',
    default: STT_BATCH_DEFAULTS[STT_BATCH_STALE_PROCESSING_MINUTES_KEY],
  },
  {
    key: STT_BATCH_REAPER_CRON_KEY,
    tier: 'global-kv',
    dataType: 'string',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT batch job reaper cron',
    description:
      'Cron expression for the stranded-batch-job sweep. Cadence only — how LATE a stranded job is noticed is this ' +
      'plus the stale window above; it does not change which jobs are eligible.',
    default: STT_BATCH_DEFAULTS[STT_BATCH_REAPER_CRON_KEY],
  },
  {
    key: STT_STREAMING_STALE_MINUTES_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'STT stranded streaming-job window (minutes)',
    description:
      'How old a realtime-session job row (QUEUED or PROCESSING) must be before the STT job reaper asks apps/stt whether ' +
      'the session still exists. A session STT no longer has is closed as FAILED with STT_SESSION_GONE; a live one, or ' +
      'one STT cannot answer for, is left alone — so this window never cuts a long consultation short. It only decides ' +
      'how late a session that ended without a teardown summary is noticed. Runs on the batch reaper cron.',
    default: STT_STREAMING_DEFAULTS[STT_STREAMING_STALE_MINUTES_KEY],
  },
  // ── TASK-1184 W5 — batch transcription on Temporal ───────────────────────────
  // The engine flag, the pool and the release cadence are PLATFORM-owned: they choose and pace the
  // platform's own workers. The in-flight cap is the per-tenant fairness bound, so a tenant may
  // hold an opinion (a tenant whose clinicians upload in bulk may be given more) and SYSTEM is the
  // fallback (rule 2). All four are read by the GATEWAY; apps/stt reads none of them.
  {
    key: STT_BATCH_ENGINE_KEY,
    tier: 'global-kv',
    dataType: 'enum',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    // A missing row is `dramatiq`, the engine that ran before this key existed: never an outage.
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'Batch transcription engine',
    description:
      'Which engine runs batch (uploaded-file) transcription. `dramatiq`: the Redis queue `stt_batch`, as before. ' +
      '`temporal`: a BatchTranscriptionWorkflow per job on task queue `stt-batch-<pool>`, with heartbeat checkpoints, ' +
      'bounded retry, cancellation, and per-tenant fairness. Flip only once the batch Temporal worker is deployed for the ' +
      'pool. Jobs already queued finish on the engine that took them.',
    validate: (value: unknown) =>
      typeof value === 'string' && (STT_BATCH_ENGINES as readonly string[]).includes(value)
        ? undefined
        : `Must be one of: ${STT_BATCH_ENGINES.join(', ')}.`,
    default: STT_BATCH_DEFAULTS[STT_BATCH_ENGINE_KEY],
  },
  {
    key: STT_BATCH_PER_TENANT_MAX_IN_FLIGHT_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    // OD-31 (as for `stt.capacity.perTenantMaxStreams`): the batch pool is shared GPU capacity, so only a
    // platform admin writes this, per tenant or as the SYSTEM default. The tenant row still wins.
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Speech',
    label: 'Batch transcription — max jobs in progress per tenant',
    description:
      'How many of a tenant’s batch jobs may be running or waiting in the transcription pool at once (Temporal engine ' +
      'only). Further jobs stay QUEUED and are released round-robin across tenants, so one tenant’s bulk upload cannot ' +
      'starve another’s. Set by platform admins only; a tenant value wins over the platform default.',
    validate: (value: unknown) =>
      typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= STT_BATCH_MAX_IN_FLIGHT_CEILING
        ? undefined
        : `Must be a whole number from 1 to ${STT_BATCH_MAX_IN_FLIGHT_CEILING}.`,
    default: STT_BATCH_DEFAULTS[STT_BATCH_PER_TENANT_MAX_IN_FLIGHT_KEY],
  },
  {
    key: STT_BATCH_TEMPORAL_POOL_KEY,
    tier: 'global-kv',
    dataType: 'string',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'Batch transcription — Temporal pool',
    description:
      'The GPU pool new batch workflows are started on: task queue `stt-batch-<pool>`. A batch worker deployed for that ' +
      'pool must poll it (`STT_BATCH_TEMPORAL_POOL`), or jobs wait in Temporal.',
    validate: (value: unknown) =>
      typeof value === 'string' && STT_BATCH_POOL_PATTERN.test(value)
        ? undefined
        : 'Lowercase letters, digits and "-", starting with a letter or digit.',
    default: STT_BATCH_DEFAULTS[STT_BATCH_TEMPORAL_POOL_KEY],
  },
  {
    key: STT_BATCH_RELEASE_INTERVAL_SECONDS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Service Runtime',
    label: 'Batch transcription — fairness release interval (seconds)',
    description:
      'How often each gateway pod runs a release pass for held batch jobs (one pass at a time fleet-wide). A pass also ' +
      'runs right after every new job, so this only bounds how soon a freed slot is refilled.',
    validate: (value: unknown) =>
      typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 300 ? undefined : 'Must be a whole number from 1 to 300.',
    default: STT_BATCH_DEFAULTS[STT_BATCH_RELEASE_INTERVAL_SECONDS_KEY],
  },
];
