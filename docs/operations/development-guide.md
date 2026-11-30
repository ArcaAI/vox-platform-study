# HOPE development guide

Purpose: the onboarding and daily-reference document for engineers in this monorepo: what HOPE is, where code lives, the command taxonomy, database and quality workflows, releasing, and the ticket workflow.
Last verified: 2026-11-30 against hope-v2@dev-2.3 (root `package.json` scripts, `.claude/rules/01-development-workflow.md`, `scripts/README.md`). Every command below exists in root `package.json`; the script taxonomy carries no legacy aliases.
See also: [local-development.md](local-development.md) (setup and running) · [implementation-and-development.md](implementation-and-development.md) (conventions) · [testing](testing/README.md) · [docs index](../README.md)

Contents: [What is HOPE](#1-what-is-hope) · [Getting started](#2-getting-started) · [Project layout](#3-project-layout-where-code-lives) · [Commands](#4-command-taxonomy) · [Database](#database-workflows) · [Testing](#5-testing) ·
[Code quality](#6-code-quality) · [Releasing](#7-releasing) · [Tickets](#8-ticket-and-documentation-workflow) · [Deployment](#9-deployment-overview) · [Docs map](#10-documentation-map)

## 1. What is HOPE

HOPE is a multi-tenant healthcare AI platform for clinical consultations. It transcribes doctor-patient conversations in real time (speech-to-text with VAD, noise filtering and speaker diarization), extracts medical entities and ontology codes,
generates LLM-based clinical summaries and SOAP notes, screens output through a guardrail safety engine, and runs a clinical documentation harness: a bounded `guides, generate, sensors, gate` loop on Temporal durable workflows that produces grounded,
cited drafts and gates them through clinician attestation into immutable signed notes.

Technically it is a Turborepo + pnpm monorepo: a NestJS API gateway (`apps/api`) is the system of record and the client-facing surface; six Python/FastAPI services (`stt`, `text`, `guardrail`, `nlp`, `harness`, `tts`) do the AI work behind it; a Next.js admin console
(`apps/admin-console`) is the operator UI, BFF-proxied through the gateway; browser SDK packages (`@arcaai/vox` and friends) run the audio pipeline in the host application, and `@arcaai/vox-node` is the dependency-free server-side sibling.
Topology, ports and data flows: [`overview.md`](../architecture/overview.md); the monorepo map and owner rules: [`00-project-context.md`](../../.claude/rules/00-project-context.md).

## 2. Getting started

[local-development.md](local-development.md) owns prerequisites, the first-checkout bootstrap, environment files, local infra, starting the apps and troubleshooting. The short path from a fresh clone:

```bash
pnpm install && pnpm setup:python && pnpm setup:dev && pnpm stack:dev    # then, in a second terminal: pnpm stack:dev:doctor
```

`pnpm setup:dev` resets the dev database each run. Choose the workflow that fits ([table](local-development.md#choose-a-workflow)) before running it on a database whose data matters.

## 3. Project layout: where code lives

DDD layering, enforced by lint: `packages/database` then `packages/domains` then `packages/applications` then `apps/api`.

| Concern | Layer | Package |
|---|---|---|
| Table schema, migrations, Prisma client + extensions, seeds | Database | `packages/database` |
| Entities, validation, factories, mappers, repositories | Domain | `packages/domains` |
| CRUD orchestration, sys-events, DTOs, service modules | Application | `packages/applications` |
| HTTP routing, guards, gateways, interceptors (no business logic) | API | `apps/api` |

Rules of thumb: controllers never touch Prisma; services import repositories from `@arcaai/domains`, never `@arcaai/database` at runtime; entities are created via `XxxFactory.CreateXxx()`; every mutation broadcasts a sys-event and deletes are soft.
The full package inventory and how to add a database-backed resource are in [implementation-and-development.md](implementation-and-development.md#2-ownership-and-complete-package-inventory); exemplar paths per layer are in
[`development-patterns-and-standards.md`](../architecture/development-patterns-and-standards.md); capability-to-code mapping is [`traceability/index.md`](../traceability/index.md).

**Code generation: read this before running a `gen:*` command.** Only `pnpm gen:model` scaffolds (from the Prisma DMMF). `gen:entity` and `gen:factory` reconcile barrels and check coverage but never create files. `pnpm gen:mapper` is destructive and `pnpm gen:repository` is broken;
both route through [`scripts/gen-guard.sh`](../../scripts/gen-guard.sh), which refuses a dirty tree and demands a typed confirmation, so entities, factories, mappers and repositories are hand-authored. `pnpm gen:check` runs the drift checks CI runs.
Details: [`03-domain-layer.md`](../../.claude/rules/03-domain-layer.md#generated-code-discipline).

Python services (`apps/stt`, `text`, `guardrail`, `nlp`, `harness`, `tts`) are `src/<package>/` layouts: `main.py` (FastAPI `create_app()` + lifespan; NLP uses `nlp.app:get_app`), `core/` (pydantic-settings with a per-service `env_prefix`), `api/endpoints/`, `services/`, `models/`.
Tests live in `src/<pkg>/tests/` (text, guardrail, harness, tts) or a top-level `tests/` (stt, nlp). Dependencies are declared per service but locked once at the repo root (`uv lock`). Shared Python packages: `py-env`, `py-obs`, `py-otel`, `py-runtime-models`, `py-async-contract`, `py-workflow-contract`.
Frontend: `apps/admin-console` (Next.js, governed by [`13-nextjs-apps.md`](../../.claude/rules/13-nextjs-apps.md)), `packages/ui` (`@arcaai/ui`), `packages/agentic-sdk-v2` (`@arcaai/vox`), `packages/vox-node`, `packages/vox-codegen`.

## 4. Command taxonomy

Root `package.json` follows one taxonomy ([`01-development-workflow.md`](../../.claude/rules/01-development-workflow.md#script-naming-task-557--no-legacy-aliases-exist)); match it when adding a script. Spellings are fixed: `typecheck` (never `type-check`),
`test:cov` (never `test:coverage`), and a `lint` script never carries `--fix` (`lint:fix` does).

| Shape | Meaning | Examples |
|---|---|---|
| `<target>:<action>` | one app, service, worker or package | `api:dev`, `stt:test:cov`, `harness:lint`, `worker:dev` |
| `<domain>:<action>` | cross-cutting concern | `db:migrate`, `gen:model`, `build:apps`, `lint:all`, `clean:cache` |
| `<domain>:<env>:<action>` | concern split by environment | `infra:dev:up`, `infra:test:validate`, `stack:dev:doctor` |

Targets: `api`, `admin`, `ui`, `sdk`, `sdk-node`, `stt`, `text`, `nlp`, `guardrail`, `harness`, `tts`, `vllm`, `worker`. Run, infra and supervisor commands are in [local-development.md](local-development.md#start-the-applications); the full script inventory is
[`scripts/README.md`](../../scripts/README.md). Build commands: `pnpm build` (everything, uncached), `build:apps`, `build:packages`, `build:core` (logger, exceptions, database, domains, applications).

## Database workflows

The Prisma schema is multi-file under [`packages/database/src/prisma/db_main/`](../../packages/database/src/prisma/db_main) (`schema.prisma` holds only datasource and generator; models in per-domain files; enums in `enums.prisma`).
Root `prisma.config.ts` points the CLI at it and loads `.env.dev` / `.env.test` by `NODE_ENV`.

| Command | Does |
|---|---|
| `pnpm db:generate` | regenerate the Prisma client and index barrel |
| `pnpm db:push` / `db:push:force` | push the schema without a migration (`:force` = `--force-reset --accept-data-loss`) |
| `pnpm db:seed` | phased, FK-ordered seed (`RUN_SEED` selects the mode; default none) |
| `pnpm db:migrate`, `db:migrate:create` | `prisma migrate dev` / create-only for SQL review: against a throwaway DB only ([authoring](implementation-and-development.md#43-migration-authoring)) |
| `pnpm db:migrate:deploy`, `:status`, `:reset`, `:compat` | deploy / status / reset / check backward compatibility with the running release |
| `pnpm db:studio` | Prisma Studio |
| `pnpm db:all` | force push + generate + seed: resets the database, then terminates the Temporal workflows the reset orphaned |

The local dev DB is `db push`-managed with no migration ledger; migrations are authored against a throwaway shadow database ([`02-database-prisma.md`](../../.claude/rules/02-database-prisma.md#migration-workflow)). Folders are named
`<timestamp>_task_<nnn>_<snake_case_description>`; inspect generated SQL before committing; never edit a committed migration (roll forward). Tenancy (`tenantId`, 404 over 403) and soft-delete ground rules, and PHI encryption and audit:
[implementation-and-development.md](implementation-and-development.md#42-client-access-and-tenant-filtering) and [`data-and-domain-model.md`](../architecture/data-and-domain-model.md).

## 5. Testing

[testing/README.md](testing/README.md) is the home: [environment setup](testing/environment-setup.md) (`.env.test`, isolated infra, `pnpm setup:test`), [execution commands](testing/test-execution.md) (unit, integration, API E2E, Python, managed runners),
[CI gates](testing/ci-gates.md) and [strategy](testing/test-strategy.md). Test-first (red, green, refactor) is the house workflow; unit tests sit next to the code and E2E uses `.spec.ts`. The `packages/ui` unit suite is run only when your change is inside that
directory (owner directive); when an aggregate surfaces its failures and your change is elsewhere, report them as out of scope. The verification matrix by changed surface is [implementation-and-development.md](implementation-and-development.md#11-verification-by-changed-surface).

## 6. Code quality

```bash
pnpm lint | lint:fix | lint:py | lint:all        # ESLint flat config over TS packages; ruff over Python; both
pnpm typecheck | typecheck:py | typecheck:all    # tsc --noEmit; mypy
pnpm format:check | format | format:py | format:all   # Prettier (check / write); black (Python); format* mutates files
pnpm verify                                      # lint:all, typecheck:all, docs:check, test: the repo-wide aggregate
```

Per-target variants exist for every workspace (`api:lint`, `admin:typecheck`, `ui:format:check`, `harness:lint:fix`, ...). The gate ladder (which checks run when, and `pnpm verify` only for repo-wide changes) is owned by
[`01-development-workflow.md`](../../.claude/rules/01-development-workflow.md#gate-ladder--each-stage-runs-once-re-run-only-what-a-later-change-invalidated). Architecture lint rules (`no-controller-direct-prisma`, `no-direct-downstream-url-env`, the unscoped-Prisma-client ban) live in
[`packages/config-eslint/flat/core.js`](../../packages/config-eslint/flat/core.js) and [`eslint-plugin-arcaai-internal`](../../packages/eslint-plugin-arcaai-internal/index.js); inside `packages/*` they are warnings (`eslint-plugin-only-warn`), in `apps/api` hard
errors. Treat the warnings as errors ([what is enforced](implementation-and-development.md#what-is-enforced)).

## 7. Releasing

npm packages (the `@arcaai/vox` SDK family) are versioned with Changesets and published locally by the operator:

```bash
pnpm changeset            # describe your change; commit the generated file with your PR
pnpm changeset:status     # what would be released, diffed against origin/dev
```

Service images are versioned by git tag, never by `package.json`: `<SVC>-<M>.<m>.<p>` builds one image, `ALL-<M>.<m>.<p>` builds the platform train, and a separate `vX.Y.Z` tag triggers digest-only promotion to prod. Procedures:
[release-runbook.md](release-runbook.md) (hands-on), [versioning.md](versioning.md) (tag grammar and what CI does), [vox-sdk-release](vox-sdk-release/README.md) (the local SDK publish).

## 8. Ticket and documentation workflow

- Tickets are `TASK-XXX`: take the highest existing number across `docs/implementation/` and `docs/archive/`, increment by 1 and confirm with the requester before starting. The 5-phase lifecycle and which gates need approval:
  [`01-development-workflow.md`](../../.claude/rules/01-development-workflow.md#lifecycle).
- One folder per ticket, `docs/implementation/TASK-XXX-Short-Name/README.md`, updated through the lifecycle (header, requirement analysis, current-state evaluation, user-approved plan, implementation summary, change history). Fixes append to the Change History.
  Status values: `Pending | In Progress | Completed | Blocked | Review`.
- Completed tickets move to `docs/archive/`, an immutable record: do not edit archived documents.
- Remotes and publishing (GitLab first, GitHub PR into `main` only, no agent instructions on GitHub): [`01-development-workflow.md`](../../.claude/rules/01-development-workflow.md#git-remotes--publishing-owner-directive-2026-11-20).

## 9. Deployment overview

Local development runs infrastructure in Docker Compose and application services on the host; compose files, profiles and ports are owned by [`infrastructure/README.md`](../../infrastructure/README.md). The cluster target is k3s with Argo CD GitOps, and
**the cluster manifests are not in this repo**: they live in `hope-v2-deployment`. CI builds and promotes digest-pinned images into it ([deployment/README.md](deployment/README.md)); Vault day-2 contracts are in [vault/README.md](vault/README.md).

## 10. Documentation map

- [docs/README.md](../README.md) — documentation index, start here
- [`architecture/overview.md`](../architecture/overview.md) — system context, topology, data flows
- [`architecture/data-and-domain-model.md`](../architecture/data-and-domain-model.md) — Prisma domain model, tenancy, soft delete, audit, PHI encryption
- [`architecture/environment-configuration-reference.md`](../architecture/environment-configuration-reference.md) — env-var reference per service
- [`architecture/configuration-storage-classification.md`](../architecture/configuration-storage-classification.md) — where a configurable value lives (Vault, DB, env)
- [`architecture/development-patterns-and-standards.md`](../architecture/development-patterns-and-standards.md) — layer-by-layer coding patterns with exemplar paths
- [`traceability/index.md`](../traceability/index.md) — capability to service to models to routes to tests
- [operations index](README.md) — releases, deployment pointers, observability, Vault, testing, inference runbooks
- [`scripts/README.md`](../../scripts/README.md), [`tests/README.md`](../../tests/README.md), [`infrastructure/README.md`](../../infrastructure/README.md) — scripts, test tree, local infra
- [`.claude/rules/`](../../.claude/rules/README.md) — per-surface engineering rules; `apps/*/README.md`, `packages/*/README.md` — per-app and per-package docs
