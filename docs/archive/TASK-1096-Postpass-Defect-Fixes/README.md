# TASK-1096 — Harness post-pass defect fixes (TASK-1095 option d), then re-run the matrix

**Status:** Review · **Type:** bugfix · **Branch:** dev-2.2 · **Source:** [TASK-1095 report](../TASK-1095-Note-Quality-Experiments/report.md) §6

## Requirement Analysis
Fix four deterministic post-pass defects in `apps/harness/src/harness/services/note_plan/` that the TASK-1095 experiment showed are model-independent, then re-run the same 72-run matrix to get a clean baseline for the model/ledger options. No model change, no template change (frozen), no production behaviour change beyond the four fixes.

| # | Defect | Evidence (TASK-1095) | Where |
|---|---|---|---|
| D1 | **Label collision.** The same-day prequel note's sentences are keyed under their own citation labels (`S3/S4/S5`), which collide with this encounter's transcript labels; the spoken restorers then treat the morning note as today's speech and copy it (incl. inverted "Palpitations were noted") into Investigations Compared / Plan of Care | all 90 complaint-in-investigations hits, 18/41 denial hits, part of revisit dialogue leak — byte-identical on both models | `coverage.py:259` `_source_texts`; `postpass.py:6934` `_restore_spoken_results`, `:7128` `_restore_spoken_orders` |
| D2 | **Record guard.** "Earlier record (date) documented …" (no colon) not recognised as a record sentence → `_STARTED_TAIL` prefixes "Already taking" | 1/72 notes, garbled line | `postpass.py:3796` `_RECORD_LABEL_PARTS`, `:6072` `_STARTED_TAIL`, `:6090` `_existing_medicines_not_started` |
| D3 | **Orphan clauses.** The drug–dose rail removes a clause and leaves a dangling fragment ("As it is safe with Metformin and Atorvastatin [S8 E1].", "Which the clinician confirmed is safe …"); ledger-first leaves orphans too ("Take it after breakfast [S8 E1]." under Allergies) | e4b regen + negations notes | `drug_dose_binding.py` removal path; `ledger_first.py` (experiment branch only) |
| D4 | **Raw-speech restores.** Today-line / spoken restorers write raw speech from ledger plan rows and transcript ("Please cut down on sweets and rice…", "Tell us if it continues", "It took some time at the lab but it is done. Good.") | r3-revisit dialogue 0.00 on both models | `postpass.py:6817` `_restore_today_lines`, `:6934`, `:7128` |

## Implementation Plan

### Lanes (parallel, one worktree each, disjoint functions; both in `postpass.py` → serialise if hunks overlap)
| Lane | Owns | Tier |
|---|---|---|
| **P1 — label provenance (D1 + D4 restorer side)** | `coverage._source_texts` and the three spoken restorers: source texts carry provenance (transcript of THIS encounter vs prequel note vs earlier record vs ledger row); prequel/record text is never a "spoken" source and never restored as today's speech; restored text passes the existing dialogue/courtesy clean-up (R3-A) or is not restored (flag instead) | hope-lane-deep · opus/medium |
| **P2 — record guard + orphan clauses (D2 + D3)** | `_RECORD_LABEL_PARTS` accepts "Earlier record (date) documented/…" forms; `_existing_medicines_not_started` never rewrites a record sentence; drug–dose rail removal drops the whole clause and any dependent fragment (subordinate "as/which/that …" left without a main clause), never a dangling sentence | hope-lane · sonnet/high |
| **P3 — rig upgrades (no harness change)** | on `task-1095-rig`: store raw per-call model text; fix rubric FPs/FNs listed in report §2.7 (plan_in_identifiers, template "thyroid" echo, ";" split for earlier-record sentences, tobacco/chest/sentence-break coverage synonyms, verbatim check vs safety-net wording); add unscored checks (prompt-label leak, wrong attribution, dangling fragment) | hope-lane · sonnet/medium |

Ledger-first orphan fix (D3, ledger side) stays on the unmerged experiment branch — fix there only if option (b)/(c) is chosen later.

### TDD test list
- P1: revisit plan with same-day prequel whose citations reuse `S3/S4/S5` → Investigations Compared/Plan of Care never receive prequel sentences; a genuinely spoken result on S3 is still restored; prequel "Palpitations were noted" never appears as today; restored lines contain no courtesy/turn fragments ("Good.", "Please …" → "Advised to …" or not restored). Fixtures from the 4 captured TASK-1095 plans (synthetic data).
- P2: "Earlier record (2026-06-20) documented … Atorvastatin … started" unchanged; "Already taking" only on today's sentences; rail removal cases from the report produce no fragment-only sentence.
- P3: rubric unit tests for each corrected FP/FN; raw text stored per call.

### Verification
1. Orchestrator gate after merge: full harness suite, `scripts/gate.sh` (pre-existing base failures excepted).
2. **Matrix re-run** with the upgraded rig on the same 4 inputs: e2b (loaded) all three variants. **e4b re-run needs a fresh owner approval to load** (asked at that point; default: e2b only).
3. Success criteria: misfiling = 1.00 on all inputs except true rubric hits; revisit denial_polarity ≥ new-visit level; no "Already taking Earlier record"; no dangling fragments (new check = 0); dialogue_leak on r3-revisit > 0.
4. Optional live check: one local ALaaS → HOPE revisit (same recipe as TASK-1094) to confirm Investigations Compared on a real same-day revisit.

### Out of scope
Model choice, ledger extraction, negation plumbing (TASK-1095 options a–c); the drug–dose rail's removal of "aspirin 75 mg" from "as in 75mg" (deliberate safety posture).

## Open decisions
| OD | Question | Recommendation |
|---|---|---|
| OD-1 | Restored raw speech that can't be cleanly rewritten (D4): drop and raise a coverage gap, or keep verbatim? | Drop + gap (owner rule: no transcript dialogue in notes) |
| OD-2 | Matrix re-run scope | e2b only by default; e4b only with a separate load approval |
| OD-3 | Live revisit check after the matrix | Yes, one run |

## Implementation Summary (2026-10-23)
Merged on dev-2.2 (local, not pushed): P2 `e7693c1e3` (D2 `_RECORD_SENTENCE_LEAD` guard; D3 `is_fragment` + dependent-clause removal in `drug_dose_binding.py`), P1 `44a989043` + `84ba68dfd` (D1 `_source_lines` provenance + `spoken_rows`, all six spoken restorers read this encounter only; D4 `_restorable` clean-up, unrestorable speech → `missing_fact` gap via `restore_missing_facts(gaps=)` + executor; diagnosis restatement fix; `_clinician_action` for restored first-person clinician statements). P3 rig/rubric v2 on experiment branch `task-1095-rig` (`f90be20a5`, merged with dev-2.2 for the re-run).
**Gate:** green except the 2 pre-existing base failures; full harness suite 4816 passed.

**Matrix re-run (e2b only, 36 runs, no errors, rubric v2; e2b at 32k ctx this time vs 131k before)** — baseline arm, rescored TASK-1095 → TASK-1096:
| Metric | Before | After |
|---|---|---|
| aggregate | 0.888 | 0.924 |
| misfiling | 0.625 | 0.938 |
| dialogue_leak | 0.90 | 1.00 |
| denial_polarity | 0.889 | 0.917 (r3 revisit 0.889 → 1.00) |
| dangling_fragment | 0 | 0 |
| prompt_label_leak (count) | 6.2 | 6.5 (not targeted) |
Ledger-first + oracle negations: 0.932, denial 0.972.

**Live same-day revisit (patient 790097):**
| Check | Result |
|---|---|
| Investigations Compared = today's results only (no morning complaint / "Palpitations were noted" / lab chatter) | PASS |
| Follow-up = revisit's own plan | PASS |
| No "Already taking Earlier record", no dangling fragments | PASS |
| No encounter at open; one EMR post after HOPE accept; Prepared by Aneesh Sugunan | PASS ("Dr." missing in the note heading) |
| No raw speech / "Please …" in Plan | **FAIL** — model-written near-verbatim Plan text ("But please use the lift…", side-effect counselling, dash-list fragment); new visit "…Good morning" |
| Clinician actions worded as clinician's | **FAIL** — model writes third person itself ("the patient is increasing Metformin…"); `_clinician_action` only rewrites first-person restored text |
| Morning vitals cited as today's | **FAIL** (caught by safety check, sentence still signed) |

**Remaining (not in this ticket's scope):** model-authored third-person clinician actions; "But please …"/counselling near-verbatim from the model; existing medication "started" on the new visit; morning vitals cited to today; e2b prompt-label leaks; pre-summary "Last visit 20 Jun" before Start.

## Change History
- 2026-10-23 — ticket created from TASK-1095 option (d); plan written.
- 2026-10-23 — owner go: OD-1 drop + gap, OD-2 e2b only, OD-3 one live revisit check.
- 2026-10-23 — P1/P2 merged, gate green, e2b matrix re-run and live revisit check done; status Review.
