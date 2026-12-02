# SDK telemetry: `@arcaai/vox` and `@arcaai/vox-node`

Purpose: what the SDK family emits and how a host application registers an exporter (TASK-1071, [README](../../archive/TASK-1071-SDK-Observability/README.md)).
Last verified: 2026-11-30 against hope-v2@dev-2.3 (gateway ingest module `apps/api/src/modules/telemetry/`; SDK sources not re-read).
See also: [observability index](README.md) · [telemetry-phi-guardrails.md](../telemetry-phi-guardrails.md) · [deprecation-register.md](../deprecation-register.md)

The SDKs are **libraries**: they instrument against the OpenTelemetry **API** only and never
register a provider, exporter or global error handler. The host application decides whether
telemetry exists. Without a host-registered OTel SDK every call is a no-op.

## What the SDKs emit

| Signal | Content |
|---|---|
| Spans | `hope.<resource>.<op>` (INTERNAL) wrapping `{METHOD} {urlTemplate}` (CLIENT) |
| Propagation | W3C `traceparent` / `tracestate` on every gateway call — one trace from SDK → gateway → Python services |
| Request id | UUIDv7 `X-Request-Id` per logical call (retries reuse it); every API error exposes `requestId` = the gateway's echoed id, so a support ticket quotes one value that matches Loki |
| Logs | through an injectable `logger` (`{ debug, info, warn, error }`); vox-node is silent by default, `HOPE_LOG=debug` opts in |
| Hooks (vox-node) | `hooks.onRequest / onResponse / onRetry / onError` — metadata only, never bodies |

Allowed attributes are exactly the contract list in the [TASK-1071 README](../../archive/TASK-1071-SDK-Observability/README.md) §5. No patient, consultation,
user or run id, no body, no transcript, no URL path containing an id ever enters a signal; the
collector's `redaction/phi` allow-list is the second line of defence, not the first.

## Server host (`@arcaai/vox-node`)

```ts
import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
new NodeSDK({ serviceName: 'my-service', traceExporter: new OTLPTraceExporter() }).start();

const hope = new HopeClient({ apiKey, logger: pinoLogger, hooks: { onError: (c) => metrics.inc(c.status) } });
```

Install `@opentelemetry/api` (optional peer). If the host already auto-instruments `fetch`/`undici`,
set `instrumentHttp: false` to avoid duplicate HTTP spans; logical spans remain.

## Browser host (`@arcaai/vox`)

- Register an OTel web tracer provider (or Grafana Faro with its OTel tracing integration) in the
  **host** app, export to the gateway ingest `POST /api/v1/telemetry/v1/traces` (OTLP JSON,
  authenticated, ≤ 256 KiB). There is no public collector endpoint and no CORS on the collector — by
  design.
- The gateway overwrites `hope.tenant_id` / `hope.credential_class` from the credential and forwards
  to the in-cluster collector (`OTEL_COLLECTOR_HTTP_URL`); unset → accepted and dropped.
- Sample with `ParentBased(TraceIdRatio(0.1))`; the SDK's own OTLP log transport ships every error
  and samples other levels with `logging.otel.sampleRatio` (default `0.1`).
- `installGlobalCapture` no longer captures `window` errors by default — opt in explicitly if the
  host wants the SDK to do it.
- Highlight.io, Microsoft Clarity and direct-Loki transports are **deprecated** (third-party PHI
  egress / no ingest path) — see [deprecation-register.md](../deprecation-register.md).

## Where to look

| Question | Place |
|---|---|
| SDK error rate, p95 by operation, version adoption | Grafana dashboard **SDK clients** (Tempo span-metrics) |
| One failing call | Loki/Tempo by `hope.request_id` or the trace id |
| Paging | alert `HopeSdkErrorRateHigh` (error ratio > 5 % for 10 m per SDK) |
