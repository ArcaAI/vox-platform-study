# Environment Configuration Reference

How the local env files come to exist, where the full variable list lives, and which variables are connection identity versus things that are not env-configurable at all.

Last verified: 2026-11-30 against hope-v2@9454ba28f

See also: [configuration-storage-classification.md](./configuration-storage-classification.md) · [model-and-config-plane.md](./model-and-config-plane.md) · [`env-surface.generated.md`](../../env-surface.generated.md) · [`.claude/rules/09-infrastructure-devops.md`](../../.claude/rules/09-infrastructure-devops.md)

The env-file contract itself (precedence host env > file > schema default, one file per `NODE_ENV`, no file in CI or production) is owned by [`.claude/rules/00-project-context.md`](../../.claude/rules/00-project-context.md#environment-files-task-558) and declared in code once, in [`env-file-resolution.ts`](../../packages/applications/src/common/env/env-file-resolution.ts) (Python: [`packages/py-env`](../../packages/py-env)). This page does not restate it.

## 1. Where the variable list lives

The complete declared surface — every variable, its tier, whether it is required, its default, who reads it and why — is the generated [`env-surface.generated.md`](../../env-surface.generated.md) at the repo root. It is produced by `pnpm env:sync` ([`scripts/env-sync.mts`](../../scripts/env-sync.mts)) from:

- the settings registry descriptors and each TypeScript deployable's own schema, and
- the Python services' pydantic-settings declarations, via the manifest `scripts/generated/python-env-surface.json` (regenerate it with `pnpm env:python-surface`, which needs the `arcaenv` conda env).

The same run writes `turbo.json#globalEnv`, the per-app `.env.sample` files and the consolidated root `.env.sample`. `pnpm env:sync --check` (CI job `env-drift-check`) fails when any of them disagrees with the declarations. Never hand-edit a generated `.env.sample`, `turbo.json#globalEnv` or `env-surface.generated.md`; change the declaration and rerun `pnpm env:sync`.

### What `env:sync` can and cannot see

`globalEnv` is turbo cache correctness, not documentation: an undeclared read means changing that value invalidates no cached task ([TASK-940](../archive/TASK-940-Live-Doc-Env-Declaration-And-Tiering/README.md) found 21 such reads across three subsystems while `pnpm env:sync:check` reported OK). The generator builds `turbo.json#globalEnv` from "declared surface ∪ real TypeScript reads" and detects:

- `process.env.X` and `process.env['X']`;
- first-argument helpers (`TS_ENV_HELPERS`: `getEnvString`, `getEnvBoolean`, `getEnvNumber`);
- `configService.get` / `getConfigValue` with a SCREAMING_SNAKE literal (`TS_CONFIG_SERVICE_READERS`);
- second-argument helpers (`TS_CONFIG_SERVICE_KEY_SECOND_HELPERS`: `readNumericEnv`, `readBooleanEnv`).

The `[A-Z][A-Z0-9_]+` name filter is the only thing keeping `sessions.get('X')` and dotted settings keys out of the cache key; never widen it. `SettingDescriptor.envOverride` declares a governed key's legacy env name: it folds into `globalEnv` for every tier but renders into no `.env.sample` (reads there, declarations nowhere else), and it is forbidden on an `env` or `vault-kv` descriptor. It exists because the generator folds only `ENV_SUPPLIED_TIERS` (`env`, `vault-kv`) into the declared surface, so a `global-kv` descriptor's env override previously reached the cache key by no mechanism. "Nothing sets this env var" must be proved against test fixtures too, not only env files and cluster manifests.

Two ordering and membership traps:

- The Python side is read from the committed manifest, not introspected. When a Python settings field is removed, run `pnpm env:python-surface` first (conda `arcaenv`) and then `pnpm env:sync`; otherwise `env:sync` re-adds the removed variables to `turbo.json` and the `.env.sample` files from the stale manifest, which looks like the removal never happened ([TASK-1006](../archive/TASK-1006-Legacy-And-Compat-Removal-Agents-Workflows-Only/README.md)).
- The bootstrap floor is `category === 'Bootstrap'`; `scripts/__tests__/env-sync.test.ts` asserts it equals all of `BOOTSTRAP_ENV_SETTINGS` and stays within a line budget (60 at the time of [TASK-1027](../archive/TASK-1027-Bootstrap-Floor-Model-Publisher-Staging/README.md)), so a new floor key needs a real "reaches the DB or authenticates to Vault" justification plus a limit decision. A worker-only env key goes in its own exported array (for example `MODEL_PUBLISHER_STAGING_SETTINGS` in `service-runtime.descriptors.ts`), registered in `registry.ts` and spread into `API_ENV_DESCRIPTORS`, so the gateway still validates it at startup.

Formatting gates differ by directory: in `packages/**` and `apps/**` Prettier runs as an ESLint rule and is the enforced style; `scripts/**` has no ESLint config and no `*:format:check`, and `env-sync.mts` is deliberately four-space with long single lines, so `prettier --write` on it reindents about 650 lines of unrelated code.

## 2. How local env files come to exist

```
declarations ──pnpm env:sync──► .env.sample (tracked, placeholders only)
                                     │
                                     ├── pnpm setup:dev  ──► .env.dev   (gitignored)
                                     └── pnpm setup:test ──► .env.test  (gitignored, test overrides)
```

| File | Tracked? | Created by | Contents |
|---|---|---|---|
| `.env.sample` | yes | `pnpm env:sync` | The consolidated template: the bootstrap floor first, then the API gateway, admin console, code generators (`packages/tools`), MCP server (`apps/mcp`), and one section per Python service. `<CHANGE_ME>` for secrets. A key declared in more than one section keeps its first active declaration; later repeats are commented out. |
| `apps/{api,admin-console,mcp,guardrail,harness,nlp,stt,text,tts,vllm}/.env.sample`, `packages/tools/.env.sample` | yes | `pnpm env:sync` | Per-deployable reference, folded into the root file. |
| `.env.dev` | no | `pnpm setup:dev` → `ensure_env_file` in [`scripts/generate-env-file.sh`](../../scripts/generate-env-file.sh) | Rebuilt from `.env.sample` on every run; existing secret and credential values are carried forward (`_carry_forward_secrets`). [`scripts/refresh-vault-creds.sh`](../../scripts/refresh-vault-creds.sh) writes local Vault AppRole creds into it. |
| `.env.test` | no | `pnpm setup:test` → the same helper in `test` mode | As above, then `_apply_test_overrides` pins the test stack's ports, endpoints and fixed test-only secrets; `scripts/test-setup.sh` writes local Vault AppRole creds. |
| `apps/{api,guardrail,harness,nlp,stt,text,tts}/.env.prod` | yes | hand-maintained | Production reference postures. Never loaded by anything; deployed processes use host env only. |

`.env.test` is gitignored because CI never reads it (the loaders skip file loading when `CI` is truthy) and local setup writes real local Vault credentials into it.

Bare-name collisions across sections (e.g. `PORT`) are resolved in the consolidated file by keeping the first; each service still gets its own value when launched through `pnpm <svc>:dev`, because [`scripts/dev-service.sh`](../../scripts/dev-service.sh) sets `PORT` and `HOST` in the process environment before the file is read.

## 3. Dev vs. test — what differs

`_apply_test_overrides` in `scripts/generate-env-file.sh` is the authoritative list. Summary:

| Category | Dev | Test |
|---|---|---|
| App ports | base ports ([`.claude/rules/00-project-context.md`](../../.claude/rules/00-project-context.md#ports)) | base + 100 (api 8968, admin 5276, …) so both stacks can run together |
| Postgres | `:5432`, Vault-issued dynamic creds | `:5433`, static test creds |
| Redis | `:6379` | `:6380` with a test password |
| MinIO | `:9000` | `:9002` with test creds |
| `JWT_SECRET_KEY` / `SESSION_SECRET_KEY` / `API_KEY_PEPPER` | Vault-resolved | fixed test-only strings |
| `RATE_LIMIT_ENABLED` | `true` | `false` (Playwright runs in parallel from one IP; enforcement is covered by an integration test) |
| `LOG_LEVEL` | `info` | `error` |
| Vault AppRole | `scripts/refresh-vault-creds.sh` (from `pnpm setup:dev`) | `scripts/test-setup.sh` (needs the dev Vault container; the test infra runs none) |

## 4. What env does NOT select

Owner rule: env is the bootstrap floor only — what is needed to reach the database or authenticate to Vault, plus transport addresses. Model ids, engine names, provider choices, thresholds, prompts and provider credentials live in the DB / Vault tiers ([configuration-storage-classification.md](./configuration-storage-classification.md)). Per service:

| Service | How selection actually happens | What its env still carries |
|---|---|---|
| Guardrail | DB-resolved per tenant: `AiRoutingPolicy` ⋈ `AiModel` for the task key (tenant → SYSTEM on absence) and the screening set from `TenantGuardrailPolicy`. Fail-closed (503) when the selection is missing, vetoed or unreadable. There is no env switch that bypasses the DB config. | connection and tuning only; no vendor keys |
| Text | The request carries the resolved model and provider (agent → task defaults, [model-and-config-plane.md](./model-and-config-plane.md#3-task--model-selection-airoutingpolicy)); credentials come from `AiProviderConnection` (SYSTEM rows are the platform defaults). There are no `*_DEFAULT_MODEL` env fields; local engines are gated by the presence of a base URL. | engine base URLs, timeouts |
| TTS | The tenant's TEXT_TO_SPEECH agent, resolved per request into a `ResolvedTtsSpec`; fail-closed when no chain is injected. No env routing knob. | engine/model paths, tuning |
| STT | The tenant's SPEECH_TO_TEXT agent, resolved into a `ResolvedAsrSpec` (models, decoding parameters, fallback chain). `apps/stt` holds no database settings. | Redis, MinIO, gateway API key (`API_GATEWAY_KEY`), tuning |
| NLP | The gateway injects `model_name` from the `AiModel` registry; fail-closed when missing. Model-identity env vars are filtered out at the settings-source level (`_FilteredSource` in [`nlp/core/config.py`](../../apps/nlp/src/nlp/core/config.py)), so setting them has no effect. | thresholds, GPU flags |
| Harness | The judge model is the SYSTEM `AiRoutingPolicy` row for `harness.judge`; the runtime fails closed rather than falling back to env. `HARNESS_JUDGE_PROVIDER` / `HARNESS_JUDGE_MODEL` are still read by the offline eval gate only (`harness/eval/config.py`). | Temporal, claim-check store, MCP, retrieval |

Cloud vendor keys (`AZURE_SPEECH_KEY`, `TEXT_*_API_KEY`, `TTS_*_API_KEY`, `AZURE_FOUNDRY_API_KEY`, `HARNESS_JUDGE_OPENAI_COMPAT_API_KEY`, `OIDC_CLIENT_SECRET`) are not env settings: the Python services read no env fallback for them. Platform defaults are SYSTEM `AiProviderConnection` rows (Vault-Transit ciphertext); identity providers are per tenant. The reasoning is recorded in [`platform-secrets.descriptors.ts`](../../packages/applications/src/services/settings-registry/descriptors/platform-secrets.descriptors.ts).

## 5. Internal service credentials

The canonical service-to-service credential is the single shared `INTERNAL_ACCESS_TOKEN` (owner decision D-D), presented as `X-Service-Token` on every internal hop. Each inbound middleware also accepts that service's legacy per-service token (`TEXT_SERVICE_TOKEN`, `GUARDRAIL_SERVICE_TOKEN`, `HARNESS_SERVICE_TOKEN`, …) as a backward-compatible fallback; with both empty, auth is bypassed (local dev). `HARNESS_INTERNAL_SERVICE_TOKEN` gates only the harness knowledge-ingest endpoint, and `API_GATEWAY_KEY` (used by the STT worker) must be a real `ApiKey` row. See the variable rows in [`env-surface.generated.md`](../../env-surface.generated.md).

## Related documentation

- [development-guide.md](../operations/development-guide.md) — day-to-day setup and workflow
- [`.claude/rules/09-infrastructure-devops.md`](../../.claude/rules/09-infrastructure-devops.md) — Configuration Tiers (env vs. Vault vs. DB), the bootstrap-floor test
- [`scripts/README.md`](../../scripts/README.md) — every operational script, including `generate-env-file.sh`, `dev-setup.sh`, `test-setup.sh`
