# infrastructure/docker — compose files, dev Vault bootstrap, image Dockerfiles

The local-dev compose stacks and their configuration. This file covers the details behind them:
the Vault and secrets setup, first-boot errors, and what each subdirectory holds. Bring-up
commands, the service and port table and the reset steps are in [../README.md](../README.md).

Last verified: 2026-11-30 against hope-v2@9454ba2.

## Layout

| Path | Purpose |
|---|---|
| `docker-compose.yml` | Core (project `hope-infra`): Postgres, Redis, MinIO (SILO `pgsty/silo`, digest-pinned) + `minio-setup` |
| `docker-compose.dev.yml` | Extensions (project `hope-infra-dev`), profile-gated: `vault`, `temporal`, `rag`, `prometheus`/`observability`, `inference`, `mlflow`, `gguf`. Qdrant + `qdrant-init` have no profile. Always pass both `-f` files: `temporal` depends on core `postgres` |
| `.env` | **Generated** by `scripts/dev-infra.sh` (compose interpolation only). Gitignored. Never edit it |
| `configs/vault/` | `dev-init.sh` (dev `vault-init` sidecar), `test-init.sh` (test stack), `policies/*.hcl` (+ `policies/k8s/` per-service set) |
| `configs/temporal/` | Dynamic config `development-sql.yaml`; `scripts/` for schema setup + namespace creation |
| `configs/prometheus/` | `prometheus.yml` scrape config + `rules/harness-temporal.rules.yml` |
| `configs/grafana/provisioning/` | Dev Grafana datasources (`hope-prometheus`, `hope-postgres`) + dashboard provider pointing at `../grafana/dashboards` |
| `scripts/init-qdrant-collections.py` | Creates `knowledge_chunks` (named dense + sparse vectors; keyword payload indexes on `tenant_id`, `knowledge_document_id`, `status`, `chunk_id`). Mounted into the dev and test `qdrant-init` containers |
| `minio/` | IAM policy JSONs mounted by `minio-setup`, see [minio/README.md](minio/README.md) |
| `python-base/` | `hope-python-base` (Python 3.11 + uv + non-root `hope`), the base image for every Python service image |
| `torch-cu128/` | `hope-torch-cu128`: the GPU base image (torch + CUDA wheels in one shared layer, TASK-1190) |
| `qdrant-init/` | Image that bakes the init script in, for the cluster's Qdrant init Job. Local dev does not use it |
| `vllm/` | vLLM image with the out-of-tree GGUF plugin (CI job in `.gitlab/ci/build.yml`). The dev `inference` profile runs upstream `vllm/vllm-openai:v0.11.0` instead |
| `lmstudio/` | `hope-lmstudio` GPU serving image, built by CI only, see [lmstudio/README.md](lmstudio/README.md) |

## Secrets provider and Vault

- `.env.sample` sets `SECRETS_PROVIDER=vault` and `PG_DYNAMIC_CREDS=false`. The API logs in to
  Vault with AppRole and warms its cache from `secret/hope/*`. To have the API mint a
  short-lived Postgres user from Vault's database engine, set `PG_DYNAMIC_CREDS=true`.
- To run with no Vault at all, set `SECRETS_PROVIDER=env` in `.env.dev`. Secrets then come from
  `.env.dev`, the static `DATABASE_URL` is used, and the Vault containers can stay down.
- Dev Vault runs in **dev mode, so its storage is in memory**. Each recreate of `hope-vault`
  wipes kv-v2 back to the placeholders that `dev-init.sh` seeds and mints a new AppRole
  `role_id`. `pnpm infra:dev:up` therefore always runs `refresh-vault-creds.sh` and
  `vault-seed-secrets.sh --env-file .env.dev` once Vault is ready. `dev-setup.sh` runs them
  itself and skips that step with `SKIP_VAULT_RECONCILE=1`.

The `vault-init` sidecar provisions:

- kv-v2 at `secret/`, with `secret/hope/*` placeholders, later overwritten from `.env.dev`.
- transit at `transit/`, used for envelope encryption of `GlobalSetting` rows.
- database at `database/` for dynamic Postgres credentials. Its first connection test fails
  because no migrations exist yet. `setup-dev-vault-db.sh` applies the config again once the
  DB and roles exist.
- A file audit device at `/vault/audit/vault-audit.log`, bind-mounted to the host at
  `/tmp/hope-vault-audit`. The API's `VaultRotationWorker` tails the file named by
  `VAULT_AUDIT_LOG_PATH` and does nothing when that is unset. To receive rotation events locally,
  point it at `/tmp/hope-vault-audit/vault-audit.log`.
- The `hope-app` policy and AppRole.

| Helper | Does | Re-run when |
|---|---|---|
| `scripts/refresh-vault-creds.sh` | Writes `VAULT_ROLE_ID` and a fresh **raw, reusable** `VAULT_SECRET_ID` into `.env.dev`, and blanks `VAULT_WRAPPED_SECRET_ID` | `pnpm infra:dev:up` already runs it on every up |
| `scripts/setup-dev-vault-db.sh` | Creates the `vault_admin` and `hope_app_template` PG roles, points the DB engine at `hope`, and smoke-tests issuing a credential | After a volume reset or a schema re-create, and only when `PG_DYNAMIC_CREDS=true` |
| `scripts/vault-seed-secrets.sh` | Copies `.env.dev` into kv-v2. The key list comes from the built `vault-kv` settings descriptors | `infra:dev:up` already runs it |

**Dev vs prod credential shape.** A response-wrapped `secret_id` (`VAULT_WRAPPED_SECRET_ID`) can
be used once, so a second boot fails with `wrapping token is not valid`. That suits production,
where a pod gets a fresh one each time, but it breaks `nest start --watch`. Dev therefore uses
the raw `VAULT_SECRET_ID` (about 30-day TTL, unlimited uses). When both are set, the wrapped one wins.

## First-boot errors (in the order they surface)

`pnpm setup:dev` performs every fix below idempotently. A clean API boot logs
`Vault AppRole login successful` and then `Nest application successfully started`. Check it with
`curl -s http://localhost:8868/api/v1/health`.

| Symptom | Cause | Fix |
|---|---|---|
| `VAULT_ROLE_ID (or VAULT_ROLE_ID_FILE) is required when SECRETS_PROVIDER=vault` | AppRole creds are blank in `.env.dev` | `./scripts/refresh-vault-creds.sh` (needs `hope-vault` running) |
| `failed to find entry for connection with name: "hope-main"` | `PG_DYNAMIC_CREDS=true` but the DB engine has no connection yet | `./scripts/setup-dev-vault-db.sh` |
| `setup-dev-vault-db.sh` reports `schema 'core' not found` | The DB was never migrated | `pnpm gen:prisma push --all && pnpm db:seed`, then run it again |
| Port 8868 or inspector port 9229 already in use | A stale `nest start --watch` | `lsof -nP -iTCP:8868 -iTCP:9229 -sTCP:LISTEN`, kill the PID |
| `wrapping token is not valid` on the second boot | `VAULT_WRAPPED_SECRET_ID` is set in dev | Blank it; `refresh-vault-creds.sh` does that |

## Observability exporters

Services may expose `/metrics`, but none of them may need an observability backend to start.

| Service | Enable OTLP export |
|---|---|
| API gateway | `OTEL_EXPORTER_OTLP_ENDPOINT`. Kill switch: `OTEL_SDK_DISABLED=true` |
| Python services | `OTEL_EXPORTER_OTLP_ENDPOINT`. Its presence is the enable signal. The old `*_OTEL_ENABLED` flags only act as an OFF veto now ([deprecation register](../../docs/operations/deprecation-register.md)) |

The local profile is Prometheus and Grafana only, with no Loki or Tempo
([logs runbook](../../docs/operations/observability/logs-runbook.md)). Without that profile,
the admin console's metrics tiles show em-dashes.

## Gotchas

- **`minio-setup`'s entrypoint must stay a literal `|` block.** In a folded `>` block the first
  `#` comments out the rest of the script, and that once silently stopped buckets from being
  created. Inside that block, never use a double quote, and never write a bare `${...}` in a
  comment (compose interpolates it).
- **`pnpm db:all` resets the DB.** To keep data, run `pnpm gen:prisma push --all` and then `pnpm db:seed`.
- **API image (`apps/api/Dockerfile`).** It runs on glibc (`node:24-bookworm-slim`) so that
  `sharp` (a dependency of `@arcaai/applications`) loads its prebuilt binary. The hand-maintained
  `COPY …/package.json` list must name every workspace package needed at runtime, or
  `pnpm install --prod` fails outright. `**/*.tsbuildinfo` is excluded in `.dockerignore`.

## Related

- [../README.md](../README.md): bring-up, services, ports, reset, test infra
- [../../docs/operations/vault/README.md](../../docs/operations/vault/README.md): Vault operator runbook
- [../../docs/operations/inference/README.md](../../docs/operations/inference/README.md): `inference` profile staging
