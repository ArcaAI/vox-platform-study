# GitHub Actions CI

Port of the GitLab pipeline (`.gitlab-ci.yml` + `.gitlab/ci/*`) to GitHub Actions.
The GitLab files stay in place: `.github/services.json`, `promote.sh` and the
services contract test still reference them, and the GitLab mirror is still fed.

| Workflow | Replaces (GitLab) | Runs on |
|---|---|---|
| `ci.yml` | install, validate, prepare, test | PRs, merge queue, pushes to `main`/`dev-*`/`staging-*`/`prod-*`/`cicd`/`maintenance/**`, nightly, manual |
| `security.yml` | `scan-gitleaks`, `scan-source` (+ zizmor workflow audit) | PRs, merge queue, `main`, weekly |
| `build.yml` | build, image scan, sbom/sign | `dev-*`/`staging-*`/`cicd` pushes, `<SVC>-*`/`ALL-*` tags, manual; PR smoke build |
| `release-sdk.yml` | `publish-sdk`, `changelog-draft` | `SDK-*`/`ALL-*` tags, manual (dry run) |
| `mirror-images.yml` | `mirror-images` | weekly, manual |
| `harness-eval.yml` | (already GitHub) hermetic harness eval gate | `apps/harness/**` changes |

**Required check:** make `CI OK` the only required status check. It aggregates every
CI job, and treats path-skipped jobs as passing.

**What runs:** `.github/scripts/ci-changes.py` diffs HEAD against the commit of the
last fully successful CI run on the same branch, if that commit is an ancestor of
HEAD. It matches the changed files against `.github/ci-filters.json`, and only the
jobs whose scope changed run. A docs-only push, or a re-run of an already-green
commit, skips every test job. Before a branch has a green run, the diff base is
the PR merge-base or the previous push. Merge-queue, nightly and manual runs test
everything, and so does any run where the API or `git diff` fails. Manual runs
with `skip_tests` don't count as green.

**Fitting hosted runners (4 vCPU / 16 GB):**
- `@arcaai/applications` and admin-console run as 4 vitest shards each.
- Playwright CT runs per browser and shard; Firefox and WebKit use one worker.
- turbo is capped at 2 tasks (`TURBO_CONCURRENCY`).
- Jobs free runner disk before pulling the timescaledb image and ML wheels.
- Python suites install from `uv.lock` (`uv sync --frozen`), never a fresh resolve.

**Images:** `ghcr.io/arcaai/project-hope/<service>`, tagged `<env>-<sha8>` or
`<release tag>`, plus `sha-<sha8>`. Each image carries BuildKit SLSA provenance
and an SBOM, and must pass a Trivy gate on fixable CRITICALs. Set repository
variable `COSIGN_SIGNING_ENABLED=true` for keyless cosign signatures. Those are
logged in the public Rekor transparency log.

**Not ported, on purpose:**
- dev/staging/prod promotion and deploy (`deploy.yml`, `promote.sh`): CI builds images only.
- `github-backup`: GitHub is now the remote.
- Vault/OIDC secret loading: tests use disposable Postgres/Redis with per-run credentials.
- `stt-quality-gate`, `harness-eval-gate`: these need a live GPU stack or LM Studio,
  which has no GitHub-hosted equivalent.
- `warm-up-base-images`: specific to the old self-hosted runner.
- The dev-2.x `SKIP_TESTS` overrides: use the `skip_tests` input on a manual run instead.

**Optional configuration:**
- Variable `HOPE_GATEWAY_URL` and secrets `HOPE_SVC_CLIENT_ID` / `HOPE_SVC_CLIENT_SECRET`
  post the `ALL-*` changelog draft.
- Environment `sdk-release`: add reviewers to gate SDK publishes.
