# HOPE Traceability — Index

Purpose: per-domain map of every business capability to the apps, packages, Prisma models, API routes,
console features and tests that implement it; this page is the roll-up and the maintenance contract.

Last verified: 2026-11-30 against hope-v2@9454ba28f

See also: [`README.md`](./README.md) (file list) · [`TOOLING.md`](./TOOLING.md) (checkers) · [`workflows.md`](./workflows.md) (end-to-end flows).

Gateway route paths are relative to `/api/v1` unless a full path is shown. Absent coverage is written as `—`, never invented.

## Domain roll-up

| Domain | File | Owning apps / services |
|---|---|---|
| Authentication & identity | [`auth-identity.md`](./auth-identity.md) | `apps/api` (`auth`, `api-key`, `rbac`, `tenant-idp-config`); `apps/admin-console` |
| AI models & providers | [`ai-models-providers.md`](./ai-models-providers.md) | `apps/api` (`ai-model`, `ai-routing-policy`, `ai-inference`, `ai-provider-connection`, `agent-trajectory`) |
| Model-plane & agent-invocation capabilities | [`model-plane-capabilities.md`](./model-plane-capabilities.md) | `apps/api` (`ai-model` catalogue, `agent`, `agent-admin`, `tenant` reference set, `internal`) |
| Text-to-speech | [`tts.md`](./tts.md) | `apps/tts`; `apps/api` (`speech`) |
| Tenancy, provisioning, entitlements & settings | [`tenancy-provisioning.md`](./tenancy-provisioning.md) | `apps/api` (`tenant`, `entitlements`, `user`, `department`, `settings-catalog`) |
| Consultations & clinical context | [`consultation.md`](./consultation.md) | `apps/api` (`consultation`, `consultation-history`) |
| Transcription | [`transcription.md`](./transcription.md) | `apps/api` (`streaming`, `voice-profile`); `apps/stt` |
| Summarization, generation & prompt/DNA | [`summarization.md`](./summarization.md) | `apps/api`; `apps/text`; `apps/nlp` and `apps/guardrail` where they compose |
| Guardrail policy, evaluations & notices | [`guardrails.md`](./guardrails.md) | `apps/api` (`guardrail-*`, `nlp-task-instructions`); `apps/guardrail` |
| Clinical documentation harness | [`harness.md`](./harness.md) | `apps/harness`, Temporal; `apps/api` (`harness-admin`, `mcp-admin`) |
| Workflow, template & context-schema authoring | [`workflow-authoring.md`](./workflow-authoring.md) | `apps/api` (`workflow-*`, `document-template*`, `consultation-context-schema`, `governed-prompt`, `prompt-inspector`) |
| Object storage & tenant buckets | [`storage.md`](./storage.md) | `apps/api` (`storage`, `tenant-bucket`); MinIO |
| Platform operations | [`platform-ops.md`](./platform-ops.md) | `apps/api` (`audit-log`, `global-setting`, `monitoring`, `health`, `queue-admin`, `notification`, `webhook`) |
| Platform governance, billing & recovery | [`platform-governance.md`](./platform-governance.md) | `apps/api` (`billing`, `consent`, `tenant-checkpoint`, `model-residency`, `service-account`, `changelog`, …) |
| Admin console | [`admin-console.md`](./admin-console.md) | `apps/admin-console`, `packages/ui` (every `features/*` directory is inventoried) |
| Browser SDK & audio packages | [`sdk.md`](./sdk.md) | `packages/agentic-sdk-v2` (+ `room`, `stt`, `pipeline`) |
| Business workflows (cross-cutting) | [`workflows.md`](./workflows.md) | composes all domains; adds no rows |

Federated learning has schema only (`FedlClient`, `FedlRound`, `FedlUpdate`, `FedlModelVersion` in `packages/database/src/prisma/db_main/`), with no consuming app, so nothing is traced.
Adding a capability means adding a row to the owning domain file (row contract below) and, for a new console feature, an inventory line in [`admin-console.md`](./admin-console.md).

## How to maintain

Mechanical checks: [`TOOLING.md`](./TOOLING.md). Reference style: code in code font with the owning symbol named in the row; ticket numbers link the ticket README.

### Row contract (every migrated capability row)

Each row states, and each claim must be **verified to exist against the code before it is written**:

1. **Capability** — the business capability, not the code artifact.
2. **App / service** — owning `apps/*` and Python service(s).
3. **Key modules** — gateway module path (`apps/api/src/modules/<x>`) and application service path (`packages/applications/src/services/<x>`).
4. **Prisma models** — exact model names as declared in `packages/database/src/prisma/db_main/*.prisma` (or `—` when the capability is stateless / Redis-only / proxy-only).
5. **Key API endpoints** — `@Controller` base + method routes, relative to `/api/v1`, exactly as decorated in code (including `@ApiEndpoint`-derived routes). WS/SSE paths shown in full.
6. **Console** — owning `apps/admin-console` feature + route (with audience tier), or `—`.
7. **Tests** — distinguishing kind (see shorthand) and flagging unit-only coverage.

### Honesty rules

- **`—` means absent, not "assumed elsewhere".** A missing controller, missing e2e, or stub implementation is written as a gap. Never paper over a gap with a plausible-but-unverified path.
- **The audit description is not the source of truth — the code is.** Where an earlier audit or narrative mis-described a route or model, the verified code wins. (Example: the "test / directory-credentials / sync" routes the audit attributed to `tenant-tts-config` actually live on `tenant-idp-config`; they are recorded there.)
- **Unlanded work is marked `(unlanded)`** until it lands on the active branch.
- **Every domain file carries its own `Last verified: <date>` stamp** — a per-file, machine-checkable replacement for the single global date. Re-stamp only after re-verifying the file's rows against code.
- **Owner-decision / imperative-privilege nuances are annotated inline**, not silently normalized (e.g. GLOBAL-ADMIN-only writes gated in the service behind a `read`/`manage` decorator carry an `AUTH-NOTE`).

### Test-location shorthand

- **unit(app)** = `packages/applications/src/services/<svc>/__tests__/`
- **unit(dom)** = `packages/domains/src/**/__tests__/`
- **unit(api)** = `apps/api/src/**/__tests__/`
- **unit(console)** = `apps/admin-console/src/**/__tests__/` (Vitest + jsdom; screen specs include axe + both themes)
- **e2e** = `apps/api/tests/e2e/*.spec.ts` (Playwright, real HTTP against the gateway; see [`01-development-workflow.md`](../../.claude/rules/01-development-workflow.md#test-placement-all-ts-suites-load-envtest))
- **contract** = `tests/contracts/` · **x-tenant** = `tests/cross-tenant/` + the `apps/api/tests/e2e/*cross-tenant*.spec.ts` suite
- **py(stt)** = `apps/stt/tests/` · **py(text)** = `apps/text/src/text/tests/` · **py(grd)** = `apps/guardrail/src/guardrail/tests/` · **py(nlp)** = `apps/nlp/tests/` · **py(hrn)** = `apps/harness/src/harness/tests/` · **py(tts)** = `apps/tts/src/tts/tests/`
