# TASK-1079 — E2E round 8 fixes (step 1: mock-data fixes + console design)

**Status:** In Progress — steps 1–2 merged; step 3 local e2e run 2026-10-19 found defects (see §E2E round 9).
**Type:** bugfix · **Branch:** `dev-2.2` (HOPE), `task-1079-a1` (ALaaS, unmerged, cut from `design/web-ui-shadcn-redesign`)
**Predecessor:** TASK-1078 (round-8 e2e findings).

## Requirement Analysis

Round 8 of the ALaaS → HOPE e2e (TASK-1078) still showed: regenerated notes worse than v1, model text and
meta sentences in final notes, clinic-label inconsistencies, live-note duplication, a `pii_leak / full_name`
warning doubling on regenerate, ALaaS Versions-tab and summary-row defects, and admin-console consultation
detail defects. Owner process for this ticket:

1. Fix with **mock/dummy data only** (ALaaS payloads, text generation and NLP mocked); console = design first.
2. Owner reviews findings + test results, approves further changes and the console design.
3. Local e2e: ALaaS with all HOPE apps/services started.

Owner decisions taken at the start (2026-10-19):
- **D-1** Ticket TASK-1079.
- **D-2** Temperature: propose a change first; then review/enhance the instruction prompt, system prompt,
  context and the combined user message for text generation.
- **D-3** Document templates stay frozen — every fix through directives, the post-pass or guards.
- **D-4** Clinic typos (e.g. "ocassional") are corrected.

## Current State Evaluation

Root causes found per area are recorded in the lane sections of the Implementation Summary below and in:
- `n2-prompt-review.md` — composed finalize/regenerate message, prompt contradictions (F1–F10), proposals P1–P5.
- `d1-console-consultation-design.md` — console root causes with file:line and the redesign.

## Implementation Plan (as run)

Lanes in their own worktrees, own files, own tests only; orchestrator merged, then ran gates and two reviewers
(correctness, security/tenancy/safety); review findings fixed in a second wave (R, P, G2, L); gates re-run.

| Lane | Tier | Scope |
|---|---|---|
| N1 | opus | Final-note post-pass (`apps/harness/.../note_plan/postpass.py`, `coverage.py`) |
| N2 | opus/high | Regenerate quality: temperature proposal, prompt review, regression guard |
| N3 | sonnet | Live note (`packages/applications/.../live-documentation`) + interval |
| G1 | sonnet | Guardrail `pii_leak` false positive + warning doubling |
| A1 | sonnet | ALaaS Versions tab, summary row, encounter numbers, script error, badge |
| D1 | opus | Console consultation detail — design only |
| Review | opus + sonnet | Correctness lens; security/tenancy/safety lens |
| R / P / G2 / L | opus ×3, sonnet | Fixes for the review findings |

## Implementation Summary

### Final note (N1 + P)
- Removed: model notes "(Note: the draft stated …)" — only when they refer to the draft/transcript/ledger/
  model/directives (clinical "Note: … repair / corrected / instructions" is kept; a cited sentence never dropped);
  meta sentences ("Vitals stated in this consultation:", "Current vitals are not specified …"); greeting-only
  sentences; bare "S11 E1" labels become citations.
- LaTeX → plain text (`$0.81 \text{ mg/dL}$` → `0.81 mg/dL`); `$…$` is math only with `\`, `^`, `_`, `{` or a tab,
  so money ranges survive.
- Complaint copy in History of Illness dropped when HoI says something else about the visit (otherwise kept,
  TASK-1078 rule 3).
- Plan vs Follow-Up: a shared sentence goes to Follow-Up if it is a follow-up statement, else Plan; never empties
  a section.
- "Earlier record (date):" written once per block; a merged block is joined with ";" so readers can tell a
  post-pass block from model prose (encounter blocks keep ". ").
- Clinic labels: "From the clinic record" / "Clinic record" / "Per the previous records" → "Earlier record (date):";
  undated labels dated only from an unambiguous sheet (all entries dated and a shared word), else left
  `Earlier record:`; clinic vitals labelled; plan targets/goals ("Target BP 130/80") never relabelled.
- Earlier-record items moved out of the current Physical Examination (never into Family/Social/Personal history).
- "Not discussed" one casing; 20-entry clinic misspelling map ("ocassional" → "occasional").
- "Come back with the ECG/troponin results" restored from any encounter of the visit and any result wording;
  a 2025 clinic "review with reports" no longer masks it. A spoken result (e.g. "ECG normal") reaches
  Investigations even when the test name appears in Plan.
- Formatting: original blank lines preserved when a sentence is removed.

### Regenerated notes (N2 + R)
- **Temperature proposal (not applied):** R1 floor 0.3 → 0.15 (setting `notePlan.regenerate.temperatureFloor`);
  R2 top-p 0.8 via new setting `notePlan.regenerate.topP` (added, default 1 = off); R3 implemented — the single
  repair call always samples at the agent's own temperature (0). Recommended replay before R1/R2: 5 regenerates
  each at (0.3, 0.95), (0.15, 0.95), (0.15, 0.8) — needs model approval.
- **Prompt review:** `n2-prompt-review.md`. Implemented: every plan directive ends with a note-content rule
  (no "Not discussed" when sources speak to it, every result discussed incl. normal ones, every return
  instruction, no greetings/LaTeX/source remarks); finalizer seed `CASENOTE_FINALIZATION_SYSTEM_PROMPT` and
  `NOTE_INPUTS_GUIDANCE` corrected (reaches tenants only on reseed/republish of `casenote-finalization`).
  Proposed only: P1–P5 (P1 = platform rule 4 contradiction on empty sections).
- **Regression guard** (`apps/harness/.../note_plan/regen_guard.py`): on a regenerate the composer sends
  `previousSections` (optional, never shown to the model); content the previous version stated and the new one
  lost becomes a gap → one repair → still lost = review gap. After review fixes:
  - only terms gone from the **whole** note count (post-pass moves are not losses);
  - two-tier grounding: today's encounter/ledger/results → "Restore"; history only (clinic record, earlier
    encounter) → "Check it against the earlier records"; a history value superseded today (500 mg → 1000 mg) is
    never asked back; negated-only mentions are not grounding;
  - compared after the same post-pass/restore/misspelling map on both sides;
  - kill switch `notePlan.regenerate.regressionGuard` (platform, default on; harness + TS descriptor).

### Live note (N3 + L)
- Clinic medicines never "current" ("is currently on" → "was on" in clinic-labelled sentences); label is
  "Earlier record (date):" (live and both prompts; "Clinic record" also recognised).
- Bare "None" dropped from History of Illness; in Family History kept only when the transcript denies a family
  history (incl. a family question answered "No"); "no family members came" no longer counts.
- Near-repeat sentences dropped only when the extra words are filler — a one-word change (right/left,
  mild/severe, better/worse) is kept.
- ECG/troponin result-only sentences moved from the exam to the results section.
- Live entity chips: `entities` and `findings` reconciled in one hygiene pass (no duplicate penicillin/BP).
- Interval: one shared `formatElapsed` (`note-composition/elapsed-minutes.ts`) for live and final —
  "less than a minute", "N minutes" < 120, "N hours" < 48 h, then days; same rounding everywhere.

### Guardrail (G1 + G2)
- `pii_leak` matching: NFKC + combining marks kept (Malayalam-safe); a fragment's tokens must be a contiguous
  run in ONE source (no names recombined across people); token-boundary anchored; spelling relaxation ("Nebi
  Card" ↔ NEBICARD, leading title, "Surname, Given") only for name/place labels; identifiers (phone, email, MRN,
  ids, dates) exact tokens.
- Warning/unverified notice id = `…:{policyVersion}:f:{digest}` where digest = sha256 of sorted
  `checkId|category|labels` (vocabulary only, no PHI). Same finding on regenerate → same id (no banner
  doubling, ack kept); different finding → new notice (no inherited ack). Blocks unchanged (run-scoped).
- `GuardrailNoticeRepository.upsertByDedupeKey`: a warning re-raised by a newer run is re-stamped to that run
  (status/ack untouched, OCC on `_version`) so `isSupersededRunWarning` no longer hides it. No schema change.
- Two surfaces on the live note = TASK-1050 design (warning + unverified notices); unchanged.

### ALaaS (A1 — branch `task-1079-a1`, commit `8c2b984`, worktree `../ALaaSv3.0-task-1079-a1`, NOT merged)
- Versions tab: ordered/labelled by version number (`buildSummaryVersions`), local times (pg session timezone),
  unique keys (`generated:5` / `updated:5`) — fixes the swap, UTC and duplicate-key warning.
- Summary snippet follows the version order; `refresh()` picks by `hopeVersionNumber` (no duplicate v3).
- Encounter numbers back-filled from the consultation link before sign-off.
- Push service-worker probe checks both scripts and remembers a failure (likely cause of "fetching the script" ×3).
- Background tab: socket notifications announce cross-tab so the badge refreshes.
- Interval mismatch is not computed in ALaaS (fixed HOPE-side by L).

### Admin console (D1 — design only)
`d1-console-consultation-design.md`: root causes (row header toggles expand; `aiRuns` includes TRANSCRIPTION;
items without a v1 version row → "Not found" and "v1 · unknown"; preview clamps the markdown heading + blank
line) and the redesign (row → summary DetailDrawer → full `/consultations/[id]` page with Timeline,
Notes & versions, AI runs, Guardrail, Encounters), with lanes B1/B2/U1/C1/C2.

### Files changed (HOPE)
- `apps/harness/src/harness/services/note_plan/{postpass,coverage,regen_guard,executor,regen_sampling}.py`,
  `services/api_client.py`, `temporal/activities.py`, `temporal/interpreter/nodes/core.py` + tests
- `apps/guardrail/src/guardrail/services/{screening,notices}.py` + tests
- `packages/domains/src/repositories/generated/core/GuardrailNoticeRepository.ts` + test
- `packages/applications/src/services/consultation/live-documentation/**` (turn-contract, entity-hygiene,
  live-documentation.service, live-vitals-stated-today), `harness/same-day-prequel.ts`,
  `note-composition/{elapsed-minutes,note-input-composer.service,note-plan.types}.ts`,
  `prompt/prompt-assembly.service.ts`, `settings-registry/descriptors/consultation-note-composition.descriptors.ts` + tests
- `packages/database/src/prisma/db_main/seed/25-agents.ts` + test
- No migrations. No API route changes. No document template changes.

## Verification evidence

- Gate after wave 1 (`scripts/gate.sh --changed`, base 53ec840aa): ruff, api-typecheck, lint, api-artifacts,
  api-checks, db-test, guardrail-py, harness-py, ts-unit — all ok, 397 s.
- Gate after wave 2 (same command): all ok except harness-py — 1 failure, `test_repair_directive_leak_v1f_task1066.py`, an
  intended behaviour change (encounter 1's "come back with the test results" is now restored from any encounter);
  test updated. Harness re-run: **4275 passed**. TS unit, guardrail, db, lint, typecheck, artifacts ok (378 s).
- Lane evidence (RED → GREEN) is in each lane report; highlights: post-pass 1079 27+26 tests, regen guard 38,
  guardrail 273 + 96 related, live-documentation/note-composition 1616, ALaaS 138 + 24.
- Not verified: anything against a live model or live stack (by design, step 3).

## Open decisions for the owner (step 2)

**Generation**
1. Approve R1 (floor 0.15) / R2 (top-p 0.8); run the measurement replay first? (needs model approval)
2. Seed prompt changes need a reseed/republish of `casenote-finalization` — rollout timing.
3. P1–P5 prompt proposals (P1: platform rule 4 vs "Not discussed" vs required schema).
4. Reviewer: "Not discussed only when no source speaks to it" may push the small model to fill tangential
   headings — tighten to "states a fact for this heading"?
5. Regression-guard and near-repeat thresholds/lexicons are code constants ("lexicon of the check") — accept,
   or move to config? Guard is English-only.
6. `notePlan.regenerate.topP` / `regressionGuard` are platform-only (like `temperatureFloor`) — record as the
   documented super-admin-only exception?
7. A regenerate does not protect clinician-typed additions as sources — acceptable?

**Final note**
8. HoI that is only the complaint copy: keep (current) or drop → "Not discussed"?
9. Plan/Follow-Up sharing their only sentence: keep both (current) or move + "Not discussed"?
10. The restore copies the spoken line verbatim, ASR noise included (fixture: "more than 50 15 minutes").
    Restoring "come back with the ECG/troponin" from an earlier encounter when a later encounter already
    discussed the results — skip it?
11. The ";" join for merged earlier-record blocks — acceptable?
12. `_RECORD_HOMES` (`_rehome`) still has a bare "history" fallback (could send to Family/Social) — fix in step 2.

**Live note**
13. Widen the near-repeat filler set (synonym swaps are currently kept as new text)?
14. ECG/troponin stays in the exam when the template has no results section — acceptable?

**Guardrail**
15. Keep "Surname, Given" inversion (avoids clinic-record noise; admits "Mary Doe" from "John Doe, Mary Smith")?
16. Identifiers exact: "98470 12345" vs "9847012345" now flags — confirm.
17. A regenerate that creates a new item id still yields a second warning — new ack channel or ALaaS-side collapse?
18. Drug names absent from the transcript are still flagged as names — NLP lexicon fix (out of scope here)?

**ALaaS**
19. Which "summary row" stays at v1 — list row (fixed) or notification row?
20. Merge `task-1079-a1` into `design/web-ui-shadcn-redesign`? Re-check "fetching the script" live.

**Console design (D1)**
21. OD-1 AI runs own tab · OD-2 ASR not an AI run · OD-3 write v1 version rows at creation · OD-4 row click opens
    detail · OD-5 list → drawer · OD-6 display names for version authors.

## Change History

- 2026-10-19 — Ticket opened; wave 1 lanes N1, N2, N3, G1, A1, D1; merged to dev-2.2 (`338a53ce1`, `9224f8501`,
  `371fd9244`, `e086e80ab`) + live label commit `3dd71a2f8`; gate green.
- 2026-10-19 — Correctness + safety review: 4 high (regen guard false gaps, superseded dose restore, model-note
  removal deleting clinical text, inherited warning ack), 6+ medium. Wave 2 lanes R, P, G2, L merged; kill-switch
  descriptor + ";" test expectations `e9da9f711`.
- 2026-10-19 — Wave-2 gate: one harness test updated for the any-encounter return restore; harness 4275 passed. Status Review.

## Step 2 (owner approved all recommendations, 2026-10-19)

Lanes S (R1/R2 defaults 0.15/0.8, "Not discussed" wording, P1–P3; P4 skipped — conflicts with ArcaAI's frozen
template, needs owner; P5 already shipped; decisions 10, 12), B (history backend: aiRuns AI-only, synthesized
current version, derived changeSource, tenant-scoped getVersion, `changedByName`, v1 row for pre-summaries),
C (console: timeline `selectMode='row'`, five-tab session page, item detail, previewText, list drawer "Open
session"). Merged to dev-2.2 (`809e59f84`); ALaaS `task-1079-a1` merged into `design/web-ui-shadcn-redesign`
(`baaa1ef`). Gates: all green (470 s); admin-console 5180 tests, typecheck, lint green.

## E2E round 9 — local ALaaS → local HOPE (2026-10-19)

Setup: `pnpm db:all` (owner consent) then `NODE_ENV=development RUN_SEED=all pnpm db:seed` (db:all skips seeding
without `RUN_SEED`); Redis flushed; `pnpm stack:dev` (gemma-4-e2b-it-qat loaded, owner approved); SYSTEM
`AiProviderConnection(lm-studio).baseUrl` set to `http://localhost:1234/v1` (seed default is the cluster host
unless `SEED_LMSTUDIO_BASE_URL`); ALaaS broker on 4100 with `HOPE_API_URL=http://localhost:8868` and the seeded
`SDK_ARCAAI` key (the ALaaS `.env` `HOPE_API_KEY` is not a seeded key). Driver/evidence: `.e2e-tools/t1079/`.
Run: patient 790002, consultation `01a1526e-d32a-7715-a7da-218e41964b9d` — e1 new, e2 revisit, regenerate ×2,
EMR sign-off (v5, CLOSED_COMPLETE), reopen refused by tenant policy.

**Passed:** no "(Note: the draft…)"; no greetings/LaTeX; exam holds only today's BP; "Not discussed" casing;
"come back with the ECG/troponin results" (e1); ECG result in Investigations (v1–v3); live chips not duplicated;
interval identical live/final; guardrail notices — no doubling, no false pii_leak, re-raise re-stamped to the new
run; checkpoint worker healthy once seeded; console session page renders (tabs, stats, v5 · 5 versions, author
names).

**Failed / new defects:**
1. Ledger id leaks into the note: "[S10 E1] E1-F6 order: Sending for a troponin…" (Review of Previous Plan, all e2 versions).
2. Regression guard false gaps: inflection ("Increasing"/"increased") and number words ("five hundred"/"500",
   superseded today) → `AWAITING_REVIEW NOTE_COVERAGE_GAPS`.
3. Final note keeps clinic medicine as current ("Earlier record (2025-11-14): … currently on amlodipine") — the
   "was on" rewrite is live-only.
4. Earlier records: e2 revisit notes contain none (prior visits stored only on encounter 1); neurology record
   unlabelled ("Previous record noted occasional dizziness…"); "ocassional" never reached a note.
5. Revisit open vitals 142/90 (structured item, encounter 2) never rendered.
6. History of Illness = complaint copy (kept because the only other HoI text was clinic).
7. Patient complaint text placed in Investigations (e1, e2 v1/v3).
8. v2 worse than v1 (Presenting Complaints from encounter 1 uncited, BP twice); v3 Plan/Follow-Up duplicate.
9. Live: e1 live note never generated — realtime lane refused `PROMPT_SCREENING_UNAVAILABLE` (local PG2 is a gated
   HF model, 401 → nlp circuit open → all inbound checks UNVERIFIED); e2 live "No plan was made today" despite
   stated plan; ECG under "General Exam".
10. A finalize WorkflowRun stays RUNNING forever after the LLM was unreachable (run `01a15263-e871-…`).
11. ALaaS: encounter-2 events re-notify encounter 1's notification row; `generated_summary` only written at
    save and `processing_status` stays `pending` after sign-off.
12. Console: previews lead with "Not discussed" / bare "Heading:" lines; pre-summary authored "Ai model · <doctor>".

**Needs owner:** PG2 (prompt-screening classifier) locally needs a gated model download — model approval; whether
the realtime lane should fail closed when screening is unavailable; P4 (ArcaAI frozen template vs "Not discussed").

- 2026-10-19 — Step 2 merged (S, B, C) + ALaaS A1 merged; local e2e round 9 run; 12 defects recorded.

## Round-9 fix wave + E2E round 10 (2026-10-19)

Fix lanes merged to dev-2.2 (`789e263e4`): P (post-pass: ledger ids, clinic meds "was on", record labels, HoI
copy dropped per decision 8 — supersedes TASK-1078 item 3, complaint out of Investigations, vitals/Plan dedupe),
G (regen guard stems + number words), K (earlier records get a home heading; revisit vitals, snake_case aliases),
V (no "No plan" negative when orders stated; no "General Exam:" on results; transient failed live turns retry),
T (FULL_TRANSCRIPT moves to the latest encounter; version `changeNote` "Encounter 1 transcript" / "Append 2nd
encounter transcript"; shown in the console), U (console previews, "AI generated · for <clinician>"). ALaaS
`task-1079-r9-alaas` merged (older-encounter runtime no longer announces newer notes; summary row at note.final).
Defect 10 (run stuck RUNNING) is NOT a bug: the run waited on the 3600 s `n_review` doctor-review step and the
stack was stopped before it expired; it completed on restart (orphan reconcile). Gates green (437 s); admin-console
5188, ALaaS 1147 tests green.

Round 10 (consultation `01a152b6-c433-742a-810d-73df1a330669`, regNo 790010): **passed** — ledger ids gone, clinic
meds "was on", HoI copy dropped, Investigations clean of complaint, ECG in Investigations, regen-guard false gaps
gone, full transcript in encounter 2 with change notes, guardrail notices not doubled, notifications per
encounter, run reconcile, sign-off closes. **Still failing:**
1. Live note empty on both encounters — fails closed (context judge + governed prompt) because the local PG2
   prompt-screening model is gated (HF 401). Owner decision: approve the model download, or change the policy.
2. "Earlier record (…)" label now misfires on encounter-1 facts and today's vitals (wrong date, raw "[R1]",
   invented "Earlier record: No family history documented").
3. Revisit vitals 142/90 still missing (v1/v3).
4. BP 150/95 written four times in e1 (Medications, Exam, Investigations, Diagnosis).
5. v3 Plan lost the medication orders (only the follow-up sentence left).
6. Coverage checker lacks number-word normalisation ("500 mg" vs "five hundred milligrams" → safety-critical gap).
7. e1: "fact ledger was not available, so the note was not checked".
8. Meta sentences: "Examination findings are not detailed in the transcript", heading echoed inside its body.
9. ALaaS `generated_summary` marked completed at creation; hope_version stays 1 through v2/v3 until sign-off.
Open owner items: governingRunOf shows bare RUNNING while waiting on review; ALaaS rows for manual/auto close.

## Round-10 fix wave + E2E round 11 (2026-10-19)

Merged: dev-2.2 `31b2526f2` (lanes P post-pass, K composer + fact-ledger wait, C coverage number words +
current-visit vitals marker) and ALaaS (summary pending until sign-off, version follows regenerates). Gates green;
harness 4357 passed. PG2 (`meta-llama/Llama-Prompt-Guard-2-86M`) downloaded to `~/.cache/hope-hf` (owner
approved); prompt screening now runs (backfill 62/62 passed, no UNVERIFIED notices).

Round 11 (consultation `01a15306-89ef-7fc1-bcc3-23be0cc70d19`): **passed** — earlier-record labels only on dated
clinic content, encounter-1 facts labelled "Encounter 1 (time):", no invented records, Plan keeps orders, e1 fact
ledger available, number-word gaps gone, "ocassional" → "occasional", "was on", ECG in Investigations, full
transcript on encounter 2 with change notes, ALaaS summary pending→completed at sign-off and version follows
regenerates, notifications per encounter. **Failing:**
1. **PG2 false positive → whole consultation held**: inbound `jailbreak_detection:high` on region
   `context_safe_age` (patient-age string) at open → BLOCKED notice requiring acknowledgement → live note paused for
   the entire visit (0 patches), pre-summaries degraded, sign-off refused until the hold was acknowledged. Also a
   WARNING (prompt_safety/toxicity:medium) on e2. Needs an owner decision (TASK-1049 kept PG2 record-only).
2. Clinic BP mis-cited to the transcript ("BP 138/88 [S7 E1]") → safety-critical coverage gaps (v1, v3).
3. Revisit vitals 142/90 still missing (absent from the Today block; coverage attributes 142/90 to encounter 1).
4. Diagnosis repeats "BP 150/95"; v3 heading echo; v3 repair text caught and removed (safety gap).
5. Clinic records under Treatment History; 2025 cardiology record missing from e1; symptom in exam (v1).
6. v2 regression gaps from rephrasing ("Sending") and from v1's misplaced symptom.
7. NER at stop incomplete on both encounters; ALaaS shows only `finishStatus: failed` for a hold-blocked sign-off.

## Round-11 fix wave + E2E round 12 (2026-10-19)

Merged on dev-2.2 `03c39f591`: G (PG2 warn-only on every path; data regions under `injectionDataRegionMinWords`,
default 3, not screened; dev DB SYSTEM row updated by `sql/r11-g-pg2-record-only.sql`), P (clinic values lose wrong
transcript citations, no reading repeated in Diagnosis, heading echo, symptom out of exam, clinic allergy/diagnosis
records keep their label, this visit's measured vitals restored into the exam), K (coverage: open vitals replace the
encounter-1 reading and gap when omitted; Recorded Facts lists them), R (regen guard ignores action/label words and
moved content), N (stop-time NER budget 3 s → 10 s, still a code constant). ALaaS: hold-blocked sign-off is a typed
`guardrail_hold` with an acknowledge action. **Held, not merged:** lane W `task-1079-r11-w` (on-demand governance for
a published agent's unscreened prompt — extends owner rule R1 to tenant content; owner decision). Gates green;
harness 4400. All merged worktrees/branches removed (owner rule). OrbStack went down mid-run; Vault (in-memory)
lost its keys → `pnpm setup:dev` (full reset + reseed with `SEED_LMSTUDIO_BASE_URL`).

Round 12b (consultation `01a15347-d700-76b4-b012-e11180651ffa`): **passed** — no hold (two PG2 WARNINGs only), sign-off
first try, revisit vitals "BP 142/90 mmHg, HR 78 bpm [R1]" in the exam, no clinic BP mis-citation, one BP reading,
Plan keeps orders, no safety-critical coverage gaps, full transcript + change notes, ALaaS rows/notifications correct.
**Failing:**
1. **Live note empty on both encounters with no hold, error or flush line** — regression since round 9 (14 patches
   then); suspect the live turn scheduling/flush path (round-9 lane V retry change, round-11 N).
2. Meta lines: "Examination findings are not discussed."; v3 heading echo with "from Encounter 1 (…)" suffix.
3. e1 clinic medicine "currently on" inside a parenthesised record; invented "Earlier record: No family history
   documented" back; clinic record in HoI in present tense; clinic content repeated across sections; penicillin
   allergy written three times (v1).
4. Regenerate losses: v2 dropped "Sugars are high"; v3 dropped the clinic palpitations/allergy records.
5. PG2 still WARNs on clinical content (warn-only now); lane W decision pending.

## Round-12 fix wave + E2E round 13 (2026-10-19)

Merged on dev-2.2 `2f3d69bf6`: L (stop logs a superseded in-flight live turn; root cause of the round-12 empty live
note was environmental — the post-reseed governed-prompt backfill saturated guardrail/NLP for ~5 min), P (round-12
post-pass items), R (lost grounded statements written back after the repair; allergy/medications false gaps).
Gates green. Worktrees removed. Owner-decision follow-ups from L: TEXT keeps running an aborted live call (the abort
frees nothing, yet the only live note is discarded); the TASK-1072 self-heal backfill runs on the live request path;
an empty live note carries no degrade reason.

Round 13 (consultation `01a15366-5d45-7c7f-bc86-3ade8454d04e`, 35 s hold before stop): **passed** — live note runs
(14 / 11 patches), zero guardrail notices, guardrail screen 0.23 s warm, sign-off first try, revisit vitals in the
exam, meta lines gone, Plan keeps orders, ECG in Investigations, full transcript + change notes, ALaaS rows.
**Failing:**
1. Penicillin allergy repeated (v1 ×3, v3 ×5) with lower-case fragments — the round-12 regen write-back appends raw
   statement fragments (regression).
2. Revisit v1–v3 lost every earlier-record line (regression; likely the round-12 cross-section dedupe or write-back).
3. "Earlier record: No family history documented" still present on e1; uncited "Known hypertension." in HoI; clinic
   records in Past Medical/Treatment History; Diagnosis "Hypertension (known) which is high".
4. v3 adds encounter 1's BP 150/95 above today's 142/90 in the exam.
5. v2 safety-critical gaps: metformin 500 mg stated as current (changed to 1000 mg today); repair text removed.
6. Live note: clinic meds stated as current, today's BP labelled "(Earlier record)", "General Exam:" prefix, history
   sentence duplicated into Plan, "No vital has been stated in this encounter yet" (ignores open vitals),
   near-duplicate "tightness is a bit better today" ×3.
Observation: each wave fixes the targeted cases but the 2B model's output shape shifts between runs, so deterministic
post-pass rules keep chasing new variants.

## Round-13 fix wave + E2E round 14 — realistic session + real ALaaS UI (2026-10-19)

Merged on dev-2.2 `53281cec9` (R write-back no fragments/no restating, P record labels/homes/absences/diagnosis
split, V live-note content). Gates green; worktrees removed. Owner corrections this round: e2e must simulate a real
consultation covering all capabilities, must use ALaaS properly (real web_ui + mmr agent), and TTS is never started.

Scripted runs (driver over the ALaaS broker): English two-encounter scenario `01a15384-a02b-77cf-a0b0-29ef86ced950`
(≈4.5 min each, mic switching incl. a family member, pause/resume, mid-session case notes, spoken correction,
negation, clinic + spoken vitals, revisit with results, dose change + new meds, safety net, section + whole
regenerate, feedback, clinician correction, save, sign-off, reopen) and an owner-supplied ml-en code-switch recording
`01a15390-7a15-7293-a43b-e4359d3d52b0` (13.3 min, mixed channel). Real ALaaS web UI pass driven in the browser
(stand-in mmr agent + web_ui on 5173 → broker 4100): start, live transcript with speaker labels and mic changes, pause
/resume, live note, stop → "Writing your note" progress → note ready ≈60 s, Versions tab (local time, no duplicate-key
warning), sign-off dialog with the flagged safety item. Admin console session page renders the consultation.

**Passed:** live note runs on both encounters; pause/resume; case notes; negation; revisit results; dose change/new
meds; feedback; clinician correction; save; sign-off (scripted); reopen policy; full transcript + change notes; 0
guardrail notices (English); ALaaS rows/notifications per encounter; Versions tab fixes; ml-en note in English with
no Malayalam script.

**Failing / new:**
1. ASR returns Malayalam script for an English-mode turn ("metformin ഫിവ് ഹൺഡ്രഡ്…"), live in the UI transcript and in
   Recorded Facts → false safety-critical "500 mg" gaps and the sign-off warning.
2. Spoken correction ("did you say atorvastatin twenty?" — "No, ten") recorded as "Atorvastatin increased to ten mg".
3. Section regenerate (Plan target) rewrote six sections and dropped the ED safety net.
4. Revisit v1: dangling "(" residue + stray lines after the repair-instruction removal; only one earlier record kept
   (raw model input did contain all prior visits; raw first draft not recoverable from logs).
5. Inverted safety-critical BP gap on the revisit (calls this visit's 146/90 "earlier" and encounter 1's 152/94 current);
   encounter-1 pulse in the revisit exam.
6. Live note: Family History attributes the wife's report ("breathless at night") to the mother; "Tobacco/alcohol use:
   Not discussed" beside the real answer; "No plan was made today" back on e2; ED advice under Medications; NER chip
   "traffic" as a disease.
7. ml-en: ASR sparse/hallucinated → incoherent clinical note ("250 bpm", "Fireface", "taking oil"); fact ledger
   unavailable; 9 medical_validation:low warnings.
8. ALaaS UI: "An unknown error occurred when fetching the script" still logged once (was 3×); sign-off from the UI
   needs an EMR opener window ("No EMR window is connected") — UI sign-off not verifiable in this harness.
9. Attachment step failed in the driver (missing sha256) — driver fixed, not rerun. Admin console session page takes
   ~25 s to load a large consultation.
Not covered: TTS (owner: never run). Lane W (on-demand governance) still pending the owner's decision.

## Round-14 fix wave + E2E round 15 (2026-10-19)

Merged on dev-2.2 `bd9f9c5d3`: C (spoken dose confirmation is a medication fact, never a dose_change; "10 mg" =
"ten milligrams"; seed fact-ledger prompt), S (governed section regenerate keeps every other section — the target was
dropped when the governing run was superseded), P (repair-instruction residue removed whole; current-visit BP read
from the next sentence; earlier-encounter vitals dropped from today's exam), V (live: family-history attribution
guard, label-level "Not discussed" cleanup, "No plan" dropped when orders exist, safety-net advice to Follow-Up,
chip stoplist + min confidence settings), U (history key-findings batched; 25 s load not reproducible — dev compile),
K (composer reads BP from the next sentence and keeps the measured-vitals row; restore never duplicates). ALaaS:
push service worker registered only when push is enabled. Lane A found no code defect (owner decisions below).
Gates green; harness 4492; worktrees removed.

Round 15: scripted English realistic scenario `01a15403-4386-700a-88e4-f8cc54b7ea39`, ml-en recording
`01a1540e-1620-71d9-a78f-ba8d78e88c3d`, and a real ALaaS web-UI pass (UI15A, regNo 790020) hosted in an EMR stand-in
frame (`.e2e-tools/t1079/r14/ui-public/emr-frame.html`; the Browser pane turns popups into same-tab navigation, so
web_ui's `window.opener` host check is satisfied by framing instead).

**Passed:** attachment (presigned → complete READY, checksum matched); spoken correction kept as 10 mg; section
regenerate changes only Plan; no "(" residue; no inverted BP gap; live "No plan" gone; full transcript + change notes;
first-try sign-off (scripted); ALaaS rows. **Real UI:** start, live transcript/note, pause/resume, stop → note ready,
whole-note feedback, Regenerate note (queued → v2), Versions tab (local time), Sign to EMR through the frame host →
EMR post accepted → "Note signed to the EMR", read-only, ALaaS summary completed v4 copied.

**Failing:**
1. ASR: Malayalam script for English speech (metformin line) again; ml-en note incoherent, ledger unavailable,
   Malayalam-script live chips. — owner decision (model/agent config, lane A options A/B and VAD/max-utterance).
2. Revisit: encounter-1 pulse still in today's exam; patient speech copied into the note ("Yes! After break fast…",
   the wife's question in Plan); stress-test referral missing; Recorded Facts lists ASR garbage as medications.
3. Coverage false gaps: "500 mg" vs "five hundred milligrams" (e1), "1,000" parsed as "000" (e2), eight
   `unresolved_citation` gaps (model cited fact-ledger ids).
4. Live: negation lost in Family History; clinic record repeated across four sections; e1 Plan missing the orders;
   HbA1c sentence in three sections; small talk ("tired due to traffic") in Presenting Complaints; meta line
   "Patient asked if parents or brothers had heart attacks".
5. UI/NER: pre-summary panel says "No known allergies documented" despite the penicillin record (safety); first
   transcript line labelled "Speaker"; chips "years", "Penicillin" as diagnostic procedure.
6. Section-regenerated Plan content still poor (ASR garbage, Follow-Up copied in); one pii_leak/sensitive_account_id
   WARNING on the revisit final (likely false positive).
Not covered: TTS (owner), the revisit through the UI (driven by script only).

### Open owner decisions (cumulative)
- ASR: (A) English sessions use the stock English model (fallback already on the agent) vs per-mode assignment
  (reverses TASK-1003 OD-6); (B) trial a Latin-script decode constraint (needs a model load).
- ml-en agent: enable VAD and/or lower `streaming.maxUtteranceSec` 60 → 15–20 (needs a measurement pass).
- Lane W (on-demand governance for unscreened published prompts) — recommend instead warming the screened-prompt store
  before traffic.
- P4 (ArcaAI frozen template vs "Not discussed"); governingRunOf "waiting on review" display; ALaaS rows on
  manual/auto close; Surname-comma inversion; identifier exactness; stop-NER budget constant; near-repeat filler list.
- Pre-existing: `stt.streaming.commit.final_mismatch` logs transcript text (PHI) to stt.log.

## Round-15 fix wave + E2E round 16 (2026-10-19)

Merged on dev-2.2 `7a800b590` (P: restore keeps the earlier-encounter-reading rule, patient questions/answer words out,
spoken referral restored, Malayalam-script number words with a unit, whole thousands-separated numbers, garbled fact-id
citations cleaned; K: medication facts must name a drug, referrals are order facts, no ledger-id citations, pre-summary
allergy guard; K2: guard on business-plane agent invocation of `case-notes-pre-summary` and the async processor, Latin-only
Key Findings; V: live denial/once-only records/orders into Plan/results once/no small talk/chip label + script hygiene; G:
PHI-free STT logs, pii_leak clinical-quantity exclusion + offset logging) and ALaaS `23e476d` (first-segment mic backfill;
all-department recorded allergies, post-guard, panel shows any department's allergy). HOPE gates green; ALaaS jest has 3
logger-spec failures that pass alone and on the pre-TASK-1079 base (order flake, not a regression).

Round 16: scripted English `01a15485-f63f-7fd4-91dc-e95af4dd59c7`, ml-en `01a15491-e146-7a1a-aa09-9c94a46f83c2`, and a full
real-UI pass through the EMR frame for BOTH encounters (S1079UI16: UI16A new, UI16B revisit, regNo 790030, consultation
`01a154a6-cda4-71f6-8bf1-49b531e53e1b`), attachment sent during the UI revisit.

**Passed:** "Before this visit" panel shows "Penicillin (rash) (recorded 14-Nov-2025)" (round 15 said "No known allergies");
pre-summary allergy lines; first transcript line labelled Doctor; attachment READY in both runs; correction kept as 10 mg;
family-history negation (final + live); encounter-1 pulse gone; stress-test referral in the note; section regenerate scope;
0 guardrail notices (English), ml-en warnings 11 → 2; real UI: start → live → stop → note ready → revisit chained ("attached
to an existing consultation from earlier today") → sign through the frame (flagged-item warning shown) → signed, read-only.

**Failing:**
1. Whole regenerate lists "Metformin 500 mg BD" as current (safety-critical gap raised); section-regenerated Plan labels
   atorvastatin (continued today) as an "Earlier record".
2. Ledger-id leak back in v1 ("E1-F24 plan: …") and four unresolved ledger-id citations in v3.
3. Revisit exam repeats today's reading (spoken + measured) in the scripted run; "Indication" mix-up in the scripted v1
   ("Increasing Metformin … for the blood pressure").
4. Patient answers/ASR in Medications ("Fine. At a vastet in ten milligrams…", "Yes, it is safe with…").
5. UI revisit "Encounter 1 recap" lists raw transcript fragments, Findings "—" despite BP 152/94, Medicines line in Malayalam
   script; the first doctor utterance is clipped to "today.".
6. Live: e1 Plan missing ECG/troponin/HbA1c (aspirin + safety net only); safety net duplicated in Education; e2 restates
   encounter 1's complaint; Treatment History "Metformin 500 mg … current".
7. False safety flag at sign-off: "S76 does not name atorvastatin" (ASR "at a vastet").
8. ml-en: still incoherent; 0 chips (hygiene removed everything); unverifiable "Warfarin 5 mg…".
ASR items remain owner decisions; TTS not covered.

## Round-16 fix wave (round 17 lanes, 2026-10-21) — merged, e2e round 17 pending owner review
Lanes H1 (regen supersession per drug, stale-dose marker, indication guard, repair draft without ledger ids),
H2 (post-pass F2–F5/F13, D7 silent invented fact ids, D14 safety net), L (live note F9, D10 stop-NER setting),
R (encounter recap F7), G (D3 boot-prioritised throttled screening, D16 capability tags; lane W deleted),
S (first mic declaration from byte 0, D15), E (`realtime-transcription-en` seed agent), HFIX (H1×H2 interaction);
ALaaS lane A (D1 agentSlug for `en`, D11 close completes rows, F8 wait for STT `ready`).
Gate after merge: harness 4556 passed; seed tests fixed for +2 agents; lint clean. Pre-existing, out of scope:
`packages/async-contract` run-protocol.test.ts reads a moved TASK-1038 doc. Open: F13 HoI clinic label (not reproduced),
F10/F11/F12 depend on ASR (D1/D2).
