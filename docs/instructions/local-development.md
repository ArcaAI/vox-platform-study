# Local development

> This guide is based on the checked-in scripts and manifests as of 2026-10-19. It describes local development for the `hope-v2` monorepo, not cluster deployment.

Companion guides: [implementation and development](./implementation-and-development.md),
[admin-console user guide](./admin-console-user-guide.md), and [instruction index](./README.md).

**Choose your workflow before running commands:**

| Situation                       | Workflow                                                        | Data effect                                          |
| ------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------- |
| Fresh disposable workstation DB | Install dependencies, then `pnpm setup:dev`                     | Resets and seeds the application DB                  |
| Daily work with existing data   | `pnpm infra:dev:up`, then `pnpm stack:dev` or selected services | No intentional schema/data reset                     |
| Schema authoring                | Throwaway ledger-backed database; see developer guide           | Migration verification is isolated from daily dev DB |
| Automated integration/E2E tests | `pnpm setup:test`, test apps and selected suites                | Disposable test DB can be reset                      |

## What you need

HOPE is a pnpm/Turborepo monorepo. The checked-in root manifest requires Node.js `>=22.12.0` and pins pnpm `10.34.5` in `package.json#packageManager`. `pnpm-workspace.yaml` includes `apps/*`, `packages/*`, and the Vox examples. Six Python capability services and six shared Python packages share the root `uv.lock`. The seventh app, `apps/vllm`, has a separate lockfile and is not a root uv workspace member. The supported local setup script creates a conda environment named `arcaenv` with Python 3.11.

Install these before bootstrapping:

- Git and a checkout of this repository.
- Node.js 22.12 or newer and Corepack (or an equivalent way to use the pinned pnpm version).
- Docker Desktop / Docker Engine with Docker Compose v2, running and able to pull images.
- Miniforge/Conda if you will run Python services, Python tests, or Python tooling.
- Bash and zsh: most operational wrappers use Bash, while `scripts/setup-python-env.sh` explicitly uses zsh. Install zsh on Linux before Python setup. macOS and Linux are the intended environments.
- Command-line tools used by the wrappers: `curl`, `nc` (netcat), `lsof`, and standard Unix utilities. OpenSSL is used for generating local secrets.
- Enough disk for Docker images, Node dependencies, and optional ML models. GPU inference requires suitable host hardware and drivers and is not part of the default setup.

Check the tools from the repository root:

```bash
node --version
pnpm --version
docker version
docker compose version
conda --version   # required for Python services, optional for TS-only work
zsh --version
command -v curl nc lsof
```

The `package.json` version is the authoritative pnpm version. Some older project notes say pnpm 10.31; that conflicts with the current manifest's 10.34.5 pin. Use the version selected by Corepack for this checkout.

## First checkout setup

Run commands from the repository root.

```bash
pnpm setup:node
```

This is the `pnpm install` alias. It installs workspace dependencies. It does not start Docker services or configure Python. A gitleaks pre-commit script exists, but the current root manifest does not wire automatic hook installation; verify your Git hooks separately rather than assuming installation enabled secret scanning.

Before generating Prisma clients on a fresh checkout, create the root development env file so Prisma configuration can resolve `DATABASE_URL`:

```bash
./scripts/generate-env-file.sh .env.dev dev
pnpm db:generate
```

This standalone env generator does not start infrastructure or reset a database. It **regenerates non-secret settings from `.env.sample` on every run**, carrying existing secrets and generating missing local secrets. Preserve any intentional non-secret overrides before rerunning it. Leave `FRESH_SECRETS` unset unless you explicitly intend credential rotation. First-time `setup:dev` runs the generator again.

Python services share `arcaenv`. For a light CPU-only setup:

```bash
pnpm setup:python:cpu
```

For Apple Silicon with local ML dependencies:

```bash
pnpm setup:python:apple
```

For an NVIDIA CUDA machine:

```bash
pnpm setup:python:gpu
```

The generic `pnpm setup:python` does not request ML extras. The setup script supports a non-mutating prerequisite check:

```bash
pnpm setup:python:check
```

Setup options may install dependencies for all services. To limit work to one service, use the existing aliases, for example:

```bash
pnpm stt:setup:cpu
pnpm text:setup
pnpm nlp:setup
pnpm guardrail:setup
pnpm harness:setup
pnpm tts:setup
```

The Python installer has special cases: STT gets `ml` or `ml-gpu` extras for Apple/NVIDIA; TTS gets its local Kokoro/torch extras only with `--apple` or `--gpu`; Harness includes `eval`, `rag`, and `guardrails` test extras because its tests import those modules during collection. On macOS the installer also deduplicates bundled OpenMP libraries to avoid loading multiple `libomp` runtimes. Avoid manually re-running only part of this script unless you know which conda environment and extras are active.

## Environment files and configuration

The root env files have distinct jobs:

| File                         | Purpose                                  | Handling                                                                                               |
| ---------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `.env.sample`                | Tracked template for local configuration | Copy source used by setup scripts; contains placeholders, not credentials                              |
| `.env.dev`                   | Development runtime config               | Gitignored; setup regenerates it from the sample, preserving secrets but resetting non-secret settings |
| `.env.test`                  | Isolated test runtime config             | Gitignored; test setup regenerates it with isolated endpoints and test settings                        |
| `.env.production`            | Reference only                           | Not loaded as local application configuration                                                          |
| `infrastructure/docker/.env` | Docker Compose interpolation input only  | Generated by `scripts/dev-infra.sh` from compose-referenced values in `.env.dev`; do not edit manually |
| root `.env`                  | Not required by app runtime              | There is no `.env` fallback in the shared loader; avoid creating one to configure apps                 |

`NODE_ENV` selects the root file: development selects `.env.dev`, test selects `.env.test`. Host environment values take precedence over the selected file, which takes precedence over schema defaults. CI and production do not load env files. The TypeScript loader and Python's shared `hope_env` package use the same selection contract. `.env` at the root is not an application configuration source.

The development template defaults to Vault as the secrets provider. The standard `pnpm setup:dev` flow starts Vault, refreshes development AppRole credentials into `.env.dev`, provisions Vault's DB role, and reconciles the Vault KV development values. Keep local credentials private. Do not paste env file contents into tickets, chat, or documentation; when debugging, report key names and whether they are set, never their values.

Only bootstrap transport settings belong in environment configuration. Runtime model/provider behavior and other operational settings are managed through the application's configuration sources described in `.claude/rules/09-infrastructure-devops.md`. Do not assume every app-specific sample file is read: Python services use root env selection through `hope_env`, with limited service-local overlays documented by the service itself.

## Bring up development infrastructure and database

The one-command fresh local bootstrap is:

```bash
pnpm setup:dev
```

Optional tiers:

```bash
pnpm setup:dev:observability
pnpm setup:dev:inference
```

The bootstrap sequence is significant:

1. Regenerate `.env.dev` from `.env.sample`, carrying secret values forward; non-secret customizations reset to sample values.
2. Start Docker core services plus Vault, Temporal, and RAG services.
3. Wait for Postgres and Vault's AppRole initialization.
4. Run `NODE_ENV=development RUN_SEED=all pnpm db:all`.
5. Refresh the reusable local Vault AppRole secret ID.
6. Create the PostgreSQL Vault admin/template roles and configure Vault's dynamic database credential engine.
7. Build the applications settings registry and synchronize `.env.dev` values into Vault KV.

**Database safety:** `pnpm setup:dev` invokes `pnpm db:all`, and `db:all` performs `prisma db push --force-reset --accept-data-loss`, generates clients, and seeds. Treat it as a destructive reset of the `hope` application database. Run it only on a fresh local DB or when its data can be discarded. Do not use it to update a database whose contents matter. For a non-resetting schema push, the repository documentation directs operators to:

```bash
NODE_ENV=development pnpm gen:prisma push --all
pnpm db:generate
# Only if you deliberately want the full local fixture set:
NODE_ENV=development RUN_SEED=all pnpm db:seed
```

Database command distinctions:

```bash
pnpm db:generate       # generate Prisma client and Prisma index
pnpm db:migrate        # author only against a throwaway ledger-backed DB, never daily dev DB
pnpm db:migrate:deploy # apply committed migrations
pnpm db:migrate:status # inspect migration status
pnpm db:seed           # seed only; seed mode defaults to none
```

The seed runner defaults to no seed. `RUN_SEED=all` requires explicit `NODE_ENV=development` or `test`; `pnpm setup:dev` supplies both. Do not run an unrestricted seed command and assume demo fixtures were created.

### Vault modes

The normal path is Vault-backed (`SECRETS_PROVIDER=vault`). The setup script handles AppRole credential refresh and KV reconciliation. Dynamic Postgres credentials are separately opt-in (`PG_DYNAMIC_CREDS=true` in `.env.dev`); `setup-dev-vault-db.sh` is run by `setup:dev` so this works if enabled.

For local experiments that intentionally skip Vault, set `SECRETS_PROVIDER=env` in `.env.dev` and use the static `DATABASE_URL`. Vault containers may remain stopped in that mode. Do not mix dynamic DB credentials with env-only mode without understanding which provider owns DB auth.

Useful Vault repair scripts, when relevant:

```bash
./scripts/refresh-vault-creds.sh   # after Vault container/volume recreation
./scripts/setup-dev-vault-db.sh    # reconfigure dynamic DB engine after DB/schema reset
./scripts/vault-seed-secrets.sh --env-file .env.dev
```

The first script is not a routine restart step: the dev raw AppRole secret is reusable for about 30 days. The second requires `hope-postgres` and `hope-vault` running and the `core` schema already present. Re-run it after a volume reset or schema recreation if dynamic credentials are enabled.

## Docker infrastructure

The default local infra includes:

- PostgreSQL 18 (`hope-postgres`, host port 5432; database `hope`).
- Redis 8 (`hope-redis`, host port 6379).
- MinIO/SILO (`hope-minio`, API 9000 and console 9001), plus an init container that provisions buckets and service identities.
- Qdrant (HTTP 6333, gRPC 6334; starts whenever the dev compose file is used).
- Vault (8200), Temporal (7233), Temporal UI (8233), and the RAG reranker (8870) through the default dev infra wrapper.

Check status and health without changing state:

```bash
pnpm infra:dev:status
pnpm infra:dev:validate
pnpm stack:dev:doctor
```

Start or inspect infra directly:

```bash
pnpm infra:dev:up
pnpm infra:dev:logs
```

Optional services:

```bash
pnpm infra:dev:up:observability  # Prometheus 9090, Grafana 3001
pnpm infra:dev:up:inference      # vLLM, llama.cpp, TEI embedding
```

The inference profile may require NVIDIA GPU support for vLLM; Apple Silicon overrides the TEI/reranker images to ARM CPU variants. Model files, cache space, and provider configuration may also be required. Inference services are optional for ordinary API development. Other compose profiles such as `mlflow` and `gguf` are not included in the root convenience aliases; use the profile-specific instructions in `infrastructure/docker/README.md` before starting them.

`pnpm infra:dev:down` stops all known dev compose profiles but keeps named volumes. `pnpm infra:dev:restart` performs down/up while keeping volumes. Do not add `-v` casually: removing volumes destroys local database and service state. `infrastructure/docker/.env` is rewritten from `.env.dev` by the wrapper so Compose gets only its needed interpolation values.

## Start the applications

For the default local full stack:

```bash
pnpm stack:dev
```

The supervisor ensures infra is up, optionally asks the local LM Studio CLI to load the configured text model if available, preflights app ports, starts apps/workers, tails logs, and stops the processes it started on Ctrl-C. Docker infra remains up after Ctrl-C.

The default stack starts API, STT, STT batch worker, Text, Guardrail, NLP, Harness, Harness Temporal worker, checkpoint worker, and Admin Console. TTS is available but not in the default set. Pass a subset after `--`:

```bash
pnpm stack:dev -- api admin
pnpm stack:dev -- text worker
pnpm stack:dev -- tts
```

For one service at a time:

```bash
pnpm api:dev
pnpm admin:dev
pnpm stt:dev
pnpm text:dev
pnpm guardrail:dev
pnpm nlp:dev
pnpm harness:dev
pnpm tts:dev
pnpm worker:dev
pnpm stt:worker:dev
```

Use one terminal per process. Python service launchers use the `arcaenv` conda env and bind loopback by default. `--watch` is available for Python services through `pnpm <service>:dev:watch`; STT is memory-intensive, and scoped reload is deliberately opt-in. Worker processes have no HTTP port. The STT worker consumes batch transcription jobs; without it, accepted batch jobs remain queued. The Harness worker polls Temporal. Multiple Temporal workers can share a task queue intentionally; avoid accidental duplicate local workers while diagnosing runs.

Local ports:

| Component            |        Port |
| -------------------- | ----------: |
| API                  |        8868 |
| STT                  |        8861 |
| Text                 |        8862 |
| Guardrail            |        8863 |
| NLP                  |        8864 |
| TTS                  |        8865 |
| Harness              |        8866 |
| vLLM service         |        8867 |
| Admin Console        |        5176 |
| PostgreSQL / Redis   | 5432 / 6379 |
| MinIO API / console  | 9000 / 9001 |
| Qdrant HTTP / gRPC   | 6333 / 6334 |
| Vault                |        8200 |
| Temporal gRPC / UI   | 7233 / 8233 |
| Prometheus / Grafana | 9090 / 3001 |

Common health checks:

```bash
curl -fsS http://localhost:8868/api/v1/health
curl -fsS http://localhost:8861/api/v1/health
curl -fsS http://localhost:8862/api/v1/health
curl -fsS http://localhost:8863/api/v1/health
curl -fsS http://localhost:8864/api/v1/health
curl -fsS http://localhost:8865/api/v1/health
curl -fsS http://localhost:8866/api/v1/health
```

Use `pnpm stack:dev:doctor` for the authoritative combined probe; it also checks infra, worker process presence, TEXT provider registration, and STT API key preflight. Individual endpoints and response shapes can vary, so treat the doctor and each app README as authoritative if a particular path changes.

To stop app processes started by the supervisor:

```bash
# Ctrl-C in the foreground stack:dev terminal, or from another terminal:
pnpm stack:dev:down
```

This stops only the supervisor's recorded application PIDs. To stop Docker services as well:

```bash
pnpm infra:dev:down
```

If a prior shell was killed and a port remains occupied, inspect the port owner before stopping it. The supervisor refuses to bind an occupied port rather than replacing that process.

### Optional vLLM and model publisher

`pnpm vllm:dev` starts the `hope_vllm` HTTP shell on 8867. On macOS its
readiness probe deliberately reports 503 because the real vLLM engine is Linux/CUDA
only. Do not install vLLM into the shared `arcaenv`. Follow the [vLLM app
README](../../apps/vllm/README.md) for its separate `uv.lock`, GPU image and serving
configuration. Use `HOPE_VLLM_PORT` for a launcher port override. The default
`stack:dev` service set does not include this shell.

The model publisher and checkpoint worker are separate Node worker entry points;
`pnpm publisher:dev` and `pnpm checkpoint:dev` select them. Use
`pnpm publisher:dev` only when exercising model
publication and its configured storage/queue dependencies. The checkpoint worker is
already in the default stack. Neither worker is another public HTTP application.

## Admin Console

Open `http://localhost:5176` after `pnpm admin:dev` or `pnpm stack:dev` starts. The console expects the API at its configured local endpoint and may show services as unavailable until they are running. Its service health cards reflect real gateway probes. Use the [console user guide](./admin-console-user-guide.md) for sign-in and tasks, and the [app README](../../apps/admin-console/README.md) for console-specific setup. `API_URL` is the server-to-gateway address; `NEXT_PUBLIC_API_HOST` is the browser-reachable gateway origin for streaming, and `ADMIN_SESSION_SECRET` must be at least 32 characters. Never put a server secret in a `NEXT_PUBLIC_*` variable. The dev command listens on 5176; `pnpm admin:start` runs a built Next server on port 3000 instead.

A full local demo seed includes `super_admin`, `tenant_admin`, and clinician accounts. Read the current [user seed](../../packages/database/src/prisma/db_main/seed/91-user.ts) and its password helper for the active local credential policy; do not assume an old documented password still works. Use a platform account for cross-tenant setup, a tenant account with the correct tenant key for tenant administration, and a clinician account for the Playground. Do not copy demo identities into a real environment.

## Verify the first useful workflow

An open port is only the first check. Use synthetic patient data for local smoke tests.

1. Run `pnpm stack:dev:doctor` and inspect failures for the services your workflow uses.
   The public gateway health endpoint is `/api/v1/health`; detailed platform telemetry
   in the console requires an authenticated user. Swagger is at
   `http://localhost:8868/api/v1/docs` outside production; gateway metrics are at `/metrics`.
2. Open the console and sign in. Confirm the user identity and working tenant before
   editing anything. A platform administrator must choose a working customer tenant
   for tenant-scoped screens; Global is a customer playground, not SYSTEM.
3. Confirm that the tenant has a usable department, clinician identity, published
   context schema, published task agents, governing workflow and assignment. Seed
   rows alone do not prove their selected models are installed or providers keyed.
4. In the console's AI configuration surfaces, verify the referenced provider connection
   and model are usable. Configure cloud credentials through the owning provider
   connection, or make the selected local serving backend reachable. No configured
   provider/model is a configuration failure; repeatedly restarting cannot repair it.
5. Confirm consent for the synthetic patient/purpose and check that the tenant is not
   locked. Use an exact allowed origin when testing a browser integration. Ordinary
   tenant administrators can only change their tenant's permitted configuration.
6. Open **Playground → Consultation Scribe** with a test patient and department. Allow
   microphone access in the browser (localhost or a secure HTTPS origin is required),
   capture a short sample, stop, and wait for final transcript and note processing.
   Verify the note contents, not just a success toast. Use **Live Transcription** if
   you only need to verify streaming capture.
7. For batch ASR, verify the STT worker is running and inspect the job's terminal result.
   For generated notes/workflows, verify the Harness Temporal worker is running.
   A healthy FastAPI process does not prove either background consumer is present.
8. Stop the app processes normally and restart them with daily startup. Confirm the
   same local data remains; no bootstrap/reset should be necessary for a restart.

Use the [end-user guide](./admin-console-user-guide.md) for the precise authoring,
assignment and Playground procedures. For an SDK integration, validate credentials,
scopes, tenant binding and completion handling using the
[developer guide](./implementation-and-development.md) before adding audio capture.

## Tests and isolated test environment

For browser-based suites, install the required Playwright browser after Node dependencies:

```bash
pnpm exec playwright install chromium
```

On Linux, install the system browser dependencies required by the Playwright version and your distribution; see the [test guide](../../tests/README.md). Browser installation downloads binaries and is separate from database setup.

Use unit suites for fast local checks. TypeScript commands load `.env.test`; Python service tests run under `arcaenv`.

```bash
pnpm test:unit
pnpm test:integration
pnpm stt:test
pnpm text:test
pnpm nlp:test
pnpm guardrail:test
pnpm harness:test
pnpm tts:test
```

A clean test infrastructure setup is separate from development infrastructure:

```bash
pnpm setup:test
pnpm stack:test
```

Test infra uses isolated ports (Postgres 5433, Redis 6380, MinIO 9002, Qdrant 6335, Vault 8201) and app ports DEV + 100 (API 8968, STT 8961, Admin 5276, etc.). It is designed to run alongside dev. `pnpm stack:test` starts only the API by default; add the services your selected tests need using the test stack wrapper or the `test:up:<service>` aliases. Use `pnpm stack:test:doctor` to inspect readiness.

Managed suites orchestrate needed infrastructure, services, readiness, suite execution, and teardown:

```bash
pnpm test:unit:managed
pnpm test:integration:managed
pnpm test:e2e:managed
pnpm test:py:managed
```

**E2E data warning:** Playwright global setup can perform a destructive test DB reset. Check `RESET_DB` behavior in `tests/setup/playwright.global-setup.ts` before running against an already populated test database. The normal test DB is isolated from dev, but `pnpm infra:test:down` and `pnpm infra:test:restart` remove test volumes. Do not point test commands at `.env.dev` or the development DB.

A minimal non-resetting E2E invocation against an already prepared test DB is:

```bash
# Terminal 1, API using the isolated test environment:
pnpm test:up:api
# Terminal 2, existing test fixtures intentionally preserved:
RESET_DB=false pnpm exec dotenv -e .env.test -- playwright test apps/api/tests/e2e/<selected-spec>.spec.ts
```

Replace `<selected-spec>` with an actual spec. `RESET_DB=false` skips the reset;
it does not create missing fixtures or authorize pointing tests at another database.
The direct Playwright invocation above passes the filter to Playwright itself.

Run only relevant suites for a normal change; `packages/ui` tests are in scope only
when changing `packages/ui`. `pnpm test:py` currently omits vLLM and several shared
Python package suites, so select their direct suites when they change. See the
[developer verification matrix](./implementation-and-development.md).

For API end-to-end work, `pnpm test:e2e` expects an API running on port 8968 from `.env.test`. `pnpm test:e2e -- <filter>` does not reliably forward the filter; use the documented direct Playwright invocation if filtering. See [test guide](../../tests/README.md) for test fixtures, contracts, and reset behavior.

## Routine development and database changes

Daily startup does not require repeating first-time bootstrap:

```bash
pnpm infra:dev:up
pnpm stack:dev -- api admin
```

Stop the selected foreground processes with Ctrl-C when finished. Restart only the
services affected by environment changes. The full-stack doctor expects more services
than a deliberately small `api admin` subset and currently treats local LM Studio on
port 1234 as required. When using another configured provider, interpret that specific
probe in context rather than installing LM Studio solely to satisfy the doctor.

The daily development database is **schema-push managed and has no migration ledger**.
Do not run `pnpm db:migrate` against it to author migrations. Use the throwaway database
workflow in [implementation and development](./implementation-and-development.md),
replay the committed ledger there, author/review SQL, and prove an empty schema diff.
Then restore the normal development URL overrides and synchronize the local schema.
`pnpm db:migrate:status` is meaningful on a ledger-backed database, not proof that the
push-managed development database is broken.

`pnpm db:generate` regenerates the Prisma client and index without resetting data.
`pnpm db:push` is a development schema synchronization tool; it may still propose data
loss for a destructive schema edit. Review that proposal rather than adding a force flag.
`pnpm db:migrate:deploy` applies committed migrations to a ledger-backed target and
must not be used to create a migration.

`pnpm db:migrate:reset`, `pnpm db:push:force`, `pnpm db:all`, and
`pnpm test:db:reset` are destructive workflows. Confirm the target environment and data
ownership before using them. `RUN_SEED=none` is the default; `safe` is platform
configuration only, while `all` includes demo accounts, credentials and synthetic
clinical/audit fixtures and requires explicit development/test `NODE_ENV`.

## Troubleshooting

### Setup says a prerequisite is missing

Run the appropriate read-only checks first:

```bash
pnpm setup:python:check
pnpm infra:dev:status
pnpm infra:dev:validate
```

Make sure Docker is running, Compose v2 is available, and required tools are on `PATH`. If only TypeScript packages are needed, Conda is not required.

### API fails with Vault AppRole missing

`SECRETS_PROVIDER=vault` requires a valid local Vault AppRole identity. After Vault was recreated, run `./scripts/refresh-vault-creds.sh` with the required infra running. Do not rerun `setup:dev` as a credential repair: it resets the application DB. Do not print credential values while investigating.

### API cannot obtain dynamic Postgres credentials

If `PG_DYNAMIC_CREDS=true`, confirm Postgres and Vault are up and the `core` schema exists, and then rerun `./scripts/setup-dev-vault-db.sh`. The script checks for the `core` schema and smoke-tests credential issuance. This is unnecessary if dynamic credentials are disabled.

### Services fail because the database is empty

`pnpm db:seed` defaults to no-op unless `RUN_SEED` is set. For a brand-new disposable dev database, use `pnpm setup:dev` (which explicitly opts into all dev seed phases and resets the DB). For a database with data to preserve, do not invoke `db:all`; use the development schema-push workflow after reviewing the change and select an appropriate seed mode.

### Python command says conda env is missing

Create/update it with `pnpm setup:python:cpu` or the machine-appropriate Apple/GPU setup. Activate with `conda activate arcaenv`, or allow scripts to invoke `conda run -n arcaenv`. Check package-specific requirements before manually installing extras.

### Port already in use

`pnpm stack:dev:doctor` reports service health and `pnpm stack:dev` refuses to start on occupied requested ports. Identify the existing listener before stopping it. A prior `nest start --watch` can retain API port 8868 or inspector 9229 after its original terminal closes.

### A service is marked down in the Admin Console

The console shows what the API health probe observes. Check its process output, run `pnpm stack:dev:doctor`, and verify the corresponding port. A worker has no HTTP health endpoint; the doctor checks worker process presence separately.

### STT batch requests stay queued

Start the batch worker with `pnpm stt:worker:dev` or include it in `pnpm stack:dev`. Its absence does not prevent the API from accepting and persisting queued jobs.

### Vault wrapping token fails on a second development boot

Development should use the reusable raw AppRole `VAULT_SECRET_ID`; the wrapped `VAULT_WRAPPED_SECRET_ID` is a production-shaped single-use token. Refresh local credentials through `scripts/refresh-vault-creds.sh`, and make sure a stale wrapped value is not taking precedence.

### Apple Silicon inference image issues

The infra wrapper selects ARM CPU image overrides for TEI/reranker by default on Apple Silicon. Heavy vLLM GPU serving is optional and generally needs the hardware/runtime it was designed for. Prefer cloud providers or local LM Studio for a laptop workflow unless you have configured a supported inference engine and model.

## Clean up and reset choices

Normal stop, preserving Docker volumes:

```bash
pnpm stack:dev:down
pnpm infra:dev:down
```

Restart the same dev infrastructure while preserving volumes:

```bash
pnpm infra:dev:restart
```

Rebuild JavaScript dependencies from scratch (destructive to local dependency installs and lockfile):

```bash
pnpm setup:node:rebuild
```

Recreate the Python conda environment:

```bash
pnpm setup:python:rebuild
```

These rebuild operations are for a broken/stale local setup, not daily workflow. Volume deletion is a separate and more destructive choice. Avoid Docker `down -v` unless you intend to erase local databases and service state; after a Vault volume reset, rerun AppRole refresh and dynamic DB bootstrap.

## Verified sources and caveats

These instructions were cross-checked against the live repository tree and these files:

- `package.json`, `pnpm-workspace.yaml`, `pyproject.toml`, and `uv.lock`.
- `scripts/README.md`, `scripts/dev-setup.sh`, `scripts/dev-infra.sh`, `scripts/dev-stack.sh`, `scripts/dev-service.sh`, `scripts/dev-doctor.sh`, `scripts/setup-python-env.sh`, `scripts/setup-dev-vault-db.sh`, `scripts/refresh-vault-creds.sh`, and `scripts/generate-env-file.sh`.
- `infrastructure/README.md`, `infrastructure/docker/README.md`, and both Compose files.
- `packages/database/package.json`, database seed-mode implementation, app package manifests, `.env.sample` key names, `tests/README.md`, `.claude/rules/00-project-context.md`, `.claude/rules/01-development-workflow.md`, `.claude/rules/09-infrastructure-devops.md`, `.claude/rules/_karpathy.md`, `.claude/rules/14-multi-agent-worktrees.md`, and `AGENTS.md`.

Verification limits and known drift:

- No services were started or stopped, no dependencies installed, and no migrations, reset, Docker commands, or tests were run during this audit.
- Local `.env.dev`, `.env.test`, and generated `infrastructure/docker/.env` files exist in the inspected checkout. Their values were not read into this report. Their presence is local state and does not imply a clean workstation has them.
- The tracked tree has `.env.sample`; do not copy values from the local ignored env files into docs.
- Root `package.json` pins pnpm 10.34.5, while `.claude/rules/00-project-context.md` currently says 10.31. Update that stale version note separately if documentation work includes rule maintenance.
- `pnpm setup:dev` is called idempotent in docs with respect to infrastructure/bootstrap resources, but its `db:all` subcommand force-resets the app DB each run. This risk must be stated prominently wherever setup is described.
- The top-level docs describe default infra as Vault + Temporal + RAG; the current compose file additionally starts Qdrant without a profile whenever the dev compose file is included. Qdrant is included here because it is operationally present, even though it is unprofiled.
- Local port documentation should be rechecked against `infrastructure/docker/docker-compose.dev.yml` if profiles or defaults change. Test ports are intentionally separate and configured in `.env.test`.
- Admin Console login credentials were not asserted here; refer to the current seed/admin docs rather than publishing a guessed default.
- The guide keeps model/provider configuration at the configuration-owner level. Service-specific model requirements and hardware details may change; verify individual service READMEs before prescribing exact local models.
