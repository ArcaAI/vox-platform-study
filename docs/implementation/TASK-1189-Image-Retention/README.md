# TASK-1189 — Image retention: keep 5 builds per image without deleting deployed or promotable images

| | |
|---|---|
| Status | In Progress (plan approved 2026-11-24) |
| Type | infrastructure · **Major** (risk flags: infra/deploy, CI promotion contract) |
| Branch | `dev-2.3` |
| Related | TASK-616 (digest promotion), TASK-990 O-4 (freshness guard), hub review `work/hope-v2/research/image-build-cache-retention-review.md` |

## Requirement Analysis

Owner intent (2026-11-24): keep at most **5 versions** of each app/service image in the GitLab registry (project 6).

**Acceptance criteria**
- AC-1: Given a build on any branch, when `.build-template` pushes, then it pushes exactly ONE tag, `sha-<sha8>` (release-tag builds: the release tag + `sha-<sha8>`).
- AC-2: Given `promote.sh` promotes dev/staging, then it pushes NO tag: the overlay pins the digest of the build's `sha-<sha8>`. A prod promote adds only the release tag `vX.Y.Z`.
- AC-3: Given the cleanup policy runs, then each repo keeps its 5 newest tags (build and release tags alike) and nothing else. A repo holds at most 5 versions.
- AC-4: Given a dev rollback to an earlier build with `PROMOTE_ALLOW_STALE=true`, its digest is pullable while it is among the 5 newest builds.
- AC-5: `hope-python-base` follows the same one-tag rule (no `:latest`, no full-SHA tag).

**Out of scope:** cache repos, stale repos, BuildKit/Dockerfile changes (separate tickets from the hub review). Deleting existing `dev-*`/`cicd-*` tags by hand (the policy ages them out).

**Assumptions:** online GC (registry metadata DB) deletes a manifest once it has no tags, after the 24h review delay. Pods use `IfNotPresent`, so a deleted digest breaks on reschedule or node image GC, not immediately.

## Current State Evaluation (measured 2026-11-24)

- Live policy, project 6: daily, `keep_n: 5`, `older_than` unset, `name_regex: .*`, `name_regex_keep: ^(v[0-9]+\.[0-9]+\.[0-9]+.*|[A-Z]+-[0-9]+\.[0-9]+\.[0-9]+.*)$`. It was updated 2026-11-24 06:27 UTC. The last run (2026-11-23 09:50) deleted nothing, because each repo has about 22 tags. **The first run with keep_n=5 is 2026-11-25 06:27 UTC.**
- `.build-template` (`.gitlab/ci/templates.yml:229-240`) pushes 2 tags per build: `sha-X` plus `dev-X`/`staging-X`/`cicd-X`/`<branch>-X`. So keep_n=5 keeps 2.5 builds.
- `promote.sh:89,372` env-tags the digest `dev-<sha8>`, which `name_regex_keep` does not cover.
- Dev today runs `f0366027` (deployment `origin/main` 6c30517). In every repo its tags are the 5th and 6th newest (behind `54856e4a` and `36b3fd0f`, both `cicd`). Tomorrow's run keeps one of them; the next push removes the other. Online GC then deletes the running digest, and older `sha-*` tags (rollback and promote-prod sources) go in the same run.
- `build-python-base` (`.gitlab/ci/build.yml:138`) tags `:latest` and the full SHA.
- The comment in `.gitlab/ci/publish.yml:912` records keep_n 25 / 90d and is stale.

## Implementation Plan

**Step 0: interim (owner-applied, now).** Set `keep_n` to 5 (it is 1 since 2026-11-24 11:21 UTC), and re-tag the 16 digests dev runs with their commit tag `sha-f0366027`. On 2026-11-24 11:39-11:46 GitLab deleted all but one tag per repo, and online GC deletes those untagged digests from 2026-11-25 11:39 UTC.

1. `.gitlab/ci/lib/image-tags.sh` (new) holds the tag rules; `templates.yml` `.build-template` sources it. Branch builds push `sha-<sha8>` only; release-tag builds push the release tag + `sha-<sha8>`.
2. `promote.sh`: dev/staging no longer push `<env>-<sha8>`; they push no tag at all. Prod still pushes the release tag. `ENV_TAG` stays as the label in the commit message and state file.
3. `build.yml` `build-python-base`: tag `sha-<sha8>` only. Its 7 `BASE_IMAGE` consumers, `sbom-/sign-python-base` and `scan-python-base` move to `:sha-$CI_COMMIT_SHORT_SHA`.
4. Policy (owner-applied): `keep_n: 5`, `name_regex: .*`, `name_regex_keep` empty. Recorded at `publish.yml` §Registry retention.
5. Tag-scheme comments (`templates.yml` header, `.gitlab-ci.yml` header) and rule `09` §Dockerfiles & Images.

**Test list**
- `.gitlab/ci/tests/image-tags.test.sh` (new, plain `sh`, stubbed `docker`):
  - AC-1: dev/staging/cicd/feature branches → `sha-<sha8>`; `ALL-26.11.0` tag → `ALL-26.11.0 sha-<sha8>`.
  - AC-2: `promote_release_tag` is empty for dev/staging and `vX.Y.Z` for prod.
- AC-3/AC-4: live check after step 4: registry DB tag counts per repo (≤ 5), and dev's pinned digests still pullable. Stage ③.

**Test-impact map**
- `validate.yml`: add `image-tags-script` next to `verify-deploy-script` (same `.rules-promote-scripts`, plus `templates.yml`/`build.yml` changes).
- `hope-python-base:$CI_COMMIT_SHA`: build.yml (7 `BASE_IMAGE`), publish.yml (sbom/sign), scan.yml (scan). The `hope-python-base:latest` defaults in local Dockerfiles are local builds, not the registry: unchanged.
- Tag docs: `.gitlab-ci.yml` + `templates.yml` headers, rule 09, `docs/operations/{image-download,run-images-locally}`, `scripts/fetch-images.sh` comments.
- `verify-deploy.sh` reads the build-info sha, not the tag. Expected unaffected; confirm.
- Deployment repo: none. It pins digests.

**Stage-③ gates:** both new shell tests, `validate-ci` lint of the touched YAML, one `dev-2.3` pipeline through `promote-dev` + `verify-dev`, then the AC-3/AC-4 live check after the next policy run.

## Decisions (owner, 2026-11-24)
- OD-1: max 5 versions per image, set by the owner as keep_n 5.
- OD-2 (revised 2026-11-24): deployment uses the commit-hash tag only. No `deployed-<env>` pointer, no `-previous` tag, no env tag. Owner: "for deployment to dev-cluster, we just need to tag using commit hash … no need to use any other tag". The repo already names the service, so the tag is `sha-<sha8>` (e.g. `stt-worker:sha-f0366027`).
- OD-3: release tags are NOT exempt; they count inside the 5. Owner: "max 5 versions of each app/service image, as we always release and deploy to dev".
- Accepted consequences: an image an environment runs is kept only while it is among its repo's 5 newest builds, and a prod release can only use a commit still among them.

## Implementation Summary
Steps 1-3 and 5 done on `dev-2.3`; steps 0 and 4 are owner-applied GitLab settings.

| File | Change |
|---|---|
| `.gitlab/ci/lib/image-tags.sh` (new) | `build_tags`, `promote_release_tag` |
| `.gitlab/ci/tests/image-tags.test.sh` (new) | 7 cases for AC-1/AC-2/AC-5 |
| `.gitlab/ci/validate.yml` | `image-tags-script` job (`.rules-promote-scripts`) |
| `.gitlab/ci/templates.yml` | `.build-template` uses `build_tags`: one tag per branch build |
| `.gitlab/ci/promote.sh` | dev/staging push no tag; prod keeps the release tag |
| `.gitlab/ci/build.yml`, `publish.yml`, `scan.yml` | python-base tagged `sha-<sha8>` only; 10 references moved to `:sha-$CI_COMMIT_SHORT_SHA`; retention record rewritten to the target policy |
| `.gitlab-ci.yml`, rule 09, `docs/operations/*`, `scripts/fetch-images.sh` | tag-scheme text |

**Gate evidence (stage ②, 2026-11-24)**
- RED: `image-tags.test.sh: line 17: …/lib/image-tags.sh: No such file or directory`, exit 1.
- GREEN (macOS sh and `alpine:3.21` busybox sh): `all image-tags tests passed`.
- `verify-deploy.test.sh`: `all passed`. `sh -n promote.sh`: ok. shellcheck: info-level SC1091 only (sourced libs).
- YAML parse of the touched CI files: ok. `git diff --check`: ok.
- NOT RUN: `pin-images.test.sh` (kustomize not on this Mac; the pin path is unchanged). GitLab CI lint and a `dev-2.3` pipeline through `promote-dev` (need a push). AC-3/AC-4 live check (after the next policy run).

**Remaining (owner)**
1. Step 0 now: keep_n 5 (still 1 at 2026-11-24 12:3x UTC; next run 2026-11-25 11:21 UTC). The re-tag is done (Change History).
2. Push `dev-2.3`; check one pipeline through `promote-dev` + `verify-dev`.

Follow-up, not in this ticket: if `COSIGN_SIGNING_ENABLED` is ever armed, cosign's `sha256-*.sig/.att` tags would count toward the 5; add them to `name_regex_keep` then.

## Change History
- 2026-11-24: ticket opened from the build/cache/retention review; plan written; awaiting approval.
- 2026-11-24: owner approved with a strict 5-version cap (OD-3 changed: release tags count); plan updated to a single `deployed-<env>` pointer.
- 2026-11-24: owner dropped the `deployed-<env>` pointer (OD-2 revised): deploy uses the commit-hash tag only. Found keep_n set to 1 and all but one tag per repo deleted (11:39-11:46 UTC).
- 2026-11-24: owner said "Yes, re-tag them". Re-tagged the 16 digests pinned in `overlays/dev` (deployment `origin/main` 6c30517) as `sha-f0366027`, each checked first to exist in its repo with image label `revision` = f0366027; registry PUT 201 for all 16; registry DB check: 16/16 tagged. Done from the GitLab container with a registry token minted by `gitlab-rails runner` (no human credential).
