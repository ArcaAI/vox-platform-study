# BUG-059: My DNA Writing Style - every generated report is labelled v1

| Field | Value |
|---|---|
| Status | Review |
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
- 2026-11-06: re-investigation at `de840ad16` (read-only, no code change); see below. Status left unchanged for the owner to decide.
- 2026-11-06: owner approved finishing Option B. Console only, uncommitted: shared `formatDnaEditCount` (`apps/admin-console/src/shared/format/index.ts`) now drives the report-level label in `my-reports-card.tsx`, `my-style-card.tsx` (row is "Edits"; "· vN" dropped from the heading), `doctor-detail.tsx` and the `dna-writing-styles-screen.tsx` column (header "Edits"). Fixed the literal `’` and the misplaced doc comment. Per-report version timelines keep `vN`. "Avg versions" unchanged (open question 3). RED: `Unable to find an element with the text: 2 edits`; `formatDnaEditCount is not a function`. Runtime check and both-theme pass NOT RUN.
- 2026-11-06 (lane BUG-059): status returned to Review. Version timelines (`my-reports-card.tsx`, `doctor-detail.tsx`) now name each row via shared `formatDnaVersionKind` (`v1 As generated`, `v2 Edit 1`, ...), so a new report no longer reads as a bare `v1` in version history. Aria labels and "Avg versions" unchanged. RED: `expected 'v3Jul 1, 2026manual edit' to contain 'Edit 2'` (both screen tests); GREEN: playground-dna-style + dna-writing-styles 144/144, `tsc --noEmit` clean. Runtime check and both-theme pass NOT RUN. The edit path was not exercised on a cluster.
- Owner recommendations: (1) accept "one report per generation" (Option B) but tell the reporter the expectation differs; (2) stays in Review until cluster QA confirms the list, My style card and timelines on dev; (3) tenant-admin screens already changed; rename "Avg versions" to "Avg edits per report" and compute `avgVersions - 1` (or drop it) since it averages edit history, not generations.
- 2026-11-06 (lane BUG-059, owner: follow recommendations): tenant-admin tile "Avg versions" renamed "Avg edits per report" and shows `max(0, avgVersions - 1)`; API contract unchanged. RED: `Unable to find an element with the text: Avg edits per report`; GREEN: dna-writing-styles 78/78, `tsc --noEmit` clean. Open question 3 closed.
- 2026-11-07 cluster QA (dev-734675c8, admin.taphuynh.dev, read-only, tenant ArcaAI, super_admin):
  - PASS tenant-admin tile: `/dna-writing-styles` shows "Avg edits per report" = 0 (9 reports, 9 doctors, all Unedited), no "Avg versions".
  - PASS version timeline label: doctor detail for `auto_c6f90dbbbf3c3cc4` shows `v1 As generated Nov 2, 2026 AI-generated initial analysis`; Edits row "Unedited". Rendered in dark and light theme (screenshot of the light panel read; layout intact, no overflow).
  - NOT RUN generate, edit path, "Edit N" label, report list "Generated <date>" rows: generation needs a doctor context (impersonation, a state change plus an AI model call) and my session has no owner approval for it; the playground screen is correctly gated ("Acting as yourself", 0 reports). No doctor-owned My reports data to read either.
  - Reporter's v2/v3: NOT met by design. Each generation is a new report; closure depends on the owner accepting one report per generation.

## Re-investigation (2026-11-06, `dev-2.3` @ `de840ad16`)
Line numbers below replace the older ones above, which have drifted.

**Conclusion:** the root cause stands: the stored value is correct under the current model, and this is not a failed increment. The list fix (`f00b0250e`, on `dev-2.3` through `cd5041be9`) is in the code, but it covers one of several surfaces, so a user still sees `v1` after every generation. Issue #59 is still open.

### Confirmed by code read
- Generation always inserts a new report with `currentVersionNumber: 1` (`packages/applications/src/services/dna-writing-style/dna-writing-style.processor.ts:531-540`) and a version row with `versionNumber: 1` (`:671-679`), after demoting the previous latest (`:529`, `:664-668`).
- Only a manual content edit increments: `dna-writing-style.service.ts:1042-1066`. The increment is per report, and the report is tenant-checked (`:1026`) and owner-checked (`:1028`). `@@unique([dnaReportId, versionNumber])` (`packages/database/src/prisma/db_main/dna-writing-style.prisma:98`) plus the `If-Match` CAS in one transaction (`service.ts:1093-1098`) cover concurrent edits.
- The DB default (`dna-writing-style.prisma:41`) and mapper fallback (`dna-writing-style.dto.mapper.ts:18`) are also 1, but the processor sets the value explicitly, so neither is the cause.
- Surfaces that still show the raw number, which is `v1` for every unedited generation:
  - `apps/admin-console/src/features/playground-dna-style/components/my-style-card.tsx:180` and `:219` ("Current style · v1"): the same screen as the issue, and the most visible one.
  - `my-reports-card.tsx:289` ("current (v1)") and `:94` (timeline; correct as per-report edit history).
  - Tenant admin: `apps/admin-console/src/features/dna-writing-styles/components/dna-writing-styles-screen.tsx:240`, `doctor-detail.tsx:262`, and "Avg versions" (`dna-writing-styles-screen.tsx:159`), which averages edit history, not generations.
- Defects left by the fix in `my-reports-card.tsx`:
  - `:189`: `’` sits in a plain JSX attribute string, where JS escapes are not processed, so the empty state should print a literal `’`. Confirmed from JSX semantics, not seen rendered.
  - `:28-29`: the new helper was inserted between the `groupByDepartment` doc comment and its function, so that comment now sits on the wrong function.

### Suspected, not verified
- Two concurrent generations for one owner could both read the same previous latest (`processor.ts:529`), and the partial unique index would then refuse the second, failing that job after the model ran. This is a separate risk from the version label; nothing was run to confirm it.
- Whether the 2026-10-31 UI is deployed to the environment testers use.
- Whether TASK-435 / TASK-1064 intended this model. OD-1 settled it by delegated decision; those tickets were not re-read.

### Proposed fix
OD-1 (Option B) stands unless the owner reverses it. The reporter's expected result (v2, v3) is not what Option B delivers, so the owner should confirm it before closing #59.
- **Option B completion (recommended):** apply the generation/edit wording to the surfaces above, and fix `:189` and the misplaced comment. Layer: console only. Tier: Trivial to Standard. Risk flags: none. Tests: extend `my-dna-style-screen.test.tsx`, plus the `dna-writing-styles` screen tests that pin `v{n}`.
- **Alternative, a generation ordinal per owner (`#3`):** derive it from `createdAt` order within (doctor, department). Erasing a report would renumber the rest unless the ordinal is stored.
- **Option A (append a version per generation):** Major. Crosses processor, reads, erasure, set-default and consumed-sample links; flags: PHI encryption path, tenancy.

### Overlap with `bug-063-implement`
Worktree `.claude/worktrees/busy-haslett-3a41bc` has uncommitted edits in `dna-writing-style.processor.ts` around lines 1162-1230, away from the version code at `:531-540` and `:671-679`. Option B does not touch that file; Option A would and must be sequenced after it.

### Not checked
Dev data: the `postgres` MCP timed out on connect, so stored values for the issue's report ids were not read. The running app was not opened.

### Open questions
1. Does the owner accept "one report per generation" as the answer to #59, given the reporter expected v2, v3?
2. Should the ticket return to `Review` until the remaining surfaces are done?
3. Should tenant-admin screens change too, and should "Avg versions" be renamed or dropped?
