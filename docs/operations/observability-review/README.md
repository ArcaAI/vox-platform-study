# Observability review: Grafana dashboards and Loki (2026-11-23)

## Summary
- This is a static review of `hope-v2-deployment` (cluster) and `hope-v2/infrastructure/grafana` (local dev). Live Grafana answered HTTP 530, so nothing here was checked against running Prometheus or Loki.
- There are 22 dashboards with 303 panel queries: 287 PromQL, 9 LogQL and 7 SQL. They reference 195 distinct metric names.
- Full lists: [dashboard-queries.csv](dashboard-queries.csv) (every query), [dashboard-metrics.csv](dashboard-metrics.csv) (metric → dashboards), [dashboard-variables.csv](dashboard-variables.csv).
- Findings are in §5. Two dashboards query metrics that nothing emits, and the local-dev dashboards are not deployed to the cluster.

## 1. Data flow
```
Pods (stdout) ─► Alloy DaemonSet ─(OTLP)─► OTel Collector ─► Loki  (logs, 720h retention, MinIO s3)
                                                   ├────────► Tempo (traces)
                                                   └────────► Prometheus (remote-write metrics)
Prometheus ─scrape─► app /metrics + exporters ─► Grafana (datasources: prometheus, loki, tempo)
Loki ruler ─► Alertmanager (ServiceLogErrorRateHigh)
```

## 2. Logs: what is collected and how (Loki)
| Stage | File | What it does |
|---|---|---|
| Discovery | `hope-v2-deployment/.../observability/alloy/discovery.alloy` | Tails `/var/log/pods/*` for pods on this node and in this namespace only. Adds the labels namespace, pod, container, node and app. |
| Node pipeline | `alloy/pipeline.alloy` | Unwraps the CRI wrapper and maps the labels to OTel resource attributes. `service.name` = pod label `app`, or the container name if there is no `app` label. It never parses or drops a line. |
| Collector | `observability/otel-collector-config.yaml` | `transform/logs_contract` maps the HOPE log line (level, trace_id, message). The PHI scrub then removes JWTs, `Bearer` tokens and e-mail addresses from the body and from every attribute, applies a key deny-list, and runs `redaction/phi_logs`. Logs pipeline: `memory_limiter → logs_contract → resource → redaction → batch`. |
| Loki storage | `observability/loki-config.yaml` | TSDB v13 on MinIO bucket `hope-loki-logs`. Retention 720h (30 days). Ingest limit 10 MB/s (burst 20). Single replica, in-memory ring. |
| Index labels | `otlp_config` | `service_name`, `k8s_namespace_name`, `k8s_container_name`, `deployment_environment_name`. Pod, node, `trace_id`, `hope_request_id`, `tenant_id` and the like are **structured metadata**: filter them with `\| field=...`, they are not stream selectors. |
| Alert | `observability/loki-rules.yaml` | `ServiceLogErrorRateHigh`: more than 10 error/fatal lines in 5 minutes per service, held for 10 minutes, severity `ticket`. |
| Correlation | `grafana-datasources.yaml` | Loki `trace_id` links to Tempo, and Tempo spans link back to Loki logs. A legacy regex link stays until 2026-12-12. |

What is not collected: logs from other namespaces (the discovery is namespace-scoped), and node or system journals.

## 3. Metrics: what is scraped (`prometheus/prometheus.yml`)
| Group | Jobs |
|---|---|
| HOPE apps | api-gateway, stt, stt-worker, text, guardrail, nlp, harness, tts, lmstudio-residency, kubernetes-pods (annotation-based) |
| GPU | dcgm-exporter, gpu-process-exporter |
| Data tier | postgres, redis, minio, hope-vault, temporal |
| Platform | node-exporter, kube-state-metrics, cadvisor, loki, tempo, grafana, prometheus, alloy, otel-collector, alertmanager |

The OTel collector also remote-writes span-metrics (`traces_spanmetrics_*`).

## 4. Dashboards
**Cluster** (`hope-v2-deployment/deployment/k8s/base/dashboards/`, provisioned read-only, `allowUiUpdates: false`):

| Dashboard | Queries | Monitors |
|---|---|---|
| Platform (Application Plane) | 57 | API RED, STT streaming, text generation, jobs, WebSocket churn and errors (Loki), output-language guard |
| Node & System Activity | 34 | `node_*`: CPU, memory, pressure, disk, network, sockets, file descriptors |
| vLLM Inference | 29 | `vllm:*` and `hope_vllm_*`: requests, KV cache, latency |
| Data-tier Dependencies | 23 | Postgres, Redis, MinIO, Vault |
| GPU (DCGM) | 22 | `DCGM_FI_*`: utilization, VRAM, temperature, power |
| Infrastructure Overview | 18 | `up`, kube nodes and pods, headline resources |
| Kubernetes Workloads & Events | 12 | `kube_deployment`/`pod`/`hpa` |
| Model Residency | 9 | `hope_lmstudio_*`, `hope:inference_*` |
| SDK Clients | 5 | SDK logs filtered by `hope_sdk_name` (Loki) |
| HOPE Dev Overview (home) | 1 | `up` |

**Local dev only** (`hope-v2/infrastructure/grafana/dashboards/`): Text Overview, Resilience, Security and Cache Friendliness; Agentic Trajectory; Harness/Temporal; GPU VRAM; Model Retention; Consumption & Cost (Postgres SQL on `core.AiUsage*`); Optimistic Locking; PgBouncer; Platform Metrics.

The 9 Loki queries are listed in the CSV (`datasource=loki`).

## 5. Findings
1. **Dead panels.** `text-security.json` queries `text_guardrail_scans_total`, and `optimistic-locking.json` divides by `hope_service_http_requests_total`. A grep of `apps/` and `packages/` found neither name, so these panels will be empty.
2. **The local-dev dashboards are not in the cluster.** Consumption & Cost, Harness/Temporal and the Text dashboards exist only in docker-compose Grafana. Decide which ones to port to `base/dashboards/`.
3. **Several log panels depend on exact message text.** The WebSocket churn and session-end panels match strings like `|= "WebSocket client connected"`. Changing the wording silently breaks them; a metric or a structured `event` field would be safer.
4. **Unbounded log selectors.** Some queries use `{k8s_namespace_name=~".+"}` or `{service_name=~".+"}` and scan every stream. Pin them to the namespace or service.
5. **Loki has no redundancy:** single replica, in-memory ring, `insecure_skip_verify` to MinIO. That is acceptable for dev; note it before production.
6. **High-cardinality grouping.** The mixed-language panel groups by `tenant_id` and `agent_slug`, which is fine for structured metadata at today's volume. Watch `max_query_series` (5000).
7. The home dashboard is a single `up` panel. Consider making Platform the home dashboard.

Not verified: whether each metric actually has samples (needs live Prometheus). Metrics from external exporters (`hope_gpu_process_*`, `hope_lmstudio_*`, `hope_api_nodejs_*` defaults) were not grepped in code.

## 6. New board: HOPE — Platform Activity Overview (draft, 2026-11-23)
`hope-v2-deployment/deployment/k8s/base/dashboards/platform-activity.json` (uid `hope-platform-activity`). It is wired into `base/kustomization.yaml`, uncommitted and not yet seen in Grafana. It has 36 panels in five rows:

| Row | What it shows | Source |
|---|---|---|
| Overview | services up, open gateway connections, node sockets, live STT sessions, AI inferences/min, jobs in flight, firing alerts, error-log count | Prometheus + Loki |
| Activity | connections and sessions, inference rate per service, vLLM running/waiting, jobs per queue, Temporal completed/failed/timed-out, harness steps | Prometheus |
| Resources | CPU and RAM per node, GPU utilisation and VRAM, node network rx/tx, top 10 pods by CPU and by memory | node-exporter, DCGM, cadvisor |
| Performance | gateway p50/p95/p99, AI p95 (time to first token, generation, STT, NLP), job wait, harness step, request rate, STT RTF, tokens/s | Prometheus |
| Errors | error/warn/fatal log lines per service, 4xx/5xx/job/text/STT/Temporal error rates, pod restarts, firing alerts, failing paths, live error-log stream | Loki + Prometheus |

Checks passed: `scripts/check-dashboards.py` ✓, `promtool --experimental promql format` on all 53 PromQL queries ✓, `kubectl kustomize` ✓.

### Gaps: requested but no signal exists yet
| # | Wanted | Today | Fix |
|---|---|---|---|
| G-1 | Workflows running now | Temporal server counters give completed, failed and timed-out rates only. The harness worker exports no SDK metrics (see `harness-temporal.rules.yml`). | Enable the Temporal Python SDK Prometheus runtime in the harness worker, or add a `harness_workflows_running` gauge. |
| G-2 | Signed-in users / open user sessions | Only proxies exist: gateway connections and live STT sessions. No metric counts authenticated sessions. | Add a gateway gauge for active auth sessions by tenant count. Never label by user id. |
| G-3 | WebSocket sockets specifically | `active_connections_count` mixes HTTP and WS. WS churn only appears in log text. | Add `hope_api_ws_connections_active{namespace}` from the WS gateways. |
| G-4 | Temporal metric names | `workflow_success` / `workflow_failed` / `workflow_timeout` are the standard OSS server names, assumed rather than seen live. | Confirm in Explore once Grafana is reachable. |
