# Releasing and deploying

How images move from a merged commit to dev, staging and production. Everything
here runs in `ci.yml`, after every test job passed (`CI OK`). What to configure:
the settings checklist in [CI.md](CI.md).

## The model: build once, promote many

- Every image is tagged `src-<hash>`, a hash of exactly the files it is built from.
  The same sources are never built twice.
- Each commit on `main` gets `sha-<sha8>` on every image (copied from its `src`
  tag, no rebuild), so "the images of commit X" is always a complete set.
- Environments pin images **by digest** in the deployment repo
  (`.gitlab/ci/promote.sh`, Kustomize), and Argo CD syncs them. A tag can move; a
  digest cannot.
- A release does not rebuild what `main` already built and tested. It adds version
  tags to those same digests.

| Event | Tests | Images | Release | Deploy |
|---|---|---|---|---|
| Pull request | changed scopes | changed images built and scanned, not pushed | — | — |
| Push to `main` | changed scopes | missing images built and pushed; all stamped `sha-<sha8>` | — | `dev` |
| Release tag | everything | selected images promoted (built only if missing) | GitHub Release | `staging`, then `production` after approval |
| Manual run | everything (or skipped) | `auto`, `all`, or a list | — | `dev` (from `main`) |

## Cutting a release

Tag grammar (`packages/utils/src/version-grammar.ts`, checked in CI):

- `ALL-<semver>`: the platform train, every image plus the SDK.
- `<SVC>-<semver>`: one service family, e.g. `TEXT-2.4.0`, `API-1.9.1`. Prefixes:
  `API`, `ADMIN`, `GUARD`, `HARNESS`, `NLP`, `TEXT`, `STT`, `TTS`.
- `SDK-<semver>`: the SDK packages only (no images).
- A pre-release suffix (`ALL-2.5.0-rc.1`) marks the GitHub Release as a pre-release.

Tag a commit that is already on `main` and green, so its images already exist:

```bash
git tag -s ALL-2.5.0 <commit> -m "ALL-2.5.0"
git push origin ALL-2.5.0
```

The tag run then:

1. runs the full test suite again on that commit;
2. checks every selected image's `src-<hash>` is in the registry (builds any that
   are missing), and tags it `2.5.0` and `ALL-2.5.0` on the same digest;
3. creates the GitHub Release with each image's digest reference;
4. deploys to `staging`, then waits for a reviewer on `production`; each deploy
   ends with the verify step. `deploy.yml` refuses production for a run that is
   not for a tag.

Protect release tags (Settings → Rules → Rulesets, target tags `*-*`): restrict
creation to maintainers and block updates and deletions. A release tag must never
move.

## Rolling back

Deploys refuse to move an environment to an older commit (the freshness guard in
`promote.sh`), so a rollback is deliberate: run **CI** manually on the commit or tag to
return to, with `allow_stale` ticked. The deployment-repo commit records the
override. For production, re-run on the previous release tag.

## Turning it on

1. Registry: set `IMAGE_REGISTRY` (and `REGISTRY_USERNAME` / `REGISTRY_PASSWORD` for a
   registry other than `ghcr.io`). The next `main` run builds every image once.
2. Environments: create `dev`, `staging` and `production` (Settings → Environments),
   give each `DEPLOY_REPO_URL`, `DEPLOY_TOKEN` and `DEPLOY_TOKEN_USERNAME`
   (`x-access-token` for GitHub, `oauth2` for GitLab), and add required reviewers to
   `production`. Restrict `production` to release tags (deployment branches and
   tags: `*-*`).
3. Verify: give each Environment `VERIFY_API_URL`, `VERIFY_CONSOLE_URL` and
   `EXPECTED_GATEWAY_ORIGIN` (the overlay's `CONSOLE_GATEWAY_ORIGIN`, or `same-origin`).
   After each promotion `deploy.yml` waits for the gateway to report the commit and
   checks the console sends the browser to that environment's gateway (issue #101).
   An unset value skips its check with a warning; production fails without
   `VERIFY_API_URL`. All variables: `docs/operations/ci-cd-variables/README.md`.
4. List the environments to switch on: `DEPLOY_ENVIRONMENTS=dev,staging,production`.
   An environment listed here with a missing setting fails loudly; one not listed
   is skipped.
