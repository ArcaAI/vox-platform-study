# Observability: application-side contract and index

Purpose: how HOPE emits telemetry (logs, metrics, traces), where the application-side standards live, and where the cluster-side
stack and alerting are documented. Last verified: 2026-11-30 against hope-v2@dev-2.3 and the `hope-v2-deployment` manifests
(`deployment/k8s/base/alertmanager.yaml`, `deployment/k8s/base/observability/`); no live cluster was read.
See also: [telemetry-phi-guardrails.md](../telemetry-phi-guardrails.md) · [deployment/README.md](../deployment/README.md)

## Index

- [log-line-contract.md](log-line-contract.md) — the frozen log-line contract: keys, levels, noise budget, LogQL (TASK-1180)
- [logs-runbook.md](logs-runbook.md) — operator tasks: change a log level live, follow one request, what not to log
- [python-logging-and-tracing.md](python-logging-and-tracing.md) — the standard every Python service emits under (`hope_obs`, env contract, collector allow-list)
- [sdk-telemetry.md](sdk-telemetry.md) — what `@arcaai/vox` and `@arcaai/vox-node` emit and how a host registers an exporter
- [../telemetry-phi-guardrails.md](../telemetry-phi-guardrails.md) — the PHI-safe rules for every new emitter

## Ownership split

| Concern | Owner |
|---|---|
| What an app emits (log keys, `hope_obs`, metric and span attributes, PHI rules) | this folder and the code it links |
| Prometheus, Loki, Tempo, Alloy, OTel Collector, Alertmanager, Grafana manifests, alert rules, dashboards, SLOs, on-call runbook | `hope-v2-deployment` → `docs/observability-alerting.md`, `docs/observability-dashboards.md`, `docs/observability-slos.md`, `docs/observability-oncall.md`, `docs/observability-log-pipeline.md` |
| How CI promotes an image into the cluster | [deployment/README.md](../deployment/README.md) |

Prometheus, Loki, Tempo, the OTel Collector and Grafana run in-cluster (`hope-v2-dev`); their manifests are in `hope-v2-deployment`,
not here. Local development runs Prometheus (9090) and Grafana (3001) only (`pnpm infra:dev:up:observability`, ports in
[`00-project-context.md`](../../../.claude/rules/00-project-context.md#ports)); there is no local Loki or Tempo, and local logs are stdout.

## Alert delivery

Prometheus evaluates a large rule set (`hope-v2-deployment` → `deployment/k8s/base/prometheus/platform.rules.yml`, `inference.rules.yml`)
and Alertmanager routes on `severity` (`page`, `ticket`, `info`). In the current manifest the `page` and `ticket` receivers POST each alert
group to the gateway ([`PlatformAlertInternalController`](../../../apps/api/src/modules/platform-alert/platform-alert-internal.controller.ts),
`POST /internal/alerts/alertmanager`, authenticated by [`AlertmanagerWebhookTokenGuard`](../../../apps/api/src/modules/platform-alert/alertmanager-webhook-token.guard.ts)),
which delivers them to the platform-admin inbox (TASK-1188 G1, [README](../../implementation/TASK-1188-Model-Platform-Scope/README.md)); `info` is a no-op sink.
There is still no external pager, Slack or e-mail receiver and no formal on-call rotation. Whether the webhook token Secret is provisioned
on a given cluster is not verified here.

## Alert response (short)

1. Check the Argo Application first (`argocd app get hope-v2-dev`, `kubectl -n hope-v2-dev get pods | grep -v Running`): a stuck sync looks like a
   service alert but needs a different fix.
2. Look at the Grafana dashboard for the affected service before reading logs; then follow one request with [logs-runbook.md](logs-runbook.md#find-one-request-across-services).
3. Use the per-alert steps in `hope-v2-deployment` → `docs/observability-oncall.md`. Do not `kubectl edit` / `kubectl scale` to fix a deploy-shaped
   incident: it fights GitOps; roll back through Git (`hope-v2-deployment` → `docs/deployment-runbook.md`).
4. After containing it, open a ticket for the root cause under `docs/implementation/` ([ticket workflow](../../../.claude/rules/00-project-context.md#ticket-workflow)).

## Gotchas

- **The collector drops any span or metric attribute not on its allow-list, silently.** `redaction/phi` covers traces and metrics (logs get a key deny-list and value scrub instead); a bespoke attribute name
  never arrives. Use `hope.*` and add the key to the allow-list (`hope-v2-deployment` → `deployment/k8s/base/observability/otel-collector-config.yaml`)
  in the same change as the emitter. Detail: [python-logging-and-tracing.md](python-logging-and-tracing.md).
- **Logs have one path:** app stdout, node agent (Alloy), OTel Collector, Loki. Apps never write to a backend directly.
- Before wiring any new metric, trace attribute or log field, read [telemetry-phi-guardrails.md](../telemetry-phi-guardrails.md): the telemetry plane is separate
  from the usage ledger and the HIPAA audit log and must never carry clinical content.
