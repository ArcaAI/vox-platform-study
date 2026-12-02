# Issue 89 R2: autoscaling, drain, resume-on-any-pod, write path (research notes, 2026-11-20)

Legend: [V] = read from a primary page this session. [U] = UNVERIFIED (general knowledge, a fetch tool paraphrase of an incomplete page, or a secondary source).
Not fetched at all (so every claim about them is [U]): Slack, Twilio and LiveKit engineering posts, Cluster Autoscaler docs, Prometheus Adapter docs, vLLM production-stack deployment guide beyond the KEDA page, RFC 6455 section 7.4 text (page truncated), NVIDIA DCGM metric reference (page empty).

## 1. Autoscaling gateway and GPU ASR workers

### HPA multi-metric, custom/external metrics
- [V] With several metrics the HPA takes the maximum recommended scale across metrics, capped by maxReplicas. If one metric cannot be computed and another suggests scale-down, scaling is skipped. https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/
- [V] Scale-down `behavior`: multiple policies, default selects the policy allowing the highest change; `selectPolicy: Min|Disabled`; periodSeconds max 1800; example `stabilizationWindowSeconds: 300` (all desired states of past 5 min considered). Same URL.
- [V] Default tolerance 0.1 (10 %). Same URL. KEDA spec says a configurable `tolerance` needs K8s 1.33 + feature gate `HPAConfigurableTolerance`, beta in 1.34. https://keda.sh/docs/latest/reference/scaledobject-spec/
- [U] Metric source types Pods / Object / External need an adapter (custom.metrics.k8s.io / external.metrics.k8s.io); metrics-server only gives CPU/memory. (Paraphrase, standard K8s behaviour.)
- Prometheus Adapter vs KEDA: [U] no primary page read. KEDA facts [V]: it creates and drives the HPA, passes `advanced.horizontalPodAutoscalerConfig.behavior` straight to the HPA, supports `fallback` (failureThreshold, replicas, behavior static/currentReplicas/currentReplicasIfHigher/IfLower) but fallback does NOT work for CPU or memory triggers. https://keda.sh/docs/latest/reference/scaledobject-spec/
- KEDA defaults [V]: pollingInterval 30 s (HPA polls 15 s for 1..N), cooldownPeriod 300 s (applies only to scale to zero), minReplicaCount 0. Same URL. How multiple triggers combine by default is NOT stated on that page [U]; it is the HPA max rule since KEDA emits one HPA with several metrics (inference, [U]).

### KEDA Prometheus scaler with a sessions gauge
- [V] Required fields: serverAddress, query (must return single element), threshold; optional activationThreshold (default 0), ignoreNullValues (default true; false = error when Prometheus target lost). https://keda.sh/docs/latest/scalers/prometheus/
- Sketch (composed by me, not from docs): trigger 1 `type: cpu` Utilization 75 (no fallback support), trigger 2 `type: prometheus`, `query: sum(gateway_active_sessions)`, `threshold: <sessions_per_pod_target>`. For an average-per-pod target use `type: AverageValue` semantics (KEDA divides the query result by threshold to get replicas) [U on exact semantics; verify on a dev cluster]. Set `ignoreNullValues: "false"` plus `fallback` so a Prometheus outage does not silently pin replicas [V fields].
- Gotcha [U]: do not count sessions that are draining; export a gauge excluding draining pods or the scaler will fight the drain.

### GPU signals
- DCGM exporter repo page has no metric list. https://github.com/NVIDIA/dcgm-exporter [V: only says it exposes DCGM telemetry in Prometheus format]. Metric list lives in https://docs.nvidia.com/datacenter/dcgm/latest/reference/dcgm-exporter-metrics.html (not readable via fetch).
- [U, secondary sources only] DCGM_FI_DEV_GPU_UTIL is a duty-cycle ("a kernel was resident during sample window"), not occupancy; it can read high while the GPU is far from saturated. DCGM_FI_PROF_GR_ENGINE_ACTIVE / SM_ACTIVE are better, but need profiling mode (not always on MIG/time-slice). Microsoft AKS GPU observability guide was in search results: https://learn.microsoft.com/azure/aks/best-practices-gpu-observability
- [V] Under time-slicing DCGM-Exporter cannot attribute metrics to individual containers. https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/gpu-sharing.html
- Why utilisation is a poor scaling signal [U reasoning]: duty-cycle metric, lags, shared by all tenants of a card, saturates near 100 % without telling you headroom, and a streaming ASR worker holds slots (sessions) not requests. Prefer an application gauge: free session slots / active streams per worker.

### vLLM metrics
- [V] `vllm:num_requests_running` (gauge), `vllm:num_requests_waiting`, `vllm:kv_cache_usage_perc` (fraction 0..1). The metrics design doc gives no scaling recommendation; says saturation (more load, no more throughput, only latency) is the goal and how to detect approach is still to be defined. https://docs.vllm.ai/en/latest/design/metrics.html
- [V] production-stack main repo lists autoscaling on vLLM metrics only as roadmap. https://github.com/vllm-project/production-stack
- [V] production-stack KEDA example scales on `vllm:num_requests_waiting`, threshold 5, replicas 1..3, polling 15 s, cooldown 360 s; scale-to-zero variant adds a keepalive query on `vllm:num_incoming_requests_total`. https://docs.vllm.ai/projects/production-stack/en/latest/use_cases/autoscaling-keda.html
- Caveat: these are request-level metrics for request/response LLM serving. A Whisper-on-vLLM worker fed chunks from Redis Streams has its own queue (Redis consumer lag / XPENDING), arguably a better primary signal [U design opinion].

### Stabilisation and long-lived sessions
- HPA scale-down only removes pods; K8s picks which pod to delete (preference for newer/not-ready, [U]) with no knowledge of session count. Mitigations: [U] `controller.kubernetes.io/pod-deletion-cost` annotation (stable since K8s 1.22, best-effort) set from session count; long `scaleDown.stabilizationWindowSeconds` (e.g. 600-1800), `policies: Pods 1 per 300-600 s`, `selectPolicy: Min`. Also minReplicas floor to survive a node loss.
- With aborting-on-SIGTERM, every scale-down kills sessions; scale-down is only safe once drain exists (section 2).

### Node scaling
- [V] Karpenter NodePool: GPU taint `nvidia.com/gpu`, `limits.nvidia.com/gpu`, `disruption.consolidationPolicy WhenEmptyOrUnderutilized|WhenEmpty`, `consolidateAfter`, `budgets` (with schedule windows), `expireAfter`. Pods using do-not-disrupt are respected during draining until terminationGracePeriod; page does not define the annotation. https://karpenter.sh/docs/concepts/nodepools/
- Cluster Autoscaler: [U] not read. On-prem fixed pool: [U] no autoscaler; capacity = nodes x slots, scale the application replicas inside it and alert on saturation instead.
- GPU node cold start (node + driver + model load) is minutes [U]; keep a warm floor of ASR workers and scale on lead-time rather than on saturation.

### Time-slicing caveats [V all] https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/gpu-sharing.html
- No memory or fault isolation between replicas; one OOM or crash can hit co-tenants.
- Replicas are not proportional compute; time is divided equally across processes, pod requesting 2 replicas does not get 2x.
- `failRequestsGreaterThanOne: true` rejects >1 replica requests.
- Config changes are not auto-applied (restart the device-plugin DaemonSet).
- `renameByDefault=true` advertises `nvidia.com/gpu.shared` and `nvidia.com/gpu` capacity reads 0; product label gets `-SHARED`. Selectors, HPA/KEDA GPU queries and Karpenter limits must use the right resource name.
- Implication [U]: "4 virtual GPUs" is a scheduling count, not a capacity guarantee; autoscale on the per-pod session capacity guard, not on `nvidia.com/gpu.shared` availability.

## 2. Graceful drain and rollouts

### Termination mechanics
- [U, from fetch paraphrase; confirm at https://kubernetes.io/docs/concepts/workloads/pods/pod-termination/] Grace period starts at deletionTimestamp, includes preStop time, SIGTERM follows preStop, SIGKILL at the end; endpoint removal runs in parallel with preStop (hence the sleep). Default grace 30 s. Not verified here: the page was truncated before the termination section.
- Current setup (preStop sleep 10, grace 60 s) leaves about 50 s after SIGTERM. A 30+ minute consultation cannot finish; so either checkpoint/handoff within that window or raise grace.
- LiveKit [V]: its Helm chart sets terminationGracePeriodSeconds to 5 hours so instances drain before shutdown; one pod per node (host networking). https://docs.livekit.io/home/self-hosting/kubernetes/ . Autoscaling metric and rolling strategy not stated on that page.

### Ordering: stop admitting, notify, wait [U design pattern; no primary source read]
1. preStop (or SIGTERM) flips an internal draining flag: /ready returns 503, new WS upgrades rejected (503 + Retry-After).
2. Send an app-level "reconnect" message and then close with a code that tells the client to reconnect (below), staggering closes with jitter across the drain window.
3. Wait until sessions closed or deadline, then flush state to Redis and exit.

### Close codes
- [V IANA] 1001 Going Away; 1012 Service Restart; 1013 Try Again Later; 1014 Bad Gateway (similar to HTTP 502); 1006 Abnormal Closure; 1011 Internal Error. Registry gives only short labels for 1012/1013 (reference is a mailing-list post). https://www.iana.org/assignments/websocket/websocket.xhtml
- [V ws] `close(code, reason)` and `'close'` event give code and reason Buffer; invalid close codes throw WS_ERR_INVALID_CLOSE_CODE; closeTimeout default 30000 ms then forced terminate. https://github.com/websockets/ws/blob/master/doc/ws.md
- Browser behaviour: [U] the browser WebSocket API only lets scripts send 1000 or 3000-4999 in `close()`, and surfaces whatever code the server sent on the close event; no automatic reconnect exists in the API, so reconnect policy is entirely app code. Server-side sending 1012/1013 is legal. Prefer 1012 for "restart, reconnect now with jitter" and 1013 for "overloaded, back off"; use 4000-4999 for private semantics (e.g. 4001 "session moved, resume") [U on RFC ranges; RFC 6455 s7.4 text not read].
- Discord [V]: resume allowed after any close code other than 1000 and 1001; closing with 1000 or 1001 invalidates the session. Lesson: a server that wants clients to resume must NOT use 1000/1001 in a Discord-style protocol; if HOPE uses 1001 on drain, define explicitly that it means resumable. https://docs.discord.com/developers/events/gateway

### Reconnect and herd
- Discord [V]: first heartbeat waits interval x random(0..1) jitter "to prevent many clients reconnecting at the same moment"; reconnect to `resume_gateway_url`; skipping it raises disconnect rates. Same URL.
- Jittered exponential backoff (full jitter) [U, AWS Architecture Blog, not fetched]. Cap, and let the server hint delay in the close reason or a retryAfterMs field.

### Rolling update
- [U, fetch paraphrase of standard docs; confirm at https://kubernetes.io/docs/concepts/workloads/controllers/deployment/] defaults maxSurge 25 % (round up), maxUnavailable 25 % (round down), not both 0; minReadySeconds delays "available".
- For socket-heavy gateways [U design]: `maxUnavailable: 0`, `maxSurge: 1` (or 25 %), `minReadySeconds` 10-30, PDB minAvailable. Rollout speed is then bounded by drain time per pod, so a 30-min drain makes a rollout of N pods very slow; hence the push for resume-on-any-pod so drain can be short.

### Discord / Slack / LiveKit / Twilio
- Discord [V]: session_id + last sequence `s` + token in Resume (opcode 6); gateway replays missed events in order then sends Resumed; Invalid Session (op 9) with d=false means re-Identify. Reconnect opcode 7 = server asks client to reconnect. Same URL.
- Slack, Twilio: [U] not fetched. LiveKit session migration/"resume": [U] not fetched.

## 3. Resume on any pod [mostly U design; Discord is the only primary precedent read]
- What to externalise: session record (tenant, consultation id, params, state, owner pod, epoch), outbound result stream with monotonically increasing seq, last client-acked inbound audio seq (so the client can resend unacked audio), last server-acked seq.
- Store: Redis with TTL. Redis Streams you already have can double as the replay log: results published to a per-session stream with `XADD ... MAXLEN ~ N`, resume = `XRANGE` from last seen id. Inbound audio is already in a stream, so ack position = consumer-group last-delivered / worker checkpoint.
- Buffer size [U, sizing arithmetic]: bound by time not count: reconnect budget (e.g. 60-120 s) x results per second; text results are tiny (KBs/s), so a few hundred entries or ~1 MB per session; audio replay is needed only for the unacked window (PCM16 16 kHz mono = 32 KB/s, so 30 s = ~1 MB). TTL = max reconnect window + margin (e.g. 5-15 min).
- Idempotent replay: client sends `resume{sessionId, lastSeq}`; server replays seq > lastSeq; client dedups by seq; server dedups inbound audio by client chunk seq (drop <= highest accepted). Discord [V] uses exactly last-sequence replay.
- Fencing: two pods think they own a session after a partition. Pattern [U; Kleppmann "How to do distributed locking", not fetched]: ownership = Redis key with TTL and an epoch incremented atomically (Lua/INCR) on each takeover; every write (XADD results, ack update, state update) carries the epoch and is applied only if epoch equals current (Lua check-and-write). Old owner's writes are rejected and it closes its socket. A Redis lease alone is NOT safe against pauses without the epoch check on the writer side.
- Decision to flag: if the audio stream consumer is session-sticky on the worker side (stateful whisper streaming context), moving the gateway does not move the worker; resume only restores the gateway side. [U, depends on HOPE worker design].

## 4. Write path (D-9)

### ioredis auto-pipelining
- [V from source fetch, lib/autoPipelining.ts] commands are appended to a per-key pipeline in `client._autoPipelines`, flushed with `setImmediate(executeAutoPipeline, ...)`, results delivered via `process.nextTick`. Non-cluster key is "main"; cluster keys are per node set (and `:read/:write` when scaleReads != master). Within one batch order is call order; for a key only one pipeline runs at a time and later batches wait, so order is preserved per key. No cross-key guarantee in cluster. https://raw.githubusercontent.com/redis/ioredis/main/lib/autoPipelining.ts
- Single connection => commands for one stream key keep order (Redis processes a connection's commands in order) [U general Redis semantics].
- [V README] "all commands issued during an event loop are enqueued in a pipeline"; in Cluster one pipeline per node. Cluster pipeline docs state order of effect is not guaranteed when a pipeline is resent (use multi with hash tags). https://github.com/redis/ioredis/blob/main/README.md
- Reconnect mid-pipeline: [V Redis.ts] commands sent but unanswered sit in `commandQueue`; commands issued while not ready go to `offlineQueue` (unless enableOfflineQueue false, then rejected); on connect `flushOfflineQueue` replays through sendCommand. `flushQueue` rejects both queues (on connection failure, fatal error, or disconnect during reconnecting). Handling of `commandQueue` on socket close lives in event_handler, which was NOT read; a code comment says commands are "resent from prevCommandQueue after a reconnect" [partial, U]. https://raw.githubusercontent.com/redis/ioredis/main/lib/Redis.ts
- [V README] maxRetriesPerRequest default: pending commands flushed with error after 20 retry attempts; null = wait forever. `reconnectOnError` returning 2 resends the failed command.
- Risk to test [U]: a command in flight at disconnect may be resent after reconnect => duplicate XADD (at-least-once). Make consumers dedup by (session, chunk seq), or put the seq in the entry and use idempotent consumer logic. Offline-queue replay may also reorder relative to new commands issued during the reconnect; verify with a chaos test (kill the connection mid-stream and assert order).

### Measuring the client queue
- [V] `commandQueue` (sent, awaiting reply) and `offlineQueue` (waiting for ready) are internal queues of the Redis class (Redis.ts); README does not document them. Access as `redis.commandQueue.length` / `redis.offlineQueue.length` is internal API [U stability]: export as gauges, plus XADD latency histogram and `socket.writableLength` [U].

### Caps and load shedding [U, design; no primary source]
- Per-session in-flight cap (count and bytes, e.g. <= 2-5 s of audio); when exceeded drop oldest or tell client to slow down (app-level backpressure message) rather than buffering unbounded; global cap via offlineQueue length; shed new sessions with 1013 / HTTP 503 before degrading admitted ones. Realtime media rule: late audio is worse than lost audio only when the model tolerates gaps; for clinical transcription, prefer reject-new over drop-admitted and surface a gap marker.
- `ws` backpressure [V]: `bufferedAmount` exists; docs give no backpressure guidance; `pause()/resume()` are event controls, not send-side tools. Inbound pause via the underlying socket is [U].

### ws maxPayload
- [V] default 104857600 (100 MiB), 0 disables, over-limit gives WS_ERR_UNSUPPORTED_MESSAGE_LENGTH (close 1009 behaviour [U]). perMessageDeflate off by default on server, threshold 1024; autoPong true, maxPendingAutoPongs 60. https://github.com/websockets/ws/blob/master/doc/ws.md
- Sizing [U arithmetic]: PCM16 16 kHz mono = 32 KB/s; 100-500 ms frames = 3.2-16 KB; set maxPayload to ~64 KB (4x the largest legitimate frame), never leave 100 MiB on a public endpoint. Keep deflate off for PCM audio (already high entropy, CPU cost).

### Benchmark method [U]
- Compare 1 shared connection with autopipelining vs N (2/4/8) connections pinned by hash(sessionId) % N, same XADD payload sizes, 100/500/1000 concurrent sessions, 10 s of steady state; record p50/p99 XADD ack latency, event-loop lag (`perf_hooks.monitorEventLoopDelay`), CPU, Redis `INFO commandstats`, and reconnect chaos (`CLIENT KILL`) to check order and duplicates. Pinning keeps per-session order across N connections.

## Recommendation candidates (trade-offs, not decisions)
A. Scale gateway on max(CPU 75 %, sessions/pod) via KEDA cpu + prometheus triggers. Pro: protects against audio-heavy low-CPU saturation. Con: one more moving part; CPU trigger has no KEDA fallback; needs a clean sessions gauge. Alternative: plain HPA + Prometheus Adapter (fewer CRDs, less featureful) [U comparison].
B. Scale GPU workers on app-level slot occupancy or Redis stream lag, not DCGM utilisation. Pro: matches the real constraint and works under time-slicing (DCGM loses per-container attribution [V]). Con: requires exporting new metrics; vLLM request metrics [V] only fit if the worker is a vLLM request client.
C. Do not enable scale-down aggressively until drain exists: long stabilization window, 1 pod per 5-10 min, pod-deletion-cost [U]. Pro: cheap. Con: slow reaction, idle cost.
D. Drain protocol: ready=false, reject upgrades, send reconnect hint, close 1012 with jitter, raise grace period to cover the drain deadline. Trade-off: grace length (LiveKit uses 5 h [V]) vs rollout duration; mitigated by resume.
E. Resume-on-any-pod with Redis (state + result stream + epoch fencing). Pro: drain can be short, rolling updates fast, node loss survivable. Con: Redis becomes the availability dependency; fencing needs Lua; replay semantics need tests.
F. Close code choice: 1012 for restart, 1013 for overload, 4xxx for app-specific; avoid relying on 1001 if clients (or a Discord-style rule) treat it as non-resumable [V Discord precedent].
G. Write path: start with one auto-pipelined connection, add pinned N connections only if benchmark shows event-loop or head-of-line cost; always carry per-session chunk seq for dedup because reconnect may resend [partly U].
H. Node scaling: EKS Karpenter GPU NodePool with limits and disruption budgets [V]; on-prem fixed pool with capacity alerts [U].

## Gaps to close before deciding
Read RFC 6455 s7.4 and the K8s pod-termination page directly; DCGM metric reference; ioredis event_handler.ts (commandQueue on close); KEDA scaling-deciders page for multi-trigger behaviour; Slack/Twilio/LiveKit engineering posts; Cluster Autoscaler docs.
