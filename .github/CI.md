# GitHub Actions CI

Port of the GitLab pipeline (`.gitlab-ci.yml` + `.gitlab/ci/*`) to GitHub Actions.
The GitLab files stay in place: `.github/services.json`, `promote.sh` and the
services contract test still reference them, and the GitLab mirror is still fed.

| Workflow | Replaces (GitLab) | Runs on |
|---|---|---|
| `ci.yml` | the whole pipeline: install, validate, test, then build, release and deploy | PRs, merge queue, pushes to `main`/`maintenance/**`, release tags, nightly, manual |
| `build.yml` | build, image scan, sbom/sign | called by `ci.yml` after `CI OK` |
| `deploy.yml` | deploy (`promote.sh` digest promotion) + verify (`verify-deploy.sh`) | called by `ci.yml` after the images |
| `release-sdk.yml` | `publish-sdk`, `changelog-draft` | called by `ci.yml` on `SDK-*`/`ALL-*` tags after `CI OK`; manual (dry run) |
| `security.yml` | `scan-gitleaks`, `scan-source` (+ zizmor workflow audit) | PRs, merge queue, `main`, weekly |
| `mirror-images.yml` | `mirror-images` | weekly, manual |
| `harness-eval.yml` | (already GitHub) hermetic harness eval gate | `apps/harness/**` changes |

**Pipeline:** change detection → lint, typecheck, tests → `CI OK` → images → GitHub
Release (tags) → deploy. Nothing is built, pushed, released or deployed unless every
test job passed. Releasing and deploying: [RELEASING.md](RELEASING.md).

**Required checks:** `CI OK` (every test job; path-skipped jobs count as passing) and
`Images OK` (the image build of a PR, or skipped when no image changed).

**Where it runs:** every workflow starts with a `route` job (`.github/actions/pick-runner`)
that picks the runner pool for the rest of the run. GitHub can't fall back between pools
by itself, because the two pools share no labels.

| Setting | Effect |
|---|---|
| variable `CI_RUNS_ON` | Pins every job, for example `"ubuntu-latest"` or `["self-hosted","Linux","X64"]` |
| secret `RUNNER_ROUTER_TOKEN` | Fine-grained token with *Administration: read* on this repo. With it, the router picks self-hosted whenever one is online and idle. |
| variable `CI_ALLOW_HOSTED` | `true` allows GitHub-hosted runners when no self-hosted runner is idle (or when idleness is unknown) |
| variable `CI_ROUTER_RUNS_ON` | Where the route job itself runs. The default is self-hosted; set `"ubuntu-latest"` once hosted minutes are available, so routing still works when every self-hosted runner is busy. |

With nothing set, everything runs on the self-hosted pool. Steps that only make sense on
a disposable GitHub VM (`sudo` disk cleanup, Playwright `--with-deps`) are skipped on
self-hosted runners. Setting up self-hosted runners, their shared download cache and
cleanup: [RUNNERS.md](RUNNERS.md).

**What runs:** `.github/scripts/ci-changes.py` diffs HEAD against the commit of the
last fully successful CI run on the same branch, if that commit is an ancestor of
HEAD. It matches the changed files against `.github/ci-filters.json`, and only the
jobs whose scope changed run. A docs-only push, or a re-run of an already-green
commit, skips every test job. Before a branch has a green run, the diff base is
the PR merge-base or the previous push. Merge-queue, nightly, manual and release-tag runs test
everything, and so does any run where the API or `git diff` fails. Manual runs
with `skip_tests` don't count as green.

**Fitting hosted runners (4 vCPU / 16 GB):**
- `@arcaai/applications` and admin-console run as 4 vitest shards each (2 on
  self-hosted runners, which keep their caches; the route job decides).
- Playwright CT runs per browser and shard; Firefox and WebKit use one worker.
  On self-hosted runners it runs in the Playwright image for the pinned version.
- turbo is capped at 2 tasks (`TURBO_CONCURRENCY`).
- Jobs free runner disk before pulling the timescaledb image and ML wheels.
- Python suites install from `uv.lock` (`uv sync --frozen`), never a fresh resolve.

**Images** (`build.yml`, `.github/scripts/image-plan.py`): only images whose sources
changed are built. Each image is tagged `src-<hash>`, a hash of its `services.json`
entry, Dockerfile and `paths` (plus the Python base for Python images), so the same
sources are built once. A PR builds and scans the images it changes and pushes
nothing. On `main`, with a registry, every image whose `src-<hash>` is not in the
registry is built; then every image gets this commit's `sha-<sha8>` and
`<ref>-<sha8>` tags by copying its manifest (no rebuild). Without a registry, `main`
builds and scans the changed images only. Every pushed image carries BuildKit SLSA
provenance and an SBOM; every build must pass a Trivy gate on fixable CRITICALs.
Set `COSIGN_SIGNING_ENABLED=true` for keyless cosign signatures (logged in the public
Rekor transparency log). A manual run can force images with `images: all` or a list.

**Not ported, on purpose:**
- `github-backup`: GitHub is now the remote.
- Vault/OIDC secret loading: tests use disposable Postgres/Redis with per-run credentials.
- `stt-quality-gate`, `harness-eval-gate`: these need a live GPU stack or LM Studio,
  which has no GitHub-hosted equivalent.
- `warm-up-base-images`: specific to the old self-hosted runner.
- The dev-2.x `SKIP_TESTS` overrides: use the `skip_tests` input on a manual run instead.

**Settings checklist** (everything is off until set):

| Setting | Where | Turns on |
|---|---|---|
| `IMAGE_REGISTRY` (+ optional `IMAGE_NAMESPACE`) | repository variable | pushing images, GitHub Releases |
| `REGISTRY_USERNAME`, `REGISTRY_PASSWORD` | repository secrets | a registry other than `ghcr.io` |
| `DEPLOY_ENVIRONMENTS`, e.g. `dev,staging,production` | repository variable | deploys to those environments |
| `DEPLOY_REPO_URL`, `DEPLOY_TOKEN_USERNAME`, `DEPLOY_OVERLAY_PATH`, `IMAGE_PULL_REGISTRY` | environment variables | where and how each environment deploys |
| `DEPLOY_TOKEN` | environment secret | write access to the deployment repo |
| `VERIFY_API_URL`, `VERIFY_CONSOLE_URL`, `EXPECTED_GATEWAY_ORIGIN` | environment variables | post-deploy verify (`.gitlab/ci/verify-deploy.sh`) |
| `DEPLOY_GIT_AUTHOR_NAME`, `DEPLOY_GIT_AUTHOR_EMAIL` | environment variables | author of deployment-repo commits |
| required reviewers on `production` | environment protection | approval before production |

**Optional configuration:**
- Variable `HOPE_GATEWAY_URL` and secrets `HOPE_SVC_CLIENT_ID` / `HOPE_SVC_CLIENT_SECRET`
  post the `ALL-*` changelog draft.
- Environment `sdk-release`: add reviewers to gate SDK publishes.
