# Logs runbook

Purpose: operator tasks for HOPE logs. Rules and field meanings are in the frozen [log-line contract](log-line-contract.md); this page does not repeat them.
Last verified: 2026-11-30 against hope-v2@dev-2.3 ([`LOG_LEVELS_SETTING`](../../../packages/applications/src/services/settings-registry/descriptors/platform-knobs.descriptors.ts), the settings write controller).
See also: [observability index](README.md) · [telemetry-phi-guardrails.md](../telemetry-phi-guardrails.md)

Path: app stdout → node agent (Alloy) → OTel Collector → Loki. Apps write to stdout only.

## Change the log level live

`logLevel` and `logLevels` are platform settings (contract §5). No redeploy. The gateway and the
Python services pick the change up when their settings cache refreshes.

1. Sign in to the admin console as a platform administrator and open **Settings**
   (`apps/admin-console/src/app/(console)/(shared)/settings/page.tsx`), group **Platform Operations**.
   Edit `logLevel` (one of `trace debug info warn error fatal`) or `logLevels`.
2. The same write over the API: `PUT /admin/settings/registry/<key>` with body `{"value": ...}`
   ([`settings-registry-write.controller.ts`](../../../apps/api/src/modules/settings-catalog/settings-registry-write.controller.ts)). It needs
   `GlobalSetting` manage rights and, for these platform-only keys, a super admin.
   Updating an existing row needs the `If-Match` ETag from `GET /admin/settings/registry/<key>`.
3. Raise one area, not the whole fleet (contract §4 rule 8). `logLevels` maps a logger-name prefix
   to a level:
   ```json
   {"stt.streaming": "debug"}
   ```
4. After the incident, remove the override: set `logLevels` back to `{}` (and `logLevel` to `info`
   if you changed it). Never leave `debug` on cluster-wide.

`LOG_LEVEL` is the bootstrap value only, read before settings load. Do not use it to change a
running service.

## Find one request across services

In Grafana Explore (Loki data source), use the queries in [contract §6](log-line-contract.md#6-finding-things):

```
{namespace="hope-v2-dev"} | requestId="<id>"
```

`requestId` is structured metadata, so this is not a full-text scan. The id is the
`X-Request-Id` of the call, or the one the gateway returned. To open the trace, copy a line's
`traceId` into Tempo, or go the other way from a Tempo span with "Logs for this span".

## What each field means

See [contract §2](log-line-contract.md#2-keys). Levels: §3.

## What NOT to log

See [contract §4](log-line-contract.md#4-noise-budget-what-we-do-not-log). No payloads, no
per-chunk lines at `info`, no raw identifiers in messages. PHI rules:
[`../telemetry-phi-guardrails.md`](../telemetry-phi-guardrails.md).

## Portability: adding a cloud log backend

The backend is chosen in the collector, never in apps (contract §1). Adding one means adding one
exporter to `hope-v2-deployment` → `deployment/k8s/base/observability/otel-collector-config.yaml`
(rendered per overlay), and nothing in this repo's app code or env.

Gate before any managed backend ships (TASK-1180 OD-11): a signed BAA, a data-residency decision
and a retention decision, each per backend. Until then none ships.

CloudWatch on EKS is for the **control plane only** (`hope-v2-deployment` → `eks/cluster/cluster-aws-prod.eksctl.yaml`). Do not route application logs there.

## Local development

There is no local Loki or Tempo. The local `observability` profile is Prometheus + Grafana
([`infrastructure/README.md`](../../../infrastructure/README.md)). Locally, logs are stdout; set `LOG_FORMAT=pretty` to read them.
