# TASK-1111: Case note warns when the harness reports coverage gaps

| Field | Value |
|---|---|
| Status | Review |
| Approval | 2026-10-31, Tap Huynh: plan approved with the recommended OD-1, OD-2, OD-3 and OD-4 |
| Type | feature (UI) + additive API field |
| Tier | Major (risk flag: public API response contract, additive only) |
| Origin | BUG-068 follow-up, 2026-10-31. Owner request (Tap Huynh): "show a warning on the case note when the harness reports coverage gaps (coverageGapCount > 0 or coverageStatus unchecked)" |
| Related | BUG-068, TASK-1066 (coverage-gaps read), TASK-1092 (N3 `unchecked` before the final transcript), TASK-1069 |

## Summary
- The harness already stores coverage on the note's `SummaryMeta` (`coverageStatus`, `coverageGapCount`, encrypted report), and `GET consultations/:id/notes/:noteId/coverage-gaps` already serves it. But nothing on the scribe's case note reads it, and the route does not return the status.
- Plan: add `status` to that response (additive), then show a warning on the Consultation Scribe case note when `status = unchecked` or `counts.total > 0`.
- Status: plan only, no code. Next step: owner approves the plan and OD-1…OD-4.

## Requirement Analysis

**Why.** In BUG-068 (consultation `097f961b18f9`, 2026-10-13) the harness persisted a note with `coverageStatus "unchecked"`, `coverageGapCount 1`. That note had left the revisit dialogue out, and the clinician saw it as a complete note.

**Acceptance criteria**
- AC-1. Given a note whose stored coverage report has `status: gaps` (or any gap), when the case note renders, then a warning shows the gap count and the safety-critical count.
- AC-2. Given a note whose report has `status: unchecked` (with or without gaps), when the case note renders, then a warning says coverage was not checked and the note may not include everything said.
- AC-3. Given `status: complete` with no gaps, or no stored report (`available: false`), when the case note renders, then no warning shows.
- AC-4. Given the warning shows, when the clinician expands it, then each gap's section title and the report's sentence are listed, safety-critical first (the order the route already returns).
- AC-5. Given the note is regenerated or re-finalised (new `version`), when the latest summary changes, then the coverage read refetches and the warning follows the new report. This includes the TASK-1092 late-final case, where `unchecked` becomes `complete`.
- AC-6. `GET consultations/:id/notes/:noteId/coverage-gaps` and its admin twin return `status: 'complete' | 'gaps' | 'unchecked' | null` (`null` when `available: false`). `reviewRequired` keeps its current meaning.
- AC-7. A failed or 404 coverage read shows no warning and does not break the column.
- AC-8. The warning is reachable by keyboard, is announced once (polite), passes axe, and reads correctly in both themes.

**Out of scope**
- Blocking Approve/Sign on gaps (a gate decision, not a warning).
- The admin activity screen (`note-coverage-gaps-section.tsx`): it keeps its current behaviour and gains the field for free.
- `@arcaai/vox` SDK surfaces.
- Changing how the harness computes coverage.

**Assumptions**
- The clinician who can open the consultation already passes the route's `access.assertRead`. The machine scopes (`consultation:report:read`) only apply to API keys and service accounts.
- `draft.id` from `useLatestSummary` is the NOTE (RAW_SUMMARY) context item id that the route takes as `:noteId`.

## Open decisions (recommended answer first)
- **OD-1. Contract.** Add `status` and keep `reviewRequired` = `status === 'gaps'`, unchanged. The console derives the warning. *Alternative:* widen `reviewRequired` to include `unchecked`, which silently changes what the admin activity screen flags.
- **OD-2. Copy.**
  - Gaps: "This note may be missing content: N item(s) from the consultation are not covered (S safety-critical). Review before signing."
  - Unchecked: "Coverage was not checked for this note, so it may not include everything said in the consultation. Review it against the transcript."
  - Warning tone, with icon and text; colour is never the only signal.
- **OD-3. Detail.** Collapsed by default, expandable to the gap list (AC-4). The list is patient data, but it is the same consultation the clinician is already reading, and each read is audited with counts only. *Alternative:* count only, no list.
- **OD-4. Signing.** The warning is advisory only, and Approve/Sign stays enabled. A gate would be a separate ticket.

## Current State Evaluation
- Storage: `SummaryMeta.coverageStatus` / `coverageGapCount` / `encryptedCoverageReport` (`packages/database/src/prisma/db_main/consultation.prisma:579-586`), written by `noteCoverageColumns` (`packages/applications/src/services/consultation/harness/harness-internal.service.ts:293-301`).
- When `unchecked` happens: the harness reports it, or the gateway downgrades `complete` → `unchecked` when the note was written before the encounter's final transcript (`harness-internal.service.ts:2336-2339`, TASK-1092 N3). The late final then re-finalises the note, which is why AC-5 matters.
- Read: `buildNoteCoverageGaps` (`packages/applications/src/services/consultation/history/note-coverage-gaps.ts:153-197`) returns `available`, `reviewRequired` (`status === 'gaps'` only), `counts` and ranked `gaps`, but not `status`. The response DTO is `history/dto/note-coverage-gaps.response.ts`.
- Routes: business `GET consultations/:id/notes/:noteId/coverage-gaps` (`apps/api/src/modules/consultation-history/consultation-history.controller.ts:74-92`) and admin twin (`admin-consultation-history.controller.ts:139`).
- Console: only the admin activity screen reads it (`features/consultations/api/coverage-gaps.ts`, admin route). The scribe (`features/playground-consultation/components/scribe/case-note-column.tsx`) does not. The draft comes from `useLatestSummary` in `consultation-demo-screen.tsx:350`. Features must not import each other (rule 13), so the playground gets its own fetcher.

## Implementation Plan

**File order (layer chain)**
1. `packages/applications/src/services/consultation/history/note-coverage-gaps.ts`: add `status` to `NoteCoverageGaps` and set it (`parsed.data.status` or `null`).
2. `…/history/dto/note-coverage-gaps.response.ts`: `@ApiProperty({ enum: NOTE_COVERAGE_STATUSES, nullable: true })` `status`.
3. Regenerate the five artifacts: `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin`.
4. `apps/admin-console/src/features/playground-consultation/api/`: add a `NoteCoverage` type, `getNoteCoverage` (business route) and `useNoteCoverage(consultationId, noteId, version)`. The key includes `version` (AC-5), and errors return no data (AC-7).
5. `…/components/scribe/note-coverage-warning.tsx` (new): a pure presentational component taking the response. It renders nothing / unchecked / gaps, with a disclosure for the list.
6. `case-note-column.tsx`: new optional prop `coverage?: NoteCoverage | null`, rendered under `AssuranceStrip` above the draft. `consultation-demo-screen.tsx` passes `useNoteCoverage(consultationId, draft.data?.id, draft.data?.version)`.
7. `apps/admin-console/src/features/consultations/api/coverage-gaps.ts`: add `status` to the type (no behaviour change).

**Test list (RED first, lowest layer)**
- `note-coverage-gaps.task1111.test.ts` (applications): status passes through for `complete` / `gaps` / `unchecked`, `null` when unavailable, and `reviewRequired` is unchanged for `unchecked` (AC-6, OD-1).
- `note-coverage-warning.task1111.test.tsx` (console): no render for complete or unavailable (AC-3); gaps copy with counts (AC-1); unchecked copy, with and without gaps (AC-2); the disclosure lists gaps in the given order (AC-4); axe 0 violations (AC-8).
- `case-note-coverage.task1111.test.tsx` (console): the column renders the warning when the `coverage` prop warns, and nothing when it is absent or null (AC-7).
- `use-note-coverage` hook test: the query key changes with `version`; a 404 resolves to no data (AC-5, AC-7).

**Test-impact map**
- `packages/applications/src/services/consultation/history/__tests__/note-coverage-gaps.task1066.test.ts:130`: the `toEqual` on the unavailable shape gains `status: null`. This is an expected update: the field is new.
- The other `note-coverage-gaps.*.test.ts` use `toMatchObject` or property reads, so they are unaffected (verify with `vitest related`).
- `apps/admin-console/src/features/consultations/components/activity/__tests__/note-coverage-gaps.task1066.test.tsx`: fixtures may need `status`, since the type gains a required field.
- Generated artifacts: `apps/api/openapi.json`, `apps/admin-console/src/server/api-docs/openapi.{business,admin}.json`, `packages/vox-node/src/resources/admin/schemas.ts`. The route manifest itself is unchanged (no route or authz change).
- `CaseNoteColumn` callers in tests: the prop is optional, so there is no change.

**Gates**
- ②: `vitest related` over the changed files; typecheck and lint for `@arcaai/applications`, `@arcaai/api` and `@arcaai/admin-console`.
- ③:
  - `turbo build lint typecheck test --filter=...[dev-2.3]` (ui excluded)
  - `api:openapi:check`, `api:portal:check`, `vox-node gen:admin:check`
  - the coverage-gaps e2e, if one exists; otherwise a matrix-spec run for the two routes
  - rule 13 UI gates: runtime check in a running console (both themes, axe) on a seeded note with each status

**Lanes:** none. One writer, sequential, about 7 files.

## Implementation Summary
**API (additive).**
- `NoteCoverageGaps.status` (`complete | gaps | unchecked | null`) is set from the stored report, and is `null` when none was stored (`packages/applications/src/services/consultation/history/note-coverage-gaps.ts`).
- `reviewRequired` is unchanged (OD-1).
- The DTO gains `status` with the enum (`…/history/dto/note-coverage-gaps.response.ts`).
- The five artifacts are regenerated; the only diff is the new field (`apps/api/openapi.json`, both admin-console api-docs JSONs, `packages/vox-node/src/resources/admin/schemas.ts`), and the route manifest is unchanged.

**Console.**
- `playground-consultation/api/note-coverage.ts` (new):
  - `getNoteCoverage` reads the business route; a 404 returns `null`.
  - `useNoteCoverage(consultationId, noteId, version)` is keyed on the version (key `noteCoverage` in `keys.ts`, exported from the barrel).
- `components/scribe/note-coverage-warning.tsx` (new): an `Alert role="status"` with a warning-tinted icon.
  - Copy per OD-2.
  - A collapsed `<details>` lists the gaps in the gateway's order, with a "Safety-critical" badge (OD-3).
  - Nothing renders for `available: false`, or for `complete` with no gaps.
- `case-note-column.tsx`: an optional `coverage` prop, rendered first in the draft block.
- `consultation-demo-screen.tsx`: passes `useNoteCoverage(consultationId, draftId, draft.data?.version)`.
- `features/consultations/api/coverage-gaps.ts`: the type gains `status` (no behaviour change).

**Files changed:** 3 in applications (+1 new test), 4 generated, 6 in admin-console (+2 new modules, +2 new tests).

### Gate evidence (2026-10-31)
- RED seen:
  - applications `note-coverage-gaps.task1111.test.ts`: `AssertionError: expected undefined to be 'complete'` (×3; `status` absent).
  - console tests: `Failed to resolve import "../note-coverage"` and `"../note-coverage-warning"`. The modules did not exist; this is RED by absence, not by behaviour.
- GREEN:
  - applications history suite 8 files / 46 tests.
  - console `note-coverage.task1111` 4/4.
  - `note-coverage-warning.task1111` 11/11, including axe 0 violations, the column wiring and the AC-1…AC-4 and AC-7 cases.
- ② related:
  - `vitest related` (applications): 1310 files / 16 669 passed, 1 skipped.
  - `vitest related` (admin-console): 34 files / 306 passed.
  - `playground-consultation` + `consultations` features: 74 files / 669 passed.
  - `tsc --noEmit` (admin-console, applications, api) clean; eslint clean on the touched files.
  - `api:openapi:check` OK; `api:portal:check` no drift (admin 794, business 230 ops); `vox-node gen:admin:check` no drift.
- Test-impact map: `note-coverage-gaps.task1066.test.ts` gains `status: null` in its unavailable-shape `toEqual`, an expected update because the field is new. The admin activity fixtures needed no change.
- ③ `pnpm turbo run build lint typecheck test --filter='...[HEAD]' --filter='!@arcaai/ui' --continue`: 30/30 tasks successful (9m21s). Test files: applications 1679 passed / 1 skipped, api 477 / 2 skipped, admin-console 669, vox-node 66. No e2e spec covers this route's body, and the route manifest is unchanged, so the authz matrix needs no re-run.
- NOT RUN: the rule-13 runtime check in a running console (both themes, live axe).
  - The test stack runs no TEXT model, so no harness note with a stored coverage report exists to render.
  - The coverage report is Vault-Transit ciphertext, so it cannot be hand-seeded.
  - Another session holds the dev console. Both themes therefore rely on the semantic tokens (`text-warning`, `Alert`, `Badge`), and a11y is covered by the jsdom axe test only.

## Change History
- 2026-10-31: ticket opened from BUG-068 (owner request, Tap Huynh). Plan written; awaiting approval of the plan and OD-1…OD-4.
- 2026-10-31: implemented per the approved plan; gates ② and ③ green. The runtime check in a live console is NOT RUN (no harness note with stored coverage on the test stack). Status Review.

- 2026-10-31 — TASK-1112 cluster e2e (dev-505fa361): API PASS (status field live); console warning render NOT RUN (Scribe lists only the caller's own consultations).
