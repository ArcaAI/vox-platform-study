# Lessons — logging, metrics and alerting

Findings from building and tuning HOPE's logging, tracing and Prometheus signals. Each entry is a dated record; where a fix is named it landed in the ticket cited.
Last verified: 2026-11-30 against hope-v2@dev-2.3 (symbols re-checked with `git grep`; live label shapes and rates are as of their dates).
See also: [`../../operations/observability/`](../../operations/observability/README.md), [lessons index](README.md).

## Contents

- [The request-id contract and its traps — 2026-09-29, TASK-1015](#the-request-id-contract-and-its-traps--2026-09-29-task-1015)
- [Inference metric label shape on dev — 2026-11-10, TASK-1174](#inference-metric-label-shape-on-dev--2026-11-10-task-1174)
- [Metric name semantics collide across exporters — 2026-10-09, TASK-1055](#metric-name-semantics-collide-across-exporters--2026-10-09-task-1055)
- [A labelled counter is born at 1 — 2026-11-14, TASK-1181](#a-labelled-counter-is-born-at-1--2026-11-14-task-1181)
- [A log-noise check needs real traffic — 2026-11-13, TASK-1180](#a-log-noise-check-needs-real-traffic--2026-11-13-task-1180)

## The request-id contract and its traps — 2026-09-29, [TASK-1015](../../archive/TASK-1015-Logging-Error-Capture-And-Tracing/README.md)

Contract in force: one request id per request, equal to `cls.getId()` (a valid inbound `x-request-id`, else a uuidv7), echoed as `X-Request-Id` and equal to the error body `correlationId`. A failed request writes exactly one log line, from the terminal filter (`apps/api/src/filters/failure-log.ts`); guards and interceptors attach context under `Symbol.for('hope.failureLogContext')` instead of logging. `LoggingService` fills trace and CLS context automatically. Traps only the live proof or full gate caught:

- **A tenant-less CLS scope breaks cross-tenant jobs.** The tenant-scope Prisma extension passes a query through only when no CLS scope is active; `cls.run` without a tenant makes it refuse ("tenant context required"). Cross-tenant processors (usage-outbox drain, completion-timeout) must call `runJobInContext(undefined, …)`. Unit tests built with `new ClsService(new AsyncLocalStorage())` did not reproduce it; use `ClsServiceManager.getClsService()`, the global one the extension reads.
- **Nine gateway-to-service clients build headers by hand** (text-proxy, speech-proxy, harness-ops, agent, ai-service-proxy, harness-tts-internal, harness-gateway, knowledge, twice). A new cross-cutting header must be added through `requestIdHeader()` / `internalServiceHeaders()` (`packages/applications/src/common/internal-service-headers.ts`) at each; grep `'X-Service-Token'`.
- Dev has no OTLP endpoint, so `traceId` is absent on dev log lines by design; log-to-trace correlation needs a cluster. The login throttle (5 per 60 s) makes a live proof that logs in twice hit 429: keep the token.
- Env-dependent failures seen only with the local `.env.dev` (live stack or `OTEL_METRICS_ENABLED`) were not regressions: stt `e2e/test_streaming_sessions_api.py` (8), stt `test_initialize_creates_session_manager`, nlp `test_metrics_endpoint_task636.py` (2). Test-tooling traps from the same ticket are in [`gotchas.md`](../../operations/testing/gotchas.md).

## Inference metric label shape on dev — 2026-11-10, [TASK-1174](../../archive/TASK-1174-Portable-AI-Inference-Scaling/README.md)

Read live from the dev Prometheus:

- vLLM pool series come from job `kubernetes-pods` with `instance, job, namespace, pod, service` (plus `model` on `hope_vllm_*`; `model_name` and `engine` on native `vllm:*`). `service` is the per-card instance (`hope-vllm-asr-gpu0`), not the pool; there is no pool label.
- `hope-text`, `hope-tts`, `hope-nlp` and `hope-guardrail` are static jobs that scrape the ClusterIP Service: one random replica per scrape, no `namespace`, no per-replica `pod`. Do not plan per-replica scaling for them until they move to per-pod scraping.
- An app label named `service` is overwritten by the scrape; the app's own value lands in `exported_service` (for example `model_load_seconds{exported_service="vllm"}`). kube-state-metrics spells the GPU resource `nvidia_com_gpu`. Native `vllm:num_requests_waiting`, `_running` and `kv_cache_usage_perc` exist for the ASR engine.
- (From [TASK-1178](../../archive/TASK-1178-Model-Residency-Workspace/README.md), 2026-11-12.) On dev `model_inference_latency_seconds` is stt-only; text, tts, nlp, guardrail and harness expose `http_requests_total` (exclude health, metrics and internal handlers). The vLLM in-flight gauges (`hope_vllm_inflight[_limit]`) appear when an engine loads, not on traffic, while `hope_vllm_resident_gib` exists from startup, so use it to tell "scraped, nothing loaded" from "not scraped". LM Studio and Ollama export no request metric: take their load from the inference-attempt ledger (`aggregateByConnection`).

Rules, dashboards and scaler queries written against assumed labels were empty or wrong three times in the [TASK-1174](../../archive/TASK-1174-Portable-AI-Inference-Scaling/README.md) review: check a job's label shape before writing PromQL. The scaling standard is `hope-v2-deployment` `docs/inference-scaling.md`.

## Metric name semantics collide across exporters — 2026-10-09, [TASK-1055](../../archive/TASK-1055-Model-Residency-Admin-Control-And-GPU-Placement/README.md)

`model_running_instances` means in-flight inference platform-wide (stt, nlp, text, guardrail and tts define it so), and the gateway sums it per model as callers' load (`indexModelMetrics` in `packages/applications/src/services/model-residency/model-residency.service.ts`). The LM Studio agent emitted it as "1 per loaded instance", so every loaded LM Studio model read "1 in flight" forever (a phantom request in the unload dialog and an idle TTL that never fires). Unit tests on both sides were green; only the live console showed it. Fixed by not emitting it. Before a new exporter emits an existing metric name, grep every producer's HELP text and every PromQL consumer. A second trap from the same e2e: LM Studio's boot plan is `source=gateway` (the `AiModel` row's `serving.gpuSplit`), so changing `LMS_PRELOAD_PLAN` in the deployment does nothing while the gateway answers; a placement change needs the DB row (console Load with make-default, or a reseed).

## A labelled counter is born at 1 — 2026-11-14, [TASK-1181](../../archive/TASK-1181-Summary-English-Only/README.md)

A labelled `prometheus_client` counter's child series is created on the first `.labels(...).inc()`, so the first scrape already reads 1. `increase()` and `rate()` need two samples, so the first event per label set reads 0, and every dev-2.3 push restarts the Python services, so each "first since the restart" event disappears. For rare events (one bad note) an `increase(...) > 0` alert misses most real cases (proven RED with promtool for `NoteLanguageUnresolved`). Alert with two branches:

`sum by (L) (increase(m[1h])) > 0 or (sum by (L) (m) unless sum by (L) (m offset 1h))`

The second branch catches a series that exists now and did not an hour ago. Pin it with a promtool test whose series starts `_x30 1+0x90`. For exact counts on a board, count the service's structured log line in Loki instead; that is also where the tenant lives, because the dashboards gate bans tenant ids in PromQL. Reference: `hope-v2-deployment` `deployment/k8s/base/prometheus/platform.rules.yml` (`ai_services` group).

## A log-noise check needs real traffic — 2026-11-13, [TASK-1180](../../archive/TASK-1180-Logging-Gold-Standard/README.md)

A log-volume or noise check on dev is valid only over a window with real traffic and without a rollout in it. A quiet hour looked clean; the first hour with real use showed about 770 per hour `httpx2` INFO lines from `hope-text`, "Job added to queue", per-poll access lines and Nest's roughly 1,500 boot lines per gateway start. A rollout hour fails a "1% or less unknown-level" bar on startup banners alone (CUDA, Next.js, s3fs). Measure per service and per message (`sum by (service_name, msg)` with `label_format msg="{{ trunc 60 __line__ }}"`), once in a traffic window and once in a window that starts at least 5 minutes after the last rollout. Logger names matter: a cap list keyed on `httpx` misses `httpx2`; check `scope_name` of any surviving third-party line.
