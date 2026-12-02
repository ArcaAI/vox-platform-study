# Release runbook — scripts, Changesets, and cutting a version

## Summary

- Hands-on procedure for cutting a version: npm SDK packages (Changesets, published locally) and service images (git tag).
- Last verified: 2026-11-30 against hope-v2@dev-2.3 (`.changeset/config.json`, root `package.json` scripts, `.gitlab/ci/publish.yml`, `.gitlab/ci/deploy.yml`, `.gitlab/ci/promote.sh`) and `versioning.md`.
- Applies to all environments: a tag builds images, it never deploys. Cluster deploy/rollback lives in `hope-v2-deployment` → `docs/deployment-runbook.md`.
- Start at §1, then §3 (SDK) or §4 (service) or §5 (full `ALL-*` train).

| | |
|---|---|
| **Companion to** | [versioning.md](./versioning.md) — that document owns the tag grammar and what CI does with a tag. This one is the hands-on procedure: which command to run, in which order, and what will bite you. |
| **Audience** | Whoever is cutting the release. |

---

Contents: [1 Two version systems](#1-the-one-thing-to-understand-first) · [2 Scripts](#2-scripts-and-when-each-is-right) · [3 npm packages](#3-releasing-npm-packages-the-sdk-family) · [4 Services](#4-releasing-a-service) · [5 `ALL-*` train](#5-cutting-a-platform-train-all---the-full-sequence) · [6 Rules](#6-rules-that-will-bite) · [7 Troubleshooting](#7-if-something-goes-wrong)
See also: [versioning.md](versioning.md) · [vox-sdk-release](vox-sdk-release/README.md) · [deployment/README.md](deployment/README.md)

## 1. The one thing to understand first

**This repo has two version systems, and they do not overlap.** Nearly every release mistake
comes from applying one system's rules to the other's artifact.

| | npm packages | Services and apps |
|---|---|---|
| **What** | `@arcaai/vox`, `vox-node`, `vox-codegen`, `room`, `stt`, `pipeline`, `types`, plus `json-schema-subset` (a `workspace:*` runtime dependency of `vox`, built and published with the family but not in the `fixed` group) (the client-AI packages `vad` / `noise-filter` / `med-ner` were deleted in 4.0.0, TASK-1006) | `apps/api`, the Python services, `admin-console` |
| **Ships as** | a tarball in GitHub Packages (`npm.pkg.github.com`) | a container image |
| **Versioned by** | **Changesets** → the version in `package.json` | **the git tag** → baked into `/app/build-info.json` at build time |
| **You bump it by** | `pnpm changeset`, then `pnpm changeset:version` and a LOCAL publish ([vox-sdk-release](./vox-sdk-release/README.md)) | pushing a tag |
| **`package.json` version** | authoritative | **meaningless — never edit it** |

> **Why `package.json` is meaningless for services.** `apps/api` reported `0.1.0` in every
> deployed environment for exactly as long as anyone read its `package.json` for a version.
> The tag is the version. Apps are `private: true` so Changesets cannot touch them; do not
> "fix" that.

---

## 2. Scripts, and when each is right

```bash
pnpm changeset             # describe a change — run this WITH your PR, not at release time
pnpm changeset:status      # what would be released, and what has no changeset yet (diffs against origin/dev)
pnpm changeset:version     # consume changesets → bump package.json + write CHANGELOGs   [operator, at release time]
pnpm changeset:publish     # push tarballs to the registry                                [the CI job; no-op after a local publish]
```

**Owner rule: SDK releases are published locally, never by the CI `publish-sdk` job** — follow
[vox-sdk-release/README.md](./vox-sdk-release/README.md). While writing a change you run only
`pnpm changeset`; the operator runs `changeset:version` and publishes at release time.

### `scripts/publish-sdk.sh` (`pnpm sdk:publish`) — the scripted local publish

This is the scripted form of the LOCAL release path (its header states the owner rule). Version
first with Changesets (`pnpm changeset:version`, which moves the whole `fixed` group together and
writes the CHANGELOGs), commit, then run it with **that same version** — its bump step is then a
no-op and it builds and publishes in dependency order. Do not hand-type a different version: that
is precisely how the SDK family drifted (`@arcaai/pipeline` sat at `2.0.6` while the rest moved to
`3.0.0`). Use `--dry-run` first; push the `SDK-<ver>` tag only afterwards.

---

## 3. Releasing npm packages (the SDK family)

### While writing the change

```bash
pnpm changeset
```

Pick the packages, pick major/minor/patch, and write **one line a consumer would understand** —
it lands verbatim in the published CHANGELOG. Commit the generated `.changeset/*.md` file with
your code. That is the whole author-side obligation.

**Picking the bump.** Anything a consumer must react to is `major`: a renamed export, a changed
request or response shape, a removed path, a new required option. If you are unsure between
`minor` and `major`, it is `major` — an unexpected major costs someone an afternoon; an
unexpected breaking change costs them a production incident.

**The eight SDK packages move together.** `fixed` in `.changeset/config.json` groups `vox`,
`vox-node`, `vox-codegen`, `room`, `stt`, `pipeline`, `types` and the private
`vox-node-codegen`, so a changeset touching any one of them bumps **all eight** to the same
version (the private one is versioned but never published). This is deliberate (`08-vox-sdk.md`): a consumer pairing `vox@4` with `room@3` is a
support problem nobody wants. Do not try to release one of them alone.

### At release time

Manual, from the operator's machine — owner rule, never the CI `publish-sdk` job. Run
`pnpm changeset:version` (bump + CHANGELOG) on the active branch, commit, then publish per
[vox-sdk-release/README.md](./vox-sdk-release/README.md); only afterwards push the protected
`SDK-<ver>` tag, whose `publish-sdk` job is then a no-op (`changeset publish` skips versions
already on the registry).

### Checking before you cut

```bash
pnpm changeset:status
```

- *"Some packages have been changed but no changesets were found"* → a real change is about to
  ship silently unversioned. Add one, or `pnpm changeset --empty` if it genuinely needs no
  release (a test-only or docs-only change).
- Exit 0 with a bump list → that is exactly what `changeset version` will bump and the local publish will ship.

---

## 4. Releasing a service

Services are not touched by Changesets at all. Follow [versioning.md](./versioning.md) §2–§3:
push a tag matching `<SVC>-<M>.<m>.<p>` (e.g. `TEXT-2.1.0`) or `ALL-<M>.<m>.<p>` for the platform
train. CI builds the image, captures the digest, registers the release row, and generates the
technical changelog from commits.

**A tag does not deploy anything.** Reaching production is a separate, manual digest promotion —
never a rebuild. versioning.md §4 is the authority.

---

## 5. Cutting a platform train (`ALL-*`) — the full sequence

This is the only flow that touches both systems.

1. **Land the work.** Every PR that changes a published package carries its own changeset.
2. **Check the ledger is clean.**
   ```bash
   pnpm changeset:status
   pnpm verify              # lint:all + typecheck:all + docs:check + test
   ```
3. **Write the human release note.** CI generates a *technical* changelog from commits and, on
   an `ALL-` tag only, a **draft** `ChangelogEntry`. The draft is pre-filled from `feat` and
   breaking-change commits and is **not publishable as-is** — a global admin edits it into plain
   language in the admin console. Draft it in the repo first, under
   [`docs/operations/release-notes/`](./release-notes/), so it is reviewable in the PR rather
   than typed into a web form at the last minute. [`ALL-2.2.0.md`](./release-notes/ALL-2.2.0.md)
   is the worked example; [`dev-2.3-changelog.md`](./release-notes/dev-2.3-changelog.md) is a
   point-in-time branch changelog.
4. **Push the tag.** `git tag ALL-<M>.<m>.<p> && git push origin ALL-<M>.<m>.<p>`. The grammar accepts any
   SemVer core; the most recent platform tags (`ALL-26.10.2`, `ALL-26.10.11`) use a `YY.MM.DD` core.
5. **Let CI run.** Images built and scanned, digests captured, release rows registered, and the
   `changelog-draft` job (`.gitlab/ci/publish.yml`) renders the draft payload as a pipeline artifact.

   > **The `publish-sdk` job also runs on every `ALL-*` and `SDK-*` tag** (`.gitlab/ci/publish.yml`
   > rules). It runs `changeset version` + `changeset publish`; after a local publish (§3) both are
   > no-ops. It fails immediately if the masked, protected CI variable `GITHUB_PACKAGES_TOKEN`
   > (GitHub PAT, `write:packages`) is unset, so a red `publish-sdk` on an `ALL-*` tag usually means
   > the token is missing, not that the release is broken. When it does publish, it pushes the
   > version-bump commit to the `release-sdk` branch using `NPM_PUBLISH_TOKEN`.

   > **The draft reaches a gateway only if you point it at one.** `changelog-draft` POSTs to
   > `/admin/changelog` when `HOPE_GATEWAY_URL` is set, using the service account in
   > `HOPE_SVC_CLIENT_ID` / `HOPE_SVC_CLIENT_SECRET` (masked + protected; it needs
   > `svc:admin:changelog:manage`, and an API key can never reach that route). Without the
   > variable the job still renders `changelog-draft.json` as an artifact and prints the by-hand
   > command. To post it yourself at any time:
   >
   > ```bash
   > HOPE_GATEWAY_URL=… HOPE_SVC_CLIENT_ID=… HOPE_SVC_CLIENT_SECRET=… pnpm changelog:draft ALL-<M>.<m>.<p> --post
   > ```
   >
   > Between `ALL-2.1.0` and `ALL-2.2.0` this job did not exist at all, which is why the
   > console's What's New screen held zero rows across 1,257 commits (TASK-953).
6. **Publish the release note** from the admin console. Until a global admin publishes it, it is
   invisible to every tenant.
7. **Promote to an environment** — a separate step, digest only (versioning.md §4). Dev and staging
   promote automatically from `dev-*` / `staging-*` branch pipelines (`promote-dev`, `promote-staging`);
   prod is the manual `promote-prod` job on a `vX.Y.Z` tag, which pins the prod overlay in the
   deployment repo (`.gitlab/ci/promote.sh`). Argo CD, not CI, applies it to the cluster.

---

## 6. Rules that will bite

**Never hand-edit a published package's version.** It is how `pipeline` fell a major behind the
family and stayed there unnoticed. If you find yourself typing a version number into a
`package.json`, stop — that is `pnpm changeset`'s job.

**A public-but-unpublished package must be in `ignore`.** `.changeset/config.json` `ignore` currently
lists `admin-console`, `async-contract`, `workflow-contract`, `api`, `applications`, `database`,
`domains` and `utils`. Miss one and `changeset publish` will try to push it to the registry.
(`vox-codegen` was removed from `ignore` in TASK-931: it is published with the family.)

**But an ignored package may not be a dependency of a published one.** Changesets validates this
and refuses to run. `@arcaai/json-schema-subset` is a `workspace:*` runtime dependency of
`@arcaai/vox`, so it must be published, and it must be in the publish job's build list — it was
missing from that list, which would have shipped a `@arcaai/vox` whose dependency could not be
resolved.

**A new app must be `private: true` from its first commit.** Otherwise `changeset publish` will
attempt to npm-publish a deployable service.

**`changeset version` is destructive to changeset files** — it consumes and deletes them. That is
correct behaviour, but it means running it locally to "see what would happen" loses the files
unless you discard the working tree afterwards. Prefer `pnpm changeset:status`.

**An untagged build can never reach production.** It is versioned `0.0.0-<branch>.<sha8>` by
design (versioning.md §5).

---

## 7. If something goes wrong

| Symptom | What it means | Do |
|---|---|---|
| `changeset status` exits 1 with *"no changesets were found"* | A change is about to ship unversioned | `pnpm changeset`, or `--empty` if no release is warranted |
| *"Invalid tree: X depends on the skipped package Y"* | An `ignore` entry is a dependency of a published package | Remove Y from `ignore` and add it to the publish job's build list |
| Publish half-succeeded | Some tarballs are in the registry, some are not | Re-running `changeset publish` is safe — it skips versions already present. Only if that fails, use `pnpm sdk:publish:dry` to inspect, then the break-glass script |
| Published `@arcaai/vox` fails to install | A `workspace:*` dependency was not published alongside it | Check the publish job's build list against `dependencies` |
| `publish-sdk` fails at once with *"GITHUB_PACKAGES_TOKEN is not set"* | The CI variable for GitHub Packages is missing | Set it (masked + protected), or ignore the job when the SDK was already published locally |
| A service reports version `0.0.0-…` | It was built from an untagged commit | Expected. Tag it and rebuild; do not edit `package.json` |
