# TASK-1184: Configurable CI/CD pipelines, portable images, post-deploy verification

| Field | Value |
|---|---|
| Status | Review (merged into local `dev-2.3`; GitLab push held for the issue-104 session) |
| Type | infrastructure |
| Tier | Major (infra/deploy risk flag) |
| Source | https://github.com/ArcaAI/project-hope/issues/101 (follow-up to BUG-101) |
| Branch | `agent/issue-101-pipeline-f9ec8f` → `dev-2.3` |

## Summary

Both pipelines already have the requested stages except a verify stage. No image bakes an environment value any more (BUG-101 fixed the console). This ticket moves the remaining environment-specific literals in the pipelines into variables that DevOps sets, adds a post-deploy verify to both CIs (new build is live, and the console hands the browser the right gateway origin), names the stages, and documents every variable plus how to run any image on localhost. Status: merged into local `dev-2.3` (`ab1a5bdf7`), not yet pushed; deployment repo pushed (`8c6b0d2`).

## Requirement Analysis

Owner direction (2026-11-20): a DevOps engineer must manage deployment, pipeline and environment variables, including origin, domain and base URL. No hardcoded deployment details. Every built image must run in any deployment and on any engineer's localhost.

Required stages, in order: env preparation → checks → test → base images → build & push → security scan (Trivy, gitleaks) → promote dev / staging / prod (prod manual) → verify → (GitLab only) GitHub backup.

Acceptance criteria:

- AC-1. After each promotion (dev, staging, prod) in either CI, a verify step waits for `${VERIFY_API_URL}/api/v1/health` to report `.<sha8>` and fails on timeout.
- AC-2. When `VERIFY_CONSOLE_URL` is set, verify reads `window.__HOPE_RUNTIME_CONFIG__` from `${VERIFY_CONSOLE_URL}/login` and fails unless `gatewayOrigin` equals `EXPECTED_GATEWAY_ORIGIN` (set but empty = same-origin, key absent). Unset variables skip that check with a log line, never a guessed value.
- AC-3. No environment-specific literal remains in a pipeline script or job body. Each is a variable with, at most, a `variables:` default (GitLab) or `vars.X || default` (GitHub), so a CI/CD or Environment variable overrides it without a YAML edit. List in the next section.
- AC-4. Production is never promoted without a human. GitLab: `promote-prod` stays `when: manual` on `vX.Y.Z` tags. GitHub: required reviewers on the `production` Environment, plus a new step that refuses production unless the run is for a tag.
- AC-5. GitLab stages read: install, validate, prepare, test, base, build, scan, publish, deploy, verify, notify.
- AC-6. The console image bundle guard stays (`apps/admin-console/Dockerfile:65`). New doc `docs/operations/ci-cd-variables/README.md` lists every variable and secret of both CIs, and `docs/operations/run-images-locally/README.md` shows how to run the built images with `docker run --env-file`, checked for `admin-console` and `api` on this machine.

Out of scope: `SKIP_TESTS` on `dev-2.2`/`dev-2.3` (owner, 2026-10-30); the branch → environment mapping in `workflow:` rules (pipeline logic, not deployment config); runner tags; tool version pins; the deployment repo (see OD-2).

## Current State Evaluation

Stages:

| Stage | GitLab | GitHub |
|---|---|---|
| Env prep | `install-node`, `prepare-test-db` | `route`, `changes` |
| Checks | `validate.yml` | `ci.yml` lint-ts, typecheck, codegen-drift, lint-python |
| Test | `test.yml` (off on dev-2.2/2.3) | `ci.yml` test-* → `CI OK` |
| Base images | `warm-up-base-images`, `build-python-base`, in stage `build` | `build.yml` `python-base` |
| Build & push | `build.yml` | `build.yml` `build` |
| Scan | `scan.yml` (Trivy, gitleaks) | `build.yml` image scan; `security.yml` gitleaks, trivy-fs, zizmor |
| Promote | `deploy.yml` → `promote.sh`; prod manual | `deploy.yml` → same `promote.sh`; prod gate only in Environment settings |
| Verify | `verify-dev` only, gateway version only | none |
| Backup | `github-backup` | n/a |

Images (audit 2026-11-20): no ARG, ENV or COPY carries an environment host; `.dockerignore:35-36` keeps `.env*` out. `apps/harness/Dockerfile:122` sets `TEMPORAL_ADDRESS=temporal:7233`, a bootstrap transport default allowed by rule 00 and overridable. `apps/api/Dockerfile:56` `ARG DATABASE_URL` is builder-only for `prisma generate`. There is no doc for running a built image on localhost.

Hardcoded pipeline values to change (AC-3):

| Where | Today | Becomes |
|---|---|---|
| `.gitlab/ci/notify.yml:48` | literal `github.com/4bits-vn/project-hope-v2.git` in the script | `GITHUB_BACKUP_REPO` (default = today's value) |
| `.gitlab/ci/deploy.yml:158,350` | literal `https://staging.hope.arcaai.com` | `environment:url: $VERIFY_CONSOLE_URL` (env-scoped) |
| `.gitlab/ci/deploy.yml:187` | prod environment has no URL | same, env-scoped |
| `.gitlab/ci/deploy.yml:221-300` | `verify-dev` inline, `DEV_HEALTH_URL` | `verify-deploy.sh`, `VERIFY_API_URL` (`DEV_HEALTH_URL` still read as a fallback) |
| `.gitlab/ci/deploy.yml:61` | job-level `DEPLOY_REPO_URL` | global `variables:` default, same value |
| `.gitlab/ci/deploy.yml:130,151,171` | overlay paths | unchanged (already `variables:`, overridable) |
| `.gitlab/ci/deploy.yml:74`, `publish.yml:129` | `ci@arcaai.com`, `GitLab CI` | `CI_GIT_AUTHOR_EMAIL`, `CI_GIT_AUTHOR_NAME` |
| `.gitlab/ci/promote.sh:389` | `${PUBLIC_REGISTRY_HOST:-registry.taphuynh.dev}` | default declared in `.gitlab-ci.yml` `variables:`; script requires it set |
| `.github/workflows/mirror-images.yml:80-83` | `ghcr.io`, `github.repository`, `GITHUB_TOKEN` | `vars.IMAGE_REGISTRY \|\| 'ghcr.io'`, `vars.IMAGE_NAMESPACE`, `registry-login` action |
| `.github/workflows/deploy.yml` | bot git identity literal; no verify; no tag guard | `vars.DEPLOY_GIT_AUTHOR_NAME/EMAIL` with defaults; verify step; tag guard |

Already variables (kept): `REGISTRY`, `VAULT_*`, `GITHUB_BACKUP_BRANCH`, `KUSTOMIZE_IMAGE`, overlay paths, Vault roles (GitLab); `IMAGE_REGISTRY`, `IMAGE_NAMESPACE`, `IMAGE_PULL_REGISTRY`, `DEPLOY_*`, `CI_RUNS_ON` and friends (GitHub). GitLab precedence: project/group CI/CD variables override `.gitlab-ci.yml` `variables:` at both levels, so a `variables:` default is DevOps-overridable.

Runtime values per environment (origin, domain, base URL) belong in the GitOps overlays of `hope-v2-deployment` (`configMapGenerator`), which DevOps owns. The pipeline only pins image digests there and never writes runtime config. Today dev sets `CONSOLE_GATEWAY_ORIGIN` (`overlays/dev/kustomization.yaml:608`); staging, prod and standalone do not, and `base/config/admin-console.env:9` still sets the dead `NEXT_PUBLIC_API_HOST`.

## Implementation Plan

1. `.gitlab/ci/verify-deploy.sh` (new, POSIX sh, used by both CIs): AC-1, AC-2, with today's `verify-dev` diagnostics. Test `.gitlab/ci/tests/verify-deploy.test.sh` (fake `curl` on `PATH`), run by the `promote-pin-idempotence` job.
2. GitLab: stages `base` and `verify`; move the two base jobs; `verify-dev/staging/prod` on the script; the AC-3 GitLab rows.
3. GitHub: `deploy.yml` tag guard, verify step (Environment variables `VERIFY_API_URL`, `VERIFY_CONSOLE_URL`, `EXPECTED_GATEWAY_ORIGIN`), git identity vars; `mirror-images.yml` registry vars.
4. Docs: `docs/operations/ci-cd-variables/README.md`, `docs/operations/run-images-locally/README.md`, `.github/CI.md`, `.github/RELEASING.md`.

Test-impact map: `verify-dev`'s inline script is replaced (no test pins it). `pin-images.test.sh`, `.github/scripts/test_image_plan.py` and the services contract test are unaffected: `services.json`, image names and the pin logic do not change. `promote.sh` changes only the `PUBLIC_REGISTRY_HOST` default source; `promote-pin-idempotence` re-runs it.

Gates: stage ② `sh .gitlab/ci/tests/verify-deploy.test.sh`, `sh .gitlab/ci/tests/pin-images.test.sh`, shellcheck, actionlint, GitLab CI lint (`validate_ci_lint`), `docker run` of `admin-console` and `api` per the new local doc. Stage ③ after the merge: the same on `dev-2.3`. A real promotion is NOT a gate of this ticket; the first one happens on the next `dev-2.3` push.

## Open decisions

- OD-1: ticket number TASK-1184.
- OD-2: deployment repo. Recommended: a separate change there, once DevOps gives the staging, prod and on-prem hosts: set `CONSOLE_GATEWAY_ORIGIN` per overlay, drop `NEXT_PUBLIC_API_HOST`, rewrite the build-time sections of `docs/deployment-runbook.md` and `docs/aws-eks/*`. Until then verify skips the origin check on staging and prod.
- OD-3: dev verify defaults in YAML: API `https://api.taphuynh.dev`, console `https://admin.taphuynh.dev`, expected origin `https://api-dev.taphuynh.dev`. Recommended: keep as `variables:` defaults for dev only (overridable); staging and prod have no defaults.

## Approval

- 2026-11-20, owner ("Approve + deploy repo"): plan v2 as written, OD-1 TASK-1184, OD-3 dev defaults, and OD-2 widened: the deployment-repo change lands in this ticket. Values come from each overlay's own ingress host: staging `https://api-staging.taphuynh.dev`, prod `https://api.taphuynh.dev`; `standalone` (the template for on-prem and any cluster) stays unset, meaning same-origin, and its doc says how to set it; `orbstack` keeps its value under the new name. Pushing the deployment repo needs its own yes.

## Implementation Summary

Monorepo (`agent/issue-101-pipeline-f9ec8f`):

| Area | Change |
|---|---|
| Verify | `.gitlab/ci/verify-deploy.sh` (new): AC-1 gateway build, AC-2 console gateway origin (`same-origin` is an explicit value; GitHub variables cannot be empty). Reads the FIRST `__HOPE_RUNTIME_CONFIG__`, because Next.js repeats it escaped in the RSC payload. Tests `.gitlab/ci/tests/verify-deploy.test.sh` (22 cases, fake `curl`), CI job `verify-deploy-script` |
| GitLab stages | `base` (`warm-up-base-images`, `build-python-base`) and `verify` (`verify-dev`, `verify-staging`, `verify-prod`); `.dev-endpoints` holds dev's defaults; `verify-prod` sets `VERIFY_REQUIRED=true` |
| GitLab variables | `GITHUB_BACKUP_REPO`, `PUBLIC_REGISTRY_HOST`, `DEPLOY_REPO_URL`, `CI_GIT_AUTHOR_NAME/EMAIL` as `.gitlab-ci.yml` defaults; environment URLs from `VERIFY_CONSOLE_URL`; `promote.sh` requires `PUBLIC_REGISTRY_HOST` instead of assuming a host |
| GitHub | `deploy.yml`: production tag guard, Verify step, `vars.DEPLOY_GIT_AUTHOR_*`; `mirror-images.yml`: `IMAGE_REGISTRY` / `IMAGE_NAMESPACE` |
| Docs | `docs/operations/ci-cd-variables/README.md`, `docs/operations/run-images-locally/README.md`, `.github/CI.md`, `.github/RELEASING.md`, rule 09 stage list |

Deployment repo (`agent/task-1184-console-origin` in `../hope-v2-deployment-task-1184`, commit `8c6b0d2`): `CONSOLE_GATEWAY_ORIGIN` in staging, prod, aws-dev and aws-prod (each overlay's own api host), orbstack renamed from `NEXT_PUBLIC_API_HOST`, standalone unset (same-origin) with a new-environment checklist item; `NEXT_PUBLIC_API_HOST` removed from base; build-time console docs (runbook §5, EKS runbook and day-1 checklist, drawio note) now describe the runtime value; the two EKS "check 4" commands, which grepped the bundle for the host and would now always fail, read the runtime config instead.

### Gate evidence (stage ②, 2026-11-20)

| Gate | Result |
|---|---|
| `sh .gitlab/ci/tests/verify-deploy.test.sh` | RED first (script missing: 127), then `all passed` on macOS sh, in `alpine:3.21` and in the kustomize image; the RSC-copy case was RED (2 failed) against a captured real `/login` before the fix |
| `pin-images.test.sh` (kustomize v5.4.3 image) | `pin-images: all tests passed` |
| `.github/scripts/test_image_plan.py` | `13 passed` |
| shellcheck (`verify-deploy.sh`, its test), `sh -n promote.sh` | clean |
| actionlint `.github/workflows/*.yml` | clean |
| YAML parse of every changed GitLab file (with `!reference`) | ok |
| GitLab CI lint (`validate_project_ci_lint`) | NOT RUN yet: local includes resolve from a remote ref, so it needs the branch pushed |
| Deployment repo: render of dev, staging, prod, standalone, aws-dev, aws-prod; `check-config-refs.py`; `check-envfrom-coverage.py`; gitleaks | all render; `301 ... resolve`; `every managed key ... visible`; `no leaks found`. Dev render diff vs `main`: only the console ConfigMap (one key gone) and its env, so one console rollout |
| Console image built locally, bundle grep | 0 files |
| Same console image, two origins | `/login` serves the given origin, or `{}` when unset; `verify-deploy.sh` passes on the right origin and fails on a wrong one |
| `api` image, no data plane | exits at start naming a missing variable (fail closed) |

NOT RUN: a real promotion (first one on the next `dev-2.3` push), the `api` and Python images against a local data plane (other sessions were using this machine), zizmor, rendering `orbstack` (not in the deployment repo's CI either).

Follow-ups noted, not done: `scripts/env-consumer-inventory.generated.json` in the deployment repo still lists `NEXT_PUBLIC_API_HOST` (regenerated by the monorepo's `scripts/env-consumer-inventory.py --write`; harmless to the gate); committed `apps/{api,nlp}/.env.prod` reference files hold a real on-prem IP (`10.10.1.100`), not copied into images.

## Change History

- 2026-11-20: Ticket created. GitHub `main` changes (TASK-1182 Actions pipeline, #105–#108) brought into `dev-2.3` as `c3d7a0714` and pushed to GitLab with owner approval.
- 2026-11-20: Plan v1 (verify only) reviewed by the owner, who widened the scope to configurable pipelines and portable images. Three read-only audits (GitLab CI, GitHub Actions, images); plan v2 above.
- 2026-11-20: Implemented in both repos; stage ② gates above. Owner approval for plan v2 with the deployment repo (OD-2 widened).
- 2026-11-20: Stage ③. GitLab CI lint of the branch (pushed with `ci.skip` for the lint only): `valid: true`, no errors or warnings; merged YAML shows stages `… test, base, build, … deploy, verify, notify` and the verify jobs as designed. Merged into `dev-2.3` as `ab1a5bdf7` from the primary checkout; after the merge `verify-deploy.test.sh` all passed, `pin-images` all passed, `test_image_plan.py` 13 passed, shellcheck and actionlint clean, CI files identical to the linted branch. `verify-deploy.sh` run against LIVE dev (`api.taphuynh.dev`, `admin.taphuynh.dev`, expected `https://api-dev.taphuynh.dev`): both checks ✓, exit 0. `dev-2.3` NOT pushed: owner holds it until the issue-104 session's `e41972387`, which sits below this merge, is ready. Deployment repo: fast-forwarded `main` to `8c6b0d2` and pushed (owner yes); its pipeline #1735 was running at the time of writing.
