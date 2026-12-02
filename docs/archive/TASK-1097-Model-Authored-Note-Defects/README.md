# TASK-1097 — Model-authored note defects left after TASK-1096

**Status:** Pending — plan for owner review, NOT started · **Type:** bugfix · **Branch:** dev-2.2 · **Source:** [TASK-1096 README](../TASK-1096-Postpass-Defect-Fixes/README.md) live revisit (patient 790097) + matrix; [TASK-1095 report](../TASK-1095-Note-Quality-Experiments/report.md)

## Requirement Analysis
TASK-1096 fixed the deterministic post-pass defects. The live revisit still failed on sentences **the model writes itself** (gemma-4-e2b baseline, no model change). Owner rules: no model change/load, Document templates frozen (fixes go in directives / post-pass / guards), English notes, keep Malayalam words, no transcript dialogue in notes.

| # | Defect (live evidence) | Why TASK-1096 missed it |
|---|---|---|
| M1 | **Clinician actions in the patient's mouth:** "Because the sugars are high, the patient is increasing Metformin to 1000mg twice daily [S5, S6]", "…the patient is starting amlodipine 5mg once daily" — signed to EMR | `_clinician_action` only rewrites first-person *restored* text; the model wrote third person itself |
| M2 | **Near-verbatim / courtesy Plan text:** "But please use the lift for now…", "Some people get mild ankle swelling or dizziness at first. If it is bad, call the clinic.", "-Amlodipine five in the morning, Aspirin after breakfast, at atorvastatin at night", new visit "…The patient will come back after the tests. Good morning [S10]" | "Please → Advised to" needs "Please" at sentence start; pasted-dialogue check thresholds; dash-list ASR fragments and trailing greetings not covered |
| M3 | **Existing medication "started":** new visit "Atorvastatin ten milligrams at night started [S6]" (carried into the revisit as "The previous plan included starting Atorvastatin") | `_existing_medicines_not_started` did not fire on this sentence shape (to be root-caused) |
| M4 | **Morning vitals cited as today's:** revisit "Nurse measured blood pressure at 152/94 mmHg and pulse at 88 bpm [S8]" next to today's 146/90 — caught by the safety check but still signed | no guard binds a vital value to the line it cites (analogue of the drug–dose rail) |
| M5 | **Prompt-label leaks (e2b):** "(previous_visits)", "PREVIOUS CASE NOTES SUMMARY", "E1-F7 dose_change", "(S5" — 6.5 per note in the matrix | not targeted by TASK-1096 |
| M6 | **Minor:** "The patient continued Aspirin and Atorvastatin as before" (aspirin never started in the morning note); "Prepared By" lacks "Dr."; duplicated ECG sentence in Investigations Compared; pre-summary "Last visit 20 Jun" before Start (ALaaS, known) | various |

## Approach (two levers, both allowed by owner rules)
1. **Directives** (composer / note-plan call instructions — NOT templates): explicit rules for clinician actions ("write actions the clinician took as clinician actions: 'Metformin increased to …'"), no conversational/counselling text in Plan (clinical summary only), never cite a vital to a line that doesn't state it, never print block names / ledger ids. Cheap; e2b compliance uncertain — measured by the rig.
2. **Deterministic post-pass guards** (the safety net, independent of model compliance), each with a gap when it removes content.

## Implementation Plan — lanes (disjoint functions; P-lanes share `postpass.py`, merge serially)
| Lane | Fixes | Owns | Tier |
|---|---|---|---|
| **Q1 — clinician voice** | M1: detect third-person "the patient is/was increasing/starting/stopping/referring…" (and "patient started X" where the cited line's speaker is the clinician) → rewrite as clinician action using the cited lines' speaker labels (reuse `_clinician_action` / `_clinician_labels`); never rewrite a patient's own report ("the patient is taking …"). M3: root-cause and fix `_existing_medicines_not_started` for "X … started [S6]" when X is an existing medication per sources | `postpass.py` (new helper beside `_clinician_action`, `_existing_medicines_not_started`) | hope-lane-deep · opus/medium |
| **Q2 — conversational text** | M2: "Please" anywhere after a leading conjunction/adverb ("But please…", "So please…") → "Advised to …" or removed + gap; second-person/counselling sentences ("Some people get…", "If it is bad, call the clinic") → rewritten to clinical advice ("Advised to report ankle swelling or dizziness") or removed + gap; dash-list / ASR fragment lines (leading "-", spoken numerals "five", "at atorvastatin") removed + gap; trailing greetings ("Good morning") stripped. M6 duplicate sentence dedupe within a section | `postpass.py` dialogue/courtesy guard helpers | hope-lane-deep · opus/medium |
| **Q3 — vitals binding + label leaks** | M4: new `vital_binding` rail (like `drug_dose_binding.py`): a vital value (BP, pulse, temp, SpO2, weight, sugar) is kept only if a cited source line states that value; otherwise removed + safety gap; earlier-record vitals keep their "Earlier record (date)" lead. M5: strip prompt block names / ledger fact ids / unbalanced citation stubs from note text (deterministic, list from the composer's block keys) | new `vital_binding.py` + minimal wiring; label-leak stripper | hope-lane · sonnet/high |
| **Q4 — directives** | Directive text for M1/M2/M4/M5 in the note composer's call instructions (`note-input-composer.service.ts` directive builders — not the Document templates); "Prepared By" emits "Dr. <name>" when the consultant name lacks a title (M6) | `packages/applications/src/services/consultation/note-composition/**` | hope-lane · sonnet/medium |
| **Q5 — rig** | Add scorer checks: clinician_voice (third-person clinician action), counselling/second-person text, vital binding, label-leak becomes scored; regression fixtures from the 790097 notes (synthetic) | `scripts/experiments/task-1095/**` on `task-1095-rig` | hope-lane · sonnet/low |

M6 "aspirin continued as before" is covered by Q1's existing-vs-new rules where possible; pre-summary "Last visit 20 Jun" (ALaaS) stays out of scope unless OD-3 says otherwise.

## TDD test list
- Q1: the two live M1 sentences → "Metformin increased to 1000mg twice daily [S5, S6]" / "Started amlodipine 5mg once daily …"; a patient's own "the patient is taking atorvastatin" unchanged; "Atorvastatin ten milligrams at night started [S6]" on a patient already on it → not "started".
- Q2: each live M2 string → rewritten clinical advice or removed with a gap; "Good morning" stripped; no change to a clinical "Advised to …" sentence; duplicate ECG sentence collapsed.
- Q3: "152/94 … [S8]" when S8 states 146/90 → removed + safety gap; supported vitals unchanged; earlier-record vitals unchanged; label strings removed, citations intact.
- Q4: directive snapshot tests; "Prepared By" title.
- Full harness suite + applications composer tests green.

## Verification
1. Orchestrator gate after merge (pre-existing base failures excepted).
2. Matrix re-run on e2b (loaded; no other model) with the Q5 rubric: success = clinician_voice 1.0, counselling 0, vital binding 1.0, label_leak ≈ 0, no regression vs TASK-1096 (aggregate ≥ 0.924, misfiling ≥ 0.938).
3. One live same-day revisit (same recipe, fresh patient): all TASK-1096 checks + M1–M5 PASS, signed EMR note clean.

## Open decisions (for owner review)
| OD | Question | Recommendation |
|---|---|---|
| OD-1 | Counselling text the patient was told (side effects, when to call) — rewrite into clinical advice, or drop + gap? | Rewrite when cleanly possible ("Advised to report ankle swelling or dizziness"), else drop + gap |
| OD-2 | Unsupported vital (M4): remove + safety gap, or keep but flag? | Remove + safety gap (same posture as drug–dose) |
| OD-3 | Include ALaaS "Last visit 20 Jun before Start" in this ticket? | No — separate small ALaaS ticket |
| OD-4 | Ship directives (Q4) at all, given e2b compliance is uncertain? | Yes, measured by the matrix; guards are the safety net either way |
| OD-5 | Live check after matrix | Yes, one same-day revisit |

## Implementation Summary
_(not started — awaiting owner review)_

## Change History
- 2026-10-23 — plan drafted for owner review; not started.
