/**
 * TASK-985 (M-03 / BP-5) — the gateway's Prometheus surface for realtime STT.
 *
 * ## Why this file exists
 *
 * Before it, `grep -n "Counter\|Histogram\|Gauge" apps/api/src/modules/streaming/stt-ws.gateway.ts`
 * returned NOTHING. The gateway is the hop that owns first-partial latency, commit latency,
 * egress back-pressure and the Redis relay, and not one of those was measurable on the cluster:
 * a regression that doubled time-to-first-caption, or one that silently discarded every partial
 * of a consultation, was visible only in a per-session debug log nobody scrapes. The dossier's
 * whole measurement plan (D7 §1.3) needs these series to exist before any arm can be run.
 *
 * ## Why it lives in `packages/applications` and not `apps/api/src/observability/`
 *
 * D7 §1.3 proposed `apps/api/src/observability/stt-metrics.ts`. Two of the seven series are
 * emitted from `StreamingAudioBridgeService` / `StreamingSessionService`, which live HERE and
 * cannot import from `apps/api`. Splitting one contract across two files so that half of it can
 * sit at the suggested path would mean two places to keep the names, labels and buckets in step —
 * exactly the drift a metric contract exists to prevent. One module, imported by both sides.
 *
 * ## Registration
 *
 * `prom-client` exposes a process-global default `register`, which
 * `@willsoto/nestjs-prometheus` serves at `GET /metrics`. Registration is idempotent
 * (`getSingleMetric(...) ?? new X(...)`) because this module is imported by two packages and a
 * test file may import it more than once per process — a second `new Histogram({name})` on the
 * same register THROWS, and a metric module must never be able to fail a boot.
 *
 * ## PHI and cardinality
 *
 * No tenant id, no user id, no session id, no text. `agentSlug` is the ONLY label with any
 * cardinality risk and it is discussed on {@link STT_GATEWAY_UNKNOWN_AGENT}.
 */
import { Counter, Gauge, Histogram, register } from 'prom-client';

/**
 * The `agentSlug` value used when the session's ASR agent is not known to the gateway.
 *
 * ### The cardinality note D7 §3 requires, stated where the label is produced
 *
 * `agentSlug` is bounded ONLY while tenants use the cloned SYSTEM reference set: every tenant
 * clones the SAME small set of `SPEECH_TO_TEXT` agents (`00-project-context.md` §"Content is
 * cloned; configuration cascades"), so slugs REPEAT across tenants rather than multiplying, and
 * the platform-wide distinct count stays in the low tens.
 *
 * That is a property of today's content model, not a guarantee of this file. **If a tenant is
 * ever allowed to author a free-form agent slug, this label must be dropped to a constant** —
 * one series per tenant-authored slug is unbounded growth on a histogram with ten buckets. Do
 * NOT "fix" that by labelling with `tenantId` (PHI-adjacent, and the existing
 * `STREAMING_AUDIO_DURATION` rule already forbids it) or with the agent's UUID (one series per
 * session-worth of history).
 *
 * Until `StreamSessionMeta` carries the slug (see the cross-lane request in the TASK-985 L-GW
 * report), every gateway session reports this constant — honest, and cardinality 1.
 */
export const STT_GATEWAY_UNKNOWN_AGENT = 'unknown';

/** Seconds from the first forwarded audio frame to the session's first partial transcript. */
export const STT_GATEWAY_FIRST_PARTIAL_SECONDS = 'stt_gateway_first_partial_seconds';

/**
 * Seconds from the wall-clock instant the audio at a final's `endTime` was forwarded, to the
 * instant that final reached the gateway. This is the "how long after I stopped speaking did the
 * sentence go solid" number, measured against the session's own AUDIO CLOCK rather than against
 * a wall clock the client and the server would each read differently.
 */
export const STT_GATEWAY_COMMIT_LATENCY_SECONDS = 'stt_gateway_commit_latency_seconds';

/** Transcripts the gateway could not deliver because the client socket was over its watermark. */
export const STT_GATEWAY_AUDIO_EGRESS_DROPPED_TOTAL = 'stt_gateway_audio_egress_dropped_total';

/** Audio frames whose XADD to `stt:audio:{sessionId}` rejected. The SERVER half of M-67. */
export const STT_GATEWAY_AUDIO_INGEST_DROPPED_TOTAL = 'stt_gateway_audio_ingest_dropped_total';

/**
 * Seconds from submitting an audio XADD to its ack. Includes the ioredis queue and the socket,
 * which Redis `commandstats` cannot see, so this is the series that answers "is audio queueing on
 * the shared writer" (BUG-089). A rejected write is not observed: the ingest-dropped counter owns it.
 */
export const STT_GATEWAY_AUDIO_XADD_SECONDS = 'stt_gateway_audio_xadd_seconds';

/**
 * TASK-1184 W2c (E-2) — the audio-writer topology this pod runs: one series, labelled `mode`
 * (`single` | `autopipeline` | `pool`), whose value is the number of writer connections. Lets E-2
 * read each variant's `stt_gateway_audio_xadd_seconds{writer}` against the mode that produced it.
 */
export const STT_GATEWAY_AUDIO_WRITER_CONNECTIONS = 'stt_gateway_audio_writer_connections';

/**
 * Audio frames the CLIENT reports it discarded before they ever reached the gateway, read off
 * the `{type:'client_stats'}` frame (M-67). Deliberately a SEPARATE series from
 * {@link STT_GATEWAY_AUDIO_INGEST_DROPPED_TOTAL}: one is a fact the server observed, the other
 * is a claim the client made, and summing them would make an unverifiable number look measured.
 */
export const STT_GATEWAY_CLIENT_AUDIO_DROPPED_TOTAL = 'stt_gateway_client_audio_dropped_total';

/** Seconds between a result being written to `stt:result:{id}` and the gateway parsing it. */
export const STT_GATEWAY_RELAY_LAG_SECONDS = 'stt_gateway_relay_lag_seconds';

/**
 * TASK-1184 W2b (§5.3) — seconds one `audio_ack` durability wait (probe write + `WAITAOF`) took,
 * labelled `outcome` = `met` | `unmet`. Only emitted at durability level `local` / `replica`.
 */
export const STT_GATEWAY_AUDIO_ACK_DURABILITY_WAIT_SECONDS = 'stt_gateway_audio_ack_durability_wait_seconds';

/**
 * TASK-1184 W2b — durability waits that did NOT confirm the audio (no ack was sent), labelled
 * `reason` (`short` | `error` | `reconnected` | `endpoint-mismatch` | `topology` | `not-connected`).
 * Sustained growth means acks have stopped and clients are holding audio in their replay rings.
 */
export const STT_GATEWAY_AUDIO_ACK_DURABILITY_UNMET_TOTAL = 'stt_gateway_audio_ack_durability_unmet_total';

/**
 * TASK-1184 OD-W7-62 (F-E6-9) — the replica count N the latest `replica`-level durability wait asked
 * `WAITAOF 1 N` for: every replica `online` on the primary, at least 1; in Cluster mode the smallest
 * N over the primaries probed. Unlabelled. A drop means a replica stopped counting toward the ack.
 */
export const STT_GATEWAY_AUDIO_DURABILITY_REPLICAS_REQUIRED = 'stt_gateway_audio_durability_replicas_required';

/**
 * TASK-1184 W8 E3 — audio ack observability. Every label set here is bounded: NO sessionId, NO
 * tenantId (cardinality rule). Per-session detail belongs in the rate-limited WARN log line.
 */
/** Per ack tick, per session: age (s) of the OLDEST frame forwarded but not yet acked (0 when none). */
export const STT_GATEWAY_AUDIO_ACK_LAG_SECONDS = 'stt_gateway_audio_ack_lag_seconds';
/** Per ack tick, per session: highestForwardedSeq - ackedSeq. */
export const STT_GATEWAY_AUDIO_UNACKED_FRAMES = 'stt_gateway_audio_unacked_frames';
/** Audio writes submitted and not yet resolved, summed across sessions. */
export const STT_GATEWAY_AUDIO_WRITES_IN_FLIGHT = 'stt_gateway_audio_writes_in_flight';
/** Bytes of those in-flight audio writes, summed across sessions. */
export const STT_GATEWAY_AUDIO_IN_FLIGHT_BYTES = 'stt_gateway_audio_in_flight_bytes';
/** Seconds one gateway-wide ack ticker pass took (a slow or blocked tick shows up here). */
export const STT_GATEWAY_AUDIO_ACK_TICK_DURATION_SECONDS = 'stt_gateway_audio_ack_tick_duration_seconds';
/** Acks delivered to clients, by `kind` = tick (audio_ack frame) | ready (fresh socket) | resume (continued session). */
export const STT_GATEWAY_AUDIO_ACK_SENT_TOTAL = 'stt_gateway_audio_ack_sent_total';
/**
 * TASK-1184 W8 E5 — inbound frames (binary and text) a socket sent BEFORE the gateway's handshake
 * finished, buffered and replayed in order once it did. Non-zero means clients stream on `open`
 * instead of waiting for `ready` (older SDK builds, third-party clients). Unlabelled on purpose.
 */
export const STT_GATEWAY_PREHANDSHAKE_FRAMES_TOTAL = 'stt_gateway_prehandshake_frames_total';
/** TASK-1184 W8 E5 — bytes one socket buffered before its handshake finished (only sockets that buffered any). */
export const STT_GATEWAY_PREHANDSHAKE_BYTES = 'stt_gateway_prehandshake_bytes';
/**
 * TASK-1184 W10a (lab E-6 F-E6-4) — audio seqs the gateway's ack passed WITHOUT writing them, on a
 * resuming client's word (`resume.audioFromSeq` above everything written: "I hold nothing below
 * it"). Non-zero means a client dropped audio it never delivered — an SDK that lost its pre-`ready`
 * head, or a replay ring that overflowed — or an ack the previous pod sent but never stored.
 */
export const STT_GATEWAY_AUDIO_RESUME_UNWRITTEN_SEQS_TOTAL = 'stt_gateway_audio_resume_unwritten_seqs_total';
/**
 * TASK-1184 W10a (lab E-6 F-E6-5) — failed attempts to (re)arm a held session's audio-stream TTL
 * (`PEXPIRE`; an error or no answer within the command deadline). Sustained growth means streams a
 * pod still holds can expire under it.
 */
export const STT_GATEWAY_AUDIO_STREAM_TTL_REFRESH_FAILURES_TOTAL = 'stt_gateway_audio_stream_ttl_refresh_failures_total';

/**
 * Session teardowns that produced NO usage summary, so no `transcribe.stream` ledger row.
 *
 * D8 §8 N-5: `removeSession` treated HTTP 204 and "no summary built" identically, with no warn
 * and no counter, which is why the M-23 ledger loss needed a code read to find. Non-zero here
 * means metered clinical work was not billed.
 */
export const STT_STREAM_TEARDOWN_SUMMARY_MISSING_TOTAL = 'stt_stream_teardown_summary_missing_total';

/**
 * TASK-1184 (OD-11, §5.7) — sessions this gateway pod holds right now, by `state`.
 *
 * The autoscaling signal: `hope-api` scales on `hope_gateway_sessions_active{state="live"}` per
 * pod. Before it, the open-socket count went only to a Redis key (`SocketRegistryService`), which
 * nothing an HPA or KEDA rule can scrape.
 *
 * - `state="live"`: sessions with a connected socket — what the pod is serving.
 * - `state="grace"`: sessions whose socket dropped and are held for the resume window. They still
 *   hold an upstream STT session and a slot but are not being served, so they are NOT part of the
 *   scaling signal; they are exposed so a rollout's drain and a pod's parked load are visible.
 *
 * **Name.** `hope_gateway_…` is fixed by the ticket (§5.7) and is NOT run through
 * `gatewayMetricPrefix()` (`hope_api_` in the cluster): this module registers its series by their
 * final names, exactly as the `stt_gateway_*` series above do, so the prometheus-adapter rule matches
 * one literal name.
 *
 * **No `instance` label.** Prometheus stamps `instance` (and `pod`) on every sample at scrape time;
 * setting it in-process would collide with that and leave two series per pod. One value per pod is
 * what the HPA's per-pod metric needs.
 *
 * **Cardinality / PHI.** The only label is `state`, two values. No tenant, user or session id.
 */
export const HOPE_GATEWAY_SESSIONS_ACTIVE = 'hope_gateway_sessions_active';

export type GatewaySessionState = 'live' | 'grace';

export const hopeGatewaySessionsActive: Gauge<'state'> =
  (register.getSingleMetric(HOPE_GATEWAY_SESSIONS_ACTIVE) as Gauge<'state'> | undefined) ??
  new Gauge({
    name: HOPE_GATEWAY_SESSIONS_ACTIVE,
    help: 'Realtime STT sessions held by this gateway pod. state=live: socket connected (the autoscaling signal). state=grace: socket dropped, held for the resume window.',
    labelNames: ['state'] as const,
    registers: [register],
  });

/**
 * Publish both states. Always writes BOTH, so a state that fell to zero is reported as 0 rather
 * than left at its last value. A non-finite or negative input is clamped to 0: a metric must not
 * be able to throw into the WebSocket data path.
 */
export function setGatewaySessionsActive(live: number, grace: number): void {
  const clamp = (n: number): number => (Number.isFinite(n) && n > 0 ? n : 0);
  hopeGatewaySessionsActive.set({ state: 'live' }, clamp(live));
  hopeGatewaySessionsActive.set({ state: 'grace' }, clamp(grace));
}

export const sttGatewayFirstPartialSeconds: Histogram<'agentSlug'> =
  (register.getSingleMetric(STT_GATEWAY_FIRST_PARTIAL_SECONDS) as Histogram<'agentSlug'> | undefined) ??
  new Histogram({
    name: STT_GATEWAY_FIRST_PARTIAL_SECONDS,
    help: 'Seconds from the first audio frame forwarded upstream to the first partial transcript relayed to the client, per session.',
    labelNames: ['agentSlug'] as const,
    buckets: [0.25, 0.5, 1, 1.5, 2, 3, 5, 10],
    registers: [register],
  });

export const sttGatewayCommitLatencySeconds: Histogram<'agentSlug'> =
  (register.getSingleMetric(STT_GATEWAY_COMMIT_LATENCY_SECONDS) as Histogram<'agentSlug'> | undefined) ??
  new Histogram({
    name: STT_GATEWAY_COMMIT_LATENCY_SECONDS,
    help: "Seconds from forwarding the audio at a final transcript's endTime to relaying that final, measured on the session's audio clock.",
    labelNames: ['agentSlug'] as const,
    buckets: [0.5, 1, 1.5, 2, 3, 4, 5, 7.5, 10, 15],
    registers: [register],
  });

export const sttGatewayAudioEgressDroppedTotal: Counter<'kind'> =
  (register.getSingleMetric(STT_GATEWAY_AUDIO_EGRESS_DROPPED_TOTAL) as Counter<'kind'> | undefined) ??
  new Counter({
    name: STT_GATEWAY_AUDIO_EGRESS_DROPPED_TOTAL,
    help: 'Transcripts dropped on the WS egress path because the client socket exceeded its high watermark. kind=partial|final.',
    labelNames: ['kind'] as const,
    registers: [register],
  });

export const sttGatewayAudioIngestDroppedTotal: Counter<string> =
  (register.getSingleMetric(STT_GATEWAY_AUDIO_INGEST_DROPPED_TOTAL) as Counter<string> | undefined) ??
  new Counter({
    name: STT_GATEWAY_AUDIO_INGEST_DROPPED_TOTAL,
    help: 'Audio frames the gateway failed to write to the Redis audio stream. Unlabelled on purpose (transport-level signal).',
    registers: [register],
  });

// TASK-1184 W2c — labelled `writer` (the pool index, `0` for `single` / `autopipeline`; at most 16
// values), so E-2 sees each pinned connection's own queueing. The series name is unchanged, and
// `sum(rate(..._count))` / `sum by (le)` queries read exactly as before.
export const sttGatewayAudioXaddSeconds: Histogram<'writer'> =
  (register.getSingleMetric(STT_GATEWAY_AUDIO_XADD_SECONDS) as Histogram<'writer'> | undefined) ??
  new Histogram({
    name: STT_GATEWAY_AUDIO_XADD_SECONDS,
    help: 'Seconds from submitting an audio XADD to its ack, client queue included, by writer connection index (writer).',
    labelNames: ['writer'] as const,
    buckets: [0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
    registers: [register],
  });

export const sttGatewayAudioWriterConnections: Gauge<'mode'> =
  (register.getSingleMetric(STT_GATEWAY_AUDIO_WRITER_CONNECTIONS) as Gauge<'mode'> | undefined) ??
  new Gauge({
    name: STT_GATEWAY_AUDIO_WRITER_CONNECTIONS,
    help: 'Audio writer connections this gateway opened, labelled by writer mode (single|autopipeline|pool). Set once at bridge start.',
    labelNames: ['mode'] as const,
    registers: [register],
  });

export const sttGatewayClientAudioDroppedTotal: Counter<string> =
  (register.getSingleMetric(STT_GATEWAY_CLIENT_AUDIO_DROPPED_TOTAL) as Counter<string> | undefined) ??
  new Counter({
    name: STT_GATEWAY_CLIENT_AUDIO_DROPPED_TOTAL,
    help: 'Audio frames the CLIENT reported discarding before send, from its end-of-session client_stats frame. A claim, not an observation.',
    registers: [register],
  });

export const sttGatewayRelayLagSeconds: Histogram<string> =
  (register.getSingleMetric(STT_GATEWAY_RELAY_LAG_SECONDS) as Histogram<string> | undefined) ??
  new Histogram({
    name: STT_GATEWAY_RELAY_LAG_SECONDS,
    help: 'Seconds between the Redis result entry being written by STT and the gateway parsing it. Unlabelled on purpose.',
    buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
    registers: [register],
  });

export const sttGatewayAudioAckDurabilityWaitSeconds: Histogram<'outcome'> =
  (register.getSingleMetric(STT_GATEWAY_AUDIO_ACK_DURABILITY_WAIT_SECONDS) as Histogram<'outcome'> | undefined) ??
  new Histogram({
    name: STT_GATEWAY_AUDIO_ACK_DURABILITY_WAIT_SECONDS,
    help: 'Seconds one audio_ack durability wait (probe write + WAITAOF) took, by outcome (met|unmet). Only at durability level local/replica.',
    labelNames: ['outcome'] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 1.5, 2, 5, 10],
    registers: [register],
  });

export const sttGatewayAudioDurabilityReplicasRequired: Gauge<string> =
  (register.getSingleMetric(STT_GATEWAY_AUDIO_DURABILITY_REPLICAS_REQUIRED) as Gauge<string> | undefined) ??
  new Gauge({
    name: STT_GATEWAY_AUDIO_DURABILITY_REPLICAS_REQUIRED,
    help: 'Replicas the latest replica-level audio durability wait asked WAITAOF for (every online replica, min 1; the smallest over primaries in Cluster mode).',
    registers: [register],
  });

export const sttGatewayAudioAckDurabilityUnmetTotal: Counter<'reason'> =
  (register.getSingleMetric(STT_GATEWAY_AUDIO_ACK_DURABILITY_UNMET_TOTAL) as Counter<'reason'> | undefined) ??
  new Counter({
    name: STT_GATEWAY_AUDIO_ACK_DURABILITY_UNMET_TOTAL,
    help: 'audio_ack durability waits that did not confirm the audio (no ack sent; the client keeps it for replay), by reason.',
    labelNames: ['reason'] as const,
    registers: [register],
  });

export const sttGatewayAudioAckLagSeconds: Histogram<string> =
  (register.getSingleMetric(STT_GATEWAY_AUDIO_ACK_LAG_SECONDS) as Histogram<string> | undefined) ??
  new Histogram({
    name: STT_GATEWAY_AUDIO_ACK_LAG_SECONDS,
    help: 'Age in seconds of the oldest forwarded-but-unacked audio frame, observed per session per ack tick. Unlabelled on purpose.',
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 3, 5, 7.5, 10, 15, 20, 30],
    registers: [register],
  });

export const sttGatewayAudioUnackedFrames: Histogram<string> =
  (register.getSingleMetric(STT_GATEWAY_AUDIO_UNACKED_FRAMES) as Histogram<string> | undefined) ??
  new Histogram({
    name: STT_GATEWAY_AUDIO_UNACKED_FRAMES,
    help: 'Forwarded-but-unacked audio frames (highest forwarded seq minus acked seq), observed per session per ack tick. Unlabelled on purpose.',
    buckets: [0, 1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500],
    registers: [register],
  });

export const sttGatewayAudioWritesInFlight: Gauge<string> =
  (register.getSingleMetric(STT_GATEWAY_AUDIO_WRITES_IN_FLIGHT) as Gauge<string> | undefined) ??
  new Gauge({
    name: STT_GATEWAY_AUDIO_WRITES_IN_FLIGHT,
    help: 'Audio writes (XADD) submitted by this pod and not yet resolved, across all sessions.',
    registers: [register],
  });

export const sttGatewayAudioInFlightBytes: Gauge<string> =
  (register.getSingleMetric(STT_GATEWAY_AUDIO_IN_FLIGHT_BYTES) as Gauge<string> | undefined) ??
  new Gauge({
    name: STT_GATEWAY_AUDIO_IN_FLIGHT_BYTES,
    help: 'Bytes of audio in in-flight writes on this pod, across all sessions.',
    registers: [register],
  });

export const sttGatewayAudioAckTickDurationSeconds: Histogram<string> =
  (register.getSingleMetric(STT_GATEWAY_AUDIO_ACK_TICK_DURATION_SECONDS) as Histogram<string> | undefined) ??
  new Histogram({
    name: STT_GATEWAY_AUDIO_ACK_TICK_DURATION_SECONDS,
    help: 'Seconds one gateway-wide audio ack ticker pass took.',
    buckets: [0.0001, 0.0005, 0.001, 0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [register],
  });

export const sttGatewayAudioAckSentTotal: Counter<'kind'> =
  (register.getSingleMetric(STT_GATEWAY_AUDIO_ACK_SENT_TOTAL) as Counter<'kind'> | undefined) ??
  new Counter({
    name: STT_GATEWAY_AUDIO_ACK_SENT_TOTAL,
    help: 'Audio acks delivered to clients, by kind (tick = audio_ack frame, ready = ready on a fresh socket, resume = ready on a continued session).',
    labelNames: ['kind'] as const,
    registers: [register],
  });

export const sttGatewayPrehandshakeFramesTotal: Counter<string> =
  (register.getSingleMetric(STT_GATEWAY_PREHANDSHAKE_FRAMES_TOTAL) as Counter<string> | undefined) ??
  new Counter({
    name: STT_GATEWAY_PREHANDSHAKE_FRAMES_TOTAL,
    help: 'Inbound frames a socket sent before the gateway handshake finished; buffered and replayed in order. Unlabelled on purpose.',
    registers: [register],
  });

export const sttGatewayPrehandshakeBytes: Histogram<string> =
  (register.getSingleMetric(STT_GATEWAY_PREHANDSHAKE_BYTES) as Histogram<string> | undefined) ??
  new Histogram({
    name: STT_GATEWAY_PREHANDSHAKE_BYTES,
    help: 'Bytes one socket buffered before the gateway handshake finished, observed once per socket that buffered any.',
    buckets: [640, 3_200, 16_000, 32_000, 64_000, 128_000, 256_000, 512_000, 1_024_000],
    registers: [register],
  });

export const sttGatewayAudioResumeUnwrittenSeqsTotal: Counter<string> =
  (register.getSingleMetric(STT_GATEWAY_AUDIO_RESUME_UNWRITTEN_SEQS_TOTAL) as Counter<string> | undefined) ??
  new Counter({
    name: STT_GATEWAY_AUDIO_RESUME_UNWRITTEN_SEQS_TOTAL,
    help: 'Audio seqs the ack passed without a write, because a resuming client declared it no longer holds them (resume.audioFromSeq). Unlabelled on purpose.',
    registers: [register],
  });

export const sttGatewayAudioStreamTtlRefreshFailuresTotal: Counter<string> =
  (register.getSingleMetric(STT_GATEWAY_AUDIO_STREAM_TTL_REFRESH_FAILURES_TOTAL) as Counter<string> | undefined) ??
  new Counter({
    name: STT_GATEWAY_AUDIO_STREAM_TTL_REFRESH_FAILURES_TOTAL,
    help: "Failed attempts to re-arm a held session's audio-stream TTL (PEXPIRE error or no answer within the deadline). Unlabelled on purpose.",
    registers: [register],
  });

export const sttStreamTeardownSummaryMissingTotal: Counter<'status'> =
  (register.getSingleMetric(STT_STREAM_TEARDOWN_SUMMARY_MISSING_TOTAL) as Counter<'status'> | undefined) ??
  new Counter({
    name: STT_STREAM_TEARDOWN_SUMMARY_MISSING_TOTAL,
    help: 'Streaming teardowns that yielded no usage summary, so emitted no transcribe.stream ledger row. Labelled by the upstream HTTP status.',
    labelNames: ['status'] as const,
    registers: [register],
  });

/**
 * Observe the relay lag encoded in a Redis Stream entry id.
 *
 * A Redis entry id is `<ms>-<seq>`, and the `<ms>` half is the server's own clock at XADD — so
 * the lag is readable with NO wire-format change and no extra field for STT to write. Negative
 * values (gateway clock behind the Redis node's) clamp to 0 rather than being discarded: a
 * clamped 0 says "as fast as we can tell", a discard would silently thin the histogram exactly
 * when clocks disagree.
 *
 * Never throws: a metric must not be able to break a caption relay.
 */
export function observeRelayLagFromEntryId(entryId: string | undefined): void {
  if (!entryId) return;
  const ms = Number(entryId.split('-')[0]);
  if (!Number.isFinite(ms) || ms <= 0) return;
  sttGatewayRelayLagSeconds.observe(Math.max(0, Date.now() - ms) / 1000);
}
