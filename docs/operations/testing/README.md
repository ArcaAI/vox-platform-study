# Testing - QA/QC operations home

Purpose: the operations home for test activity in the HOPE monorepo (environment, execution, quality plan, CI gate map). Where each
kind of test lives and why is [`tests/README.md`](../../../tests/README.md); the authoring rules (TDD, gate ladder, test placement)
are in [`.claude/rules/01-development-workflow.md`](../../../.claude/rules/01-development-workflow.md). When these disagree, the code
and configs win. Last verified: 2026-11-30 against hope-v2@dev-2.3 (root `package.json`, `scripts/gate.sh`,
`tests/docker-compose.test.yml`, `scripts/start-test-app.sh`, `.gitlab/ci/{validate,test}.yml`).

## Layout

| Document | Purpose |
|---|---|
| [`environment-setup.md`](environment-setup.md) | Prepare a test environment: `.env.test`, isolated Docker test infra, conda `arcaenv`, DB push/seed |
| [`test-execution.md`](test-execution.md) | Exact commands per level (unit, integration, E2E, Python), the `scripts/gate.sh` gate, coverage, troubleshooting |
| [`test-strategy.md`](test-strategy.md) | Quality plan: scope, test levels, exit criteria, coverage policy, release readiness |
| [`ci-gates.md`](ci-gates.md) | Every CI validate/test/scan gate, what it runs and whether it blocks |
| [`gotchas.md`](gotchas.md) | Traps that give a false red or false green in the test stack, the gate and e2e, with the symptom that exposes each |

## Fast path (fresh checkout to green)

```bash
pnpm install
pnpm setup:python             # conda arcaenv (:apple / :gpu / :cpu variants)
pnpm setup:test               # .env.test + isolated infra + Vault creds + schema + seed
pnpm test:unit                # TypeScript unit + contract + cross-tenant
pnpm test:integration         # needs the test infra
pnpm test:up:api              # terminal 1: test API on :8968
pnpm test:e2e                 # terminal 2: Playwright API E2E
pnpm test:py                  # Python suites
```

The managed runners bring infra up, push and seed the schema, start the services a suite needs, run it, and tear down only what
they started: `pnpm test:unit:managed`, `test:integration:managed`, `test:e2e:managed`, `test:py:managed`, `<svc>:test:managed`.
`pnpm stack:test:doctor` is a read-only probe of the test stack.

## How it works

- Package manager and runner: pnpm workspaces + Turborepo (versions are pinned in root `package.json`; root `pnpm test` runs
  `turbo run test`). TypeScript tests use Vitest (unit colocated as `*.test.ts` / `__tests__/`, integration under `integration/**`),
  API E2E uses Playwright (`apps/api/tests/e2e/*.spec.ts`). Python uses pytest through conda `arcaenv` (`pnpm <svc>:test`).
- Isolation: a dedicated Docker project `hope-test` (`tests/docker-compose.test.yml`) on non-dev ports with tmpfs storage; see
  [`environment-setup.md`](environment-setup.md) §3 for the port table. `.env.test` selects it for every TS alias.
- Test application ports are the dev port + 100 (`scripts/start-test-app.sh`): gateway 8968 (dev 8868), STT 8961, Text 8962, and so on,
  so a dev stack can run beside a test stack.
- `start-test-app.sh api --isolated` starts a second gateway with throttling on and `TEXT_URL` at the e2e stub, for the two specs that
  need boot-time-only settings (`auth-throttle-per-endpoint`, `byo-llm-credentials`).
- Scope exclusion (owner directive): the `packages/ui` unit suite is run only when the change is inside `packages/ui`.

## Gotchas

- The Playwright `globalSetup` does a DESTRUCTIVE DB reset. Set `RESET_DB=false` when the test infra is already seeded.
- `pnpm test:e2e -- <filter>` does not filter (the `--` is swallowed). Use `pnpm exec dotenv -e .env.test -- playwright test <filter>`.
- `pnpm infra:test:down` removes volumes: the test stack is throwaway by design.

## Related

- [`../../../tests/README.md`](../../../tests/README.md) - structural reference for test placement
- [`../../../.claude/rules/01-development-workflow.md`](../../../.claude/rules/01-development-workflow.md) - TDD, gate ladder, e2e gotchas
- [`../../../.claude/rules/05-nestjs-api.md`](../../../.claude/rules/05-nestjs-api.md) - the API test standard (credential classes, route-authz matrix)
