# TASK-1127 — Consultation summary contract: stop before start, and the ignored `transcription` field

| Field | Value |
|---|---|
| Status | Review |
| Type | bugfix |
| Tier | Major. Risk flag: public API and SDK contract (`summary/async` body, two SDKs) |
| Priority | P1. A caller's transcript is dropped with a 201, and the result is a note built from earlier records only |
| Repos | hope-v2 dev-2.3 |
| Source | TASK-1118 findings F-17(a), F-17(b). F-17(c) belongs to TASK-1119 |
| Related | TASK-1101 (archived, commit 019ef0823: typed `CONSULTATION_NOT_STOPPED`; extended here, not redone). TASK-1102 (2589cba6b: "accepted and ignored" fields; precedent for what not to do with clinical input). TASK-1111 (coverage warning, adjacent). TASK-1119 (provenance of the same notes, no file overlap expected) |
| Depends on | None |

## Summary
`summary/async` accepts `transcription` and never reads it, in every state, so the 201 is misleading. Stop before start is already refused with a typed 409, so F-17(a) is smaller than its text says: what is missing is a usable next step. Plan: refuse `transcription` with a typed 400 that names the working route, correct the 409 guidance, document the text-only sequence, update both SDKs. Status: draft. Next: owner answers OD-1 and OD-2.

## Findings covered
| ID | Sev | Finding (F-17 parts a and b, as logged) | Evidence |
|---|---|---|---|
| F-17(a) | High (integration contract) | `POST /consultations/:id/stop` on a consultation that never started capture leaves it OPEN/IDLE (no encounter), so `summary/async` → 409 CONSULTATION_NOT_STOPPED — a client must `start` then `stop`. | results/consultation-path/GEN-cp-smoke3.json (added by this ticket; the finding cites smoke4 and smoke6, where `start` had already been called) |
| F-17(b) | High (integration contract) | `summary/async {transcription}` is silently ignored once the encounter has its own (empty, 0-segment) STT transcript: the note was built only from "Earlier record" prior notes. Supplying the encounter text as a `TRANSCRIPT` context item (`kindKey: transcript`, `content` — a TEXT kind refuses `payload`) works. | results/consultation-path/GEN-cp-smoke4.json vs GEN-cp-smoke6.json; GEN-cp-smoke5.json for the `payload` refusal |

**Where the evidence and code differ from the finding text**
1. F-17(a) omits the response. `stop` on OPEN returned 409 `CONSULTATION_TRANSITION_ILLEGAL`, `from: OPEN`, `to: STOPPED` (smoke3 `steps.stop`). It is a typed refusal, not a silent no-op.
2. F-17(b)'s condition is not supported. The code ignores `transcription` unconditionally (see Current State). Nothing depends on a 0-segment transcript. In smoke4 `start` was sent with `{}`, so no STT session was named; I found no evidence that a 0-segment STT transcript existed.
3. The body sent in smoke4 is not recorded. `scripts/07-consultation-path.mjs` was edited after the run (it now posts `{}` at line 73 and keeps an unused `transcription` variable at line 72), and `_cp-smoke4.log` does not print the body. That smoke4 sent `transcription` rests on the finding text.

**Observed numbers**
| Run | `start` | Transcript context item | `stop` | `summary/async` | Note content |
|---|---|---|---|---|---|
| smoke3 | not called | none | 409 | 409 `CONSULTATION_NOT_STOPPED` | A note still exists: 2,903 chars (see Open item below) |
| smoke4 | 200 | none | 200 | 201 | 2,930 chars, "Earlier record" 15 times, "Presenting Complaints" from a prior note |
| smoke5 | 200 | 400 (`payload` refused) | 200 | 201 | 3,509 chars. "Burning pain both soles [R1]" is `vitals.notes` from the open context, not the encounter |
| smoke6 | 200 | 201, 734 words | 200 | 201 | 3,418 chars, encounter content present ("burning sensation in both feet…") |

## Requirement Analysis
- **AC-1** Given any consultation, when `POST :id/summary/async` carries `transcription`, then the answer is 400 with code `SUMMARY_TRANSCRIPTION_NOT_ACCEPTED`, the message names `POST :id/context` with `type: TRANSCRIPT, kindKey: transcript, content`, and no job starts.
- **AC-2** Given a request without `transcription`, when `summary/async` is called, then behaviour is unchanged (existing TASK-1101 and TASK-1102 specs stay green).
- **AC-3** Given an OPEN consultation in manual mode, when `summary/async` is called, then the 409 `CONSULTATION_NOT_STOPPED` message says capture was never started and gives the real sequence. For RECORDING and PAUSED it keeps "stop first". The code does not change.
- **AC-4** Given an OPEN consultation, when `stop` is called, then it stays 409 `CONSULTATION_TRANSITION_ILLEGAL` (pinned, not changed), and its message states `start` comes first.
- **AC-5** Given `@arcaai/vox` (`packages/agentic-sdk-v2`), when a caller passes `transcript` or `transcription` for the `summary` kind, then the SDK does not send the field and warns through its existing `warnDropped` path.
- **AC-6** Given `@arcaai/vox-node`, then `GenerateSummaryRequest` no longer declares `transcription`, and its docs point at the context route.
- **AC-7** Given the OpenAPI document and the API docs, then the text-only sequence is documented: `open` → `start` (no session; needs `AI_DOCUMENTATION` consent) → `POST context` TRANSCRIPT → `stop` → `summary/async`.
- **AC-8** (only if OD-2 is yes) Given a STOPPED consultation with no segment, transcript, work note or attachment for the current encounter, when `summary/async` is called, then 409 `CONSULTATION_NO_ENCOUNTER_INPUT` and no job starts.

**Out of scope**: wrong provenance labels (F-17(c), TASK-1119). Other ignored fields `includeNER`, `options` (listed in Open questions). Changing the lifecycle matrix.

**Assumptions**: no production client relies on sending `transcription`. Checked: vox-node `generateSummary` never sends it (`consultation-handle.ts:867-872`). ALaaS's `transcription:` hit at `medical-summaries.service.ts:1729` is its own local entity field, not a HOPE call. Other integrators: unverified.

**Open questions**
- **OD-1 (owner)**: what should `transcription` do? Options: (a) refuse with a typed 400; (b) honour it by writing a TRANSCRIPT item; (c) keep ignoring and mark deprecated, as TASK-1102 did for `dnaStyleId`. **Recommend (a).** Clinical input must not vanish behind a 201. (b) adds a new write path that must pass the same guardrail and encryption route, and the route's own comment says it "deliberately gained no new capability" (`consultation.controller.ts`, block above line 2923). (c) keeps the defect. If the owner picks (b): add a context write before generation, plus guardrail ACs and an encounter-binding rule; effort roughly doubles. If (c): AC-1 becomes a doc change and F-17(b) stays open.
- **OD-2 (owner)**: should a manual note request with no current-encounter input be refused? smoke4 shows the outcome today: a full-looking note made only of earlier records. **Recommend yes (AC-8)**, because a clinician could read it as today's note. If no: drop AC-8 and leave the warning to TASK-1111.
- **OD-3 (owner)**: allow `OPEN → STOPPED` when transcript items exist, so text-only clients skip `start`? **Recommend no.** The matrix has copies and tests (`ConsultationEntity.ts:25`, lifecycle tests), and `start` carries the consent checkpoint a text-only note should still pass. If yes: this ticket adds a matrix change and a consent check on that edge.
- **Q-4**: `includeNER` and `options` are also accepted and unused in this path (only `documentTemplateSlug`, `contextItemIds[0]`, `sectionKeys` are read). Recommend a follow-up, not this ticket, as neither carries clinical input.

**Open item (unverified cause)**: in smoke3 both `stop` and `summary/async` were refused, yet `summary/latest` returned a note after about 229 s. In smoke3 and smoke4, `summaryText` (218 chars, empty headings) also differs from `summary.content` in the same file. Hypothesis: the governing workflow's `n_finalize` wrote it, not `summary/async`. If so, part of F-17(b)'s "note" never came from the request at all. Phase 2 must confirm from the run record before AC-8 is built.

## Current State Evaluation
**Why stop before start refuses**
- The matrix allows only `OPEN → RECORDING | CLOSED_INCOMPLETE` (`packages/domains/src/entities/generated/core/ConsultationEntity.ts:25`).
- `LifecycleService.stop` applies the transition with no OPEN branch (`packages/applications/src/services/consultation/lifecycle/consultation-lifecycle.service.ts:627-634`), so it throws the coded 409. A unit test pins this (`__tests__/consultation-lifecycle.service.task1045.test.ts:553`). The route documents it (`apps/api/src/modules/consultation/consultation.controller.ts:1326-1338`).
- `assertRequestable` then refuses a note in manual mode for OPEN, RECORDING, PAUSED (`summary-trigger/summary-trigger.service.ts:78-86`, set at `summary-trigger/summary-trigger.ts:29`). Its message says "Stop the recording", which an OPEN consultation cannot do. That is the real dead end.
- The mode came from `source: code-default`, `manual` (smoke4 `steps.open.summaryTrigger`).
- Unverified: the refused stop still runs `finishRecordingStop` with `signalEnding: false` (`consultation.controller.ts:1350-1352`). Whether `LiveDocumentationService.stop` is harmless with no session was not read.

**Why `transcription` is ignored**
- The DTO declares it and says "if not provided, uses existing transcriptions" (`packages/applications/src/services/consultation/summary/dto/generate-summary.request.ts:5-8`). So the strict pipe (`apps/api/src/filters/validation-violations.ts:46-48`) lets it through.
- `generateSummaryAsync` → `startHarnessSummaryJob` passes only `consultationId, tenantId, userId, contextItemId, sectionKeys` (`consultation.controller.ts:2855`, `2886`, `2923-2929`).
- A search for `.transcription`, `transcription:` and `transcription?:` across `packages/applications/src/services/consultation` and `apps/api/src/modules/consultation` found no reader of this field (only the DTO, and an unrelated telemetry key).
- The harness transcript comes from `gatherSensorTranscript`: segments, else TRANSCRIPT items (`note-generation/sensor-transcript.ts`, called at `note-generation.service.ts:176`). The composer reads the same two sources (`note-composition/note-input-composer.service.ts:2347-2348`). That is why smoke6's context item worked.

**Should it refuse rather than ignore?** Yes. `forbidNonWhitelisted` shows the platform refuses unknown input by default; vox-node records that the gateway answers 400 for `outputLanguage` (`packages/vox-node/src/types/consultation-lifecycle.ts:146-147`). A typed refusal gives a stable code. Plain removal from the DTO would also give 400, but only with a generic validation message and no pointer to the working route.

**SDK surface**: vox-node type still declares the field (`packages/vox-node/src/types/consultation.ts:25`). The browser SDK maps `transcript` → `transcription` (`packages/agentic-sdk-v2/src/core/summaryJob.ts:61`, `100-102`), reached from `useArca.ts:1056` and `KnowledgePipeline.ts:438`. Published in `apps/admin-console/src/server/api-docs/openapi.business.json:7302`.

## Best Practice
- RFC 9457 (https://www.rfc-editor.org/rfc/rfc9457.html), from R3 §1: errors need a stable machine identifier, and `detail` is human text not to be parsed. Changes the plan: AC-1 and AC-3 rely on `code`, never on message text.
- Async request-reply (https://learn.microsoft.com/en-us/azure/architecture/patterns/async-request-reply), R3 §2: "validate first (400 on bad input)" before returning an accepted job. Changes the plan: AC-1 refuses before the idempotent start, so no job or sticky template is written.

## Implementation Plan
**Test list**
| AC | Test | File |
|---|---|---|
| AC-1, AC-2 | controller unit | `apps/api/src/modules/consultation/__tests__/consultation.controller.summary-contract.task1127.test.ts` (new) |
| AC-3 | service unit | `packages/applications/src/services/consultation/summary-trigger/__tests__/summary-trigger.not-stopped-message.task1127.test.ts` (new) |
| AC-4 | keep existing, assert code + `from`/`to` | `lifecycle/__tests__/consultation-lifecycle.service.task1045.test.ts:553` |
| AC-5 | SDK unit | `packages/agentic-sdk-v2/src/core/__tests__/summaryJob.task1012.test.ts` (update) |
| AC-6 | type-level + docs | `packages/vox-node/src/__tests__/` (new `summary-request.task1127.test.ts`) |
| AC-7 | e2e of the full text-only path | `apps/api/tests/e2e/task-1127-summary-contract.spec.ts` (new) |
| AC-8 | composer-level unit plus e2e | same e2e file; unit next to `note-generation.service.ts` tests |

**Test-impact map** (grep of `transcription`, `CONSULTATION_NOT_STOPPED`)
- `packages/agentic-sdk-v2/src/core/__tests__/summaryJob.task1012.test.ts:123`, `:151`: expect the field forwarded; must change.
- `apps/api/src/modules/consultation/__tests__/consultation.controller.summary-trigger.task1101.test.ts`; `apps/api/tests/e2e/task-1101-summary-trigger.spec.ts`; `apps/api/tests/e2e/consultation-lifecycle-task1045.spec.ts`; `apps/api/tests/e2e/task-779-core-business.spec.ts`; `packages/vox-node/src/__tests__/transcript-ready.task1101.test.ts`; `packages/agentic-sdk-v2/src/hooks/__tests__/useConsultation.summaryTrigger.test.tsx`: use the code; the message text was not found in any test outside the service. Confirm each still passes.
- E2E specs that post `summary/async` bodies (`task-704-generator-seam`, `task-708-apikey-scope-contract`, `task-1102-personalization`, `consultation-job-cross-tenant`): no `transcription` in a summary body (708 hits are STT routes only).
- `docs/implementation/TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/07-consultation-path.mjs:72`: leftover variable; no behaviour.

**File order**: Services (`generate-summary.request.ts` deprecate text; `summary-trigger.service.ts` message by status; error code constant in `packages/types/src/consultation-lifecycle.ts`) → API (`consultation.controller.ts` refusal before the idempotent start, Swagger 400) → SDKs (`summaryJob.ts`, `vox-node/src/types/consultation.ts`, `core/errors.ts`) → generated artifacts → docs (`docs/architecture/overview.md`).

**Stage-③ gates**: `test:e2e` for the specs above; all five artifacts and checks (`05-nestjs-api.md` §Definition of Done). `packages/ui` suite is excluded.

**Order and rollback**: ship the SDK change and CHANGELOG first, then the gateway 400, because older `@arcaai/vox` callers that send `transcript` would start to get 400s. In-repo callers do not send it (`packages/agentic-sdk-v2/src/hooks/useArca.ts:1056`, `packages/agentic-sdk-v2/src/core/KnowledgePipeline.ts:438`). Rollback: revert. An SDK release is a breaking note for anyone passing `transcript`; add a CHANGELOG entry in both SDK packages. Version bump is an orchestrator call.

**Parallel lanes**: owns `generate-summary.request.ts`, `summary-trigger.service.ts`, `summaryJob.ts`, the `generateSummaryAsync` block of `consultation.controller.ts`. Possible conflict: TASK-1128 edits a different route, so no shared file. TASK-1137's scripts unaffected.

**Model tier**: Phase 2 run-record check `sonnet`. Lane `sonnet`. Contract review `opus`.

**Re-verify**: `E2E/scripts/07-consultation-path.mjs GEN` with a version that posts `{transcription}` (expect 400), then the current flow (expect 201 and encounter content). Compare to `results/consultation-path/GEN-cp-smoke6.json`.

## Implementation Summary
Built on branch `task-1127` (owner defaults OD-1 typed 400, OD-2 yes, OD-3 no).

- **AC-1** `generateSummaryAsync` refuses a body carrying `transcription` (any non-null value, including `""`) with 400 `SUMMARY_TRANSCRIPTION_NOT_ACCEPTED` after the ownership check (a foreign id stays 404) and before the trigger gate, the sticky template write and the idempotent start (`summary-transcription-refusal.ts`). The code constant lives next to the refusal in `apps/api`, not in `@arcaai/types` as the plan said: only the gateway throws it, and this avoids a types rebuild for the other lanes. The DTO field stays declared (deprecated) so the strict pipe lets the typed refusal answer instead of a generic validation 400.
- **AC-3** `SummaryTriggerService.assertRequestable`: OPEN gets a message that says capture was never started and gives the sequence; RECORDING / PAUSED keep "stop first". Code and `status` field unchanged.
- **AC-4** `ConsultationLifecycleService.stop`: an OPEN consultation that the matrix cannot stop still gets 409 `CONSULTATION_TRANSITION_ILLEGAL` with `from: OPEN`, `to: STOPPED`; only the message changed (`STOP_BEFORE_START_MESSAGE`). Other illegal stops keep the domain message. The matrix is untouched (OD-3).
- **AC-5** `@arcaai/vox`: `summary` no longer lists `transcription` in `DTO_FIELDS`, so `transcript` and `transcription` are dropped through the existing `warnDropped`, whose text now names the context route. Both option fields are `@deprecated`.
- **AC-6** `@arcaai/vox-node`: `GenerateSummaryRequest.transcription` removed; docs, README, the handle's `generateSummary` doc and `examples/03-consultation-async.ts` point at the context route.
- **AC-7** Route description on `summary/async` (OpenAPI), the `stop` 409 text, the DTO description, `docs/architecture/overview.md` and the vox-node README give the sequence.
- **AC-8** `assertRequestable` also refuses, in manual mode on a STOPPED consultation, with 409 `CONSULTATION_NO_ENCOUNTER_INPUT` when one `count` finds nothing of: TRANSCRIPT_SEGMENT, TRANSCRIPT, WORKNOTE, CASE_NOTE, ATTACHMENT for the current encounter. No body is read or decrypted. Items without an encounter stamp (a TRANSCRIPT item written by `POST context` is not stamped; encounter-1 segments) count for the current encounter, so the check errs toward letting the request through. It needs `id` (the controller now passes `id` and `currentEncounterSeq`); with no id or no wired repository it is skipped. `STRUCTURED` items (the open context) are deliberately not input. `CASE_NOTE` is counted though the AC text lists "work note": a clinician's typed case note is input.

Changeset `.changeset/task-1127-summary-contract.md` carries the CHANGELOG entry for both SDKs (the repo generates CHANGELOG.md from changesets); it is marked `minor`, and the removal of a TypeScript field from vox-node may justify `major` (orchestrator's call).

**Acceptance criteria**
| AC | Status | Evidence |
|---|---|---|
| AC-1 | Met (unit); e2e NOT RUN | `consultation.controller.summary-contract.task1127.test.ts` |
| AC-2 | Met (unit) | same file, last test; `summary-trigger.task1101` and the 52 consultation controller files pass |
| AC-3 | Met (unit); e2e NOT RUN | `summary-trigger.not-stopped-message.task1127.test.ts` |
| AC-4 | Met (unit); e2e NOT RUN | `consultation-lifecycle.service.task1045.test.ts` (new case beside the pinned one) |
| AC-5 | Met | `summaryJob.task1012.test.ts`, `useArca.summaryOptions.test.ts`, `useArcaSummary.summaryOptions.task299.test.ts` |
| AC-6 | Met | `vox-node/src/__tests__/summary-request.task1127.test.ts` + `pnpm typecheck` (`@ts-expect-error`) |
| AC-7 | Met (docs); e2e NOT RUN | `apps/api/tests/e2e/task-1127-summary-contract.spec.ts` written, not run |
| AC-8 | Met (unit); e2e NOT RUN | same service test file; the Prisma `where` is asserted by shape only, never executed against Postgres |

**Open item (smoke3) not resolved**: the run record lives on the cluster and was not read. `GEN-cp-smoke3.json` confirms the OPEN `stop` 409 body and the OPEN `CONSULTATION_NOT_STOPPED` message, and that a note appeared 229 s after both refusals. If a governed workflow's `n_finalize` wrote it, AC-8 does not stop that write: it only guards an explicit request.

**Files changed**
- `apps/api`: `consultation.controller.ts`, `summary-transcription-refusal.ts` (new), tests `consultation.controller.summary-contract.task1127.test.ts` (new), `consultation.controller.summary-trigger.task1101.test.ts` (expectation now includes `id` and `currentEncounterSeq`), `tests/e2e/task-1127-summary-contract.spec.ts` (new, NOT RUN).
- `packages/applications`: `summary-trigger.service.ts`, `summary-trigger.ts`, `lifecycle/consultation-lifecycle.service.ts`, `lifecycle/lifecycle-errors.ts`, `summary/dto/generate-summary.request.ts`, tests `summary-trigger.not-stopped-message.task1127.test.ts` (new), `consultation-lifecycle.service.task1045.test.ts` (new cases).
- `packages/agentic-sdk-v2`: `core/summaryJob.ts`, `types/summary.ts`, tests `summaryJob.task1012`, `useArca.summaryOptions`, `useArcaSummary.summaryOptions.task299` (seven outdated expectations that pinned `transcription` being forwarded, now pinned absent).
- `packages/vox-node`: `types/consultation.ts`, `resources/consultation-handle.ts` (doc), `examples/03-consultation-async.ts`, `README.md`, test `summary-request.task1127.test.ts` (new).
- `docs/architecture/overview.md`, `.changeset/task-1127-summary-contract.md`.

**Generated artifacts for the orchestrator** (no route, decorator-authz or DTO-field set changed; descriptions did): `pnpm api:openapi`, `pnpm api:portal` (`apps/admin-console/src/server/api-docs/openapi.business.json`), then `api:openapi:check`, `api:portal:check`; `api:route-manifest` check should be a no-op; `gen:admin:check` unaffected.

**Outside-the-lane e2e specs that this change will break (found by grep, not edited)**: a STOPPED manual consultation with no input now gets 409 on `summary/async`. `consultation-lifecycle-task1045.spec.ts` case 8c (`startAndStop`, then `summary/async` expects 2xx, and `test.skip`s on any non-2xx, so it would skip silently); `task-1102-personalization.spec.ts` ~921 (`startAndStop`, then template choices expecting 400/403/201); `task-779-core-business.spec.ts` ~289 (expects 201/202/503). Fix: `POST :id/context { type: 'CASE_NOTE', content }` before `startAndStop`, as `task-1101-summary-trigger.spec.ts` already does.

**Gate evidence (stage 2)**
- RED: `consultation.controller.summary-contract.task1127.test.ts` 3 failed (`expected the request to be refused`); `summary-trigger.not-stopped-message` OPEN message and 2 AC-8 cases failed; lifecycle `AssertionError: expected 'Illegal consultation state transition…' to match /never started/i`; vox-node `error TS2578: Unused '@ts-expect-error' directive`; SDK `expected { transcription: 'tx' } to deeply equal {}`.
- GREEN: applications `vitest related` (5 changed source files): 941 files / 12,224 tests passed. `apps/api/src/modules/consultation`: 52 files / 538 tests. `@arcaai/vox-node`: 81 files / 995 tests. `@arcaai/vox` related: 147 files / 1,858 tests. `typecheck`: applications, api, vox, vox-node (+ examples) clean. `eslint` on changed files: 0 errors (remaining warnings pre-existing in `consultation.controller.ts`).
- NOT RUN: Playwright e2e (shared DB); `summary-transcription-refusal` through the real validation pipe; the AC-8 `count` against Postgres.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
| 2026-11-02 | Owner go-ahead for the P0 and P1 wave, in chat 2026-11-02: "lets align sub-agents or sub-sessions for maximizing parallel tasks, you can go with P0, P1". The owner did not answer the ODs one by one, so the ticket's recommended answers apply as reversible defaults: OD-1 (a) typed 400. OD-2 yes. OD-3 no. |
| 2026-11-02 | Built on branch `task-1127`; status Review. Deviations: refusal code constant in `apps/api` (not `@arcaai/types`); `CASE_NOTE` counts as encounter input; changeset instead of a hand-written CHANGELOG entry. |
| 2026-11-02 | Fix lane `fix-contract`: (1) `assertRequestable` skips the no-input gate while `processing` is FINALIZING_TRANSCRIPT (the stop final is not persisted yet; the request is recorded and runs on the state the final writes); (2) changeset bump `minor` to `major` (`docs/operations/versioning.md` section 1: a removed SDK public export and a newly refused gateway request are MAJOR); (3) e2e specs task-1045 8c, task-1102 ~921, task-779 ~289 now add a CASE_NOTE (`addCaseNote` helper) before `startAndStop`, and 8c no longer `test.skip`s on a 409; (4) TASK-1126: a draining STT 503 is a typed 503 (`STT_STREAMING_DRAINING`), no longer reported as at capacity. e2e NOT RUN. |
| 2026-11-03 | Merged to `dev-2.3` at `610cc361a` on the owner's go-ahead. Not pushed or deployed. Post-merge gates are in the TASK-1118 fix-tickets index. |
