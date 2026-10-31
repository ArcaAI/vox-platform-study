# BUG-065: "Some optional processing is off" banner and toast appear in an English streaming session ("Transcript script did not match the expected language")

| Field | Value |
|---|---|
| Status | Review |
| Type | bugfix |
| Source | https://github.com/ArcaAI/project-hope/issues/65 (NeenaPanicker, 2026-10-13, labels `bug`, `Playground`; assignee dohuta; board status Backlog) |
| Severity | Low to Medium. A warning, not data loss; but it is misleading wording and it recurs on every affected English session |
| Related | BUG-064 (the underlying Malayalam-in-English decode; the issue itself links #64), TASK-1092 (owner directive), TASK-946 (script tripwire), TASK-1048 (degradation banner) |

## Requirement Analysis
Reported steps: Admin Console, Playground > Live Transcription > **Streaming session**; Transcription agent = **Tenant default**; Language = **English**; start streaming and feed audio; observe the warning banner and toast above the transcript pane. Environment: Windows 11, web client. Related issue named in the report: #64. Reproducibility: deterministic whenever a non-English script is produced.

Expected: no language-mismatch warning while transcribing English, and all session processing stays on. Actual: banner text:

```
Some optional processing is off for this session
Transcription is still running.
• Transcript script did not match the expected language
```
Transcript excerpt (all `final`):
```
11:34:12 and during previous visit
11:34:14 ക്ക് കൈ
11:34:16 and shoulder
11:34:18 on the left side of the left side
11:34:20 But
11:34:21 now
11:34:23 ഹാൻഡ്സ്
```
Screenshot: https://github.com/user-attachments/assets/e28f4b5d-f68b-41ad-bc26-a21da589d30f

Comments on the issue: none at the time of reading.

## Current State Evaluation
- The banner is the TASK-1048 degradation surface: title "Some optional processing is off for this session" at `apps/admin-console/src/shared/sandbox/components/asr-degradation-banner.tsx:16`; the toast ("Some optional processing is off for this session", description "Transcription is still running.") at `apps/admin-console/src/shared/sandbox/api/asr-degradation.ts:103`; the bullet text maps from reason `script_mismatch` at `asr-degradation.ts:51`.
- The reason comes from the worker. `StreamingInferenceWorker._is_script_mismatch` (`apps/stt/src/stt/streaming/inference.py:592-609`) is true only for a session pinned to a Latin-script language (`en`, `vi`; `pipeline/language_modes.py:307`) whose final has at least 12 letters and a Latin-letter ratio below 0.5 (`SCRIPT_MISMATCH_MIN_LETTERS`, `SCRIPT_MISMATCH_LATIN_RATIO`, `language_modes.py:310-315`). `_report_script_mismatch` (`inference.py:611-640`) increments `stt_streaming_script_mismatch_total`, logs `stt.streaming.script_mismatch`, and publishes a single `status: degraded` / `reason: script_mismatch` frame per session (`_script_mismatch_reported`, `inference.py:343`, `:631-633`).
- So the banner is accurate and by design: it is the "tripwire reports, does not censor" behaviour (`apps/stt/tests/unit/streaming/test_task946_script_guard.py:12-17`; TASK-1092 passthrough test `apps/stt/tests/unit/streaming/test_task1092_nl_malayalam_passthrough.py:1-10`). It fires because of BUG-064, not independently.
- The wording is the problem for testers: "optional processing is off" implies a pipeline stage was disabled, but nothing is disabled for `script_mismatch`; it is a data-quality notice. Nothing in the frame turns off a stage (the stage-style reasons in `asr-degradation.ts:52-57` do). Unverified: whether anything else (for example the carry-forward guard that keeps a wrong-script final out of the next decode's prompt) counts as "processing off" from the user's view.

## Root Cause
Not a separate defect in the detector. The detector works as designed on the BUG-064 output. The reported "bug" is (a) the BUG-064 decode, and (b) the banner frames a quality warning as "optional processing is off". Confidence: high for (a) as the trigger, medium that (b) is what the reporter objects to (the issue's Expected line says "no warnings appear during the session").

## Implementation Plan
Depends on BUG-064 / OD-1. If the Malayalam-mixed English decode is accepted as a limitation:
TDD tests first (apps/admin-console, vitest):
1. banner / `asr-degradation` mapping test: a `script_mismatch` runtime frame renders under a distinct, non-"processing off" heading (for example "Transcript quality notice") and does not fire the `toast.warning`, or fires a different one. Existing `asr-degradation` tests are the base; extend them.
2. Banner a11y: the new notice keeps `role`/live-region behaviour (axe 0 violations).
3. Frames for stage-off reasons (`diarization_unavailable`, `vad_unavailable`, ...) keep the old banner (no regression).

File order:
1. `apps/admin-console/src/shared/sandbox/api/asr-degradation.ts` (separate quality-notice kind from stage-off kind).
2. `apps/admin-console/src/shared/sandbox/components/asr-degradation-banner.tsx`.
3. Colocated tests under `__tests__`.

If instead BUG-064 is fixed at source (English never returns Malayalam), no code change here; verify the banner no longer appears.

Verification: `pnpm --filter @arcaai/admin-console test`, `pnpm --filter @arcaai/admin-console lint`, and a manual English session in both themes.

## Risks / Open Questions (owner)
- OD-1 (shared with BUG-064): fix at source versus relabel the warning.
- Should the notice be shown at all for an English session on the code-switch model, given the standing "no word filtering" directive? An always-on warning on a known limitation trains users to ignore the banner.
- The banner and toast are shared sandbox components (used outside Live Transcription); changes must not hide a genuine degradation.

## Decisions (orchestrator under owner delegation, 2026-10-31)
- **OD-1:** keep the detection, but present it as a one-time INFORMATIONAL notice for this known-limitation case ("This model may write some words in Malayalam script"), not a degradation warning, and only in that case. Genuine degradations still show the banner unchanged. The banner and toast are shared sandbox components, so prove other degradations are unaffected. (Follows BUG-064 OD-1: the TASK-1092 directive stands.)

## Implementation Summary
- `apps/admin-console/src/shared/sandbox/api/asr-degradation.ts`: `AsrDegradation.kind?: 'notice'`; a `degraded` frame with reason `script_mismatch` becomes `{ key: 'script_mismatch', label: SCRIPT_MISMATCH_NOTICE, kind: 'notice' }`. `useAsrDegradations` raises `toast.info(notice)` once per key per session, and raises the degradation `toast.warning` only when the first genuine degradation arrives (before, any first item did). The old `script_mismatch` degradation label is removed. The worker, the frame and the metric are unchanged.
- `apps/admin-console/src/shared/sandbox/components/asr-degradation-banner.tsx`: notices render in their own `role="status"` alert (info icon + text, `data-testid="asr-notice"`); degradations render the unchanged "Some optional processing is off for this session" banner. All three consumers (`streaming-tab.tsx`, `test-tab.tsx`, `use-sandbox-recording.ts`) pass `items` through untouched, so none was edited.
- Tests: `src/shared/sandbox/api/__tests__/asr-degradation.bug065.test.tsx` (notice mapping; four other reasons stay degradations; one info toast and no warning for a notice alone; warning still raised once for vad/diarization after a notice; banner text unchanged for degradations; axe 0 violations with both alerts). RED: `4 failed | 10 passed (14)` with the TASK-1048 suite; GREEN: `14 passed (14)`.
- Caveat: the wording names Malayalam because the only model that produces this case is the ml-en code-switch fine-tune; a `vi`-pinned session on another model would see the same sentence. The console does not know the model, so that would need the frame to carry it.
- Owed: a manual English Playground session in both themes (not run in this lane).

## Change History

- 2026-10-30: created from GitHub issue #65 (read-only investigation).
- 2026-10-31: OD-1 recorded; `script_mismatch` presented as a one-time informational notice; degradation banner and toast unchanged for every other reason.
- 2026-10-31: stage ③ on `dev-2.3` @ `d24620ad0` (orchestrator, wave 2 + review fixes, artifacts regenerated in `b5c1cfa95`, no drift after the fix round): `turbo build lint typecheck` 34/34; `turbo test` (ui excluded) — api 477, applications 1678, database 140, domains 206, types 17, utils 6, vox-node 66, vox 248 files green; admin-console 666/667, the one failure (`settings-registry-screen`) is a load flake that passes 44/44 alone, twice; `pytest apps/stt/tests` 4473 passed. e2e (live test gateway :8968 + STT :8961 + harness :8966, full suite): 1520 passed, 67 skipped, 4 failed, all unrelated to this ticket: two need the text/LLM service the test stack does not run (503 `GATEWAY.DOWNSTREAM_UNAVAILABLE`), and two are stale specs (`task-635` sends a random `sttSessionId`, refused since TASK-1045 with 409 `STT_SESSION_NOT_ACTIVE`; `workflow-run-live-audio-cross-tenant` compares 404 messages that embed different ids). All 16 streaming tests passed, including `streaming-resume-after-drop`, now unskipped. Opus correctness + security review findings fixed in the wave-2 review-fix merges.

- 2026-10-31 — TASK-1112 cluster e2e (dev-505fa361): NOT RUN — whisper.cpp ml-en path not loaded.
