# Local development

Purpose: set up and run the `hope-v2` monorepo on a workstation: prerequisites, first-checkout bootstrap, environment files, local Docker infra, starting the apps, verifying a first workflow,
resets and troubleshooting. Not cluster deployment (that is `hope-v2-deployment`).
Last verified: 2026-11-30 against hope-v2@dev-2.3 (root `package.json`, `scripts/dev-{setup,infra,stack,service,doctor}.sh`, `scripts/setup-python-env.sh`, `infrastructure/docker/docker-compose*.yml`); nothing was started or reset for this review.
See also: [development-guide.md](development-guide.md) · [implementation-and-development.md](implementation-and-development.md) · [`infrastructure/README.md`](../../infrastructure/README.md) · [testing/environment-setup.md](testing/environment-setup.md)

Contents: [Choose a workflow](#choose-a-workflow) · [What you need](#what-you-need) · [First checkout](#first-checkout-setup) · [Python environment](#python-environment) · [Environment files](#environment-files-and-configuration) ·
[Infra and database](#bring-up-development-infrastructure-and-database) · [Start the apps](#start-the-applications) · [Admin console](#admin-console) · [First workflow](#verify-the-first-useful-workflow) · [Daily work](#routine-development-and-database-changes) ·
[Troubleshooting](#troubleshooting) · [Reset](#clean-up-and-reset-choices)

## Choose a workflow

| Situation | Workflow | Data effect |
|---|---|---|
| Fresh disposable workstation DB | Install dependencies, then `pnpm setup:dev` | Resets and seeds the application DB |
| Daily work with existing data | `pnpm infra:dev:up`, then `pnpm stack:dev` or selected services | No intentional schema or data reset |
| Schema authoring | Throwaway ledger-backed database ([migration authoring](implementation-and-development.md#43-migration-authoring)) | Isolated from the daily dev DB |
| Automated integration/E2E tests | `pnpm setup:test`, test apps and selected suites ([testing](testing/README.md)) | Disposable test DB can be reset |

## What you need

HOPE is a pnpm/Turborepo monorepo. Root [`package.json`](../../package.json) is authoritative for the Node floor (`engines.node`) and the pinned pnpm (`packageManager`); Corepack provides it. The workspace globs are in
[`pnpm-workspace.yaml`](../../pnpm-workspace.yaml). Six Python capability services and the shared Python packages share the root `uv.lock`; `apps/vllm` has its own lockfile and is not a root uv workspace member.
There is no `.nvmrc`.

- Git and a checkout of this repository.
- Node.js (at least the `engines.node` version) and Corepack.
- Docker Desktop / Docker Engine with Compose v2, running and able to pull images.
- Miniforge/Conda if you run Python services, Python tests or Python tooling (the setup script creates the shared env `arcaenv`, Python 3.11).
- Bash and zsh (`scripts/setup-python-env.sh` uses zsh; install it on Linux), `curl`, `nc`, `lsof`, OpenSSL. macOS and Linux are the intended environments.
- A local LLM engine for the default Text path: LM Studio on :1234 (or Ollama on :11434). `pnpm stack:dev:doctor` treats LM Studio as required; with another provider configured, read that one probe in context.
- Disk for Docker images, Node dependencies and optional ML models. GPU inference needs suitable hardware and is not part of the default setup.

```bash
node --version; pnpm --version; docker version; docker compose version; conda --version; zsh --version
```

## First checkout setup

Run from the repository root.

```bash
pnpm setup:node        # alias of pnpm install; does not start Docker or configure Python
./scripts/generate-env-file.sh .env.dev dev   # before generating Prisma clients, so DATABASE_URL resolves
pnpm db:generate
```

The env generator does not start infra or reset a database. It regenerates non-secret settings from `.env.sample` on every run, carrying existing secrets forward and generating missing local secrets, so preserve
intentional non-secret overrides before rerunning it. Leave `FRESH_SECRETS` unset unless you mean to rotate credentials. `setup:dev` runs the generator again.

There are no git hooks (nothing runs on commit). Secret scanning is the CI job `scan-gitleaks`; run `./scripts/gitleaks-precommit.sh` by hand for the same check.

### Short path from a fresh clone

```bash
pnpm install
pnpm setup:python      # shared conda env arcaenv
pnpm setup:dev         # .env.dev + Docker infra + database + Vault, in one command (resets the dev DB)
pnpm stack:dev         # every application service in the foreground
pnpm stack:dev:doctor  # second terminal; expect "All required checks passed"
```

## Python environment

One shared conda env, `arcaenv`, serves all Python services.

```bash
pnpm setup:python          # CPU default, no ML extras
pnpm setup:python:cpu      # light CPU-only
pnpm setup:python:apple    # Apple Silicon (MPS extras)
pnpm setup:python:gpu      # NVIDIA CUDA
pnpm setup:python:check    # verify prerequisites only, install nothing
pnpm setup:python:rebuild  # recreate from scratch
pnpm stt:setup:cpu         # one service's dependencies (every service has :setup, :setup:cpu|:apple|:gpu)
```

Special cases in the installer: STT gets `ml` / `ml-gpu` extras for Apple / NVIDIA, TTS gets its local Kokoro/torch extras only with `--apple` or `--gpu`, Harness includes `eval`, `rag` and `guardrails` test extras
(its tests import them during collection), and on macOS bundled OpenMP libraries are deduplicated. After changing a service's `pyproject.toml`, run `uv lock` at the repo root, then `pnpm setup:python`.

## Environment files and configuration

| File | Purpose | Handling |
|---|---|---|
| `.env.sample` | Tracked, generated, placeholder-only template | Source for the generators; never hand-edit (see [adding a variable](implementation-and-development.md#environment-loading)) |
| `.env.dev` | Development runtime config | Gitignored; regenerated from the sample, secrets preserved, non-secret settings reset |
| `.env.test` | Isolated test runtime config | Gitignored; generated by `pnpm setup:test` |
| `.env.production` | Name in the loader's map only | No file is ever read in production |
| `infrastructure/docker/.env` | Docker Compose interpolation input only | Generated by `scripts/dev-infra.sh`; never hand-edit, never read from app code |
| root `.env` | Not a config source | There is no `.env` fallback; do not create one |

The contract is owned by [`00-project-context.md`](../../.claude/rules/00-project-context.md#environment-files-task-558) and implemented in
[`env-file-resolution.ts`](../../packages/applications/src/common/env/env-file-resolution.ts) (Python: [`hope_env`](../../packages/py-env/src/hope_env/__init__.py)): `NODE_ENV` selects one file, host env > env file > schema default,
and with `CI` set or `NODE_ENV=production` no file is read. The full variable reference is [`environment-configuration-reference.md`](../architecture/environment-configuration-reference.md).

The dev template defaults to Vault as the secrets provider; `pnpm setup:dev` starts Vault, mints AppRole credentials into `.env.dev`, provisions the DB role and reconciles Vault KV with `.env.dev`. Keep local credentials private:
when debugging, report key names and whether they are set, never values. Only bootstrap transport settings belong in env; model, provider and other operational settings are control-plane config
([configuration tiers](../../.claude/rules/09-infrastructure-devops.md#configuration-tiers-task-558--where-a-setting-belongs)).

## Bring up development infrastructure and database

`pnpm setup:dev` ([`scripts/dev-setup.sh`](../../scripts/dev-setup.sh)) is the one-command bootstrap; variants `pnpm setup:dev:observability` (adds Prometheus and Grafana) and `pnpm setup:dev:inference` (adds vLLM, llama.cpp, TEI embed).
Its steps: (0) `.env.dev` from the sample, (1) Docker infra: core plus the `vault`, `temporal` and `rag` profiles, (2) wait for Postgres and Vault (including the AppRole bootstrap), (3) `NODE_ENV=development RUN_SEED=all pnpm db:all`,
(4) refresh the reusable Vault AppRole secret id (`scripts/refresh-vault-creds.sh`), (5) wire Vault's dynamic-DB engine (`scripts/setup-dev-vault-db.sh`), (6) build the settings registry and reconcile Vault KV with `.env.dev`
(`scripts/vault-seed-secrets.sh`).

**Database safety.** `pnpm setup:dev` runs `pnpm db:all`, which does `prisma db push --force-reset --accept-data-loss`, regenerates clients and seeds, then terminates the Temporal workflows the reset orphaned. It is a destructive reset of
the `hope` application database each run. Use it only on a fresh or disposable DB. For a non-resetting schema push:

```bash
NODE_ENV=development pnpm gen:prisma push --all
pnpm db:generate
NODE_ENV=development RUN_SEED=all pnpm db:seed   # only if you want the full local fixture set
```

The seed runner defaults to no seed; `RUN_SEED=all` requires explicit `NODE_ENV=development` or `test` (`setup:dev` supplies both). Command reference and migration rules: [development-guide.md](development-guide.md#database-workflows).

### Vault modes

The normal path is Vault-backed (`SECRETS_PROVIDER=vault`). Dynamic Postgres credentials are separately opt-in (`PG_DYNAMIC_CREDS=true`). To skip Vault, set `SECRETS_PROVIDER=env` in `.env.dev` and use the static
`DATABASE_URL`; do not mix dynamic DB credentials with env-only mode. Repair scripts:

```bash
./scripts/refresh-vault-creds.sh                          # after Vault container/volume recreation (the raw dev secret_id lasts about 30 days)
./scripts/setup-dev-vault-db.sh                           # after a DB or schema reset, if dynamic credentials are enabled; needs hope-postgres, hope-vault and the core schema
./scripts/vault-seed-secrets.sh --env-file .env.dev
```

### Docker infrastructure

Compose files, profiles, ports and container details are owned by [`infrastructure/README.md`](../../infrastructure/README.md) (and `infrastructure/docker/README.md`); ports by
[`00-project-context.md`](../../.claude/rules/00-project-context.md#ports). The base tier is Postgres, Redis, MinIO (SILO), Qdrant (unprofiled), Vault, Temporal (+ UI) and the TEI reranker. Init containers such as `minio-setup`
exit 0 by design; local Grafana keeps dev-convenience auth.

```bash
pnpm infra:dev:up                  # base tier
pnpm infra:dev:up:observability    # + Prometheus / Grafana     (flags also work inline: pnpm infra:dev:up -- -o -e)
pnpm infra:dev:up:inference        # + vLLM, llama.cpp, TEI embed (may need an NVIDIA GPU; Apple Silicon gets ARM CPU images for TEI)
pnpm infra:dev:status | :validate | :logs
pnpm infra:dev:restart             # down then up, keeping volumes
pnpm infra:dev:down                # all known profiles, keeping volumes
```

`scripts/dev-infra.sh` is the only dev-infra entrypoint. Other profiles (`mlflow`, `gguf`) are not in the root aliases; see `infrastructure/docker/README.md`. Do not add `-v` casually: removing volumes destroys local database and
service state, and after a Vault volume reset you must rerun AppRole refresh and the dynamic-DB bootstrap.

## Start the applications

```bash
pnpm stack:dev                         # supervisor: ensures base infra, starts apps, tails logs; Ctrl-C stops what it started
pnpm stack:dev -- api admin            # subset; any of: api stt stt-worker text guardrail nlp harness worker checkpoint-worker admin tts
pnpm stack:dev:observability | stack:dev:inference
pnpm stack:dev:down                    # stop orphans left by a killed supervisor (pidfile-based)
DRY_RUN=1 pnpm stack:dev               # print the launch plan only
```

The default set ([`dev-stack.sh`](../../scripts/dev-stack.sh) `DEFAULT_SERVICES`) is api, stt, stt-worker, text, guardrail, nlp, harness, the harness Temporal worker, the checkpoint worker and the admin console; `tts` is available but not default.
The supervisor refuses to start over a bound port and refuses a second harness Temporal worker (two consumers on one task queue); multiple `stt-worker` consumers are legitimate. Docker infra stays up after Ctrl-C. Logs are also written
per service under `~/.local/state/hope-dev/logs` (`HOPE_DEV_LOG_DIR` overrides).

Per-service commands (one terminal each; Python services run in `arcaenv` via [`dev-service.sh`](../../scripts/dev-service.sh) and bind `127.0.0.1` unless you export `HOST=0.0.0.0`):

| Command | Starts | Notes |
|---|---|---|
| `pnpm api:dev` / `api:dev:watch` | API gateway | watch mode rebuilds across the api and applications packages |
| `pnpm stt:dev`, `pnpm stt:worker:dev` | STT, STT Dramatiq batch worker | no reload by default (protects the model warm-up); the worker has no port and without it batch jobs stay queued |
| `pnpm text:dev`, `pnpm nlp:dev`, `pnpm guardrail:dev`, `pnpm tts:dev` | Text, NLP, Guardrail, TTS | `pnpm <svc>:dev:watch` for scoped reload |
| `pnpm harness:dev`, `pnpm worker:dev` | Harness API, harness Temporal worker | the API boots even when Temporal is down; the worker hard-requires it |
| `pnpm admin:dev` | Admin console (Next.js, 5176) | `pnpm admin:start` serves a built console on 3000 |
| `pnpm vllm:dev` | vLLM ASR shell (8867) | its readiness reports 503 on macOS (the engine is Linux/CUDA only); never install vLLM into `arcaenv`; see [`apps/vllm/README.md`](../../apps/vllm/README.md); `HOPE_VLLM_PORT` overrides the port |
| `pnpm publisher:dev`, `pnpm checkpoint:dev` | model-publisher and checkpoint Node workers | not HTTP apps; the checkpoint worker is in the default stack |
| `pnpm ui:dev` / `ui:storybook`, `pnpm sdk:dev`, `pnpm sdk-node:dev` | UI build watch / Storybook, SDK watch builds | component and SDK work |

Helpers: `./scripts/dev-service.sh <svc> --print` shows the resolved env and command a Python server would run; `pnpm gen:token` (dev JWT), `pnpm gen:api-key`, `pnpm db:studio`; `pnpm clean`, `clean:build`, `clean:cache`, `clean:deps`,
`clean:all` (last resort, then `pnpm install`).

Health: `pnpm stack:dev:doctor` is the authoritative read-only probe (infra, LM Studio, every service health URL, Text provider registration, the harness worker process, the STT API-key preflight; required checks are Postgres, Redis,
Temporal, LM Studio and the main services, the rest are reported as optional). Individual endpoints are `/api/v1/health` on each service (Guardrail also answers `/api/health`); workers have no HTTP endpoint.

## Admin console

Open `http://localhost:5176` after `pnpm admin:dev` or `pnpm stack:dev`. `API_URL` is the server-to-gateway address, `NEXT_PUBLIC_API_HOST` the browser-reachable gateway origin for streaming, and `ADMIN_SESSION_SECRET` must be at
least 32 characters; never put a server secret in a `NEXT_PUBLIC_*` variable. Details: [`apps/admin-console/README.md`](../../apps/admin-console/README.md); sign-in and tasks:
[admin-console user guide](../guides/admin-console-user-guide.md). A full demo seed includes `super_admin`, `tenant_admin` and clinician accounts; read the active credential policy in the
[user seed](../../packages/database/src/prisma/db_main/seed/91-user.ts) rather than trusting an old documented password. Use a platform account for cross-tenant setup, a tenant account for tenant administration and a clinician for the Playground.

## Verify the first useful workflow

An open port is only the first check. Use synthetic patient data.

1. Run `pnpm stack:dev:doctor`. The public gateway health endpoint is `/api/v1/health`; Swagger is at `http://localhost:8868/api/v1/docs` outside production; gateway metrics at `/metrics`.
2. Sign in to the console and confirm the user and working tenant. A platform administrator must choose a working customer tenant for tenant-scoped screens; Global is a customer playground, not SYSTEM.
3. Confirm the tenant has a department, clinician identity, published context schema, published task agents, a governing workflow and an assignment. Seed rows alone do not prove their models are installed or providers keyed.
4. In the AI configuration screens, verify the provider connection and model are usable (cloud credentials through the owning connection, or a reachable local backend). A missing provider or model is a configuration failure; restarting cannot repair it.
5. Confirm consent for the synthetic patient and that the tenant is not locked; use an exact allowed origin for browser-integration tests.
6. Open Playground, Consultation Scribe with a test patient and department, allow microphone access (localhost or HTTPS), record a short sample, stop, and wait for the final transcript and note. Verify the note contents, not a success toast.
7. For batch ASR confirm the STT worker runs; for notes and workflows confirm the harness Temporal worker runs. A healthy FastAPI process does not prove either consumer exists.
8. Stop and restart with the daily startup; the same local data must remain with no bootstrap or reset.

For an SDK integration, validate credentials, scopes, tenant binding and completion handling per [implementation-and-development.md](implementation-and-development.md#9-sdk-integration) before adding audio capture.

## Routine development and database changes

Daily startup does not repeat the bootstrap: `pnpm infra:dev:up`, then `pnpm stack:dev -- api admin` (or the full stack). The doctor expects more services than a small subset and treats LM Studio on :1234 as required; interpret that probe in
context when you use another provider.

The daily dev database is schema-push managed and has no migration ledger: never run `pnpm db:migrate` against it to author migrations, and do not treat `pnpm db:migrate:status` there as proof it is broken. Author migrations against a
throwaway ledger-backed database ([recipe](implementation-and-development.md#43-migration-authoring), [`02-database-prisma.md`](../../.claude/rules/02-database-prisma.md)). `pnpm db:push` may still propose data loss for a destructive schema
edit: review it rather than adding a force flag. `pnpm db:migrate:reset`, `db:push:force`, `db:all` and `test:db:reset` are destructive; confirm the target first. Tests and the isolated test stack: [testing/README.md](testing/README.md).

## Troubleshooting

Run `pnpm stack:dev:doctor` first; it names what to start or fix.

| Symptom | Cause and fix |
|---|---|
| Setup says a prerequisite is missing | Run the read-only checks (`pnpm setup:python:check`, `pnpm infra:dev:status`, `pnpm infra:dev:validate`); ensure Docker and Compose v2 run. Conda is not needed for TypeScript-only work |
| `stack:dev` refuses to start ("port already bound"), or API boot fails to bind 8868 / inspector 9229 | A stale watcher or another stack holds the port. `pnpm stack:dev:down` stops recorded orphans; otherwise `lsof -nP -iTCP:8868 -sTCP:LISTEN` and inspect the owner before stopping it |
| `conda environment 'arcaenv' not found` | `pnpm setup:python` (`:apple` / `:gpu`); activate with `conda activate arcaenv` or let scripts use `conda run -n arcaenv` |
| Doctor FAILs `docker:hope-temporal`; harness worker exits | Infra is not on the base tier: use `pnpm infra:dev:up` rather than starting compose by hand |
| API boot: `VAULT_ROLE_ID ... is required when SECRETS_PROVIDER=vault` | Fresh clone or recreated dev Vault (dev Vault state is in-memory). `./scripts/refresh-vault-creds.sh`. Do not rerun `setup:dev` as a credential repair: it resets the app DB |
| API boot: `failed to find entry for connection with name: "hope-main"`, or no dynamic Postgres credentials | Vault's DB engine is not wired: `./scripts/setup-dev-vault-db.sh` (needs the schema applied; only relevant if `PG_DYNAMIC_CREDS=true`) |
| API boot: `wrapping token is not valid` on the second start | `VAULT_WRAPPED_SECRET_ID` (single-use, production shape) is set in dev. Blank it, use the reusable `VAULT_SECRET_ID`, and re-run `refresh-vault-creds.sh` |
| Prisma client unresolved or types drift after pulling schema changes | `pnpm db:generate`, then rebuild |
| Services fail because the database is empty | `pnpm db:seed` is a no-op unless `RUN_SEED` is set. Brand-new disposable DB: `pnpm setup:dev`. Data to preserve: use the non-resetting push above and pick a seed mode deliberately |
| Ran `pnpm db:all` and lost data | Expected: it force-resets the schema. Non-destructive path: `pnpm db:push && pnpm db:seed` |
| Text is up but every generate 404s; no live summary | Text has no LLM provider registered: start it via `pnpm text:dev` and serve a model in LM Studio on :1234, or configure another provider connection |
| STT internal calls return 401 | `API_GATEWAY_KEY` is missing or a placeholder: `./scripts/dev-service.sh --check-stt-key`, then set a real key or `pnpm gen:api-key` |
| STT first start takes very long | Model downloads and a multi-GB warm-up on first boot (set `HUGGINGFACE_TOKEN` if rate-limited); this is why `stt:dev` runs without reload |
| STT batch requests stay queued | Start `pnpm stt:worker:dev` or include it in `stack:dev`; its absence does not stop the API accepting jobs |
| A `gen:*` command asks for a typed confirmation or refuses on a dirty tree | `scripts/gen-guard.sh` protects you from `gen:mapper` (destructive) and `gen:repository` (broken); do not force past it |
| A new env var works locally but not in another service or CI | It never reached the generated artifacts: declare it at its source and run `pnpm env:sync` ([how](implementation-and-development.md#environment-loading)) |
| A service is marked down in the Admin Console | The console shows the gateway's probe: check the process output, the doctor and the port. A worker has no health endpoint |
| `pnpm test:e2e` fails auth or returns 429 on login | `/auth/login` is throttled per source IP and every Playwright worker shares the counter; restart the test API (`pnpm test:up:api`) between fast re-runs |

## Clean up and reset choices

```bash
pnpm stack:dev:down && pnpm infra:dev:down     # normal stop, volumes preserved
pnpm infra:dev:restart                         # restart infra, volumes preserved
pnpm setup:node:rebuild                        # broken JS install: drops node_modules, reinstalls, regenerates Prisma (destructive to local installs and lockfile)
pnpm setup:python:rebuild                      # recreate the conda env
```

These rebuilds are for a broken local setup, not daily use. Volume deletion (Docker `down -v`) is a separate, more destructive choice that erases local databases and service state.
