# Test environment preparation

Purpose: bring up every environment test activity depends on (toolchain, `.env.test`, isolated Docker infra, schema and seed, conda `arcaenv`).
Last verified: 2026-11-30 against hope-v2@dev-2.3 (`tests/docker-compose.test.yml`, `scripts/test-setup.sh`, `scripts/start-test-infra.sh`, `tests/setup/integration.setup.ts`).
See also: [testing index](README.md) · [test-execution.md](test-execution.md) · [local-development.md](../local-development.md)

Do the toolchain once per machine, the infra and schema per session. Workstation prerequisites (Node, pnpm, Docker, conda) are owned by
[local-development.md](../local-development.md#what-you-need); this page adds only what tests need on top.

## 1. Extra toolchain for tests

```bash
pnpm install
pnpm exec playwright install chromium   # once, before the first E2E run
```

Python tests need the shared conda env `arcaenv` (see §6). The Playwright version is pinned in root `package.json`.

## 2. The test env file, `.env.test`

- Location: repo root, **gitignored and generated** (never committed). `pnpm setup:test` builds it from `.env.sample` and mints the test Vault
  AppRole credentials into it. It is selected by `NODE_ENV=test`; every TypeScript test alias loads it via `dotenv -e .env.test`.
- Contract: host env > env file > schema default; with `CI` set no file is read. Python reads the same file through
  [`hope_env`](../../../packages/py-env/src/hope_env/__init__.py). The precedence rules are owned by
  [local-development.md](../local-development.md#environment-files-and-configuration).
- It points at the isolated test infra (ports below), never at dev.
- The integration setup ([`tests/setup/integration.setup.ts`](../../../tests/setup/integration.setup.ts)) refuses to run unless `DATABASE_URL`
  contains "test": a guard against wiping a real database.
- A new runtime variable must be declared at its source and synced (`pnpm env:sync`); see
  [implementation-and-development.md](../implementation-and-development.md#environment-loading).

## 3. Isolated Docker test infrastructure

Compose project `hope-test` ([`tests/docker-compose.test.yml`](../../../tests/docker-compose.test.yml)): throwaway containers on non-dev ports, tmpfs storage,
nothing persists. Compose details for the dev stack are in [`infrastructure/README.md`](../../../infrastructure/README.md).

| Service | Container | Test port (dev port) | Notes |
|---|---|---|---|
| PostgreSQL | `hope-postgres-test` | 5433 (5432) | TimescaleDB image, durability off; DB `hope_test`, user/password `test`/`test` |
| Redis | `hope-redis-test` | 6380 (6379) | password-protected, no persistence |
| MinIO (SILO) | `hope-minio-test` | 9002 API / 9003 console (9000/9001) | same pinned `pgsty/silo` digest as dev; `hope-minio-createbuckets` creates buckets |
| Qdrant | `hope-qdrant-test` | 6335 HTTP / 6336 gRPC (6333/6334) | `hope-qdrant-init-test` creates collections |
| Vault | `hope-vault-test` | 8201 (8200) | isolated; `hope-vault-init-test` bootstraps AppRole |
| Temporal | `hope-temporal-test` | 7333 (7233) | for harness integration |

Init containers exit 0 after their work; "exited" is expected. Managed by [`scripts/start-test-infra.sh`](../../../scripts/start-test-infra.sh):

```bash
pnpm infra:test:up         # start + wait + validate
pnpm infra:test:validate   # health validation only
pnpm infra:test:status     # container status
pnpm infra:test:logs       # follow logs
pnpm infra:test:restart    # restart
pnpm infra:test:down       # stop AND remove volumes
```

## 4. Schema and seed for the test database

The test DB is schema-pushed, not migrated. After infra is up:

```bash
pnpm test:db:push          # force-push the schema
pnpm test:db:seed          # seed data + MinIO media seed (packages/applications/scripts/media-seed.ts)
pnpm test:db:reset         # push + seed
```

Reserved seed id prefixes: `00000000-` SYSTEM tenant, `50000000-` the Global customer tenant (not a config tier), `60000000-` system user,
`70000000-` API keys.

## 5. One-command bootstrap

`pnpm setup:test` ([`scripts/test-setup.sh`](../../../scripts/test-setup.sh)): `.env.test` from the sample, isolated infra up and healthy, Vault AppRole
credentials into `.env.test`, then schema push and seed. Idempotent.

## 6. Python environment (`arcaenv`)

Local Python tests run in the shared conda env `arcaenv` (Python 3.11); every `pnpm <svc>:test` alias wraps `conda run -n arcaenv`.
Create and maintain it with the `setup:python` family; the commands and their variants are owned by
[local-development.md](../local-development.md#python-environment). Dependency resolution is the root `uv` workspace (one `uv.lock`): after changing
a service's `pyproject.toml`, run `uv lock` at the root, then `pnpm setup:python`. Python unit suites do not need the Docker test infra;
integration and e2e suites that do live in `integration/` and `e2e/` subdirectories ([test-execution.md](test-execution.md#5-python-tests-pytest)).

## 7. Which environment each suite needs

| Suite | `.env.test` | Docker test infra | Test DB seeded | Running app | `arcaenv` |
|---|:--:|:--:|:--:|:--:|:--:|
| TS unit / contract / cross-tenant | yes | no | no | no | no |
| TS integration | yes | yes | yes | no | no |
| API E2E (Playwright) | yes | yes | yes | `test:up:api` (:8968) | no |
| SDK E2E (Playwright) | yes | yes | yes | running API | no |
| Python unit (`<svc>:test`) | yes | no | no | no | yes |
| Python integration / e2e | yes | yes | if DB-touching | depends | yes |
| UI component tests (Playwright CT) | no | no | no | no | no |

## 8. Teardown

`pnpm infra:test:down` removes test containers and volumes; `pnpm stack:test:down` tears down the managed test stack
([`scripts/test-stack.sh`](../../../scripts/test-stack.sh)). The `*:managed` runners tear down automatically and leave pre-existing infra untouched.
