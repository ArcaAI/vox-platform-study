# Log-line contract

Purpose: the frozen rule set for every HOPE log line (TASK-1180, [README](../../archive/TASK-1180-Logging-Gold-Standard/README.md)). Last verified: 2026-11-30 against hope-v2@dev-2.3 (`tests/contracts/log-line.fixture.json`) and the collector config in `hope-v2-deployment`.
See also: [observability index](README.md) · [logs-runbook.md](logs-runbook.md) · [python-logging-and-tracing.md](python-logging-and-tracing.md)

**One rule set for every HOPE log line**: gateway, Python services, workers, the admin-console server.
The machine-readable half is `tests/contracts/log-line.fixture.json`. Every stack runs its own
checker over that fixture, so the stacks cannot drift. This page explains the fixture. When the
two disagree, the fixture wins.

## 1. Where a line goes

```
app ── stdout, one JSON object per line ──► node agent ──OTLP──► OTel Collector ──► Loki (today) / any OTLP-capable backend
```

- An app writes to **stdout and nothing else**. Apps have no log transport to Loki, OTLP,
  Highlight or files. The backend is chosen in the collector config, never in app code or app env.
- The node agent (Alloy today) only tails, parses the CRI wrapper and attaches Kubernetes
  metadata. The **collector** maps lines onto OTel fields, scrubs PHI and exports. Changing
  backend, for example to a cloud log service, is a collector exporter change.

## 2. Keys

| Key | Required | Type | Maps to (OTel Log Data Model, in the collector) |
|---|---|---|---|
| `timestamp` | yes | ISO-8601 UTC with `Z`, ms precision | `Timestamp` |
| `level` | yes | `trace` `debug` `info` `warn` `error` `fatal` | `SeverityText`; `SeverityNumber` 1/5/9/13/17/21 |
| `message` | yes | non-empty string | `Body` |
| `service` | yes | string (`hope-api`, `hope-stt`, …) | resource `service.name` |
| `version` | yes | string | resource `service.version` |
| `env` | yes | string | resource `deployment.environment.name` |
| `logger` | yes | string | `InstrumentationScope.name` |
| `traceId` / `spanId` | when a span is active | 32 / 16 lowercase hex | `TraceId` / `SpanId` |
| `requestId` | when known | string | attribute `hope.request_id` |
| `tenantId` | when known | string | attribute `hope.tenant_id` |
| `userId` | when known | string | attribute `enduser.id` |
| `agentSlug` | when known | string | attribute `hope.agent_slug` |
| `error` | on error lines | `{ type, message, stack?, code? }` | `exception.type` / `exception.message` / `exception.stacktrace` |
| `truncated` | when the line was cut | `true` | attribute `hope.truncated` |
| other fields | optional | flat camelCase scalars or small objects | attributes |

**Never present:**
- **Legacy keys:** `event`, `context`, `request_id`, `tenant_id`, `timestampMs`, `msg`, `severity`.
- **Content keys:** `body`, `transcript`, `prompt`, `completion`, `text`, `content`, `utterance`, `password`, `authorization`, `cookie`.

**Message:** a stable literal that does not interpolate values. TS writes short sentence-case text. Python writes its dotted snake_case event name, such as `stt.session.closed`. Every variable goes in a field.

**Format:** one JSON object per line, UTF-8, no ANSI codes, and stack traces inside `error.stack`. A line is at most **16 384 bytes**. The emitter truncates long strings and the stack first, then sets `truncated: true`.

## 3. Levels

| Level | Use for | Not for |
|---|---|---|
| `fatal` | the process is about to exit | — |
| `error` | an operation failed and someone may need to act; logged **once**, with the `Error` | expected 4xx, a retry that will be retried |
| `warn` | degraded but served (fallback taken, retry exhausted on a non-critical path, config ignored) | normal control flow |
| `info` | lifecycle (start, stop, config applied), one access line per request, one line per job/workflow outcome | per-item, per-chunk, per-frame, per-poll events |
| `debug` | detail for diagnosing one component; off in every cluster by default | anything an operator needs in production |
| `trace` | wire-level detail | — |

## 4. Noise budget: what we do not log

The budget is the point of the contract. A line that answers no operator question is a cost,
because it buries the lines that matter.

1. **One line per event.** Do not log and rethrow. The layer that handles the error logs it: the
   gateway's terminal filter, the job wrapper, or the worker's failure handler. Guards and
   interceptors attach context instead of logging.
2. **One access line per request**, written at completion. There is no "request started" line at
   `info`.
3. **No access lines for probes or scrapes**: health, live, ready and metrics, on every path
   spelling a service serves. **Nor for a successful control-plane poll** (OD-14): the
   gateway's `/internal/residency`, `/internal/models/resolvable`, `/providers/probe` and
   `/guardrail/policy-version` calls write a line only when they fail (status ≥ 400). The
   list is `CONTROL_PLANE_POLL_SUFFIXES` in `hope_obs.middleware`; a new poll route is added there.
   The gateway applies the same rule to the internal routes other services poll
   (`/internal/effective-config`, the harness `live-handoff` wait):
   `CONTROL_PLANE_POLL_ROUTES` in `apps/api/src/interceptors/context.interceptor.ts`.
4. **No per-unit lines at `info`** for audio chunks, WebSocket frames, tokens, SSE events, poll
   ticks or loop items. Emit one summary line with counts at the end, or use a metric.
5. **No success chatter** for things a metric already counts. That includes "job added to queue"
   on hot paths, "cache hit", and "connected" on every reconnect.
6. **No payloads.** Request and response bodies, model inputs and outputs, SQL statements and
   validation error text that embeds input never appear in a line.
7. **Third-party loggers default to `warn`.** That covers httpx (and `httpx2`), httpcore, urllib3,
   websockets, botocore, temporalio, dramatiq, prisma and uvicorn.access. Nest's boot wiring loggers
   (`InstanceLoader`, `RouterExplorer`, `RoutesResolver`, ~1,500 lines per gateway start) are
   `debug`. A captured Python warning is reported once per distinct text. Raising one is a
   per-logger override, never a global level.
8. **No `debug` cluster-wide.** Use the per-logger override (§5) for an incident, then remove it.
9. **No raw identifiers in messages.** Ids go in fields, and URLs are logged as route templates
   without query strings.

**A change that adds an `info`-or-higher log call must say which operator question it answers.**
Lane reports list log call sites before and after, per touched file.

## 5. Configuration

| Knob | Tier | Scope | Notes |
|---|---|---|---|
| `LOG_LEVEL` | env (bootstrap) | every process | Default level before settings load. The only level env name; the `<SVC>_LOG_LEVEL` names are retired |
| `logLevel` | platform setting (live) | gateway + every Python service | Validated against the six levels. An invalid value is ignored with one `warn` |
| `logLevels` | platform setting (live) | same | Map from logger-name prefix to level, e.g. `{"stt.streaming": "debug"}`. This is how one area is raised |
| `LOG_FORMAT` | env | every process | `json` or `pretty`. The default is `pretty` on a TTY and `json` otherwise |
| `OTEL_SERVICE_NAME`, `DEPLOYMENT_ENVIRONMENT` | env | every process | Fill `service` and `env` |

Python services read `logLevel` and `logLevels` from
`GET /api/v1/internal/effective-config?service=<svc>` under `observability`. The gateway applies the same
values through `PlatformKnobsBinder`.

## 6. Finding things

| Question | LogQL |
|---|---|
| Everything for one request | `{k8s_namespace_name="hope-v2-dev"} \| hope_request_id="<id>"`. Ids are structured metadata (OTLP attribute `hope.request_id`), so this is not a full-text scan |
| Errors by service, last hour | `sum by (service_name) (count_over_time({k8s_namespace_name="hope-v2-dev"} \| detected_level="error" [1h]))` |
| One trace's logs | Tempo span → "Logs for this span", which matches on `trace_id` |

Index labels are `service_name`, `k8s_namespace_name`, `k8s_container_name` and `deployment_environment_name`; everything else is structured metadata (`hope-v2-deployment/docs/observability-log-pipeline.md`). Lines from before the cutover keep the old labels (`namespace`, `app`) until retention expires.
