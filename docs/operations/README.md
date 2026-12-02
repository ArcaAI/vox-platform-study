# Operations

Purpose: development processes and instructions: onboarding, local development, conventions, testing, releases, CI, and the application-side contracts for deployment, observability, Vault, inference and storage.
Last verified: 2026-11-30 against hope-v2@dev-2.3 and the `hope-v2-deployment` repo. Cluster manifests, Argo CD config and cluster runbooks are owned by `hope-v2-deployment` (start at its `README.md` and `docs/deployment-runbook.md`), not by this folder.
See also: [docs index](../README.md) · [`infrastructure/README.md`](../../infrastructure/README.md) · [`scripts/README.md`](../../scripts/README.md)

## Start here (engineers)

- [development-guide.md](development-guide.md) — onboarding and daily reference: what HOPE is, layout, command taxonomy, database and quality workflows, releasing, ticket workflow
- [local-development.md](local-development.md) — workstation setup and running: prerequisites, env files, local infra, starting apps, first workflow, troubleshooting
- [implementation-and-development.md](implementation-and-development.md) — implementation conventions by layer (database, API, tenancy, Python, workflow, SDK, console) and the verification matrix

## Testing and CI

- [testing/README.md](testing/README.md) — testing index and fast path
- [testing/environment-setup.md](testing/environment-setup.md) — `.env.test`, isolated Docker test infra, schema and seed
- [testing/test-execution.md](testing/test-execution.md) — commands per level, the `scripts/gate.sh` gate, coverage, troubleshooting
- [testing/test-strategy.md](testing/test-strategy.md) — scope, levels, exit criteria, coverage policy, release readiness
- [testing/ci-gates.md](testing/ci-gates.md) — every CI validate, test and scan gate and whether it blocks
- [ci-cd-variables/README.md](ci-cd-variables/README.md) — every CI/CD variable (GitLab and GitHub) and where runtime values live

## Releases and versioning

- [versioning.md](versioning.md) — tag grammar, what CI does with a tag, how production is reached
- [release-runbook.md](release-runbook.md) — hands-on release procedure (Changesets, service tags, the `ALL-*` train)
- [vox-sdk-release/README.md](vox-sdk-release/README.md) — local publish of the `@arcaai/vox` SDK family to GitHub Packages
- [release-notes/ALL-2.2.0.md](release-notes/ALL-2.2.0.md) — platform release note, worked example for the `ALL-*` flow
- [release-notes/dev-2.3-changelog.md](release-notes/dev-2.3-changelog.md) — point-in-time changelog of `dev-2.3` against `dev-2.2`
- [deprecation-register.md](deprecation-register.md) — deprecated surfaces still in the code, with replacement and removal release
- [build-info.schema.json](build-info.schema.json) — schema of the `/app/build-info.json` baked into every image

## Deployment and environments

- [deployment/README.md](deployment/README.md) — CI-side image promotion into the deployment repo; pointers to its runbooks
- [deployment/cdn-edge-requirements.md](deployment/cdn-edge-requirements.md) — strong-ETag preservation for any CDN or WAF in front of HOPE
- [day-one-deployment.md](day-one-deployment.md) — first logins, endpoint corrections and prompt-registry checks after the first seed of a new cluster
- [run-images-locally/README.md](run-images-locally/README.md) — run a CI-built image anywhere; check it carries no environment value
- [image-download/README.md](image-download/README.md) — pull CI-built images to a workstation as tarballs
- [vault/README.md](vault/README.md) — application-side Vault contract (KV, secret pickup, Temporal payload key, CI OIDC)
- [jwt-secret-rotation.md](jwt-secret-rotation.md) — rotating `JWT_SECRET_KEY` without a restart
- [arca-lab/README.md](arca-lab/README.md) — access runbook for ArcaAI's on-prem server estate (SSL-VPN; not the dev cluster)

## Observability

- [observability/README.md](observability/README.md) — index, ownership split with the deployment repo, alert delivery
- [observability/log-line-contract.md](observability/log-line-contract.md) — the frozen log-line contract
- [observability/logs-runbook.md](observability/logs-runbook.md) — change a log level live, follow one request
- [observability/python-logging-and-tracing.md](observability/python-logging-and-tracing.md) — the `hope_obs` standard for Python services
- [observability/sdk-telemetry.md](observability/sdk-telemetry.md) — SDK telemetry and host exporter setup
- [telemetry-phi-guardrails.md](telemetry-phi-guardrails.md) — keeping PHI out of metrics, traces and logs
- [observability-review/README.md](observability-review/README.md) — 2026-11-23 static review of the Grafana dashboards and Loki queries (CSV inventories)

## Platform runbooks

- [api-documentation.md](api-documentation.md) — the OpenAPI, route-manifest and portal pipeline and its gates
- [rate-limiting.md](rate-limiting.md) — how a request's rate limit is decided and how to explain a 429
- [inference/README.md](inference/README.md) — local inference serving and how Text reaches an engine
- [inference/model-retention.md](inference/model-retention.md) — model residency and eviction tuning at runtime
- [tts-model-mirror/README.md](tts-model-mirror/README.md) — mirror the gated Indic Parler-TTS weights into the model bucket
- [temporal/README.md](temporal/README.md) — Temporal locally, health checks, pointers to cluster runbooks
- [storage/minio-phi-backup.md](storage/minio-phi-backup.md) — requirements and status of the PHI object-store backup
- [retrieval-corpus-ingestion/README.md](retrieval-corpus-ingestion/README.md) — owner-run runbook to ingest a licensed corpus and enable retrieval
