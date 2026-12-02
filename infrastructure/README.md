# Infrastructure — local-dev data plane (Docker Compose)

Brings up HOPE's backing services (Postgres, Redis, MinIO, Vault, Temporal, Qdrant, reranker,
optional observability and inference engines) on a workstation with Docker Compose.

Last verified: 2026-11-30 against hope-v2@9454ba2 (`scripts/dev-infra.sh`, both compose files,
root `package.json`; `docker compose config -q` passes for every profile) and
hope-v2-deployment@96ba0be (pointers only).

**Cluster deploys are not here.** Every k8s manifest, the Argo CD config and the cluster runbooks
live in the separate `arca/hope-v2-deployment` repo (start at its `README.md` and
`docs/deployment-runbook.md`). This directory is local dev, image Dockerfiles that CI builds,
and one retired design record.

## Prerequisites

| Tool | Version | Why |
|---|---|---|
| Docker Engine + Compose v2 (Docker Desktop or OrbStack) | any current release; verified with Docker 29.8 / Compose 5.5 | both compose files use top-level `name:`, profiles and `service_completed_successfully` |
| Node.js | `>=22.12.0` (`package.json#engines`) | `pnpm` scripts, Prisma migrate/seed |
| pnpm | `10.34.5` (`package.json#packageManager`; `corepack enable`) | every command below |
| conda + uv | conda env `arcaenv` via `pnpm setup:python` (`:cpu` / `:apple` / `:gpu`) | only for running the Python services, not for the infra |
| NVIDIA GPU + NVIDIA Container Toolkit | — | only for the `inference` profile's vLLM |

## Quick start (fresh clone)

```bash
pnpm install
pnpm setup:dev          # writes .env.dev, starts infra, migrates + seeds, provisions Vault
pnpm stack:dev          # optional: every app service + admin console under one supervisor
pnpm stack:dev:doctor   # read-only health probe of the whole local stack
```

`pnpm setup:dev` (`scripts/dev-setup.sh`) is idempotent. Steps: (0) rebuild `.env.dev` from
`.env.sample`, keeping existing secrets (`scripts/generate-env-file.sh`); (1) `dev-infra.sh up`;
(2) wait for Postgres and Vault; (3) `pnpm db:all`; (4) `refresh-vault-creds.sh` writes the
AppRole `VAULT_ROLE_ID` / `VAULT_SECRET_ID` into `.env.dev`; (5) `setup-dev-vault-db.sh` sets up
the dynamic-DB-credential engine; (6) `vault-seed-secrets.sh` copies `.env.dev` secrets into Vault kv-v2.
Vault details and first-boot errors: [docker/README.md](docker/README.md).

`infrastructure/docker/.env` is **generated** by `scripts/dev-infra.sh` on every run. It holds
only the `${VAR}` names the compose files interpolate, with values from `.env.dev`. Never edit
it and never read it from app code. Application config is `.env.dev`.

## Commands

| Command | Effect |
|---|---|
| `pnpm infra:dev:up` | Core + profiles `vault`, `temporal`, `rag`, then reconciles Vault with `.env.dev` (Vault dev mode is in-memory, so every recreate resets it) |
| `pnpm infra:dev:up:observability` / `pnpm infra:dev:up -- -o` | Adds `prometheus` (Prometheus + Grafana) |
| `pnpm infra:dev:up:inference` / `pnpm infra:dev:up -- -e` | Adds `inference` (vLLM, llama.cpp, TEI embed) |
| `pnpm infra:dev:up -- -m` | Adds `mlflow` |
| `./scripts/dev-infra.sh up --print` | Prints the compose command only |
| `pnpm infra:dev:down` | Stops every profile, plus any leftover containers in the `hope-infra` project; **volumes kept** |
| `pnpm infra:dev:restart` / `:status` / `:logs` | down+up (volumes kept) / `compose ps` / `compose logs -f` |
| `pnpm infra:dev:validate` | Probes the containers (`postgres`/`redis`/`minio` required) plus `pg_isready` and a Redis `PING` |
| `pnpm setup:dev:observability` / `setup:dev:inference` | `setup:dev` with `-o` / `-e` |
| `pnpm stack:dev[:observability\|:inference]`, `stack:dev:down` | Infra up, then the app supervisor (`scripts/dev-stack.sh`); subset: `pnpm stack:dev -- text worker` |
| `pnpm db:all` | **Destructive** reset: `prisma db push --force`, generate, seed, then end orphaned Temporal workflows. To keep data, run `pnpm gen:prisma push --all` and then `pnpm db:seed` |
| `pnpm infra:dev:temporal-hop` | Prints (never runs) the version-hop commands for a leftover Temporal 1.29 DB |

The `gguf` profile is not started by any alias. Start it with
`./scripts/dev-infra.sh up --print`, append `--profile gguf`, and run the result.

## Services

Combined compose project `hope-infra-dev` (`docker-compose.yml` + `docker-compose.dev.yml`), network `hope-network`.

| Service (container) | Image | Host port | Profile | Purpose |
|---|---|---|---|---|
| `postgres` (`hope-postgres`) | `timescale/timescaledb-ha:pg18-all` | 5432 | core | App DB plus Temporal's `temporal` / `temporal_visibility` DBs and MLflow's DB |
| `redis` (`hope-redis`) | `redis:8-alpine` | 6379 | core | Cache and queues. AOF on (`everysec`), RDB off, no volume: data is lost when the container is removed |
| `minio` (`hope-minio`) | `pgsty/silo:RELEASE.2026-09-16T00-00-00Z@sha256:…` (SILO fork, TASK-1029) | 9000 API, 9001 console | core | Object store |
| `minio-setup` (one-shot) | same SILO image (`mc`) | — | core | Buckets and `hope-models` identities, see [docker/minio/README.md](docker/minio/README.md) |
| `qdrant` (`hope-qdrant`) + `qdrant-init` | `qdrant/qdrant:v1.19.0`; init `python:3.11-slim-trixie` | 6333 HTTP, 6334 gRPC | **none** (always starts with the dev file) | Vector store; init creates `knowledge_chunks` |
| `vault` (`hope-vault`) + `vault-init` | `hashicorp/vault:1.21.4` | 8200 | `vault` | Dev-mode Vault (root token `root`); audit log on host `/tmp/hope-vault-audit` |
| `temporal` (`hope-temporal`) + `temporal-admin-tools`, `temporal-create-namespace` | `temporalio/server` / `admin-tools` `1.31.2` | 7233 | `temporal` | Workflow engine for `apps/harness` |
| `temporal-ui` (`hope-temporal-ui`) | `temporalio/ui:2.53.1` | 8233 | `temporal` | Temporal web UI |
| `hope-reranker` | `ghcr.io/huggingface/text-embeddings-inference:cpu-1.9` (arm64: `cpu-arm64-latest`, auto-selected) | 8870 | `rag` | `BAAI/bge-reranker-v2-m3` |
| `prometheus` (`hope-prometheus`) | `prom/prometheus:v3.13.2` | 9090 | `prometheus` / `observability` | Scrapes host-run services |
| `grafana` (`hope-grafana`) | `grafana/grafana:13.1.2` | 3001 | `prometheus` / `observability` | admin/admin, anonymous Viewer |
| `vllm` (`hope-vllm`) | `vllm/vllm-openai:v0.11.0` | 127.0.0.1:8000 only | `inference` | GPU LLM engine (unauthenticated, so loopback only) |
| `llama-cpp` (`hope-llama-cpp`) | `ghcr.io/ggml-org/llama.cpp:server-b9853` | 8080 | `inference` | Serves a pre-staged GGUF from `LLAMA_CPP_MODELS_DIR` |
| `tei-embed` (`hope-tei-embed`) | TEI `cpu-1.9` (arm64 auto) | 8871 | `inference` | `BAAI/bge-m3` embeddings |
| `mlflow` (`hope-mlflow`) + `mlflow-migrate` | `ghcr.io/mlflow/mlflow:v3.15.2-full` | 5000 | `mlflow` | Model registry |
| `gguf-server`, `gguf-embed` | llama.cpp `server-b9853` | 8872, 8873 | `gguf` | GGUF chat / embedding servers |

Host ports can be overridden through the `*_PORT` variables in `.env.dev` (for example
`POSTGRES_PORT`, `TEMPORAL_UI_PORT`, `GRAFANA_PORT`).

### Resetting one service

| Data | Lives in | Reset |
|---|---|---|
| Postgres | volume `hope-postgres-data-pg18` | `pnpm db:all` (schema + seed); full wipe: `pnpm infra:dev:down && docker volume rm hope-postgres-data-pg18` |
| Qdrant / Grafana / Prometheus / reranker / vLLM / TEI caches | volumes `hope-infra-dev_<name>` | `docker volume rm hope-infra-dev_qdrant-data` (etc.) after `infra:dev:down` |
| Vault | in-memory (dev mode) | any recreate resets it; `pnpm infra:dev:up` re-seeds it from `.env.dev` |
| Redis | container filesystem | recreate the container |
| MinIO | container filesystem (no volume) | recreate the container; `minio-setup` re-runs on every `up` |

## Test infrastructure

The test stack is a separate, throwaway compose file, `tests/docker-compose.test.yml` (tmpfs).
It uses its own ports so it can run next to dev: Postgres 5433, Redis 6380, MinIO 9002/9003,
Qdrant 6335/6336, Vault 8201, Temporal 7333. Commands: `pnpm setup:test` (writes `.env.test`,
starts infra, resets the DB, provisions Vault), `pnpm infra:test:up` / `:status` / `:validate` / `:logs`,
`pnpm infra:test:down` (**removes volumes**), and `pnpm test:db:reset`. Details:
[tests/README.md](../tests/README.md).

## Observability (optional, off by default)

`pnpm infra:dev:up:observability` starts Prometheus and Grafana. Prometheus
(`docker/configs/prometheus/prometheus.yml`) scrapes the services that run on the host through
`host.docker.internal`: api 8868, stt 8861, text 8862, guardrail 8863, nlp 8864, tts 8865 and
harness 8866, plus `temporal:9090`. It loads rules from `docker/configs/prometheus/rules/`.
Grafana gets its datasources from `docker/configs/grafana/provisioning/` and its dashboards from
[grafana/dashboards/](grafana/dashboards/) (12 JSON files). The separate
`grafana/provisioning/` set is used only by the standalone `apps/text/docker-compose.yml` stack.
There is no local Loki or Tempo, and logs go to stdout. Services never need this profile in order to start.

## GPU and inference (optional)

- `inference` profile: vLLM needs an NVIDIA runtime (the script warns when it finds none), and
  llama.cpp needs a GGUF staged under `LLAMA_CPP_MODELS_DIR`. Staging and smoke tests:
  [docs/operations/inference/README.md](../docs/operations/inference/README.md).
- LM Studio on the host is the default local LLM engine. `pnpm stack:dev` loads the model
  through the `lms` CLI when it is installed.
- Images built **by CI only** (none of them runs in local compose):
  [docker/lmstudio/](docker/lmstudio/README.md) (`hope-lmstudio`), `docker/vllm/` (vLLM with the
  GGUF plugin), `docker/torch-cu128/` (`hope-torch-cu128` GPU base),
  [gpu-process-exporter/](gpu-process-exporter/README.md), and `docker/qdrant-init/` (the
  cluster's Qdrant init Job). `docker/python-base/` (`hope-python-base`) is the base image for
  every Python service image.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `WARNING: .env.dev not found` from `dev-infra.sh` | Run `pnpm setup:dev` |
| A port is already allocated | Find the process with `lsof -nP -iTCP:<port> -sTCP:LISTEN`, or set `<SVC>_PORT` in `.env.dev` |
| `hope-temporal` fails on an old 1.29 auto-setup DB | `pnpm infra:dev:temporal-hop`, then follow the printed steps (never drop the Temporal DBs) |
| Services get 401 errors between each other after a Docker restart | Vault was reset. Run `pnpm infra:dev:up` (it reconciles) or `pnpm setup:dev` |
| A workflow dispatch fails with "bucket does not exist" | `minio-setup` did not finish: `docker logs hope-minio-setup`, then `pnpm infra:dev:up` |
| `infra:dev:down` exits 1 and lists containers | They are orphans from an older project: `docker rm -f <name>` |
| Vault / API boot errors | See the first-boot table in [docker/README.md](docker/README.md) |

## Layout

| Path | Purpose |
|---|---|
| [docker/](docker/README.md) | Compose files, Vault/Temporal/Prometheus/Grafana configs, Qdrant init script, image Dockerfiles |
| [docker/minio/](docker/minio/README.md) | Bucket set and `hope-models` IAM policies used by `minio-setup` |
| [grafana/](grafana/dashboards/) | Dashboard JSONs (mounted by dev Grafana) and the standalone `provisioning/` |
| [gpu-process-exporter/](gpu-process-exporter/README.md) | Per-process GPU memory exporter image |
| [single-deployment/](single-deployment/README.md) | **Retired** Vault HA design record (TASK-833). Nothing in it can be deployed |
| [SECURITY_DEPLOYMENT_GUIDE.md](SECURITY_DEPLOYMENT_GUIDE.md) | Pointer: local-dev encryption posture and where the production material lives |

## Related

- [scripts/README.md](../scripts/README.md): every script and its pnpm alias
- [docs/operations/vault/README.md](../docs/operations/vault/README.md): Vault model and operations
- `.claude/rules/09-infrastructure-devops.md`: configuration tiers, cluster topology, CI gates
