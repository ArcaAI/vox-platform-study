# TASK-1068 — ALaaS web_ui redesign: cluster e2e, defect fixes, run-budget and notification follow-ups

**Status:** Review (code merged and deployed to dev; owner re-verification e2e pending)
**Type:** bugfix + feature (multi-repo: hope-v2 `dev-2.2`, ALaaS `design/web-ui-shadcn-redesign`, hope-v2-deployment `main`)
**Opened:** 2026-10-14 · **Follow-up ticket:** [TASK-1069](../TASK-1069-Note-Generation-Performance/README.md) (note generation performance, reasoning leak)

## Requirement Analysis

Owner request (2026-10-14): e2e test the redesigned ALaaS web_ui against the deployed dev cluster with the browser agent, three scenarios in parallel:

1. One-encounter consultation — realtime transcript, partial summary, NER highlights; Stop → final summary, highlights, full transcript; no sign-off.
2. 2–3 encounter consultation — the same per encounter, previous-encounter recap and details; Stop → final note; **Sign to EMR**.
3. Two consultations in sequence — the first one's finalization notification arrives while the second records; switching between sessions.

Then fix every defect found, with agents on per-stage model tiers, no gating tests by agents; orchestrator merges (ALaaS → `design/web-ui-shadcn-redesign`, hope-v2 → `dev-2.2`), gates, pushes and redeploys.

## Current State Evaluation (e2e run 1, cluster `dev-2-2.c5b97c2d`)

Evidence: `.e2e-tools/uxui1014/` (gitignored) — `REPORT.md`, `L1/`, `L2/` (`defects.txt`, `timeline.txt`), `L3/` (`timeline.txt`), screenshots under `*/shots/`.

| Requirement | Run 1 (1 enc) | Run 2 (2 enc + sign) | Run 3 (2 sessions) |
|---|---|---|---|
| Live transcript / partial summary / live NER | PASS (NER unreadable in dark) | PASS | PASS |
| Final summary after Stop | FAIL first try (`NOTE_GENERATION_FAILED`), PASS after Retry | PASS (~70 s) | PASS |
| Highlights after finalization | FAIL (hidden) | FAIL | — |
| Full transcript | PASS | PASS | PASS |
| Previous-encounter recap / details | — | PASS / FAIL (invisible text) | — |
| Sign to EMR → CLOSED_COMPLETE/APPROVED | — | PASS only inside an EMR-host iframe | — |
| A's note-ready notification during B's recording / switching | — | — | PASS / PASS |

### Defect register

| Id | Defect | Root cause | Fix |
|---|---|---|---|
| U-contrast | NER highlight, recap card, Audio Player card unreadable in dark theme; hardcoded `#FFFF00` | hex colours in `KeyFindingsPanel.css`, `GeneratedText.css` (`mark` default), `EncounterRecapPanel.jsx`, `EnhancedAudioPlayer.css` | theme tokens (A1) |
| U-overlap | Audio Player scrubber overlaps note | `min-h-0` let note body shrink under the scrubber | `flex-shrink:0` in `redesign/design.css` (A1) |
| U-final-ner | Key Findings / highlights vanish after finalization | panel lived only in the live pane hidden by `rendersLiveDocument=false` | final pane renders `KeyFindingsPanel` (A2) |
| U-tab | Transcript tab no-op | `AppShell.tsx` forced two columns ≥960 px | side-by-side only on Note tab (A2) |
| U-recap-reach | Encounter 1 unreachable while encounter 2 records | `showRecap` tied to `revisit` launch state | recap stays reachable via More options (A2) |
| U-reload | Reload while RECORDING shows Start screen | phase derived only from local state | `reloadRestoreModel.js` restores + `startCapture()` (A2) — **unverified live** |
| U-no-patient | "Connecting to HOPE…" forever without patientId | `openPending` never released | `LaunchError` `LAUNCH-MISSING-PATIENT` (A2) |
| U-header | Enc 2 header "New visit" | header used post-start `identity.visitType` only | `headerVisitType` cascade (A2) |
| U-raw-code | `NOTE_GENERATION_FAILED` shown to clinician | reason appended verbatim | machine codes dropped (A2) |
| U-sign | Sign to EMR silent outside an EMR host; mock URL `/mock/patientResponse.json/api/casenote/post` | toast-only feedback; EMR base = mock file | persistent `Alert` + `src/emrBaseUrl.js` (`/mock-emr`) (A2) |
| N-dup | Reopen created a 2nd "note ready" | `createOnce` lookup ignored hidden rows + matched sessionId | `findAllForEvent`, match across sessions (A3) |
| N-patient | Rows don't identify the patient; stale "Note being written" | no patient on notice; pending row never resolved | `patientName`/regNo + encounter; resolve in place (A3) |
| N-utc | Bell times UTC-as-local | rig DB lacked `notifications-timestamptz.sql` | none (rig only) |
| D-1 | First note failed after 156 s, no error log | harness Text client read timeout 120 s (`text_timeout_s`) < 300 s budget; generation finished in hope-text at 135 s with nobody listening; cause kept only in memory | `harness.note_plan.call_failed` logging (H1); `HARNESS_TEXT_TIMEOUT_S=310` (deployment); retry-once on timeout (H3) |
| D-2 | `governingRun.status` RUNNING after NOTE_READY | accurate — run waits at the review gate | `waitingOn` field (W1) |
| D-cite | Run-together citations `S6S14S24…`, raw `S42 E1 Doctor 03:08` inline | `cite_segment_labels_only` kept model citations verbatim | one bracket, `S<n> E<k>`, deduped, cap 3 (H2) |
| D-prev | Enc 2 live note "previous visit 2025-06-18" | same-consultation earlier encounters never reached the live prompt | `resolveEarlierEncounters` in `same-day-prequel.ts` (H2) |
| D-ner-tmpl | NER tagged template guidance text | template-echo guard dropped only whole lines | strip guidance lead-in prefix (H2) |
| D-audio | `payload.map is not a function` on every start (`services/audioService.js handleStart`) | seen by A2, not fixed | **open** |

## Implementation Plan (as executed)

Lanes (model / effort): A1 web_ui theme (sonnet/medium), A2 web_ui behaviour (opus/medium), A3 notifications (sonnet/medium), H1 note failure + run status (opus/high), H2 citations + previous visit (opus/medium), H3 retry-once + watcher study (opus/high), C1 node cap (sonnet/medium), B1 run cap (sonnet/medium), W1 watcher + `waitingOn` (opus/high), V1/V2 note version HOPE/ALaaS (opus/medium, sonnet/medium). Agents ran only their own test files; the orchestrator merged and gated.

## Implementation Summary

### Owner decisions applied (2026-10-14)

| # | Decision | Implementation |
|---|---|---|
| 1 | `HARNESS_TEXT_TIMEOUT_S` set; then 310 so the 300 s per-call budget fires first | hope-v2-deployment `b481e6b`, `5fd604d` |
| 2 | A timed-out model call MUST be retried once | `fallback.is_call_timeout` + `walk_attempts` same-candidate retry; `harness.note_plan.call_retry` / `call_retry_skipped`; `_NOTE_PLAN_TIMEOUT` 660 s (H3) |
| 3 | Governed finalizer node budget 3600 s | `DEFAULT_CAPS.maxNodeSeconds`, regen seeds, harness `MAX_NODE_TIMEOUT_SECONDS` (C1) |
| 4 | Whole-run budget 5400 s (Option B) | `maxTotalSeconds`, harness `MAX_TOTAL_SECONDS` (B1). Order: call 300 < activity 660 < node 3600 < run 5400 < execution timeout |
| 5 | Watcher follows auto-close, restart-safe | watcher deadline = auto-close + 30 min (7 d backstop); boot + sweep DB reconcile; sweep reconciles before close; terminal stamp on closed consultations; console auto-close editor (hours or daily HH:mm) (W1) |
| 6 | `waitingOn` beside run status (no new status value) | `GoverningRunSummary.waitingOn/waitingSince`; GUARDRAIL_HOLD from `run.paused`; HUMAN_REVIEW derived at read time; console chip (W1) |
| 7 | Note version on the final-note payload | `summary/latest` + SDK types: `noteId`, `noteVersion`, `encounterSeq`, `reason` (V1); ALaaS `noteVersion` column + version-aware `createOnce` (V2). Contract: `.e2e-tools/uxui1014/lanes/note-version-contract.md` |

### Merges and pushes

- **hope-v2 `dev-2.2`:** lanes h1, h2, h3, c1, w1, b1, v1 + orchestrator test fixes; pushed to `8fd3a4f9d`, deployed (`/health` `dev-2-2.8fd3a4f9`).
- **ALaaS `design/web-ui-shadcn-redesign`:** `1b3f8fa` (owner's redesign WIP, committed on owner approval), lanes a1, a2, a3, v2 + test fixes; pushed (new remote branch).
- **hope-v2-deployment `main`:** `5fd604d` pushed.

### Cluster rollout

Republished consultation workflows so compiled caps read 3600/5400 (log: `.e2e-tools/uxui1014/republish/`): all 12 ArcaAI consultation workflows + SYSTEM `general-medicine-consultation` (v2 `01a13a53-3b6d-…`). Old versions stay PUBLISHED for rollback via `:id/activate`. Side effects: review-gate node timeout 600 → 3600 (the graph already asked for 3600); SYSTEM `n_ner` binding `text` → `message` (matches current compiler and every live tenant version).

### Gate evidence

- hope-v2 `scripts/gate.sh` at `8fd3a4f9d`'s parent: all steps ok except one stale test, fixed in `8fd3a4f9d` (8/8). Earlier gates: harness 4,017 passed; TS unit 34,500 passed; one harness interpreter test flaky only under the parallel run.
- ALaaS: web_ui 974 pass, typecheck + vite build clean; audio-stream-svc 1,484 pass, only the 3 `logger.service.spec.ts` failures that also fail on base `1b3f8fa`; eslint 70 errors = base.

### Artifacts to apply outside code

- ALaaS DB migrations: `src/migrations/notifications-timestamptz.sql` (if not applied), `src/migrations/add-notification-note-version.sql`.

## Open items — owner to decide

| # | Item | Notes / recommendation |
|---|---|---|
| O-1 | Global `general-medicine-consultation` still on 600/3600 | Global holds an open VALIDATED draft v3 `01a13a42-0e03-…` (created 11:52Z by `70000000-…0001`, graph identical to active v2). Publish it, or leave to its author |
| O-2 | `platform-default-summarization` (all 3 tenants) still on 600/3600 | Not a consultation workflow; republish with new caps? |
| O-3 | Notification dedupe semantics | Implemented as version-keyed (new version → "Note updated (vN)"). `regenerated` also covers unrecorded reasons (clinician edit); `review_resolved` is derived on read |
| O-4 | `waitingOn: HUMAN_REVIEW` derived, not emitted | Proper emit needs a harness event behind `workflow.patched` + run-protocol parity — owner decision |
| O-5 | Multi-replica watcher re-attach | Idempotent writes; a Redis lease needs a shared helper (none exists) |
| O-6 | `D-audio` `payload.map is not a function` | Small ALaaS fix, not yet assigned |
| O-7 | Reload-while-recording restore, Sign-to-EMR alert, auto-close editor, `waitingOn` chip | Not yet seen in a browser — owner re-verification e2e |
| O-8 | `sarvam-saaras-v4` publish warning: cannot serve `vi` / `vi-en` | Advisory |
| O-9 | `text_client.py` error messages still say "not re-issued" | Cosmetic follow-up |

### Owner decisions on open items (2026-10-17)

- **O-1, O-2:** finalize in the SEED data instead of republishing on the cluster — the seeded Global `general-medicine-consultation` and `platform-default-summarization` (all tenants) carry the new caps (3600/5400) in place, **without bumping seed versions**. The next deployment **resets the database and reseeds** (`out-of-band/hope-reset.yaml`; a deploy alone never refreshes seed data).
- **O-3..O-9:** as recommended (O-6 `payload.map` fix, O-9 message wording, O-7 re-verification e2e after the reset).

## Change History

- 2026-10-14 — e2e run 1 (3 lanes) on cluster `c5b97c2d`; defect register opened.
- 2026-10-14 — wave 1 fixes (A1–A3, H1–H2) merged, gated, pushed; deployment timeout 300.
- 2026-10-14 — owner decisions 1–7; lanes H3, C1, W1, B1, V1, V2 merged, gated, pushed (`8fd3a4f9d`), deployed; deployment timeout 310; workflows republished (O-1/O-2 pending).
- 2026-10-14 — performance and reasoning findings split into TASK-1069.
- 2026-10-17 — owner decisions on O-1..O-9 recorded.
