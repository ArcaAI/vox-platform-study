# CI gate traceability

Purpose: what the GitLab pipeline runs for quality, which gates block a merge and which are advisory or opt-in.
Last verified: 2026-11-30 against hope-v2@dev-2.3 (`.gitlab-ci.yml`, `.gitlab/ci/{validate,test,scan,rules}.yml`).
See also: [testing index](README.md) · [test-strategy.md](test-strategy.md) · [versioning.md](../versioning.md) · [ci-cd-variables](../ci-cd-variables/README.md)

Contents: [Stages](#pipeline-stages) · [Validate](#validate-stage) · [Test](#test-stage) · [Scan](#scan-stage) · [Branch behaviour](#branch-behaviour) · [Reading the map](#reading-the-gate-map) · [Local mirror](#local-mirror)

## Pipeline stages

`install → validate → prepare → test → base → build → scan → publish → deploy → verify → notify`. Quality gating lives in **validate**
(static: lint, typecheck, generator and contract drift) and **test** (dynamic: Vitest, Playwright, pytest); image CVE and secret scanning
is **scan**. Build, promote and verify are covered in [deployment/README.md](../deployment/README.md) and [versioning.md](../versioning.md).
Skip switches (pipeline variables): `SKIP_TESTS` (all), `SKIP_TESTS_TS`, `SKIP_TESTS_PY`.

## Validate stage

All blocking unless a `rules:` condition excludes them (change-filtered on merge requests).

| Job | What it runs |
|---|---|
| `lint-ts` | `db:generate`, then `pnpm turbo lint` |
| `typecheck` | build the API's dependencies, `@arcaai/api` `tsc --noEmit`, then `turbo typecheck` for ui, domains, stt, vox-node |
| `generate-data-model-check`, `generate-data-entity-check`, `generate-factory-check` | `@arcaai/tools` `generate-data-model:check` / `generate-data-entity:check` / `generate-factory:check`: fail on generated-layer drift |
| `env-drift-check` | build applications, then `pnpm env:sync --check` |
| `python-dead-settings` | `python scripts/python-env-surface.py --dead` (declared-but-unread Python settings) |
| `generate-vox-node-admin-check` | `@arcaai/vox-node` `gen:admin:check` |
| `openapi-coverage-check` | `pnpm api:openapi:check` |
| `generate-api-portal-check` | `pnpm api:portal:check` |
| `lint-python` | `ruff check` over stt, text, nlp, guardrail, harness, tts |
| `promote-pin-idempotence`, `verify-deploy-script`, `image-tags-script` | shell tests under `.gitlab/ci/tests/` for the promotion pin, verify and image-tag scripts |
| `validate-release-tag` | release-tag grammar gate on `<SVC>-` / `ALL-` tag pipelines ([`RELEASE_TAG_PATTERN`](../../../packages/utils/src/version-grammar.ts)) |

The `generate-*-check` gates re-run the generators and fail on any diff. Regenerate locally, never hand-patch generated output; see
[`03-domain-layer.md`](../../../.claude/rules/03-domain-layer.md).

## Test stage

| Job | Runner | Status | What it runs |
|---|---|---|---|
| `test-api` | Vitest | blocking | build the API's dependencies, `@arcaai/api test` |
| `test-packages` | Vitest | blocking | `turbo test` for utils, pipeline, domains, applications |
| `test-sdk` | Vitest | blocking | vox, vox-node, room, stt, ui |
| `test-admin-console` | Vitest | blocking | `@arcaai/admin-console` unit suite |
| `test-ui-ct` | Playwright CT | blocking, change-gated | `@arcaai/ui test:ct` on Chromium, Firefox and WebKit; runs on `packages/ui` changes (and always on `dev`) |
| `test-stt` | pytest | blocking | unit, then `tests/` excluding e2e/integration, plus `tests/integration/test_seed_geometry_parity.py` |
| `test-text`, `test-guardrail`, `test-nlp`, `test-tts`, `test-harness` | pytest | blocking | each service's hermetic suite (harness with eval/rag/guardrails extras installed) |
| `test-observability-parity`, `test-health-contract-parity` | pytest | blocking, never skipped by `SKIP_TESTS_PY` | static parity of the observability and health contracts across services (`tests/contracts/`) |
| `test-admin-console-a11y` | Playwright | blocking, **opt-in** `RUN_A11Y_E2E=true` | real-browser accessibility sweep against a booted API and console |
| `test-api-e2e` | Playwright | advisory, **opt-in** `RUN_INFRA_TESTS=true` | boot the API, run `tenant-access-control.spec.ts` |
| `harness-eval-gate` | pytest | advisory, **opt-in** `RUN_INFRA_TESTS=true` | `harness.eval.ci` on the curated golden set plus the promptfoo contract |
| `stt-quality-gate` | pytest | advisory, **opt-in** `RUN_INFRA_TESTS=true` (scheduled) | streaming quality scorecard, loss/latency harness and the offline model gate against a live stack the job does not boot |

Python test jobs emit `junit-<svc>.xml` artifacts. CI uses external Postgres/Redis, not the local `hope-test` compose stack; a
`prepare-test-db` job resets and seeds the schema before DB-dependent jobs. `stt-quality-gate` must also be run by hand (a pre-merge
checklist item) on any commit touching seed `streaming.*` or `_metadata.asr` fields or the Whisper priming-prompt constants in
`language_modes.py`: its fingerprint pins model digest, geometry and prompt state so a captured run is only compared with a baseline
captured under the same configuration.

## Scan stage

`scan-gitleaks` (config `.gitleaks.toml`) is blocking on every branch. Trivy image scans (`scan-api`, `scan-stt`, `scan-text`, `scan-nlp`,
`scan-guardrail`, `scan-harness`, `scan-tts`, `scan-admin-console`, `scan-database`, `scan-vllm`, and the worker and base images) and
`scan-source` follow the `rules.yml` fragments; `scan-source` is advisory.

## Branch behaviour

`.gitlab-ci.yml` `workflow:rules` sets `PIPELINE_TYPE` per ref. Today `dev-2.2` and `dev-2.3` run with `SKIP_TESTS=true` (tests off; validate
and, on `dev-2.3`, vulnerability scans still run), and `dev-2.1` skips tests and validation: a green pipeline on those branches proves
less than the table above. `main`, merge requests, `prod-*` and release tags run the test suite. `prod-*` never builds; a release tag builds images but never
deploys by itself ([versioning.md](../versioning.md)).

## Reading the gate map

- A green pipeline on a branch that runs tests guarantees the validate gates, the blocking test jobs and gitleaks. It does not cover the
  opt-in jobs (`test-api-e2e`, `harness-eval-gate`, `stt-quality-gate`, `test-admin-console-a11y`).
- For a release-grade run, enable the opt-in jobs and follow the release-readiness checklist in [test-strategy.md](test-strategy.md#8-release-readiness-checklist).

## Local mirror

The close-stage gate for a change is `pnpm turbo run build lint typecheck test --filter=...[<base-branch>]` plus the risk-flag gates
([`01-development-workflow.md`](../../../.claude/rules/01-development-workflow.md#gate-ladder--each-stage-runs-once-re-run-only-what-a-later-change-invalidated)).
`pnpm verify` (`lint:all`, `typecheck:all`, `docs:check`, `test`) is the repo-wide aggregate, run locally only for genuinely repo-wide changes.
Secret scanning is CI-only; run `./scripts/gitleaks-precommit.sh` by hand for the same check locally (no git hook installs it).
