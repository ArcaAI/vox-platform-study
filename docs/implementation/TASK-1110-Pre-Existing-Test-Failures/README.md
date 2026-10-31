# TASK-1110 — Pre-existing test failures on `dev-2.3` (stage-③ gate, 2026-10-31)

**Status:** Review
**Type:** bugfix (tests) — tier Standard; risk flag: tenancy (read-only audit, no code change)
**Branch:** `agent/task-1110-test-debt-c782d7` (cut from `dev-2.3`), wave 2 lane
**Date:** 2026-10-31

## Requirement Analysis

The stage-③ gate after the wave-1 merges into `dev-2.3` surfaced three failures whose inputs the
merges did not touch. Decisions were delegated by the owner to the orchestrator; tenancy
correctness outranks test greenness.

Acceptance criteria:
1. **Given** `TENANT_SCOPED_MODELS` has 102 entries, **when** the allow-list test runs, **then** each
   tenantId model is either scoped (with a proof of injection) or named in `INTENTIONALLY_UNSCOPED`
   with a reason that holds under the rule-00 owner rules; any cross-tenant read the gap enabled is
   reported as a security finding.
2. **Given** the SYSTEM `llm:lm-studio` `AiProviderConnection` seed row, **then** its platform default
   is the cluster Service name, like `llm:vllm` / `llm:llama-cpp`.
3. **Given** the TASK-1092 r20 turn-contract e2e test, **then** it passes with the clinical assertions
   (allergy, tobacco, stale dose, denied symptom, safety net) unchanged in meaning.

Out of scope: schema/migration changes (none needed), `25-agents.ts`, `07-prompt-template.ts`,
`ai-models/audio.ts`, summary/harness services (other lanes).

## Current State Evaluation

### 1. Tenant-scope count `expected 102 to be 100`

TASK-1102 (`78f79aeda`, 2026-10-30, "W1 L-DB schema + domain for tiered personalization") added two
models to `TENANT_SCOPED_MODELS` but did not bump the count test:

| Model | Schema | What it is | Decision |
|---|---|---|---|
| `DnaHouseStyle` | `dna-writing-style.prisma` | DEPARTMENT/TENANT-owned house writing style, Vault-Transit ciphertext | Tenant-owned → **scoped** (already was); NOT SYSTEM-shared |
| `DocumentTemplateAssignment` | `document-template-assignment.prisma` | Which template a TENANT/DEPARTMENT/DOCTOR scope prefers per visit type | Tenant-owned → **scoped** (already was); NOT SYSTEM-shared |

So the allow-list was RIGHT and the count was stale — there was no scoping gap.

**Cross-tenant audit (no finding).** Every read/write site was checked:
- `DnaHouseStyleRepository` / `DocumentTemplateAssignmentRepository` go through the scoped
  unit-of-work client; `DocumentTemplateAssignmentRepository.findCandidates` additionally filters
  `row.tenantId === tenantId`.
- `dna-house-style.service.ts` `activate` uses `baseClient.$transaction`, but only on rows loaded via
  `loadOwned` (scoped read + `row.tenantId !== tenantId → 404`) and `findActive(row.tenantId, …)`.
- `tenant-reference-set.service.ts:811` reads SYSTEM assignments under an explicit
  `runInTenantContext(SYSTEM_TENANT_ID)` — the provisioning-time clone that the "content is cloned"
  rule sanctions; it is not a runtime cascade.
- Seeds (`26-tenant-reference-set.ts`, `27-document-template-library.ts`) use the seed client by design.
- No Python service or raw SQL references either table.

### 2. `llm:lm-studio` = `http://localhost:1234/v1`

The seed source is already correct: `17-ai-provider-connection.ts` `lmStudioBaseUrl()` defaults to
`http://hope-lmstudio:1234/v1`, which matches the real Service (`hope-v2-deployment`
`deployment/k8s/base/lmstudio.yaml` — `Service hope-lmstudio`, port `1234`). The localhost value came
from `.env.test` `SEED_LMSTUDIO_BASE_URL=http://localhost:1234/v1`, the deliberate seed-time laptop
override for the native test stack (TASK-869). The test read the module-level array under the ambient
env, so it was red locally (`.env.test` loaded) and green in CI (no env file). LM Studio IS a platform
engine in the cluster, so it stays enabled and default.

### 3. Turn-contract r20 — **expectation outdated, not a code regression**

TASK-1106 (`804246cc9`, owner decision "Section keys are renamed to the reference JSON field names")
renamed the BREN document-template section keys. `turn-contract.ts` holds no key literals (allergy /
section routing is title- and regex-driven, e.g. `allergySectionKey` matches `allerg*`), so the code
did not regress; the test's fixture keys were stale:

| Old key | New key |
|---|---|
| `past_medical_surgical_history` | `past_medical_and_surgical_history` |
| `risk_factors_exposures` | `risk_factors_and_exposures` |
| `medications_allergies` | `medications_and_allergies` |
| `personal_reproductive_history` | `personal_and_reproductive_history` |
| `history_of_illness` | `history_of_present_illness` (BREN heading now "History of Present Illness") |
| `patient_education_consent` | `patient_education_and_consent` |
| `review_of_previous_plan_adherence` | `review_of_previous_plan_and_adherence` |
| `presenting_complaints_updates` | `presenting_complaints_and_updates` |
| `treatment_history_response` | `treatment_history_and_response` |
| `new_findings_complications` | `new_findings_and_complications` |
| `follow_up_monitoring_strategy` | `follow_up_and_monitoring_strategy` |

Worse than the 10 red tests: several green ones were passing VACUOUSLY — `noteOf` silently dropped an
unknown key's stored text and `parsed` silently discarded the addition, so e.g. the
`personal_reproductive_history` "is not written" case asserted `undefined` of a dropped key.

## Implementation Plan / Summary

| AC | Change | Test |
|---|---|---|
| 1 | Count 100 → 102 with provenance; new test proves `findMany` on both models injects the caller's `tenantId` and neither is SYSTEM-shared | `packages/database/src/extensions/__tests__/tenant-scope.test.ts` |
| 2 | Test clears `SEED_LMSTUDIO_BASE_URL`, re-imports the seed module, asserts the platform default; seed file unchanged | `packages/database/src/prisma/db_main/seed/__tests__/config-plane-seed.test.ts` |
| 3 | Fixture keys renamed; `noteOf`/`parsed` now THROW on a key the template does not declare. Clinical assertions byte-identical | `…/realtime/__tests__/turn-contract.e2e-r20.task1092-w6b.test.ts` |

No production code, seed, schema or migration changed.

### Evidence

RED (HEAD copies of the test files, `.env.test` loaded):
```
AssertionError: expected 102 to be 100 // Object.is equality
AssertionError: llm:lm-studio must not point the platform default at a workstation: expected 'http://localhost:1234/v1' not to match /\/\/(localhost|127\.0\.0\.1|0\.0\.0\…/
TypeError: Cannot read properties of undefined (reading 'content')   (×8)
AssertionError: expected undefined to be '- Tobacco use: Stopped smoking five y…'
AssertionError: expected undefined to be '- Allergies: Penicillin with a rash.'
Tests  10 failed | 13 passed (23)
```
Mutation checks: removing `'DnaHouseStyle'` from the allow-list fails the count, the new TASK-1102
scoping test and the schema drift guard (3 failed); reverting one key to
`personal_reproductive_history` now fails with `fixture keys not in the template`.

Gate ② (after `pnpm turbo run build --filter='@arcaai/applications^...'` — a fresh worktree has no `dist/`):
```
pnpm --filter @arcaai/database test          Test Files 140 passed (140)  Tests 2645 passed (2645)
vitest related <r20 test> (applications)     Test Files 1 passed (1)      Tests 23 passed (23)
vitest run …/live-documentation/realtime     Test Files 56 passed (56)    Tests 751 passed (751)
pnpm --filter @arcaai/database typecheck     exit 0
pnpm --filter @arcaai/applications typecheck exit 0
pnpm --filter @arcaai/database lint          0 errors, 3 warnings (pre-existing: scripts/harness-provenance-read.ts,
                                             scripts/migrate-icd10-prompt-instructions.ts, seed/07a-agent-golden-library.ts)
```
NOT RUN as a gate: a repo-root `vitest related` also swept `packages/stt` tests, which fail to resolve the
unbuilt `@arcaai/room` in this worktree — unrelated to this change. The applications test file is
eslint-ignored by config. Stage ③ is the orchestrator's.

## Change History

- 2026-10-31 — Created; all three fixes test-only (see above).
- 2026-10-31 — Review fix (LOW): `additions()` skipped the known-key check, so a stale key passed
  through it could still make an assertion vacuous. It now takes the compiled template and asserts like
  `noteOf`/`parsed`; a new test proves all three throw on the stale key `risk_factors_exposures`.
  Gate ②: `vitest related` 24/24 passed; `@arcaai/applications` typecheck exit 0.
- 2026-10-31: stage ③ on `dev-2.3` @ `d24620ad0` (orchestrator, wave 2 + review fixes, artifacts regenerated in `b5c1cfa95`, no drift after the fix round): `turbo build lint typecheck` 34/34; `turbo test` (ui excluded) — api 477, applications 1678, database 140, domains 206, types 17, utils 6, vox-node 66, vox 248 files green; admin-console 666/667, the one failure (`settings-registry-screen`) is a load flake that passes 44/44 alone, twice; `pytest apps/stt/tests` 4473 passed. e2e (live test gateway :8968 + STT :8961 + harness :8966, full suite): 1520 passed, 67 skipped, 4 failed, all unrelated to this ticket: two need the text/LLM service the test stack does not run (503 `GATEWAY.DOWNSTREAM_UNAVAILABLE`), and two are stale specs (`task-635` sends a random `sttSessionId`, refused since TASK-1045 with 409 `STT_SESSION_NOT_ACTIVE`; `workflow-run-live-audio-cross-tenant` compares 404 messages that embed different ids). All 16 streaming tests passed, including `streaming-resume-after-drop`, now unskipped. Opus correctness + security review findings fixed in the wave-2 review-fix merges.
- 2026-10-31 — Scope addition (orchestrator, owner delegation): the two stale e2e specs above.
  - `apps/api/tests/e2e/task-635-live-agent-lineage.spec.ts`: mints a REAL STT session
    (`createStreamSession` with the consultation, closed in `afterAll`) instead of `randomUUID()`, which
    TASK-1045 (`8d3c7dbfd`) correctly refuses with 409 `STT_SESSION_NOT_ACTIVE`; it only passed when STT
    was down and the liveness check was skipped. XADD feed, `[200, 201]` start expectation and R-N1
    assertions unchanged. Skips (like `task-939-note-accumulation-replay`) when STT cannot mint a session.
  - `apps/api/tests/e2e/workflow-run-live-audio-cross-tenant.spec.ts`: "another key of the SAME human gets
    the 404 an unknown session gets" now asserts both are 404, the body carries a string `code`, and the
    whole error body (code, message, every field) is equal once each body's own session id is replaced
    by `<sttSessionId>` and the per-request `correlationId` dropped. The raw `message` compare embedded two
    different ids and could never pass.
  - Gate: prettier + eslint clean on both specs; `tsc` over both specs (ad-hoc config, the package
    tsconfig excludes `*.spec.ts`) reports 0 errors in the spec files. e2e NOT RUN here; the orchestrator
    owns the test stack.
- 2026-10-31: e2e on `dev-2.3` @ `5afda92ac` (orchestrator, live test gateway + STT + harness, no Temporal worker): `task-635-live-agent-lineage` passes (was 409 `STT_SESSION_NOT_ACTIVE`); `workflow-run-live-audio-cross-tenant` "another key of the SAME human…" passes. With the serial block no longer stopped there, the next test ("the owner binds once…") now runs and gets 503: a standalone workflow run needs the harness Temporal worker, which could not start next to another session's dev worker (`a harness.temporal.worker process is already running`). It is environment-bound and unrelated to this ticket; re-run it with a test worker.
