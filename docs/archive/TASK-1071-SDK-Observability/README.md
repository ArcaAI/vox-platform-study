# TASK-1071 — SDK Observability (`@arcaai/vox` + `@arcaai/vox-node`)

| Field | Value |
|---|---|
| Status | **Review** — shipped; live proof passed on `hope-v2-dev` 2026-10-17 |
| Type | feature (SDK + deployment repo) |
| Branch | `dev-2.2` |
| Packages | `packages/agentic-sdk-v2`, `packages/vox-node`, `apps/api` (CORS/ingest only), `hope-v2-deployment` (collector, ingress, dashboards, alerts) |

## 1. Requirement Analysis

Both SDKs need SOTA monitoring: logs, exceptions, and traces that land in the HOPE observability
stack (OTel Collector → Loki / Tempo / Prometheus → Grafana) and join the gateway's own traces, under
the PHI posture of `docs/operations/telemetry-phi-guardrails.md`.

Success = a consultation started in a browser (vox) or a server (vox-node) yields **one trace** in
Tempo from SDK call → gateway → Python services, SDK errors are queryable in Loki/Grafana with the
gateway `X-Request-Id`, and an alert fires on SDK error-rate spikes — with zero PHI in any signal.

## 2. Current State Evaluation (verified 2026-10-17)

### `@arcaai/vox` (browser)

| Area | State | Gap |
|---|---|---|
| Logger | `ISDKLogger` (`src/core/logger/types.ts:418`), levels, `redactFields`, `maxMessageLength` | Provider always builds its own (`AgenticProvider.tsx:279`) — no host-injectable logger |
| Transports | console, Loki, hand-rolled OTLP/HTTP logs, Highlight.io, Microsoft Clarity (`src/core/logger/transports/`) | Loki-direct and OTLP-direct from a browser have no public, CORS-enabled ingest; Highlight/Clarity are third-party SaaS egress of a PHI app |
| Trace context | Sends `traceparent` derived from correlation id (`AgenticClient.ts:221`) only when `autoCorrelationId` | Not a real span; no browser-side spans; not on by default |
| Request id | Sends client-minted `req_<n>_<ts>` (`AgenticClient.ts:178`) | Gateway's `X-Request-Id` (CORS-exposed) is not read back into `AgenticError` |
| Errors | `AgenticError{code,cause,context}` + guardrail/run errors | No uniform `requestId`/`status` on all classes |
| Global capture | `installGlobalCapture` — `globalErrors` on, console off | Captures the HOST app's errors from inside an SDK — a library overreach |
| Web vitals / RUM | none | — |

### `@arcaai/vox-node` (server)

| Area | State | Gap |
|---|---|---|
| Logger | none | No debug/log hook at all |
| Errors | `HopeAPIError` hierarchy with `status`, `code`, `requestId` (from `x-request-id`, `errors.ts:747`) | Good; `message`/`problems` not redacted; non-API errors lack `requestId` |
| Trace context | none — `@opentelemetry/api` is a declared peer but unused | No spans, no `traceparent` injection |
| Hooks | `fetch`/`rawFetch` overrides (`transport.ts:81,88`) | No `onRequest`/`onResponse`/`onRetry` |

### Gateway & stack

| Item | State |
|---|---|
| Gateway CORS | already allows `traceparent`, `tracestate`, `X-Request-Id`; exposes `X-Request-Id` (`apps/api/src/cors.headers.ts:31-33,66`) |
| Gateway tracing | extracts inbound `traceparent` (`instrumentation.ts:51`), incl. STT WS upgrade (`stt-ws.gateway.ts:1171`) |
| OTel Collector | contrib `0.149.0`, OTLP 4317/4318 ClusterIP only, no CORS, no Ingress; `redaction/phi` allow-list processor on every pipeline (`base/observability-config.yaml:66-146`) |
| Alloy | `v1.7.1`, pod-log tailing only — no `faro.receiver` |
| Dashboards / alerts | none for SDK or client errors |
| Python standard | `hope_obs`: endpoint is the only enable signal; logs via stdout→Alloy→Loki, never OTLP |

## 3. Research — SOTA Practice (2026)

1. **A library depends on the OpenTelemetry API only, never the SDK.** Without a host-registered
   SDK every call is a no-op with no cost; the application owns the provider, sampler and exporter
   ([OTel: instrumenting libraries](https://opentelemetry.io/docs/concepts/instrumentation/libraries/)).
   Use the earliest stable API range; follow HTTP client semantic conventions
   (`http.request.method`, `http.response.status_code`, `server.address`, `error.type`).
2. **Don't double-instrument.** If the host already auto-instruments `fetch`/`undici`, the SDK adds
   only *logical* spans (`hope.consultation.open`, `hope.workflow.run`) as parents, not duplicate
   HTTP spans.
3. **Libraries must not hijack globals** — no `window.onerror`, console patching or global
   provider registration by default; offer opt-in helpers instead.
4. **Browser telemetry needs a first-party ingest path.** Backends almost never enable CORS on
   OTLP; the accepted patterns are a collector receiver with an explicit-origin CORS block or a
   same-origin proxy that keeps credentials out of the browser
   ([Embrace](https://embrace.io/?p=6917), [Last9](https://last9.io/blog/getting-started-with-opentelemetry-for-browser-monitoring),
   [Elastic EDOT proxy](https://docs-v3-preview.elastic.dev/elastic/elastic-otel-rum-js/tree/main/reference/edot-browser/proxy-cors.md)).
5. **Grafana Faro** is the Grafana-native RUM SDK (errors, web vitals, sessions, OTel-web traces);
   it can be received by Alloy `faro.receiver` or by the Collector `faro` receiver and converted to
   OTLP so the existing processors still apply
   ([Grafana: process Faro telemetry](https://grafana.com/docs/grafana-cloud/observe-and-act/monitor-applications/frontend-observability/configure/process-faro-telemetry.md)).
6. **PHI: redact at source AND at the collector**, allow-list attributes, never put ids from URL
   paths unnormalized into span names (use route templates), sample head-side in browsers.

## 4. Owner Decisions (OD round)

| # | Decision | Options | Recommendation |
|---|---|---|---|
| OD-1 | Instrumentation dependency model | (a) `@opentelemetry/api` peer (optional) in both SDKs, no-op without host SDK; (b) bundle an OTel SDK; (c) keep hand-rolled | **(a)** — standard, zero cost, keeps vox-node "zero runtime deps" (peer only) |
| OD-2 | Browser ingest path | (a) Collector `faro` receiver behind a new Ingress with explicit-origin CORS; (b) Alloy `faro.receiver`; (c) gateway-proxied `POST /api/v1/telemetry` (same-origin, authenticated, rate-limited); (d) none | **(c)** — reuses gateway auth/throttle/tenant tagging, no new public host; gateway forwards OTLP to the in-cluster collector |
| OD-3 | Browser RUM SDK | (a) Grafana Faro web-sdk as an optional host-side integration; (b) OTel-web only; (c) none — SDK emits spans/logs, host chooses RUM | **(c)** in the SDK + document (a) for `admin-console`/ALaaS hosts |
| OD-4 | Third-party transports (Highlight.io, Clarity, direct Loki) | keep / deprecate one release then remove | **Deprecate → remove** (PHI egress to SaaS; direct Loki has no ingest) — register in `deprecation-register.md` |
| OD-5 | Global error capture (`installGlobalCapture` default on) | keep default on / default off + opt-in | **Default off** (library must not capture host errors) — behaviour change, minor bump |
| OD-6 | Logger injection | add `logger?: ISDKLogger` to `AgenticConfig` and `HopeClient` options (pino/console-compatible shape) | **Yes**, vox-node default = silent; `HOPE_LOG=debug` env opt-in |
| OD-7 | Request-id contract | SDK mints UUIDv7 `X-Request-Id` per call; errors carry the gateway-echoed id | **Yes** — matches `apps/api/src/request-id.ts` |
| OD-8 | Telemetry attributes allowed | tenant id, credential class, route template, status, error code, SDK name/version; **never** patient/consultation/user ids, bodies, transcripts | **Approve** list; add `hope.sdk.*` keys to collector `redaction/phi` allow-list |
| OD-9 | Metrics from SDKs | (a) none — derive RED from spans via Tempo `span_metrics`; (b) OTel meter histograms | **(a)** first; Tempo span-metrics is already on |
| OD-10 | Browser sampling | head-sample ratio as `global-kv` setting delivered with tenant config | **Yes**, default 10%; errors always kept |

## 5. Implementation Plan (after OD sign-off)

### Frozen contract (2026-10-17, all lanes)

| Item | Value |
|---|---|
| Tracer / logger name | the package name (`@arcaai/vox`, `@arcaai/vox-node`) + package version |
| OTel dependency | `@opentelemetry/api` `^1.9.0` OPTIONAL peer (`peerDependenciesMeta.optional`); loaded lazily; absent → no-op, never throws |
| Logical span name | `hope.<resource>.<op>` (e.g. `hope.consultations.open`, `hope.workflows.run`), kind INTERNAL, parent of the HTTP span |
| HTTP span name | `{METHOD} {routeTemplate}` (ids replaced by `:id`), kind CLIENT, only when the SDK owns the fetch AND `instrumentHttp !== false` |
| Attributes (allow-list) | `hope.sdk.name`, `hope.sdk.version`, `hope.operation`, `hope.request_id`, `hope.error.code`, `hope.credential_class`, `http.request.method`, `http.response.status_code`, `url.template`, `server.address`, `error.type`, `exception.type` |
| Never | patient/consultation/user/run ids, URL paths with ids, bodies, transcripts, headers other than the above |
| Request id | SDK mints a UUIDv7 `X-Request-Id` per logical call (retries reuse it); errors carry the gateway-echoed `X-Request-Id` (fallback: the minted one) |
| Propagation | W3C `traceparent`/`tracestate` via `propagation.inject(context.active(), headers)`; WS upgrades carry it as the existing handshake allows |
| Logger shape | `{ debug, info, warn, error }(msg: string, fields?: Record<string, unknown>)`; vox-node default silent, `HOPE_LOG=debug|info|warn|error` → console |
| Hooks (vox-node) | `hooks: { onRequest(ctx), onResponse(ctx), onRetry(ctx), onError(ctx) }` — ctx = `{ operation, method, urlTemplate, attempt, requestId, status?, durationMs?, error? }`, no bodies |
| Browser ingest | `POST /api/v1/telemetry/v1/traces` and `/api/v1/telemetry/v1/logs`, OTLP/HTTP **JSON** only, ≤ 256 KiB (413), authenticated (JWT / API key scope `telemetry:write` / svc `svc:telemetry:write`), throttled; gateway OVERWRITES resource attrs `hope.tenant_id` + `hope.credential_class`, forwards to `OTEL_COLLECTOR_HTTP_URL` (`/v1/traces`, `/v1/logs`); unset → `202` and drop |
| New env | `OTEL_COLLECTOR_HTTP_URL` (bootstrap transport address; dev overlay `http://otel-collector:4318`) |
| Browser sampling | `ParentBased(TraceIdRatio)` at the host; SDK reads `telemetry.browser.sampleRatio` (global-kv, default `0.1`) only to decide whether its OWN log transport ships non-error logs; errors always shipped |

### Lanes (disjoint files)

| Lane | Scope | Files |
|---|---|---|
| L1 vox-node | `core/telemetry.ts` (lazy `@opentelemetry/api` import, no-op fallback); span per resource op + `traceparent` inject in `transport.ts`; UUIDv7 `X-Request-Id`; `logger` + `onRequest/onResponse/onRetry` hooks; redact `HopeAPIError.message/problems` | `packages/vox-node/src/core/**`, `src/client.ts` |
| L2 vox | Replace correlation-derived `traceparent` with real OTel API spans; read back gateway `X-Request-Id` into `AgenticError.context`; injectable logger; `globalErrors` default off; deprecate Highlight/Clarity/Loki transports; OTLP transport targets gateway ingest | `packages/agentic-sdk-v2/src/core/**`, `src/providers/AgenticProvider.tsx`, `src/types/config.ts` |
| L3 gateway ingest (if OD-2c) | `POST api/v1/telemetry/v1/{traces,logs}` — auth required, throttled, size-capped, stamps `hope.tenant_id`, forwards OTLP/HTTP to collector; route manifest + openapi + portal + vox-node gen:admin regenerated | `apps/api/src/modules/telemetry/**` |
| L4 deployment repo | collector allow-list `hope.sdk.*`; Grafana dashboard "SDK clients" (error rate by `error.type`, p95 by op, version adoption); alert `HopeSdkErrorRateHigh`; promtool test | `deployment/k8s/base/observability-config.yaml`, `base/dashboards/`, `base/prometheus/*.rules.yml` |
| L5 docs | `docs/operations/observability/sdk-telemetry.md`; SDK READMEs (host setup with OTel SDK / Faro) | docs only |

### TDD test list

- vox-node: no `@opentelemetry/api` installed → zero spans, no throw; with API + in-memory exporter → one span per op, HTTP semconv attrs, `error.type` on 4xx/5xx, `traceparent` sent; request id is UUIDv7 and echoed on `HopeAPIError`; redaction strips PHI from `message`/`problems`; hooks fire in order incl. retries.
- vox: gateway `X-Request-Id` lands in `AgenticError.context.requestId`; `globalErrors` off by default; span names use route templates (no ids); deprecated transports warn once.
- gateway: unauthenticated ingest 401; oversized 413; tenant stamped from credential not body; cross-tenant attribute in body overwritten.
- deployment: `promtool test rules` for the new alert; `kustomize build overlays/dev` + CI gates.
- Live proof (orchestrator only, after full merge): ALaaS → cluster consultation shows one Tempo trace browser→api→stt/text; a forced 412 appears on the SDK dashboard; Loki/Tempo grep for a seeded patient name returns nothing.

### Release

Minor bump of the SDK family (behaviour change on OD-5), published locally per
`docs/operations/vox-sdk-release/`; never push.

## 6. Implementation Summary

ODs 1–10 approved as recommended (owner, 2026-10-17). Merged locally into `dev-2.2` and
`hope-v2-deployment@main`; **nothing pushed**.

| Lane | Commit | What shipped |
|---|---|---|
| L1 vox-node | `ad5052620` | `core/telemetry.ts` (lazy optional `@opentelemetry/api`, INTERNAL `hope.<resource>.<op>` + CLIENT `{METHOD} {urlTemplate}` spans, `traceparent` inject); UUIDv7 `X-Request-Id` reused across retries, gateway id on every error; `logger` (silent default, `HOPE_LOG`), `hooks`, `instrumentHttp`; `redactText` on `HopeAPIError.message/problems` |
| L2 vox | `3180c8e3f` | real OTel API spans on the `AgenticClient` request path, `traceparent` only via propagation; UUIDv7 ids; gateway `X-Request-Id` → `AgenticError.context.requestId`; injectable `logger`; `globalErrors` default OFF; Highlight/Clarity/Loki transports deprecated (register rows); OTLP log transport → gateway ingest, allow-listed attrs, `sampleRatio` 0.1 (errors always) |
| L3 gateway | `b2d4d8f30` | `POST telemetry/v1/{traces,logs}` (OTLP JSON, 256 KiB, 415/413/400, 202 always on accept), tenant + credential-class stamped from CLS, forward to `OTEL_COLLECTOR_HTTP_URL` (unset → drop); scopes `telemetry:write` (in consultation-app preset) / `svc:telemetry:write`; artifacts regenerated |
| L4 deployment | `fcda690` | `redaction/phi` allow-list + Tempo span-metrics dimensions (`hope.sdk.name/version`, `error.type`); `OTEL_COLLECTOR_HTTP_URL` (dev `http://otel-collector:4318`); dashboard **SDK clients**; alert `HopeSdkErrorRateHigh` + promtool test |
| L5 docs | `ccc724d72` | `docs/operations/observability/sdk-telemetry.md` |
| Orchestrator | fixups commit | vox devDep `@opentelemetry/api`, tsup `__VOX_VERSION__` define, store logger typed `ISDKLogger`, vox-node exports `HopeHooks`/`HopeRequestHookContext` |

### Evidence (post-merge, orchestrator)

```
scripts/gate.sh --changed (base 04116a680): ruff ok · api-typecheck ok · lint ok · api-artifacts ok
  · api-checks ok · db-test ok · text-py ok · ts-unit ok (573 files / 5140 tests passed) — total 603s
pnpm --filter @arcaai/vox-node typecheck/build ok · @arcaai/vox typecheck/build ok (dist carries "5.0.1")
hope-v2-deployment: kubectl kustomize overlays/dev rc=0 · promtool test rules SUCCESS
```

### Live proof (cluster `hope-v2-dev`, 2026-10-17)

Gateway image `0.0.0-dev-2-2.69f42e7d` (pipeline #1504, promote `928d061`), Argo `Synced/Healthy`.
Host = scratch Node script: OTel `NodeTracerProvider` exporting OTLP JSON to the gateway ingest with a
tenant-admin JWT; `HopeClient` (vox-node 5.1.0, seeded API key) calling `agents.list` and a 404
`consultations.get`.

| Check | Result |
|---|---|
| One trace SDK → gateway | trace `c0f8b230…`: root `hope.agents.list` (vox-node) → `GET /api/v1/agents` (CLIENT) → 62 `hope-api` server spans |
| Request id | hooks + `NotFoundError.requestId` = `01a14aa5-db2d-…` (UUIDv7) = span `hope.request_id` |
| No ids in signals | CLIENT span `GET /api/v1/consultations/:id`, `url.template` `/api/v1/consultations/:id`; TraceQL for the probe UUID → 0 traces |
| Tenant / credential stamping | resource `hope.tenant_id=50000000-…` (caller's tenant), `hope.credential_class=jwt` set by the gateway |
| Ingest contract | empty batch 202 · `text/plain` 415 · anonymous 401 |
| Span metrics | `traces_spanmetrics_calls_total{hope_sdk_name="@arcaai/vox-node",hope_sdk_version="5.1.0",error_type="404"…}` present |
| Dashboard / alert | "HOPE — SDK Clients" provisioned; `HopeSdkErrorRateHigh` health ok, inactive |

Defects found live and fixed:

1. **Argo repo-server wedged** (copyutil `ln -s` on a surviving emptyDir after the VM 400 reboot, 91 restarts) — pod recreated via `restartedAt` patch (owner-approved).
2. **Collector/Tempo ran stale config** — `observability-config` is a plain ConfigMap, so the new allow-list keys were redacted and span-metrics dims missing. Stopgap: `restartedAt` patch on `otel-collector` + `tempo` (owner-approved; the next sync drops the annotation). Durable fix proposed as a follow-up: generate the map so edits roll pods.

### Open items

- Reseed needed for seeded consultation-app keys to gain `telemetry:write`.
- `telemetry.browser.sampleRatio` global-kv descriptor + delivery to the browser not built (SDK uses `logging.otel.sampleRatio`).
- `ConsultationHandle` verbs and WS/SSE opens carry no logical span / `traceparent` (browser WebSocket cannot set headers).
- SDK family **5.1.0 published locally** 2026-10-17 (seven packages, GitHub Packages); tag `SDK-5.1.0` not pushed.
- Deployment CI gates other than render/promtool (kubeconform, envfrom-coverage, …) run on push.
- Browser (`@arcaai/vox`) path not exercised live (no browser host in the proof); its logs→Loki panel is unverified.
- Durable `observability-config` generator fix (follow-up card).

## 7. Change History

| Date | Change |
|---|---|
| 2026-10-17 | Ticket created: current-state review, research, OD table, plan |
| 2026-10-17 | ODs approved; lanes L1–L5 implemented, merged locally, changed-suite gate green; status Review |
| 2026-10-17 | SDK 5.1.0 published locally; deployed via #1504; live proof passed after two infra fixes (Argo repo-server wedge, stale observability-config) |
| 2026-10-17 | Follow-up: observability-config split into per-consumer generated ConfigMaps (otel-collector-config, tempo-config, loki-config, grafana-provisioning) in hope-v2-deployment `51a0ff2` so config edits roll their consumers; data byte-identical; not pushed |
