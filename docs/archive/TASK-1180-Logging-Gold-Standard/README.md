# TASK-1180 — Logging gold standard (audit + remediation plan)

| Field | Value |
|---|---|
| Status | **Completed** (closed by owner 2026-11-13). Live on `hope-v2-dev`: app `dev-d0c0975a`, deployment `main` `4e65e4d`. Acceptance evidence in §6 "Closure check"; open work moved to hub items `task-1180-fu-*`. |
| Type | refactor + bugfix (cross-stack) |
| Tier | **Major**: PHI, config tier, infra/deploy, crosses TS + Python + SDK + deployment repo |
| Branch | `dev-2.3` (lanes in worktrees off it); deployment changes in `hope-v2-deployment` |
| Related | TASK-1015 (request-id contract), TASK-987 (py-obs), TASK-1071 (SDK observability), TASK-1001 S-8, TASK-1179 (in flight, owns `packages/py-obs/src/hope_obs/logging.py` until committed) |

## Summary

The building blocks are good: one logger per stack, a TASK-1015 request-id contract, redaction in the gateway, and py-obs everywhere in Python.
On the live dev cluster, though, **~80% of gateway lines are raw Prisma SQL**, **~72% of STT lines are third-party debug**, **gateway lines are shipped twice**, the two stacks use **different field names**, and **several paths can leak PHI or silence logging**.
The plan has four parts, in two waves. Apps write one OTel-mappable JSON line contract to stdout and nothing else. A swappable node agent forwards logs to the OTel Collector. The collector is the single place that parses, enriches, scrubs PHI and exports, so moving to a cloud backend becomes a collector config change (§4a). Four disjoint lanes do the work: gateway, Python, clients, pipeline/monitoring.
Next step: the owner decides OD-1 … OD-11. Nothing is implemented yet.

## 1. Requirement Analysis

### Goal (owner, 2026-11-12)
Logging that follows the gold standard for this stack and architecture, and that is clear, easy to configure and easy to monitor.
Amended the same day: it must **fit our observability stack** (Alloy → OTel Collector → Loki/Tempo/Prometheus → Grafana) **and fit any future cloud deployment** (EKS overlays exist in `hope-v2-deployment/eks/`; AKS/GKE/managed backends possible).

### Target standard (what "gold" means here)

| # | Standard | Concretely for HOPE |
|---|---|---|
| G1 | One log-line contract across stacks | Same JSON keys from the gateway, every Python service, workers and the admin-console server (§3). Pinned by a shared fixture tested in both languages |
| G2 | One shipping path, no backend in app code | Apps write to stdout only (12-factor). Node agent → OTel Collector → exporters (§4a). No app-side Loki/OTLP/Highlight/file log transports |
| G3 | Correlation everywhere | `requestId` + `traceId`/`spanId` + `tenantId` (+ `agentSlug`) on HTTP, WS, SSE, BullMQ, Dramatiq, Temporal and outbound calls |
| G4 | Level discipline | error = actionable, logged once with stack; warn = degraded; info = lifecycle/access; debug = detail. No log-and-rethrow duplicates |
| G5 | PHI/secret safety in depth | Emitter redaction in every stack (TS, Python, SDKs), plus a pipeline-level scrub; no free text from transcripts/prompts/model output/validation errors; no raw query strings, IPs or credentials |
| G6 | Configurable without redeploy | `LOG_LEVEL` env = bootstrap only; one live `logLevel` knob (+ per-logger overrides) honoured by gateway AND Python; validated values |
| G7 | Low noise, bounded cost | Probes excluded, third-party loggers capped independently of app level, no SQL echo, no duplicate copies |
| G8 | Monitorable | Low-cardinality labels; ids in structured metadata; Loki ↔ Tempo links; error-rate alerts per service from logs; alerts on the pipeline's own health; one operator runbook |
| G9 | Vendor-neutral, cloud-portable | The line contract maps 1:1 onto the OTel Log Data Model. Only OTel-spec env names are used (`OTEL_SERVICE_NAME`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_RESOURCE_ATTRIBUTES`) plus `LOG_LEVEL`/`DEPLOYMENT_ENVIRONMENT`. Identity comes from resource attributes, never pod names. Changing the backend (Loki, CloudWatch, Azure Monitor, Google Cloud Logging, Grafana Cloud) touches collector exporters only |
| G10 | Cloud-safe by construction | Single-line UTF-8 JSON, UTC timestamps, bounded line size (truncate long fields, cap well below the 256 KB event limit of Loki and CloudWatch). PHI is scrubbed before any exporter, so a managed backend only ever receives scrubbed data (BAA/region still an owner call per backend). The collector has HA and a persistent send queue, so a backend outage does not drop logs |

### Acceptance criteria (each becomes a test or a live check)
- **AC-1** Given a log line from the gateway and from any Python service, when both are validated against `tests/contracts/log-line.schema.json`, then both pass (TS + Python contract tests).
- **AC-2** Given the dev cluster after rollout, `sum by (service_name)(count_over_time({namespace="hope-v2-dev"} | detected_level="unknown" [1h]))` is ≤ 1% per HOPE service (live check; baseline below).
- **AC-3** Given any HOPE service, Loki holds each emitted line once (no OTLP duplicate for `hope-api`).
- **AC-4** Given `logLevel` set to an invalid value, the gateway keeps its previous level and logs one warning (unit test; today it goes silent: TS-1).
- **AC-5** Given `logLevel` changed in platform settings, both the gateway and every Python service apply it within one refresh interval without restart.
- **AC-6** Given an exception whose text contains clinical text (pydantic `input_value`, gateway echo), no log line, Dramatiq failure line or browser console line contains it (tests per site: PY-2, PY-3, FE-4, TS-5).
- **AC-7** Given k8s probes and Prometheus scrapes, no access-log line is written for them in any service (guardrail `/api/health/*` included).
- **AC-8** Given a requestId, one documented LogQL query returns that request's lines from every service it touched, and the trace link opens in Tempo (runbook + live proof).
- **AC-9** A Loki error-rate alert per service and an OTel Collector health alert exist and are proven to fire (deployment repo).
- **AC-10** Given the collector logs pipeline, adding a second exporter (a `file`/`debug` exporter in CI standing in for a cloud backend) emits OTel log records with `Body`, `SeverityNumber`, `TraceId`, `SpanId` and `service.*`/`k8s.*` resource attributes populated, with **no app change**. Proven by a collector config test on the contract fixtures.
- **AC-11** Given every overlay (`deployment/k8s/overlays/{dev,prod}`, `eks/overlays/aws-{dev,prod}`), `kustomize build` shows the same logging/OTel env names and no app-side log push flags (CI check in the deployment repo).
- **AC-12** Given a log call with a 1 MB field or a long stack, the emitted line is ≤ the contract cap and marked truncated (TS + Python tests).

### Out of scope
Changing what is traced (span design), metrics naming, SIEM/audit-log (`AuditLog` table) semantics, retention period changes, `packages/ui` tests.

### Assumptions
- TASK-1179 commits before the Python lane starts (both touch `packages/py-obs/src/hope_obs/logging.py`).
- The dev cluster may keep debug for chosen loggers, but not globally.

## 2. Current State Evaluation (2026-11-12)

Four read-only reviewers (TS backend, Python, clients, pipeline/monitoring) plus live Loki queries on `hope-v2-dev`. Every high finding below was re-checked by the orchestrator against code or Loki.

### Live baseline (Loki, last 1 h, `hope-v2-dev`)

| Measure | Value | Cause |
|---|---|---|
| `hope-api` lines | 75,024 stdout + 13,306 OTLP | OTLP copy = duplicate (OPS-1) |
| `hope-api` lines with `detected_level="unknown"` | 60,011 (80%) | `prisma:query <SQL>` plain text: `packages/database/src/client.ts:84` enables `query` whenever `NODE_ENV=development`, which the dev cluster runs with |
| `hope-stt` lines | 58,269, of which 41,693 (72%) are `websockets.client`/`httpcore.http11` at debug | dev overlay `LOG_LEVEL=debug` (`hope-v2-deployment/.../overlays/dev/kustomization.yaml:84464`) with no third-party cap |
| `hope-guardrail` probe lines | 2,106 of 3,621 (58%) | guardrail serves `/api/health/*`, not in `DEFAULT_EXCLUDED_ACCESS_LOG_PATHS` (`packages/py-obs/src/hope_obs/middleware.py:43-64`) |
| `hope-api` probe lines | 1,511 | gateway has no probe exclusion (OPS-7) |
| `hope-admin-console` | plain text, level unknown; `[service-release] registration rejected 401` every 5 min | no server logger (FE-1, FE-9) |
| Labels | `namespace, pod, container, node, app, stream` → `service_name` | low cardinality ✔; ids only via `\|= … \| json` scans |

### Already at the standard (keep)
- Gateway: one redaction chokepoint before transports (`logging.service.ts:389-408`, `redactor.ts:229-286`), ambient trace/CLS ids (`ambient-context.ts:29-58`), one failure line per failed request (`apps/api/src/filters/failure-log.ts`), all BullMQ processors in `runJobInContext`, S-8 SSE re-fire fixed (`context.interceptor.ts:128-160`), live DB `logLevel` knob, line-contract tests (`loki-line-contract.test.ts`).
- Python: single py-obs chain for structlog + stdlib, pure-ASGI context middleware, access log never logs `str(exc)`, Dramatiq child context, peer header propagation, parity test `tests/contracts/test_observability_parity.py`.
- SDKs: vox-node silent by default with pluggable logger; browser SDK host-logger replacement + `redactPHI`, production fail-closed transports, errors never sampled.
- Pipeline: explicit 720 h Loki retention, shipper-drop alert, collector allow-list redaction, Loki ↔ Tempo derived fields.

### Findings (deduplicated across lenses; ID = source lens)

**P0 — PHI / silent loss / correctness**

| ID | Where | Problem |
|---|---|---|
| TS-1 | `platform-knobs.binder.ts:216` → `logging.service.ts:496` → `transports/types.ts:355` | `logLevel` is not validated; `WARN`/`verbose` makes `LOG_LEVEL_VALUES[x]` undefined → **gateway logs nothing, fatal included** |
| PY-2 | `apps/nlp/src/nlp/core/websocket_manager.py:88,91` (+ `api/v1/ws/classify.py:75`) | f-string logs `str(e)` of pydantic errors whose `input_value` is clinical text, plus raw session id |
| PY-3 | `apps/stt/.../transcribe_file.py:772-779` | log + re-raise → Dramatiq logs actor args (`audio_uri`, `user_id`, `consultation_id`) and a second traceback |
| FE-4 | `packages/room/src/utils/debugLogger.ts:75-93`, `packages/stt/src/core/STTProcessor.ts:641` | `debugLogTranscript` prints word-level transcript via `console.log`, unredacted |
| TS-5 / TS-6 | `redactor.ts:338-340`, `:53-108` | object without `message` is stringified and only regex-scrubbed (`warn({patientName})` leaks); exact-key list misses `x-internal-service-key`, `x-service-account-token`, `clientSecret`, `serviceToken`, signatures |
| PY-4 / OPS-3 | `py-obs/logging.py:115-127`; `hope-v2-deployment/.../alloy.yaml:96-104` | no redaction processor in Python; stdout path has no pipeline scrub; `clientIp` on every gateway request line (`context.interceptor.ts:134-146`) |
| PY-1 | `py-obs/logging.py:193-195` | only `uvicorn.error` is bridged; parent `uvicorn` keeps a plain-text handler → startup lines and "Exception in ASGI application" tracebacks bypass JSON |
| TS-2 / TS-3 | `apps/api/src/main.ts:117-122`; `recording-cleanup.main.ts:25`, `recording-backfill.main.ts:23`, `checkpoint-worker.main.ts:74` | bootstrap failure exits through Nest's plain logger; three job entrypoints never call `useLogger` (no JSON, no redaction) |
| FE-1 / FE-2 | `apps/admin-console/src/instrumentation.ts`, `error.tsx`, `server/hope-proxy.ts` | no server logger, no `onRequestError`, proxied 5xx/timeouts unlogged |

**P1 — one contract, one path, low noise**

| ID | Problem |
|---|---|
| S-1 (TS-12, PY-5) | Key divergence: TS `message/context/version/env/timestampMs`, Python `event/logger` + legacy `request_id`/`tenant_id` duplicates, no `version`/`env`; Python payload `service=` can overwrite the line's `service` |
| OPS-1 / OPS-2 | Gateway ships stdout AND OTLP (`OTEL_LOGS_ENABLED`/`OTEL_LOG_BRIDGE`); OTLP copy has correlation keys stripped by the collector allow-list — pure duplicate |
| L-1 | Prisma `query` echo tied to `NODE_ENV` (`packages/database/src/client.ts:84`), unstructured, no knob |
| L-2 / PY-11 | No third-party caps (websockets, httpcore, httpx, urllib3); httpx INFO logs every outbound URL incl. `tenantId` query params; no `captureWarnings` |
| N-1 (OPS-7, TS-13) | Probe noise: gateway has no exclusion; guardrail path spelling missing from py-obs list |
| TS-7 / PY-3 | Log-and-throw duplicates (guards, DNA processor ×3, Dramatiq) |
| TS-9 / PY-10 | ~702 TS sites log `error: err.message` (no stack/cause); ~100 Python f-string log calls |
| TS-4 | Nest `Logger` argument mapping drops meta / swaps context |
| TS-10 | circular/BigInt meta throws in stringify → line lost |
| TS-11 / PY-8 | WS failures mint new `correlationId` instead of `requestId`; harness Temporal activities bind no request/tenant context |
| PY-9 | Temporal `activity.logger` suffixes every event name → events can't be grouped |
| TS-8 / PY-14 | raw `request.url` / raw path logged (query strings, ids) instead of route template; Python 5xx access line at INFO |
| PY-12 / PY-13 | Dramatiq parent plain text; blocking stdout write on event loop, no dev console renderer |

**P2 — configuration**

| ID | Problem |
|---|---|
| C-1 (PY-6) | text, guardrail, harness, tts override shared `LOG_LEVEL` with their own `<SVC>_LOG_LEVEL` default `info` → platform level only reaches stt and nlp |
| C-2 (PY-7) | Python level env-only, restart needed; gateway has a live knob — two models for one concern |
| C-3 (OPS-6) | prod `LOG_LEVEL=warn` platform-wide → successful requests leave no access line; cross-service lookup fails for 2xx |
| C-4 | dev overlay `LOG_LEVEL=debug` globally (root cause of L-2 volume) |
| C-5 | No per-logger levels or sampling in either stack |
| D-1 (OPS-8, TS-14, FE-8, OPS-12) | Stale docs (wrong config paths, wrong defaults, vox-node logger "not wired"), no operator runbook |

**P1 — fit with the observability stack and future cloud (added 2026-11-12)**

| ID | Where | Problem |
|---|---|---|
| CP-1 | `packages/applications/.../logging/logging.service.ts:150-232` | The gateway carries five backend transports: file, direct Loki push, Highlight, direct OTLP, and the OTLP bridge. Backend choice lives in app code and env. File logs inside a container are an anti-pattern on every cloud. Python already does stdout only |
| CP-2 | `hope-v2-deployment/deployment/k8s/base/alloy.yaml:96-104` | Alloy pushes straight to Loki with no OTel step. There is no central parse, enrichment or scrub for logs, and changing the backend means rewriting the node pipeline in every cluster. The collector already has the PHI allow-list, but only traces and metrics pass through it |
| CP-3 | `eks/overlays/aws-prod/config/{api,stt,platform}.env`, `eks/overlays/aws-prod/kustomization.yaml:150` | EKS overlays drift from the base. They use the legacy `OTEL_ENABLED`/`OTEL_EXPORTER_ENDPOINT` and `TEXT_OTEL_EXPORTER_ENDPOINT` names, and EKS prod also turns on the OTLP log bridge, so it double-ships like dev |
| CP-4 | both stacks | No line-size cap or truncation policy |
| CP-5 | `deployment/k8s/base/otel-collector.yaml:14` (`replicas: 1`); `observability/otel-collector-config.yaml:185-191` (only `health_check`, `zpages`) | Verified: if logs go through the collector it is a single point of loss. It runs 1 replica with no `file_storage` persistent sending queue. EKS sizes 2 collectors (`eks/components/scale-30-users/observability.yaml`). The image is `otel/opentelemetry-collector-contrib:0.149.0`, which already includes `k8sattributes`, `transform`, `redaction`, `file_storage` and the CloudWatch, Azure Monitor and Google Cloud exporters, so portability needs config only, no new image |
| CP-6 | `eks/cluster/cluster-aws-prod.eksctl.yaml:59` | CloudWatch is on for the EKS control plane only. That is fine, but it should be named in the runbook so nobody routes app logs there by accident before a BAA/residency decision |

**P3 — monitoring & clients**

| ID | Problem |
|---|---|
| OPS-4 | OTel Collector self-metrics not scraped → silent trace/log export failure |
| OPS-5 | Loki ruler has no rules/Alertmanager → no log-based alerts, no per-service error-rate panel |
| OPS-11 | `pod`/`node` as labels; no `level` label; ids not in structured metadata |
| OPS-9 | no local Loki/Alloy/Tempo → developers can't test LogQL or derived fields |
| OPS-10 | suspected Alloy multi-port duplicate tailing (verify) |
| FE-3 / FE-5 / FE-6 / FE-7 / FE-10 | browser SDK console transport on by default at info; room/stt have no logger injection; free-text not scrubbed; 27+23 raw `console.*`; otel transport has no runtime consent toggle |
| TS-15 / PY-15 | (TASK-1179, in flight) gateway lines lack ambient `agentSlug`; docstring/test gap |

## 3. The log-line contract (frozen before lanes start)

Written by the orchestrator as `docs/operations/observability/log-line-contract.md` + `tests/contracts/log-line.schema.json` + valid/invalid fixtures, consumed by a TS test and a Python test.

Apps keep stable, short camelCase keys (OD-10). The **collector** owns the one mapping onto the OTel Log Data Model, and every exporter derives from that. No app change is ever needed to fit a backend.

| Key (stdout JSON) | Required | OTel Log Data Model (mapped in the collector) | Notes |
|---|---|---|---|
| `timestamp` | ✔ | `Timestamp` | ISO-8601 UTC, ms precision. `timestampMs` dropped |
| `level` | ✔ | `SeverityText` + `SeverityNumber` (trace 1, debug 5, info 9, warn 13, error 17, fatal 21) | lowercase; Python `warning` → `warn`, `critical` → `fatal` |
| `message` | ✔ | `Body` | Human text (TS) or the stable dotted event name (Python; structlog `EventRenamer("message")`). Per OD-1 |
| `service`, `version`, `env` | ✔ | resource `service.name`, `service.version`, `deployment.environment.name` | From `OTEL_SERVICE_NAME` / build info / `DEPLOYMENT_ENVIRONMENT`. A payload key that collides with a line key becomes `payload_<key>` (both stacks) |
| `logger` | ✔ | `InstrumentationScope.name` | TS Nest `context` renamed `logger` |
| `traceId`, `spanId` | when a span is active | `TraceId`, `SpanId` | W3C ids (hex). Native trace↔log linking in Tempo, X-Ray (via ADOT), Azure, GCP |
| `requestId`, `tenantId`, `userId`, `agentSlug` | when known | attributes `hope.request_id`, `hope.tenant_id`, `enduser.id` (hashed), `hope.agent_slug`. Loki stores them as structured metadata, never as labels | ids hashed per `redact_id` rules where not opaque UUIDs. These are the names the collector allow-list already uses |
| `error` | on error lines | `exception.type`, `exception.message`, `exception.stacktrace` | message scrubbed and truncated; `code`/`cause` as `hope.error.*` |
| anything else | optional | attributes, after the allow-list | flat camelCase; never free text from clinical content |
| (added by the pipeline) | — | resource `k8s.namespace.name`, `k8s.pod.name`, `k8s.container.name`, `k8s.node.name`, `cloud.provider`, `cloud.region` | from `k8sattributes`/`resourcedetection`, so apps never know where they run |

Format rules: one JSON object per line, UTF-8, no ANSI. A line is capped at **16 KB** by default: long string fields and stacks are truncated, with `truncated: true` on the line. Stack traces stay inside the JSON (no multi-line output).

Legacy `request_id`/`tenant_id`, `event`, `context`, `timestampMs` are removed in the same release; dashboards/alerts that read them are updated in lane D (grep list in the test-impact map).

## 4a. Target pipeline (fits today's stack, portable to any cloud)

```
app (stdout JSON, §3)  ──►  node agent  ──OTLP──►  OTel Collector (gateway tier)  ──►  exporters
 gateway, py services,       today: Alloy           receivers: otlp                   today: Loki (/otlp, native)
 workers, admin console      (tail + CRI + k8s      processors: memory_limiter,             Tempo, Prometheus (unchanged)
 — no backend code           metadata only)          k8sattributes, resourcedetection,   later, config only:
                             EKS/AKS/GKE: Alloy,     transform (§3 mapping), filter        awscloudwatchlogs, azuremonitor,
                             ADOT or the cloud's     (probes/noise), redaction/phi,        googlecloud, Grafana Cloud, …
                             agent — swappable       batch; sending_queue on file_storage
```

- **What stays:** the Alloy DaemonSet (today's only log shipper, already monitored), Loki/Tempo/Grafana, the existing collector and its PHI allow-list. Loki ingests OTLP natively at `/otlp`, which is already used by the gateway bridge, so Grafana keeps working. The derived field moves from the `"traceId"` regex to the `trace_id` structured metadata.
- **What changes:** Alloy stops writing to Loki and forwards to the collector over OTLP (`otelcol.receiver.loki` → `otelcol.exporter.otlp`). The collector gets a `logs` pipeline that parses the JSON body with the §3 mapping, scrubs PHI, and exports. Apps lose every log push transport.
- **Why it is portable:**
  - Apps depend only on stdout, which every platform collects (k8s, ECS/Fargate FireLens, Cloud Run, App Service).
  - The node agent is dumb, so it can be swapped per platform.
  - The PHI scrub, enrichment and backend choice live in one collector config, rendered per overlay.
  - A move to CloudWatch, Azure Monitor or Google Cloud Logging adds an exporter. It does not touch application code.
- **What it costs:** the collector is now on the log path. That is why CP-5 is P1: 2+ replicas, a PDB, a persistent queue, self-metrics scraped and alerted (OPS-4).
- **The fallback if OD-9 is declined:** keep Alloy → Loki and do the §3 mapping in Alloy `loki.process`. That fits today's stack but makes each cloud move a node-pipeline rewrite.

## 4. Open decisions (owner)

| ID | Question | Recommendation |
|---|---|---|
| OD-1 | Message key | **`message`** everywhere (OTel log body, gateway already uses it); Python puts its dotted event name there |
| OD-2 | App-side log transports (gateway OTLP bridge, direct OTLP, Loki push, Highlight, file) | **Remove all**; apps write stdout only, matching the existing Python rule. Highlight/file kept only if the owner names a current user of them |
| OD-3 | Prod level | **`info`** platform-wide (access + lifecycle), noisy loggers capped per OD-7 |
| OD-4 | Live level for Python | **Yes**: Python reads the same `logLevel` (+ `logLevels` per-logger map) platform knob via the existing `effective_config` client; `<SVC>_LOG_LEVEL` env names retired, `LOG_LEVEL` stays as bootstrap |
| OD-5 | Pipeline-level PHI scrub | **Yes, in the collector** (the existing `redaction/phi` allow-list plus JWT/email/bearer patterns on the log body). It is the one chokepoint before any exporter, so it holds for every future backend |
| OD-6 | `clientIp` on gateway request lines | **Hash** with the shared `redact_id` (keeps abuse correlation, drops the identifier) |
| OD-7 | Dev cluster level | **`info`** globally + per-logger debug via `logLevels`; third-party loggers capped at `warn` unless overridden |
| OD-8 | Ticket shape | **One ticket, TASK-1180**, two waves (below); confirm the number |
| OD-9 | Route logs through the OTel Collector (§4a) | **Yes**: Alloy → OTLP → collector → Loki `/otlp`. The collector goes to 2 replicas with a PDB and a `file_storage` queue. Fallback: Alloy-only mapping |
| OD-10 | App key names | **Keep short camelCase keys in apps**, mapped once to OTel fields in the collector (§3). Rejected: renaming apps to dotted OTel names, which is churn in every stack and test for no runtime gain |
| OD-11 | Managed cloud log backends | **Not now.** Design for them (exporter-only change) but ship none until a BAA, data residency and retention are decided per backend. CloudWatch stays control-plane only on EKS |

### Approval record

| Date | Approver | Decision |
|---|---|---|
| 2026-11-12 | Owner (Tap Huynh) | "now go": plan approved with the recommended answers to OD-1 … OD-11 |
| 2026-11-12 | Owner | **OD-12 (directive):** "make sure we don't create more trash or garbage log, do not make the log a mesh, we are following best practices". This became the contract's noise budget (`log-line-contract.md` §4). Each lane reports log call sites before and after per touched file, and a lane that adds an `info`-or-higher call must name the operator question it answers |
| 2026-11-13 | Owner | **OD-13 = B:** logs use a key deny-list plus value scrubbing at the collector; traces and metrics keep the allow-list |
| 2026-11-13 | Owner | **OD-14 = silence:** a successful control-plane poll (`/internal/residency`, `/internal/models/resolvable`, `/providers/probe`, `/guardrail/policy-version`) writes no access line; a failed one still does |

TASK-1179 was committed (`d54062593`) before lanes started, so lane B runs in wave 1 with the others.

## 5. Implementation Plan

### Lanes (disjoint file ownership; worktrees off `dev-2.3`)

| Lane | Agent / tier | Owns | Findings |
|---|---|---|---|
| **0 Contract** | orchestrator | `docs/operations/observability/log-line-contract.md`, `tests/contracts/log-line.*`, rule text in `.claude/rules/06-python-services.md` (its "stdout → Alloy → Loki" line becomes "stdout → node agent → OTel Collector") and `05-nestjs-api.md` | S-1 frozen |
| **A Gateway** | `hope-lane-deep` / opus | `packages/applications/src/services/baseServices/logging/**`, `apps/api/src/{main.ts,*.main.ts,interceptors/context.interceptor.ts,guards/**,filters/ws-failure-log.ts,modules/platform-knobs/**}`, the two processors named in TS-7, `packages/database/src/client.ts` | TS-1…TS-11, L-1, N-1 (gateway), OD-6, S-1 (TS side), CP-1 (remove the file/Loki/Highlight/OTLP log transports and their env descriptors), CP-4 (line cap) |
| **B Python** (after TASK-1179 commits) | `hope-lane-deep` / opus | `packages/py-obs/**`, each service's observability wiring + settings `log_level`, `apps/nlp/.../websocket_manager.py` + `ws/classify.py`, `apps/stt/.../transcribe_file.py` + Dockerfile worker cmd, `apps/harness/.../temporal/worker.py` + activity logger usage, f-string sweep | PY-1…PY-15, L-2, N-1 (guardrail), C-1, C-2, S-1 (Python side), CP-4 (line cap) |
| **C Clients** | `hope-lane` / sonnet | `packages/{agentic-sdk-v2,room,stt}/src/**` logging, `apps/admin-console/src/{instrumentation.ts,app/**/error.tsx,app/global-error.tsx,server/hope-proxy.ts,app/api/auth/login/route.ts,lib/logger.ts}`, vox-node README | FE-1…FE-10 |
| **D1 Pipeline** | `hope-lane-deep` / opus (it decides the collector mapping and PHI scrub) | `hope-v2-deployment`: `base/alloy.yaml` (→ OTLP), `base/otel-collector.yaml` + `observability/otel-collector-config.yaml` (logs pipeline, §3 transform, redaction, filter, `file_storage` queue, 2 replicas + PDB, self-metrics), `grafana-datasources.yaml` (derived field on `trace_id`), prometheus scrape/rules, loki ruler, overlays dev/prod + `eks/overlays/aws-{dev,prod}` env normalisation, CI overlay env check | OPS-1…OPS-5, OPS-10, OPS-11, CP-2, CP-3, CP-5, C-3, C-4, AC-9…AC-11 |
| **D2 Docs + local parity** | `hope-lane` / sonnet | `docs/operations/observability/**` (contract page from lane 0 stays the orchestrator's; runbook, portability page, stale paths), `infrastructure/docker` `logs` profile running the **same** Alloy + collector configs as the cluster | OPS-8, OPS-9, OPS-12, D-1, CP-6 |

Wave 1: lane 0 first, then A, C, D1 and D2 in parallel. D1's overlay and env changes are committed, not synced. Wave 2: lane B, once TASK-1179 is committed. Merge order: A → B → C → D2 in `hope-v2`, and D1 in `hope-v2-deployment`. Gate ③ runs once after the merge. Deploy to dev only on an owner yes, and only in this order:
1. Collector logs pipeline + HA.
2. Alloy re-pointed to the collector, with Loki dual-written during a short overlap window, then the direct write removed.
3. App releases.

AC-2/3/7/8/10 are then proven live.

### Test list (lowest layer)
- TS: contract test against `log-line.schema.json`; `setLevel('WARN')` keeps prior level (AC-4); redactor cases for TS-5/TS-6 keys + suffix rule; real `new Logger('X')` mapping (TS-4); circular/BigInt meta (TS-10); probe route not logged; guard failure → one line (TS-7).
- Python: contract test; uvicorn parent bridged with uvicorn's config applied first (PY-1); pydantic error with clinical `input_value` never rendered (PY-2); Dramatiq failure line has no args (PY-3); third-party caps; live level change via knob (C-2); guardrail `/api/health/ready` excluded; rendered line carries `agentSlug` (PY-15).
- Clients: `debugLogTranscript` silent without `debugMode` and never prints `words[].word`; SDK console default by env; admin `onRequestError` emits one JSON line with digest + requestId.
- Pipeline:
  - `promtool test rules` for new alerts.
  - `alloy fmt` and config validate.
  - `otelcol-contrib validate` on the collector config.
  - A collector pipeline test that feeds the §3 valid fixtures through `filelog` → logs pipeline → `file` exporter and asserts the OTel fields and the scrubbed PHI sentinels (AC-10).
  - `kustomize build` of all four overlays with an env-name check (AC-11).
  - A live fire test on dev (AC-9).
- Line cap: a 1 MB field and a deep stack produce a line ≤ 16 KB with `truncated: true` (AC-12, TS + Python).

### Test-impact map (to complete per lane by grep before coding)
- `packages/applications/.../logging/**/__tests__` (`loki-line-contract.test.ts`, `logging.correlation.test.ts`) — `context`→`logger`, `timestampMs` removal.
- `packages/py-obs/tests/**`, `tests/contracts/test_observability_parity.py`, service tests using `capture_logs` (23 sites; verify they actually see lines — cached-logger trap) and any asserting `event`/`request_id`.
- Grafana dashboards/alerts in `hope-v2-deployment` reading `request_id`, `event`, `context` (`platform.json`, `sdk-clients.json`, derived fields).
- SDK tests asserting console output.

### Stage-③ gates required by risk flags
`pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`; `pnpm stt|text|guardrail|nlp|harness|tts:test`; `test:e2e` for specs touching auth/guards (TS-7/TS-8 change guard logging); `13-nextjs-apps.md` runtime check for admin-console; harness replay-compat (activity logger change, no workflow change expected); live dev proof AC-2/3/7/8/9.

## 6. Implementation Summary

### What landed (merged to `dev-2.3`, 2026-11-12)

| Lane | Merge | Result |
|---|---|---|
| 0 Contract | `ddddde4ee`, `b05b38003` | `docs/operations/observability/log-line-contract.md` (keys, OTel mapping, levels, **noise budget §4**, knobs, queries); `tests/contracts/log-line.{fixture.json,contract.ts,contract.test.ts}`; rules 05/06 point at it |
| A Gateway | `319e75e38` | Stdout is the only transport, and the file, Loki, Highlight, OTLP and OTLP-bridge transports are deleted (deps `@opentelemetry/exporter-logs-otlp-grpc`, `@opentelemetry/sdk-logs`, `@opentelemetry/api-logs`, `winston`, `winston-daily-rotate-file` removed). Lines follow the contract, with a 16 KB cap and cycle/BigInt-safe stringify. Validated `logLevel` plus a new live `logLevels`, and an `observability` block on effective-config for every service. No Prisma query echo; Prisma warn/error go through the logger. No access line for probes; `clientIp` hashed; route template only. Guards and processors no longer log and throw. Redactor gaps closed (and its quadratic email regex fixed). Nest `Logger` arguments mapped correctly; bootstrap and job mains log JSON; one WS `requestId`; ambient `agentSlug`; one failure line per job; the recording-job report is one line. 715 `error: err.message` sites remain (follow-up) |
| B Python | `bb78b7a2a` | py-obs renders the contract, with a checker (`hope_obs.contract.check_log_line`) that gives the same verdicts as TS. Redaction processor. uvicorn parent bridged. One `http.request` line per request, probes excluded on any prefix. Third-party loggers capped at warn; `captureWarnings`. Shared `LOG_LEVEL` plus live `logLevel`/`logLevels`, refreshed by each service's readiness probe or worker heartbeat. PY-2/3/8/9/10/12/14/15 fixed. Dramatiq `--skip-logging` |
| C Clients | `07f82a0eb` | Admin-console JSON server logger, `onRequestError`, failure-only proxy/login lines, `global-error.tsx`. Browser SDK console warn in dev, silent in prod; room/stt `setLogger()`, transcript words never logged; free-text `Error.message` scrub; `onInternalError`. Raw `console.*` 27→2 (vox), 12→0 (room), 11→0 (stt) |
| D2 Docs | `4ad1c3ac0` | Stale facts fixed, `logs-runbook.md`, deprecation rows (reconciled after merge) |
| D1 Pipeline | **not merged** | 6 commits on `hope-v2-deployment` `task-1180/lane-d1` (one per rollout step). Collector logs pipeline (contract → OTel mapping, PHI scrub, 2 replicas, PDB, disk queue, self-metrics and alerts). Alloy → OTLP. Loki OTLP labels, ruler and error-rate alert/panel. `LOG_LEVEL=info` and one env-name set in all overlays plus the `logging-env` CI job. AC-10 pipeline test 206/206 |

Noise, measured by call sites at `info` and above in the touched files:
- Python files: 54 → 24.
- Access lines per request: 2 → 1.
- Gateway guards: 9 → 1 (debug).
- No net new `info` calls in any lane. The only new `info` line is `hope_obs.log_config.applied`, written on a level change.

### Gate evidence (stage ③, orchestrator, 2026-11-12)
- `pnpm turbo run build lint typecheck test --filter='...[d54062593]' --filter='!@arcaai/ui' --continue`:
  - 63/73 tasks green, including the admin-console production build.
  - The 10 failures were `ENOTEMPTY … node_modules/.vitest-cache`, a cache race between parallel vitest runs.
  - Re-run serially (`--concurrency=1`): `Tasks: 24 successful, 24 total`, e.g. `@arcaai/applications Tests 25599 passed | 4 skipped`, `@arcaai/room 519 passed`, `@arcaai/types 353 passed`.
- Python, `pnpm <svc>:test`:
  - text 3024, guardrail 1460, nlp 1319, harness 5716, tts 682 and vllm 514 passed.
  - stt 5031 passed, 2 failed. The 2 are load-sensitive timing tests (`test_live_response_time_under_100ms`, `test_order_is_audio_order_when_windows_complete_in_reverse`); each passed 3/3 when re-run alone.
- E2E (risk flag: authz guards changed): `RESET_DB=false npx dotenv -e .env.test -- npx playwright test auth.spec.ts auth-guard-behavior.spec.ts authorization.spec.ts api-key-auth.spec.ts auth-advanced.spec.ts admin-fetchall-cross-tenant.spec.ts` → **105 passed**.
- Contract: `tests/contracts/log-line.contract.test.ts` 21/21; the Python fixture checker agrees on all 17 cases.

### Deployed to dev (owner "Push and deploy to dev", 2026-11-13)
Rollout followed `hope-v2-deployment/docs/observability-log-pipeline.md` §4, one push per step, each checked before the next. D1 was rebased onto `origin/main` (CI promote commits had landed) as a straight line, so each step could be pushed alone.

| Step | Commit (deployment `main`) | Check on dev |
|---|---|---|
| 1 collector pipeline + HA | `44d82c5` | 2/2 Ready; `up{job="otel-collector"}` = 1 on both pods; `otelcol_exporter_queue_capacity{exporter="otlphttp/loki"}` = 2000 on both |
| 2 Alloy → OTLP, dual-write | `eeddde0` | per-service counts on `{k8s_namespace_name=…}` equal the old `{namespace=…}` path for a full minute (api 96/96, guardrail 37/37, stt 41/41); `hope_request_id` resolves; the line's `trace_id` opens the Tempo trace; no shipper/collector alert |
| 3 end the overlap | `5afe421` | old path 0 lines/min, new path 569 |
| env names, docs, OD-13 deny-list | `e7c0f2f` | services restarted healthy on `LOG_LEVEL=info` |
| drop Alloy's `log.file.*` | `b167451` | found live: two metadata columns per line after OD-13. 0 lines carry `log_file_path` after it (pipeline test 213/213, RED first) |
| app releases | `6bb67f4`, `303e09a`, `62f7324` (CI promotions) | all 36 workloads Ready; collector 15,404 log records sent / 30 min, 0 failed, 0 refused |

Found while deploying and fixed (each test-first, RED seen):
- `dbe6e8725`: the admin-console logger read an undeclared `HOPE_LOG`; it now reads the shared `LOG_LEVEL` (contract §5). This had failed CI `env-drift-check` (pipeline 1674).
- `175112ce3`: `EffectiveConfigService` re-warned an unchanged degraded key on every pull (80/h before, 190/h after the readiness refresh); `WorkflowRunCompletionService` re-warned the same 29 harness-404 runs every 15-minute sweep (116/h). Both now warn on change only. Live: 0 such warnings after the first boot burst across several sweeps.
- `dcfd54097`: `OriginRegistryService` announced "refreshed" every 30 s tick (180/h) and now logs on change; py-obs reports a captured Python warning once per distinct text (urllib3 forced `always` on `InsecureRequestWarning`, ~480/h from hope-stt). Live: one line each after the rollout.
- STT images were not rebuilt by the first green pipeline (`changes:` rules compare to the previous push); a manual pipeline built them.

Live AC evidence (quiet hour; baseline = old path, same hour, pre-release):

| AC | Evidence |
|---|---|
| AC-2 volume | lines/h before → after: api 12,520 → 876; guardrail 2,378 → 108; text 1,129 → 144; stt 2,481 → 966 (≈ 490 after `dcfd54097`); nlp 1,038 → 482; tts 870 → 450; harness 244 → 116; checkpoint-worker 1,528 → 4; model-publisher 1,420 → 4; vllm-asr 876 → 24. The OTLP duplicate path (13,306/h in the audit) is gone |
| AC-3 probes | 0 probe/scrape access lines from any HOPE service in 30 min (only third-party LM Studio and MLflow) |
| AC-5 live level | measured offline (lane B); not exercised live, to avoid a platform-setting write on dev |
| AC-7 correlation | `{k8s_namespace_name="hope-v2-dev"} \| hope_request_id="…"` returns the line from structured metadata; `trace_id` → Tempo shows gateway → guardrail spans |
| AC-8 debug off | 0 `debug` lines from HOPE services in 30 min; third-party `httpcore`/`websockets` debug gone |
| AC-9 contract shape | new-image lines carry `message` as Body, `service`/`version`/`env`/`logger`, route templates, numeric fields. Remaining non-contract text: `hope_runtime_models.resolvable_*` (values in the message, ~80/h, follow-up), third-party plain text |
| AC-10 pipeline | offline pipeline test 213/213 both runs |

### Not run / pending
- AC-5 live: change `logLevels` on dev and watch it apply within one TTL (needs a platform-setting write; owner call).
- OD-14 (decided 2026-11-13, owner "Yes, silence them"): internal control-plane polls wrote one success access line each: `/internal/residency` ≈ 360/h on each of stt, nlp, tts; `/internal/models/resolvable` and `/providers/probe` ≈ 72/h each; `/guardrail/policy-version` ≈ 108/h. Decision: treat them like probes: no access line below 400, a failure is still logged. Implemented in py-obs (`CONTROL_PLANE_POLL_SUFFIXES`, contract §4.3). Deployed `04b49f910` (pipeline 1685, promote `d3d5873`): 0 poll access lines on dev after the rollout, against ≈ 1,500/h before; services healthy.

### Closure check (2026-11-13, owner "lets check and close", then "Fix, then close")
The first closure check, under real traffic, found lines still off contract; they were fixed and deployed before closing:
- `b5ff9aa72`: hope-text's client logs as `httpx2` (~770 INFO/h) → added to the third-party cap; gateway "Job added to queue" → debug; "Usage outbox drained" → debug unless a row failed; ConfigService no longer asks the env loader to `console.log`; hope-text keeps py-obs's `DEPLOYMENT_ENVIRONMENT` → `NODE_ENV` label.
- `d0c0975ab`: the gateway half of OD-14 (`/internal/effective-config` ~570/h, harness `live-handoff` ~1,130/h); Nest's `InstanceLoader`/`RouterExplorer`/`RoutesResolver` info → debug (~1,500 lines per gateway boot).
- deployment `822a856`: the admin console gets `DEPLOYMENT_ENVIRONMENT` (its Next.js image runs `NODE_ENV=production`, so its lines said `production` on dev).
- CI trap: a push that changes no STT input does not rebuild STT, and another session's pushes cancelled two manual pipelines; pipeline 1698 (manual) built every image. Recorded in hub memory `ci-stt-build-skipped-after-failed-pipeline`.

Acceptance, against §1 (live window 08:17–08:50 UTC, no rollout, all images `dev-d0c0975a`):

| AC | Result | Evidence |
|---|---|---|
| AC-1 | pass | contract tests: TS 21/21, Python checker same verdicts on all 17 fixture cases |
| AC-2 | pass | 0 `unknown`-level lines from every HOPE service in the window (≤ 1% required) |
| AC-3 | pass | one line per event; the gateway OTLP bridge is gone, the old push path writes 0 |
| AC-4 | pass | unit tests (lane A, `logging.task1180.test.ts`) |
| AC-5 | tests only | unit and integration tests; a live `logLevels` write was not made (needs a super-admin session) → `task-1180-fu-live-log-level-check` |
| AC-6 | pass | per-site tests PY-2, PY-3, FE-4, TS-5 |
| AC-7 | pass | 0 probe, scrape or successful-poll access lines from HOPE services |
| AC-8 | pass | `{k8s_namespace_name="hope-v2-dev"} \| hope_request_id="…"` resolves; `trace_id` opens the Tempo trace (gateway → guardrail) |
| AC-9 | pass | Prometheus `otel_collector` group (4 rules) and Loki `hope_log_error_rate` (`ServiceLogErrorRateHigh`) loaded, health ok; the Loki rule is firing on real errors (Temporal UI, kube-state-metrics: third-party, → `task-1180-fu-error-rate-alert-noise`) |
| AC-10 | pass | collector pipeline test 213/213 on both runs |
| AC-11 | pass | `check-logging-env` on all overlays |
| AC-12 | pass | 16 KB cap tests (TS + Python) |

None of the lines removed by this ticket appeared in the window (httpx2, enqueue, outbox, `[loadEnv]`, origin registry, `InsecureRequestWarning`, Nest `Mapped {…}`: 0). The largest remaining source is `hope_runtime_models.resolvable_*` (slow s3fs model-mount warnings, ~600/h on stt/nlp/tts, values in the message) → `task-1180-fu-py-stdlib-fields`.

### Remaining stray non-contract emitters (pre-existing, outside this change)
- `packages/applications/src/common/build-info/build-info.service.ts:124` `console.warn`. It fires only when `/app/build-info.json` is missing, never in images.
- BullMQ's Redis eviction-policy console warning.
- Node's `MaxListenersExceededWarning` on stderr.

The collector passes plain-text lines through unparsed.

### Follow-ups (each is a hub item `task-1180-fu-*`)
- The 715 gateway `error: err.message` sites: pass the `Error` (lint rule plus sweep).
- FE-10: an OTel transport consent toggle in the browser SDK.
- The local `.env.test` sets `LOG_FORMAT=pretty`, so the test gateway prints text. That is intended for humans; CI uses host env.
- Lane C answered a proxy transport failure with 502/504 JSON instead of a thrown 500. Accepted: it avoids a double log with `onRequestError`.
- `hope_runtime_models.resolvable` logs interpolate values into the message; py-obs does not render stdlib `extra` fields, so the fix needs an `ExtraAdder` in the py-obs chain first.
- 29 consultation runs the harness no longer knows (404) are re-polled every 15 minutes (116 harness access lines/h); the reconcile should retire such runs.
- The gateway's trace resource still says `deployment.environment.name=development` (logs say `dev`).
- The CI `promote.sh` appends ~860 duplicated comment lines to `overlays/dev/kustomization.yaml` on every promotion (now 87k lines).
- The Loki `ServiceLogErrorRateHigh` alert fires continuously on third-party errors (Temporal UI access lines detected as error, kube-state-metrics reflector errors): fix the sources or scope the rule.
- AC-5 live: change `logLevels` on dev and watch it apply within one refresh.

## OD-13 (decided 2026-11-13: B): log attributes at the collector
Lane D1 applies the same strict PHI allow-list to log attributes as to traces and metrics (OD-5). A log field that is not on the list is dropped at the collector. That covers today's `queueName`, `jobType`, `sessionRef` and any new diagnostic field; the logs list adds only `method`, `route`, `statusCode`, `durationMs`, `reason`, `exception.*`, `enduser.id` and `hope.truncated`.

- **A: keep the strict allow-list.** This is the safest for PHI. Every new log field needs a reviewed collector change, which adds friction, and emitters tend to push detail into `message`.
- **B (recommended): logs use a deny-list plus value patterns at the collector.** Drop the contract's forbidden/content keys and the redactor's sensitive keys, and scrub JWT, bearer and email values. Traces and metrics keep the allow-list. This is still defence in depth, because both emitters now redact before writing.

**Decision: B (owner, 2026-11-13).** Applied on D1 as `eb2624d`. `transform/logs_contract` flattens a line's fields (`a.b`) and drops, at any depth and in any case, the content, PHI and credential key names (the fixture's `forbiddenKeys` plus `PHI_KEYS` in `redactor.ts` / `hope_obs.redaction`); the legacy contract keys are dropped at top level only, so `hope.request_id` survives. `patientId`, `externalPatientId` and `consultationId` are kept only in the emitters' 12-hex hashed form. `redaction/phi_logs` runs with `allow_all_keys: true` and keeps the blob/inline-media `blocked_values`. A new sensitive key name goes into the collector deny-list AND both emitter lists.

Evidence: `scripts/test-collector-logs-pipeline.sh all` → collector run and Alloy → collector run each **205 assertions passed, 0 failed**. RED first: the new checks against the previous config → 201 passed, 4 failed (`sessionRef`, hashed `consultationId`, `queueName` and flattened `details.attempt` dropped). The sentinel's raw `patientId`, nested `Transcript_Text` and nested `apiKey` do not reach the exporter. `kustomize build` dev/staging/prod/standalone/aws-dev/aws-prod OK; `check-config-refs`, `check-logging-env`, `check-envfrom-coverage` exit 0; kubeconform 0 invalid on all six; gitleaks no leaks.

## 7. Change History
| Date | Change |
|---|---|
| 2026-11-12 | Audit (4 reviewer lenses + live Loki baseline), contract draft, plan and open decisions written. Status Pending approval. |
| 2026-11-12 | Owner added: fit the observability stack and any future cloud. Added G9/G10, AC-10…AC-12, findings CP-1…CP-6 (CP-5 verified: collector 1 replica, no persistent queue), the OTel mapping in §3, the §4a target pipeline, OD-9…OD-11. OD-2 and OD-5 revised; lane D split into D1 (pipeline, opus) and D2 (docs + local parity). |
| 2026-11-12 | Approved ("now go") with OD-12 noise directive. Lane 0 committed; lanes A, B, C, D1, D2 run in worktrees. OPS-9 (local log stack) descoped: it would duplicate the pipeline config, and D1's pipeline test covers the mapping. A, B, C, D2 merged to `dev-2.3`; gate ③ green; e2e auth 105 passed; worktrees removed. D1 held for OD-13. Status Review. |
| 2026-11-13 | OD-13 decided B; applied on lane D1 (`eb2624d`), pipeline test 205/205 on both runs. |
| 2026-11-13 | Owner confirmed the target (`main`). The owner's uncommitted models-bucket runbook was committed first as-is (`4a1b5be`, owner approved), then D1 merged as `cfdb353`. After the merge: six overlays render; `check-config-refs`, `check-logging-env`, `check-envfrom-coverage`, `check-secret-keys` exit 0; kubeconform 0 invalid; the pipeline test 205/205 on both runs; gitleaks over `4d653f6..HEAD` no leaks. Worktree and branch removed. Not pushed, not deployed. |
| 2026-11-13 | Deployed to dev on owner "Push and deploy to dev": staged collector → Alloy dual-write → end overlap → env/docs/deny-list → app releases. Four live findings fixed and redeployed (`b167451` deployment; `dbe6e8725`, `175112ce3`, `dcfd54097` app). Live ACs recorded in §6. OD-14 opened (poll access lines). |
| 2026-11-13 | OD-14 implemented in py-obs (`04b49f910`, test-first: 6 RED) and deployed to dev; 0 successful poll access lines after the rollout. |
| 2026-11-13 | Closure check found off-contract lines under real traffic; fixed and deployed (`b5ff9aa72`, `d0c0975ab`, deployment `822a856`). Clean-window acceptance recorded in §6. Follow-ups moved to hub items. **Closed by owner; status Completed.** |
