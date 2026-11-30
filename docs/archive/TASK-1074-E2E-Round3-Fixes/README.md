# TASK-1074 — E2E Round 3 Fixes

**Status:** In Progress (lane NOTE2 committed on `task-1074-note2`; other lanes REGEN, NER pending merge)

## Requirement Analysis

The e2e round 3 run (ArcaAI BREN templates; consultations `01a14d9c-88ea-…` [2 encounters],
`01a14d9e-458a-…`, `01a14d9e-a004-…`; evidence `.e2e-tools/uxui1014/verify/r3/{L1,L2,L3}/`) found
note-content defects that TASK-1073 did not close. Lane NOTE2 covers:

1. The encounter-2 FINAL note's "Review of Previous Plan & Adherence" listed encounter 2's own changes,
   not encounter 1's plan (ECG + troponin). The live draft got it right.
2. Live drafts presented the clinic's dated vitals (Recent Vitals, 2025-06-20) as today's exam; one
   final note wrote an earlier clinic case sheet's exam (PR 84, B.P 100/80, SpO2 97) as today's.
3. Template guidance still leaked into the live draft: the heading run into a guidance line used as a
   lead-in ("Treatment History & Response (chemo/hormonal/targeted), … and AEs: …"), and a section
   repeating its own heading ("Follow-Up & Monitoring Strategy: …").
4. Repeated live content: one sentence ×13 under Presenting Complaints, complaint and medication text
   under Patient Demographics.
5. Dated clinic text presented as current ("TG, ATG review with reports on 17/07/2025" under Plan of
   Care, "High Risk consent required, ICU" under Patient Education & Consent).

## Owner decision (2026-10-18) — amends TASK-1001 "flag, never drop" for repeats

Repeated live content is **ROUTED to its home section** and **same-section verbatim repeats are
COLLAPSED**. Cross-section near-duplicates (genuinely different content, or a repeat with no
determinable home) keep the TASK-1001 `duplicate` flag. Recorded in code at
`routeRepeatsToHome` (`packages/applications/src/services/consultation/live-documentation/realtime/turn-contract.ts`)
and in `apps/harness/src/harness/services/note_plan/postpass.py`.

## Current State Evaluation

- `note-input-composer.service.ts` labelled encounter 1 "the PREVIOUS VISIT … its orders and plan are
  the previous plan" (TASK-1073) but carried no list of that plan; the live prompt carries the
  recap's "Previous plan to review" list, which is why the live draft was right and the final wrong.
- The final Today block said nothing about vitals when none was spoken.
- The live prompt carried only the clinic's `Recent Vitals` line (labelled history); the live
  grounding guard (TASK-1022) treated only the same-day prequel and test results as reference.
- `turn-contract.ts` matched whole guidance lines/sentences and exact guidance lead-ins only; its
  per-section dedup compared an addition against the stored body, never against itself, and was
  sensitive to a leading list marker.
- `coverage.py` compared exam readings only against vitals some encounter states, so with none stated
  nothing was checked. The final note had no post-pass for repeats or history text.

## Implementation Plan / Summary (lane NOTE2)

| Item | Change | Where |
|---|---|---|
| 1 | Code-compiled `previous_plan` block (`Previous plan (Encounter N, <time>) — what the current visit reviews`): the previous encounter's ledger `order` / `plan` / `follow_up` / `red_flag` facts with labels, then "Under <review heading>, review exactly these items … Encounter M's own new orders, dose changes and plan are the current plan, never the previous plan." Placed beside the Today block. | `note-input-composer.service.ts` (`previousPlanBlock`) |
| 2 (final) | Today block: "Vitals stated in this consultation: none. Every vital in the history and results blocks is an earlier record …" when no vital is spoken and an earlier record carries one. Coverage: an exam heading stating, undated, a reading of a vital no encounter states that a dated earlier record carries is an `ungrounded` gap. | `note-input-composer.service.ts` (`noVitalsStatedLine`), `coverage.py` (`_EXAM_HEADING`) |
| 2 (live) | Live prompt block `vitals_stated_today` ("Vitals stated today — the only vitals of this visit"), compiled from the whole transcript so far and the same-day prequel; the clinic set is named its dated earlier record. Grounding guard: `Recent Vitals` and `PREVIOUS CASE NOTES SUMMARY` are reference in current-visit sections. | `live-vitals-stated-today.ts`, `live-documentation.service.ts`, `turn-contract.ts` |
| 3 | A lead-in or line that is a section title, or a title run into a guidance fragment (≥ 4 words, opening or closing run of a guidance line), or a bare guidance fragment used as a colon lead-in, is not content. Whole guidance sentences are removed before a lead-in is taken off. | `turn-contract.ts` (`isHeadingGuidanceEcho`) |
| 4 (live) | Same-section: an addition's own repeats and a first-write revision's repeats collapse; a leading list marker is ignored for comparison. Routing: demographics keeps identity sentences only (others dropped when already held elsewhere, else moved home); a prescription/order already held by its home section is not written again into a non-history section. | `turn-contract.ts` (`normaliseForComparison`, `withoutSentencesAlreadyPresent`, `routeRepeatsToHome`) |
| 4 (final) | Post-pass: same-section verbatim repeats (sentences and comma-cited clauses) collapse with merged labels; demographics drops non-identity sentences another section states. | `apps/harness/.../note_plan/postpass.py`, `executor.py` |
| 5 | Final: directive sentence "A statement taken from a History block is the earlier record: write it as history with its date …" whenever a history block is present; post-pass labels uncited history restatements in current-visit sections `Earlier record (<date>): …`. Live: a sentence carrying a date the transcript never says but a reference carries is dropped from current sections; consent / education are current sections. | `note-input-composer.service.ts`, `postpass.py`, `turn-contract.ts` |

Not covered: a previous encounter with no current ledger gets no `previous_plan` block (the label
from TASK-1073 still applies); live drafts drop (not label) dated clinic text in current sections,
consistent with the TASK-1022 D-GROUND rule.

## Change History

- 2026-10-18 — lane NOTE2: items 1–5 above (commits `4f5bc6488`, `b002dfb72`, `b127f280f`, `09d3b2bef`).
