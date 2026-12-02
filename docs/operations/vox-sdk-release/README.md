# Vox SDK release — publishing `@arcaai/vox` and its family to GitHub Packages

Purpose: how the `@arcaai/vox` SDK family is versioned and published. Last verified: 2026-11-30 against hope-v2@dev-2.3
(`.changeset/config.json`, `scripts/publish-sdk.sh`, `.gitlab/ci/publish.yml`, each package's `package.json`).
The version decision and the surrounding train are in [release-runbook.md](../release-runbook.md); this page is the publish step.

**Owner rule (2026-09-11, restated 2026-09-25): SDK releases are published LOCALLY by following this runbook, never by
the CI `publish-sdk` job.** Version on the active branch (`pnpm changeset:version`), commit, then publish from the
operator's machine with a global `~/.npmrc` GitHub Packages token. Only AFTER the local publish, push the protected
`SDK-<ver>` tag: its `publish-sdk` job is then a no-op (`changeset publish` skips versions already on the registry). If a tag
pipeline would reach `publish-sdk` before the local publish is done, cancel it.

## Package inventory

Eight packages move together in one Changesets `fixed` group (`.changeset/config.json`): the seven published ones below plus
the private `@arcaai/vox-node-codegen`.

| Package | Path | Role |
|---|---|---|
| `@arcaai/vox` | `packages/agentic-sdk-v2/` | The browser SDK; depends on `types`, `room`, `stt` (`@arcaai/json-schema-subset` is inlined into its bundle, `tsup.config.ts`) |
| `@arcaai/types` | `packages/types/` | Shared types and constants the SDK declarations import |
| `@arcaai/vox-node` | `packages/vox-node/` | Non-browser server SDK; inlines `@arcaai/types`, so its published manifest depends on nothing |
| `@arcaai/vox-codegen` | `packages/vox-codegen/` | Build-time CLI, published alongside the family |
| `@arcaai/room` | `packages/room/` | Audio capture, `AudioTrack`, processor pipeline |
| `@arcaai/stt` | `packages/stt/` | Capture helpers and the backend streaming transport (no in-browser model) |
| `@arcaai/pipeline` | `packages/pipeline/` | Sequential and parallel processing primitives; versioned with the family |

`@arcaai/vox-node-codegen` (`packages/vox-node-codegen/`, generator of vox-node's `hope.admin.*`) is `private: true`:
versioned with the group, never published. Two config keys make that work: `privatePackages: { version: true, tag: false }`
(otherwise Changesets leaves private packages out of the plan) and the private workspace packages that depend on the SDK
(`admin-console`, `api`, `applications`, `database`, `domains`, `utils`, `async-contract`, `workflow-contract`) listed in
`ignore` (otherwise every SDK release patch-bumps them). Prove the plan before a release with a throwaway changeset and
`pnpm changeset status --verbose`: it must list exactly the eight.

Every published package carries `publishConfig` `{ "access": "restricted", "registry": "https://npm.pkg.github.com" }` and
`repository.url` `git+https://github.com/ArcaAI/project-hope.git`. The registry is the GitHub Packages npm endpoint;
`repository.url` ties a package to a repo the publishing token must have write access to.

## The release path (operator's machine)

One-time setup: a GitHub PAT (classic) with `write:packages` and `read:packages`, write access to `ArcaAI/project-hope`,
in your global `~/.npmrc` (`//npm.pkg.github.com/:_authToken=<token>`; never commit it). Then:

```bash
pnpm changeset:version                              # bump the whole fixed group, write CHANGELOGs; commit
./scripts/publish-sdk.sh <version> --dry-run       # builds and runs `pnpm publish --dry-run`; publishes nothing
./scripts/publish-sdk.sh <version>                 # same steps for real (also: pnpm sdk:publish <version>)
```

`scripts/publish-sdk.sh` flags: `--dry-run`/`-n`, `--yes`/`-y` (skip the prompt), `--skip-build` (reuse `dist/` after a partial
run). It publishes in dependency order (`PUBLISH_ORDER` in the script: `types`, `room`, `stt`, `vox`, `vox-codegen`,
`vox-node`, `pipeline`), stops at the first failure and refuses a dirty tree unless `--yes`. Run `<version>` equal to the one
Changesets already wrote; hand-typing a different version is how the family drifted before.

Publish order matters because `workspace:*` dependencies are rewritten to the real version at publish time: a consumer
installing `@arcaai/vox` needs the referenced versions of `types`, `room` and `stt` already on the registry. The registry
rejects re-publishing an existing version (409). `pnpm publish` needs `--no-git-checks` only on a dirty tree or an
unpushed branch; the script handles it.

## The CI job (backstop, not the release path)

`publish-sdk` (`.gitlab/ci/publish.yml`) runs on an `SDK-*` or `ALL-*` tag and on the legacy `release-sdk` branch, after the
`test` stage. It writes an `.npmrc` for `npm.pkg.github.com` from the masked, protected CI variable `GITHUB_PACKAGES_TOKEN`
(failing before any publish if it is unset), builds the publishable packages (including `@arcaai/json-schema-subset` and
`@arcaai/vox-codegen`), runs `pnpm changeset version` + `pnpm changeset publish`, then pushes the version-bump commit to
`release-sdk` with `NPM_PUBLISH_TOKEN`.

## Gotchas

- A GitLab-registry `.npmrc` can never authenticate this publish: `changeset publish` honours each package's own
  `publishConfig.registry`.
- `@arcaai/vox-node-codegen` refuses `pnpm publish` (private); it is versioned by the group only.
- Eight packages move together (seven published); publishing a subset risks version skew that breaks `workspace:*`
  resolution for whichever package did not move.
- An `SDK-` tag is `PIPELINE_TYPE=release`, which once selected every Trivy `scan-*` job although image builds key off `<SVC>-` and `ALL-` prefixes: the scans' `needs: build-*` did not exist and GitLab refused the pipeline at creation (config error, no jobs; `SDK-3.2.0`, 2026-09-11). The scan jobs' first `when: never` rule now also matches `$CI_COMMIT_TAG =~ /^SDK-/` (`.gitlab/ci/scan.yml`). GitLab's CI lint cannot prove a tag pipeline from a branch: `validate_project_ci_lint` with `dry_run_ref: <tag>` resolves `include: local` files from the tag's own commit, so the only proof is cutting the tag.
- The gates that matter for a release: `sdk:build`, `sdk-node:build`, `sdk-codegen:build`, `sdk:test`, `sdk-node:test`, `sdk-node:typecheck`, `sdk-node:check:exports` (publint plus are-the-types-wrong) and `sdk-codegen:test`.
- TypeScript 6 emit is safe for TypeScript 5 consumers (measured on 3.2.0, the first release built by TS 6, against a consumer on TS 5.1): the emitted `vox-node/dist/index.d.ts` typechecks under TS 5.1.6 with `@types/node@20` and shows the identical unresolved WinterTC globals (`fetch`, `Headers`, `Response`, `ReadableStream`) as the previous declarations; no TS 6-only syntax reaches the published types.
- A local install of a consumer that depends on the family needs the global `~/.npmrc` token: pnpm 10 ignores auth lines in a project `.npmrc`, and a project `.npmrc` that interpolates `${GITHUB_TOKEN}` fails when the variable is unset.

## Related

- [release-runbook.md](../release-runbook.md) and [versioning.md](../versioning.md) - the version decision and tag grammar
- [`../../architecture/development-patterns-and-standards.md`](../../architecture/development-patterns-and-standards.md) - SDK conventions
- [`../../../.claude/rules/08-vox-sdk.md`](../../../.claude/rules/08-vox-sdk.md) - SDK package map and the browser/node boundary
- Release history: the per-package `CHANGELOG.md` files and the `SDK-*` git tags (a release log is not kept here)
