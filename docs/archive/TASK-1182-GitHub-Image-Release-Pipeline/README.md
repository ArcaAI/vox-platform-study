# TASK-1182 — GitHub Actions: test-gated image builds, releases and deploys

**Status:** Review · **Type:** infrastructure · **Tier:** Major
(risk flags: public release/tag contract, image supply chain, infra/deploy)

## Summary

Make image builds a stage of CI that runs only after every test passes, builds only the
images whose sources changed, and pushes and deploys only once a registry and an
environment are configured. Release tags promote images that were already built and
tested (build once, promote many) instead of rebuilding them.
Status: implemented in PR #107; CI green on self-hosted runners; image build proven
without a registry. Next step: merge, then set `IMAGE_REGISTRY` and the environments
(`.github/RELEASING.md` § Turning it on) to switch on push and deploy.

## Requirement analysis

Owner direction (2026-11-16): best practices over GitLab parity; quality of the pipeline,
the images and the deployment first.

Acceptance criteria:

- **AC-1 Test gate.** Given any test job fails, when CI finishes, then no image is built,
  pushed or deployed. (Builds `needs:` the aggregate `CI OK` job.)
- **AC-2 Changed only.** Given a push that touches only `apps/api/**`, when CI runs, then
  only the `api` image builds. Given a docs-only push, no build job runs.
  Rebuilding `hope-python-base` rebuilds every image built on it.
- **AC-3 No registry, no push.** Given `vars.IMAGE_REGISTRY` is unset, when images build,
  then they are built and Trivy-scanned but not pushed, and the run summary says so.
- **AC-4 No environment, no deploy.** Given an environment's deploy settings are unset,
  when a deploy would run, then it is skipped with a notice, never failed and never
  silently "succeeded".
- **AC-5 Release tags.** Given a valid release tag (`<SVC>-x.y.z` / `ALL-x.y.z`, grammar
  unchanged: `.gitlab/ci/validate-release-tag.ts`), when it is pushed, then the full test
  suite runs, the commit's already-built images are promoted to the release version
  without a rebuild (built only if missing), and a GitHub Release lists each image digest.
- **AC-6 Production approval.** Production deploys only from a release tag and only
  after a reviewer approves the `production` environment.

Out of scope: creating the registry, the environments' secrets and reviewers (owner
setup, documented); changing the release-tag grammar; the SDK publish flow (already done
in `release-sdk.yml`).

## Current state

- `build.yml` is a separate workflow with its own push/tag triggers: images build and push
  regardless of test results, and tags run no tests (CI has no tag trigger).
- On `main`/PRs nothing builds except a `qdrant-init` smoke build; on `dev-*`/`staging-*`/
  `cicd` everything builds, changed or not.
- Push target is hard-wired to GHCR. No deploy workflow exists (GitLab's
  `deploy.yml` + `promote.sh` were not ported).
- `.github/services.json` already carries each image's source `paths`, `pythonBase`,
  `tagPrefixes` and `promotable` flag, and `.gitlab/ci/promote.sh` implements digest
  promotion into the Kustomize deployment repo.

## Implementation plan

Pipeline (one workflow run per push, PR or tag):

```
changes → lint/typecheck/tests → CI OK → images (build.yml, reusable)
                                           → deploy (deploy.yml, reusable, per environment)
```

1. **`ci.yml`:** add release-tag triggers; tags always run the full suite. Add an
   `images` job (`needs: ci-ok`, calls `build.yml`) and `deploy-*` jobs (call `deploy.yml`).
   Manual runs gain an `images: auto | all | <list>` input.
2. **Change detection:** `ci-changes.py` also emits `images`, the services whose
   `services.json` `paths` (plus their Dockerfile and `.github/services.json` entry)
   changed since the last green run. Python-base changes add every `pythonBase` image.
3. **`build.yml`:** `workflow_call` only (no own triggers). Registry from
   `vars.IMAGE_REGISTRY` (+ optional `vars.IMAGE_NAMESPACE`); GHCR logs in with
   `GITHUB_TOKEN`, any other registry with `secrets.REGISTRY_USERNAME`/`REGISTRY_PASSWORD`.
   No registry: build with `load`, scan locally, push nothing; Python images build
   `hope-python-base` in the same job. Tags: `sha-<sha8>` (immutable) and `<branch>-<sha8>`;
   SBOM, provenance and the Trivy gate as today; cosign stays opt-in.
4. **Release (`release.yml`, called on tags):** resolve each selected image's
   `sha-<sha8>` digest; build any that are missing; `imagetools create` the version tags
   (`2.1.0`, `TEXT-2.1.0`) on that same digest; publish a GitHub Release with the digests,
   attestation links and the generated changelog.
5. **`deploy.yml`:** port of `promote.sh` as a reusable workflow on GitHub Environments
   `dev`, `staging`, `production`. Settings per environment: `vars.DEPLOY_REPO`,
   `vars.DEPLOY_OVERLAY_PATH`, `secrets.DEPLOY_TOKEN`. Pins only the images this run built
   (or promoted) into the overlay by digest, keeps the freshness guard, pushes to the
   deployment repo's `main` for Argo CD. Skips with a notice when unset.
   Default wiring: `main` → `dev`; release tag → `staging`, then `production`
   (required reviewers).
6. **Docs:** `.github/CI.md` (flow, settings checklist per environment),
   `.github/RELEASING.md` (how to cut a release, roll back, protect tags).

Test list (lowest layer first):

- `ci-changes.py` unit tests: path → image mapping, python-base fan-out, docs-only → none.
- Plan step dry runs via `act`-free shell tests of the plan script (inputs → JSON).
- Live: a PR touching one service builds one image (no push); a docs-only PR builds none;
  a failing test blocks `images`; with no settings, deploy jobs show "skipped: not configured".

Test-impact map: `tests/contracts/services-manifest.contract.test.ts` reads `build.yml`
and `promote.sh`; it must keep passing (update its expectations if the build job layout
changes). `.github/CI.md` and `.github/RUNNERS.md` references to `build.yml` triggers.

## Open decisions (owner)

- **OD-1** PRs build changed images (no push) to catch Dockerfile breakage before merge.
  Recommended: yes.
- **OD-2** Environments: `main` → `dev` automatically; release tag → `staging`
  automatically, then `production` after approval. Recommended: yes; `dev-*`/`staging-*`
  branch triggers dropped (only `main` exists on GitHub).

## Approval

2026-11-16, owner (in chat): plan approved.
- OD-1: yes, PRs build the images they change (no push).
- OD-2: yes, `main` → dev; release tag → staging → production (approval). `dev-*`/`staging-*` branch triggers dropped.

## Implementation summary

Shipped in PR #107 (branch `ci/self-hosted-runner`).

| File | What |
|---|---|
| `.github/workflows/ci.yml` | Release-tag triggers; `images` (calls `build.yml`, needs `CI OK`), `Images OK` (second required check), `release`, `sdk-release`, `deploy-dev` / `deploy-staging` / `deploy-production` (call `deploy.yml`) |
| `.github/workflows/build.yml` | `workflow_call` only: plan → python-base → build (Trivy gate) → stamp `sha-<sha8>` / `<ref>-<sha8>` / version tags by manifest copy |
| `.github/workflows/deploy.yml` | Reusable GitOps digest promotion through `.gitlab/ci/promote.sh`, per GitHub Environment |
| `.github/workflows/release-sdk.yml` | Called by CI on `SDK-*` / `ALL-*` tags instead of its own tag trigger |
| `.github/actions/registry-login/` | Retrying `docker login`; GHCR via `GITHUB_TOKEN`, other registries via secrets |
| `.github/scripts/image-plan.py` (+ `test_image_plan.py`, 13 tests) | Content hash `src-<hash>` per image (entry, Dockerfile, `paths`, base hash); what to build per mode |
| `.github/scripts/ci-changes.py` | Tags run everything |
| `.gitlab/ci/promote.sh` | `DEPLOY_WORKDIR`, `PUBLIC_REGISTRY_HOST` overridable (defaults unchanged) |
| `.github/CI.md`, `.github/RELEASING.md` | Pipeline, required checks, settings checklist, tag grammar, rollback |

Deviations from the plan:

- Change detection is a content hash (`image-plan.py`), not a diff list in `ci-changes.py`:
  an image is rebuilt exactly when its inputs change, and a tag build reuses whatever
  `main` already pushed.
- Release promotion lives in `build.yml`'s stamp job plus a `release` job in `ci.yml`;
  there is no separate `release.yml`.
- AC-4: environments are switched on by listing them in `vars.DEPLOY_ENVIRONMENTS`. An
  unlisted environment is skipped; a listed one with a missing setting fails loudly (a
  silent skip there would hide a broken deploy).
- Downstream jobs gate on `!cancelled()` plus the explicit `CI OK` / `Images` result: the
  implicit `success()` also checks every upstream job, so a test job skipped for an
  unchanged scope had been skipping the images.

CI stability work found on the way (self-hosted host, 48 cores / 62 GB, shared with k3s):

- vitest capped at `--maxWorkers=2` per job; it had sized its pool from 48 cores, and the
  runners' cgroup hit `memory.high` 7.36 M times. Blanket `--retry=2` removed.
- 12 runners enabled instead of 20 (owner decision, 2026-11-16): 20 jobs drove the load
  average to 100–120; with 12 it peaked at ~50 and the suite passed.
- `apps/stt` `test_order_is_audio_order_when_windows_complete_in_reverse` ordered its
  windows by 10 ms sleeps; it now chains `asyncio.Event`s (owner approved; assertions
  unchanged; 20/20 passes on the host).
- Trivy: the DB is refreshed once (retrying on lock), and scans run `--skip-db-update
  --cache-backend memory`; two images scanning at once had failed on the shared cache lock.

## Gate evidence

| AC | Evidence |
|---|---|
| AC-1 test gate | Run 43844852447: `Test stt` failed → `CI OK` failed, `Images` skipped, `Images OK` failed |
| AC-2 changed only | Run 43844806186 (PR, workflow-only change): plan built 0 images. Run 43866153265 (PR touching `apps/stt/tests`): plan selected only `stt-worker` and `stt-ml-runtime`; both built and scanned concurrently, all checks green |
| AC-3 no registry | Run 43854661721 (manual, `images=qdrant-init,text`): every test passed, both images built and passed the Trivy gate, nothing pushed, stamp skipped |
| AC-5 release tags | `test_image_plan.py` tag-mode cases (13/13 OK). **Not run live**: needs `IMAGE_REGISTRY` |
| AC-4 / AC-6 deploy, approval | **Not run live**: needs the environments (`RELEASING.md` § Turning it on) |

Static gates: actionlint clean; `zizmor --offline --min-severity=medium` no findings.

## Change history

- 2026-11-16 — plan drafted; approved (OD-1, OD-2); implemented; CI stability fixes; 12
  runners on the shared host.
