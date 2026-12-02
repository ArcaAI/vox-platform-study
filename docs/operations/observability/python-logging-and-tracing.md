# Python logging and tracing: the standard

Purpose: how every Python service emits logs and traces, why it is one shared package rather than six implementations, and what a new service
or emitter must do (TASK-987, [README](../../archive/TASK-987-Python-Logging-And-Tracing-Standard/README.md)). The log-line shape is owned by
[log-line-contract.md](log-line-contract.md); where the two disagree, the contract wins.
Last verified: 2026-11-30 against hope-v2@dev-2.3 (`packages/py-obs`, `tests/contracts/test_observability_parity.py`); collector config read from `hope-v2-deployment`.
See also: [observability index](README.md) · [telemetry-phi-guardrails.md](../telemetry-phi-guardrails.md)

Contents: [One-line version](#the-one-line-version) · [Layout](#layout) · [Using it](#using-it) · [The rules](#the-rules-and-the-reason-each-one-exists) · [New service](#adding-a-new-python-service) · [Commands](#commands)

## The one-line version

Every Python service configures logging and tracing through **`packages/py-obs` (`hope_obs`)** and
nothing else. A service that reaches for `structlog.configure`, builds its own `TracerProvider`, or
writes its own request-id middleware is drifting, and
`tests/contracts/test_observability_parity.py` fails on it.

## Layout

| Path | What it holds |
|---|---|
| `packages/py-obs/src/hope_obs/` | the implementation — config, logging, tracing, middleware, PHI, runtime |
| `tests/contracts/test_observability_parity.py` | the gate that keeps all six services on it |
| `packages/py-otel/` | a *different* concern: W3C context across Redis-Stream boundaries |
| `hope-v2-deployment` → `deployment/k8s/base/observability/otel-collector-config.yaml` | the collector, its span/metric allow-list and log scrub |
| `hope-v2-deployment` → `deployment/k8s/base/prometheus/prometheus.yml` | Prometheus scrape config |

## Using it

```python
from hope_obs import ObservabilityConfig, configure_observability, shutdown_observability, get_logger

def create_app() -> FastAPI:
    app = FastAPI()
    configure_observability(app, ObservabilityConfig.from_env("myservice"))
    ...
```

That one call configures JSON logging, installs the request-context and access-log middlewares,
builds the tracer provider, instruments FastAPI and httpx, and passes the PHI hook. It **never
raises**. `shutdown_observability(app)` flushes on teardown.

A worker — anything without a FastAPI app — uses the sibling:

```python
from hope_obs import configure_worker_observability
obs = configure_worker_observability(config)   # same logging AND a real TracerProvider
...
obs.shutdown()                                  # wire into your SIGTERM path
```

A service whose own settings are the source of truth builds the config with
`dataclasses.replace(ObservabilityConfig.from_env("svc"), log_level=settings.log_level, ...)`.
That adapter belongs in the service; the implementation does not.

## The rules, and the reason each one exists

Each of these was a live defect before TASK-987. The reason is the part worth keeping.

### 1. An endpoint is the only enable signal

`OTEL_EXPORTER_OTLP_ENDPOINT` present ⇒ tracing on. **There is no boolean.**

Before this, six services had six shapes of enable flag, and four of them shipped with tracing
switched off in the only live environment. NLP was the sharpest case: the platform config supplied
`OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_TRACES_ENABLED=true` **and** `OTEL_METRICS_ENABLED=true`, and
NLP still exported nothing, because it read only `NLP_OTEL_ENABLED`. Three correct variables, zero
telemetry, no warning. A flag that can contradict the endpoint beside it eventually does.

The legacy `*_OTEL_ENABLED` names are honoured for one release as an explicit OFF-veto, then
removed — see the deprecation register.

### 2. A reachable collector is never a boot dependency

`configure_observability` never raises. Note the two distinct failure modes, because conflating them
produces a test nobody can write:

| Failure | Behaviour |
|---|---|
| **Configuration** — exporter construction, instrumentation, a malformed endpoint | caught, warned, `tracer_provider = None`, tracing off; a partly built provider is shut down, not leaked |
| **Runtime export** — a valid endpoint nothing is listening on | tracing stays **ON**; OTLP/gRPC connects lazily, so this is invisible at configure time and spans buffer until the collector returns |

Probing the collector at startup to collapse these would make it a boot dependency. Don't.

### 3. Logging is configured before anything that can fail

So a failure to instrument never costs a service its structured logging.

### 4. structlog with a stdlib bridge

`ProcessorFormatter` means third-party records — `httpx`, `uvicorn`, `transformers` — come out as
JSON through the same chain. Five of six services previously emitted those unstructured next to
their own JSON, and NLP emitted plain text for everything because a `JsonFormatter` was written and
never installed. `configure_logging` is idempotent.

### 5. Event names, not sentences

`<service>.<area>.<event>`, snake_case, a stable literal; every variable is a field.

```python
logger.info("stt.session.started", session=redact_id(sid), duration_ms=12)   # yes (rendered as `message`)
logger.info(f"started session {sid} in 12ms")                                # no
```

**Never** `extra={"message": ...}` — `message` is a reserved `LogRecord` attribute and stdlib
logging raises `KeyError` the moment that logger is enabled. A real crash sat in
`harness.temporal.activities` behind exactly this, invisible only because harness logging was never
actually configured in tests.

### 6. Every line carries its context

The keys are defined once, in [`log-line-contract.md`](log-line-contract.md) §2: `timestamp`,
`level`, `message`, `service`, `version`, `env`, `logger` always; `traceId`, `spanId`, `requestId`,
`tenantId` when they exist. The event name from rule 5 is rendered as `message`. The former `event`,
`request_id` and `tenant_id` keys are gone, so query `requestId` / `tenantId`. `traceId`/`spanId`
are **absent**, not `"0"`, outside a span. `tenantId` is bound only when `X-Tenant-Id` is present;
the middleware never invents one. `requestId` is the inbound `X-Request-Id` when it matches
`[A-Za-z0-9._-]{1,64}`, else a fresh uuid4. A peer HTTP client forwards the id with
`outbound_context_headers()` (`from hope_obs import ...`).

`RequestValidationError` is handled by `hope_obs` for every FastAPI service: the 422 body is
`{"detail": [{"loc", "msg", "type"}]}` — FastAPI's default echoes each violation's `input`, which
here can be a patient identifier — and the `hope.request.validation_failed` warning carries only
`violations=[{loc, type}]`. `request.failed` logs `error_type` and the traceback, never `str(exc)`.

### 7. One log path: stdout → node agent → OTel Collector → Loki

Do not export logs from the app over OTLP. The node agent (Alloy) tails every pod's stdout and
forwards to the collector, so an in-app OTLP log pipeline is a second copy with a different shape —
four services shipped both. Traces and metrics go over OTLP.
Correlation survives through `traceId` on the JSON line plus Grafana's derived field.

### 8. Workers get a real TracerProvider

Not just a logger provider. STT's batch worker had logs exported and no tracer, so its spans were
non-recording and — with no active span — its log lines carried no trace id either. A batch
transcription could not be joined to the request that enqueued it.

### 9. Know what survives the collector

The collector's `redaction/phi` processor is an **allow-list** over traces and metrics: anything not named in it is dropped.

> **Log lines are different.** Under the TASK-1180 pipeline the node agent forwards stdout to the
> collector, which maps each line onto OTel fields and scrubs PHI with a key deny-list and a value scrub, not an allow-list
> ([`log-line-contract.md`](log-line-contract.md) §1). Emitter-side discipline (rule 5, the contract's
> §4 noise budget, and `redact_id`) is still the first control; do not treat the collector as a
> licence to log content.

Consequences that surprise people:

- `exception.message` and `exception.stacktrace` are **not** allowed — they embed payloads. An
  exception's *type* reaches Tempo; its message does not. Put the (PHI-free) detail on the log line.
- A bespoke attribute name is silently dropped. NLP's metrics carried `model`, `entity_type` and
  `label` and arrived stripped of all three. Use the `hope.*` namespace, and add the key to the
  allow-list in `hope-v2-deployment` **in the same change** as the emitter.

### 10. `hope_obs` has no metrics path

Prometheus is the metrics plane; every service exposes `/metrics` and Prometheus scrapes it.
`apps/nlp` additionally keeps its own OTel `MeterProvider` — a **named** exception, because it is
the only consumer and an abstraction for one caller is not worth building. A second service growing
one fails the parity gate.

### 11. Imports stay light

FastAPI, Starlette and the OTLP exporter are all imported lazily or under `TYPE_CHECKING`, so a
worker with no FastAPI can import the package and a service with no endpoint never loads gRPC.
`import hope_obs` costs 350 modules; before the exporter was made lazy it cost 498, including the
whole `grpc._cython.cygrpc` stack.

## Adding a new Python service

1. Declare `hope-obs` in `pyproject.toml` `dependencies` **and** `[tool.uv.sources]`
   (`hope-obs = { workspace = true }`).
2. Add `../../packages/py-obs/src` to `[tool.pytest.ini_options] pythonpath`, and `hope_obs` to
   `assert_source_tree([...])` in the service's `conftest.py`.
3. **`COPY packages/py-obs ./packages/py-obs` in the Dockerfile.** Miss this and the image fails at
   `uv sync --frozen` with `Distribution not found`. Five of six services shipped without it because
   only `apps/text` had a test that could see it.
4. Call `configure_observability` in `create_app()`.
5. Re-run `uv lock` from the repo root.
6. Add the service to `tests/contracts/test_observability_parity.py`'s service list.

## Commands

```bash
pnpm py-obs:test          # the package's own suite
pnpm py-obs:lint          # ruff
pnpm py-obs:typecheck     # mypy
pnpm <svc>:test           # a service's suite, which the parity gate runs within
```

## Related

- [`../telemetry-phi-guardrails.md`](../telemetry-phi-guardrails.md) — the PHI rules for every new emitter
- [`./README.md`](./README.md) — dashboards, alert rules, and the still-missing paging path
- `packages/py-obs/README.md` — the package's own reference
- `packages/py-otel/README.md` — W3C context across Redis-Stream boundaries
- `.claude/rules/06-python-services.md` — the wider Python service conventions
- [TASK-987 README](../../archive/TASK-987-Python-Logging-And-Tracing-Standard/README.md) — the review this came from, findings F-01…F-23
