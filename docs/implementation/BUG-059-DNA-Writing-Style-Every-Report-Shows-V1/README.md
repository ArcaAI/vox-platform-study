# BUG-059: My DNA Writing Style - every generated report is labelled v1

| Field | Value |
|---|---|
| Status | Completed |
| Type | bugfix (possibly a product-semantics decision, see OD-1) |
| Source | https://github.com/ArcaAI/project-hope/issues/59 (NeenaPanicker, 2026-10-13, labels `bug`, `Playground`; assignee dohuta; board status Backlog) |
| Severity | Low. Cosmetic/semantic; the generated style text itself is correct. No data loss |
| Related | BUG-063 (same screen, style text quality), BUG-031 (DNA job SSE and report content), TASK-435 (screen), TASK-1064 (report scopes and display name), TASK-1034 (weekly regeneration), TASK-974 (hidden analyst agent) |

## Requirement Analysis
Reported on Windows 11, Web Admin Console, Playground > My DNA Writing Style. Reproducibility: deterministic (100% across several generations).

Steps: sign in; open Playground > My DNA Writing Style; add clinical sample texts; click **Generate my style**; wait for the job to finish; repeat; read the **My reports** list.
- Expected: each subsequent generation increments the version badge (v2, v3, ...).
- Actual: every report in the list carries `v1`.

Evidence in the issue (text, no screenshot): "My reports (6)": ids `01a12ebd-dd5b-7fc6-ba9c-ccd410a9f7df`, `01a12ebb-dc46-7f4c-a743-244571d763c2`, `01a12eb9-d56f-7178-92d5-94e176b1fea7`, `01a12eb8-fff7-77a6-8d98-b273c52cc954`, `01a12eb1-c017-76a4-b4af-52486d55a9f4` (all `v1`, Oct 12, 2026) and `73000000-0000-0000-0001-00000000000b` (`v1`, Default, Oct 9, 2026). Toast: "Generation complete - your style was updated", job `01a12ebb-c893-7541-be30-b1f2a66a58ec`. No comments on the issue.

## Current State Evaluation
- The six rows have six DISTINCT report ids (five UUIDv7 from one day). So each generation produced a new REPORT row, not a new version of one report. This matches the code below.
- `DnaWritingStyleProcessor` demotes the previous latest (`packages/applications/src/services/dna-writing-style/dna-writing-style.processor.ts:521-526`), then always creates a fresh report with `currentVersionNumber: 1` (`:532-540`) and a fresh version row with `versionNumber: 1`, `changeReason: 'AI-generated initial analysis'` (`:662-667`).
- Version numbers are only incremented by a manual content edit: `dna-writing-style.service.ts:960-985` (`nextVersionNumber = max(highest, currentVersionNumber) + 1`).
- The list badge renders `report.currentVersionNumber` verbatim: `apps/admin-console/src/features/playground-dna-style/components/my-reports-card.tsx:178` (`v{report.currentVersionNumber}`); the per-report timeline uses `version.versionNumber` (`:63`).
- Therefore the UI is faithfully showing the stored value. The "bug" is a mismatch between the tester's mental model (a style that evolves, v1 -> v2 -> v3) and the data model (one report per generation, versions = manual edits). Unverified: whether this was intended in TASK-435/TASK-1064 (not read in full; confirm in those READMEs).

## Root Cause
Hypothesis: generation always inserts a new `DnaWritingStyleReport` with version 1 instead of appending a `DnaWritingStyleVersion` to the doctor's existing latest report. Confidence: high on the mechanism (code read); medium on whether it is a defect or intended (OD-1).

## Implementation Plan
Depends on OD-1. Option A (append version): generation updates the doctor's latest report and adds version N+1.
TDD tests first (`packages/applications`, DNA processor tests):
1. Second generation for the same doctor does not create a second report row; `currentVersionNumber` becomes 2 and a version row 2 exists with `changeReason` indicating AI regeneration.
2. First generation still creates report v1.
3. Default/set-default and `isLatest` invariants hold (one latest per doctor).
4. Scope interplay (user/department/tenant, TASK-1064) is not broken.
5. Console `my-reports-card` test: badge shows v2 after a second version.
Option B (keep one report per generation): change only the UI so the badge is not versioned for generated reports (or show a generation date/ordinal) and add a tooltip. Tests: component test only.
File order (A): processor `persistReportWithUsage` (`:640-700`) and the report-selection step before `:521`, then DNA service reads, then console card if copy changes.
Verification: `pnpm --filter @arcaai/applications test -- dna-writing-style`, `pnpm --filter @arcaai/applications build`, `pnpm --filter @arcaai/admin-console test -- playground-dna-style`, lint; then generate twice on a dev tenant and read the list.

## Risks / Open Questions (owner)
- OD-1: is "one report per generation, version = manual edits" intended? If yes, close as by-design plus UI clarification (Option B). If no, Option A.
- OD-2 (Option A): the old reports from past generations stay separate; no backfill unless the owner asks. Weekly regeneration (TASK-1034) and the scope model (TASK-1064) must be re-checked for assumptions of one row per run.
- Encrypted columns (`reportData`/`styleText`) must be re-encrypted on the append path.

## Decisions (orchestrator under owner delegation, 2026-10-31)
- OD-1: Option B, by design. One report per generation; a report's version counts manual edits of that report. The UI makes this legible.
- OD-2: no data model change, no backfill.

## Implementation Summary
Console only (`apps/admin-console/src/features/playground-dna-style/components/my-reports-card.tsx`): each report row is labelled `Generated <date time>`, the `vN` badge is replaced by an edit count (`Unedited`, `1 edit`, `N edits` = `currentVersionNumber - 1`, with a tooltip explaining the semantics), the report id moved to a muted trailing mono label, and the empty-state copy explains the model. Version timeline unchanged (`vN` there is per-report edit history). Aria labels unchanged.
Test: `my-dna-style-screen.test.tsx` "labels each report by its generation and shows the version as an edit count (BUG-059)". RED: `expected 'rep-1v3DefaultJul 1, 2026' to contain 'Generated'`; GREEN: playground-dna-style 66/66 tests.
No backend change, so no re-encryption path touched.

## Change History
- 2026-10-30: created from GitHub issue #59 (read-only investigation).
- 2026-10-31: OD-1/OD-2 recorded; UI labelling implemented; status Completed.
- 2026-10-31: stage ③ on `dev-2.3` @ `d24620ad0` (orchestrator, wave 2 + review fixes, artifacts regenerated in `b5c1cfa95`, no drift after the fix round): `turbo build lint typecheck` 34/34; `turbo test` (ui excluded) — api 477, applications 1678, database 140, domains 206, types 17, utils 6, vox-node 66, vox 248 files green; admin-console 666/667, the one failure (`settings-registry-screen`) is a load flake that passes 44/44 alone, twice; `pytest apps/stt/tests` 4473 passed. e2e (live test gateway :8968 + STT :8961 + harness :8966, full suite): 1520 passed, 67 skipped, 4 failed, all unrelated to this ticket: two need the text/LLM service the test stack does not run (503 `GATEWAY.DOWNSTREAM_UNAVAILABLE`), and two are stale specs (`task-635` sends a random `sttSessionId`, refused since TASK-1045 with 409 `STT_SESSION_NOT_ACTIVE`; `workflow-run-live-audio-cross-tenant` compares 404 messages that embed different ids). All 16 streaming tests passed, including `streaming-resume-after-drop`, now unskipped. Opus correctness + security review findings fixed in the wave-2 review-fix merges.

- 2026-10-31 — TASK-1112 cluster e2e (dev-505fa361): NOT RUN — DNA generation needs a doctor; impersonation refused.
