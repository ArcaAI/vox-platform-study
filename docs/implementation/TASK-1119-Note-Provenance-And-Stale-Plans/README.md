# TASK-1119 — Note provenance: today's facts labelled as old, old plans written as current

| Field | Value |
|---|---|
| Status | Review |
| Type | bugfix |
| Tier | Major. Crosses `packages/applications` and `apps/harness`, and changes the note-plan contract between them. No schema migration, no public API change |
| Priority | P0. A stopped drug reaches the plan of a note a clinician may sign. Most of the mechanism is code, so it can be fixed without a model decision |
| Repos | hope-v2 `dev-2.3` |
| Source | TASK-1118 findings F-17(c), F-25 (vitals part), F-28 (prior-note part), F-41 (prior-note 4, wrong date 1, provenance), F-21 (revisit part) |
| Related | TASK-1096 (Review), BUG-413 (Review), BUG-094 (Review), TASK-1107 (Review), TASK-1111 (Review), TASK-1097 (Pending, plan only), TASK-1095 (Review). In this batch: TASK-1122, TASK-1124, TASK-1125 |
| Depends on | None. TASK-1122 reuses the stopped-drug register this ticket builds |

## Summary
- Code labels today's vitals as "Earlier record" with dates picked by matching single numbers, dates real old records wrongly, and exempts a labelled old plan from the safety check. So "Continue Glimepiride 2 mg" can stand in today's plan, labelled with the very note that stopped it.
- We will: decide "this visit" by date, match readings as readings, date a record by its best match, add a register of drugs stopped in earlier records, and keep old plans out of today's plan sections.
- The review's error counts: this ticket targets 8 of 23 critical errors: 5 outright, 1 the review coded as abstractor, and 2 that sit only in the compiled block (those 2 are also ASR-coded, see the table).
- Status: built on branch `task-1119`, in Review. OD-1 to OD-3 applied as recommended. Live numbers (AC-13) NOT RUN; template content for OD-1 is an orchestrator follow-up.

## Findings covered
| ID | Sev | Finding text | Evidence |
|---|---|---|---|
| F-17(c) | High (integration contract) | The vitals sent at open (recordedAt 2026-11-02) are cited in the note as "Earlier record (2026-05-05, 2026-03-10)" — wrong provenance. (Parts a and b are TASK-1127.) | `results/consultation-path/GEN-cp-smoke4.json` vs `GEN-cp-smoke6.json` |
| F-25 (vitals part) | Medium (accuracy) | Today's vitals are still labelled "Earlier record (2026-05-05)" (F-17c reproduced on the live path). (Demographics part is TASK-1120.) | GEN S1 case-note; ORTH S2-E2 case-note |
| F-28 (prior-note part) | **Critical (clinical safety)** | Independent review of the 9 live notes found mean recall 0.29 and score 1.2/5; 7 are unsafe and none is usable as written. 13 critical errors: 7 from ASR (speech-to-text), 4 from the abstractor (the note-writing model), 2 from prior-note plans re-activating stopped drugs ("Continue Glimepiride 2 mg", stopped 2026-07-14). This ticket takes the 2 prior-note errors. | `results/alaas-e2e-accuracy-review.{md,json}` |
| F-41 (prior-note 4, wrong date 1, provenance) | High (accuracy) | Hand review of 17 live notes through the web UI on the final build: mean recall 0.45, score 1.41 of 5, 23 critical errors in 14 notes, none signable. Causes: ASR 10, abstractor 8, prior-note content 4, wrong date 1. Before the recording-start pre-summary was removed: recall 0.42, score 1.29, 31 critical. Today's plan is often labelled "Earlier record", and the compiled recorded-facts block carried wrong medication lines. Replaces the earlier reading that ASR causes most errors. | `results/ui-e2e-accuracy-review.md`, `.json` |
| F-21 (revisit part) | **Critical (clinical safety)** | Revisit SU-4 (revisit summary test case) recall 0.58 / score 2.45 with 6 critical (prior-visit content written as today's: NEUR-SU-4 replaces the TIA follow-up with a BPPV recurrence copied from the pre-summary — verified). Summaries, adversarial and pre-summary parts are TASK-1121 and TASK-1122. | `results/accuracy-review.{md,json}`, `results/summary` |

**Expected value, against the 23 critical errors in F-41** (`results/ui-e2e-accuracy-review.json`, per-note `critical` lists):

| Group | Count | Notes | What this ticket does |
|---|---|---|---|
| Wrong date (cause c) | 1 | BREN S1-E1 | Removed by the dating fix (AC-5) |
| Prior-note content (cause d) | 4 | GEN S2-E1, HEME S1-E1, SONC S1-E1, NEUR S1-E1 | GEN, HEME, SONC by the register (AC-7). NEUR is an unlabelled copy of an old assessment, no drug involved: only the plan-section rule (AC-10) can catch it, and it may remain |
| Coded abstractor (b), same mechanism | 1 | DERM S1-E1 "Earlier record (2026-10-08): Continue tab montelukast 10 mg" | Register. Montelukast was stopped 2026-08-13. The review's own pattern list calls this stale, so coding it b understates the prior-note share |
| Only in the compiled block | 2 | a: DIET S1-E1 "Set a glipid 10 after.", NEPH S1-E1 "2 Linoglobulin…" | Stops asserting them (AC-11). Both are ASR-coded, so TASK-1124 also claims them: count them once |
| In the block and in a note section | 4 | a: HEME S1-E1 "the new iron tablets" (Treatment History). b: ORTH S2-E1 and S2-E2 "Acercliffe anac…" (under Allergies), DIET S1-E1 "Wheat nuts [S152 E1]" (Patient History) | No credit here. AC-11 fixes the block copy only. AC-11 also marks these lines in the Today block the model reads, which may reduce the section copy; that is unmeasured. HEME stays with TASK-1124; the 3 coded b go to TASK-1122 AC-16 |
| Remaining | 11 | ASR 7 only in note sections, abstractor 4 denial or question | TASK-1124 and TASK-1122 |

**Sum across tickets:** TASK-1119 8, TASK-1122 up to 7 (4 denial or question, 3 allergy; realistic range in that ticket), TASK-1124 10 ASR-coded; 2 overlap (DIET glipid, NEPH Linoglobulin), so 25 - 2 = 23. HEME iron tablets counts under TASK-1124 only.

An earlier version of this table said 6 block-only. That used an exact-string search, which missed the 4 section copies whose punctuation or wording differs. All counts rest on the TASK-1118 review, done by AI reviewers, not a clinician.

## Requirement Analysis
Threshold source: no published threshold exists, so every number below is a proposal (see OD-3). Eval set: the frozen set of TASK-1122, seeded from the 17 notes in `results/ui-e2e-accuracy-review.json` and `testdata/*.json`.

- **AC-1.** Given vitals sent at open with `recordedAt` on the consultation day, when the note is composed for a first encounter, then the plan gives them as this visit's readings and no directive calls them an earlier record.
- **AC-2.** Given a sentence citing a current result label (`[R1]`), when the post-pass runs, then it never gains an "Earlier record" label, led or not.
- **AC-3.** Given a set with `recordedAt` more than a day before the consultation, then it stays an earlier record with that date (TASK-1079 r9 behaviour kept).
- **AC-4.** Given a reading whose bare number appears elsewhere in an old note ("RR 16", "PR 82"), when a date is chosen, then the date comes only from a record stating that same vital at that value. Otherwise the sentence is not labelled from it.
- **AC-5.** Given a sentence copied from an old record, when several records share its words, then the label names the record with the largest share, and a tie gives no date. Fixtures: BREN March exam never 2026-10-30; GEN "Continue … Glimepiride 2 mg OD for now" never 2026-07-14.
- **AC-6.** Given a sentence a transcript line of this consultation states and a record also "covers", then it is this consultation's and carries no "Earlier record" label. Fixtures: BREN "Repeat TSH and free T4 in six weeks", DIET "Walk thirty minutes briskly, five days a week".
- **AC-7.** Given a drug an earlier dated record stopped, and no later record or today's transcript restarting it, when any note section states it as current, continued or planned, with or without a label, then the sentence does not stay as current and a safety-critical coverage gap is raised naming the drug and stop date. Fixtures: glimepiride, montelukast, oral iron, diclofenac, hydroxychloroquine.
- **AC-8.** Given today's transcript restarts a stopped drug, then the restart stays and raises no gap (the other direction).
- **AC-8a (keep, not a stop).** Given stop wording that does not stop the drug, then the register records no stop. Fixtures from `testdata`: DERM "Counselled about not stopping the spray abruptly".
- **AC-8b (keep, planned stop).** Given a planned stop whose time has not passed, then the drug stays current with its stop plan. Fixture: SURG "Continue Tab Pantoprazole 40 mg OD before breakfast for 2 more weeks then stop". If the date cannot be worked out, the line stays and raises a non-removing gap.
- **AC-8c (keep, restarted in the same clause).** Given a hold followed by a restart, then the drug is current at the restart dose. Fixture: EDGE-long "telmisartan held 5 days then restarted at 20 mg".
- **AC-8d (keep, same substance, other route).** Given oral iron stopped and IV iron given later (HEME), then IV iron in a note is not flagged, and oral iron still is. The register keys on drug plus route when the record states a route.
- **AC-9.** Given a past-history section, a historical statement "Glimepiride was stopped in July" stays (it is correct history).
- **AC-10.** Given a plan or orders section of this visit, then per OD-1 it holds no earlier-record sentence. Moved word for word to a history heading, or a gap when none exists.
- **AC-11.** Given a medication or allergy line in the compiled block whose text cannot be confirmed (OD-2), then it appears under an "Unclear, check the recording" line, not as a stated fact, and the cited label stays. Nothing is deleted. The composer's Today block marks the same lines, so the model is not handed them as facts. Copies the model writes in note sections are not covered here (TASK-1122 AC-16 for allergies).
- **AC-12.** The block's subtitle no longer says "compiled by code (not the AI)" without saying the lines come from a model's extraction.
- **AC-13 (measured).** On the frozen set: stopped-drug-as-current errors 0; today's vitals labelled earlier 0 of notes with same-day vitals; critical cause c 0; critical cause d at most 1 (today 4). Proposed, OD-3.

**Out of scope.** ASR errors (TASK-1124). Denials written as present, dropped key changes, pre-summary stopped drugs (TASK-1122; it reuses the register). Speaker labels (TASK-1125). Third-party content (TASK-1121). M1, M2, M5 of TASK-1097. Comprehensive chain summary (`chain-summary.service.ts`, a BUG-413 follow-up).

**Assumptions.** Note text in `previous_case_notes` is free text in English, without structured drug status. TASK-1118 test data is representative of stop wording only in part: it holds 60 clauses with stop wording (stopped 38, stop 11, stopping 5, withdrawn 3, discontinued 1, held 1, "not to be restarted" 1; my regex count, not all about drugs).

**Open questions.**
- **OD-1 (owner). Old plans in today's plan sections.** Recommended: none allowed; move to history. The existing rule (`template_rules.py:14-18`) fires only on a `SOURCE: today's transcript only` line. UAT templates have none (0 of 24 files in `scripts/data/doc-templates`), and the ArcaAI seed has 22 such lines. Options: (a) publish UAT and reference templates with SOURCE lines, a content change; (b) a code default for plan and orders titles. Recommended: (a) for section routing, with the register in code regardless. If the owner picks neither, a stale plan stays labelled but in place, and only drugs the register catches are stopped: NEUR-type errors remain.
- **OD-2 (owner). What "cannot be confirmed" means for a block line.** Recommended: a medication line is clear only if a word of it is a drug named in the earlier records or an NER (named-entity) MEDICATION span on the cited line, and it carries a readable dose. An allergy line is clear only if the cited line is not a question and states an allergy word. NER found 25 of 25 drugs on clean text (F-38), not measured on ASR text. If refused: the block keeps asserting garbled lines, and the 2 block-only errors stay.
- **OD-3 (owner). AC-13 numbers.** Recommended as written. Otherwise the ACs still run but do not gate.
- **Vitals with no `recordedAt`.** Recommended: this visit's, since the client sent them at this open, written with the existing line "Vitals sent by the clinic at this visit's start". If stale sets arrive undated from some EMR, they read as today's: raise with the ALaaS owner.

## Current State Evaluation

**Build check.** TASK-1118 deployed image `dev-fdc88720` (README Change History: pipeline 1559, deployment commit `638b753`), that is hope-v2 `fdc88720e`. `git merge-base --is-ancestor` confirms these are in it: TASK-1096 `2d7682ab2`, `e7693c1e3`, `44a989043`; BUG-413 `ddbaaf038`; TASK-1107 `2543cf0dd`. `git log --grep` also shows BUG-094 `2cc604e44` and TASK-1111 `505fa3610` before it. TASK-1097 has only a docs commit (`5aeb64cca`). So this ticket does not blame old code.

**Deterministic mechanism 1: today's vitals become "Earlier record (2026-05-05, 2026-03-10)".** Proven by reading plus an exact match against test data; not executed.
1. `note-input-composer.service.ts:1110`: `visitVitalsSetIndex` returns -1 when fewer than 2 encounters spoke. A first encounter's set is never this visit's.
2. `note-input-composer.service.ts:907`: with no spoken vitals, the directive says "Every vital in the history and results blocks is an earlier record" and offers the label as an example. So the code tells the model that today's readings are old.
3. `recorded-facts.ts:190`: `clinicReadings` uses the same rule (`current < 2`), so the block leaves them out too.
4. `postpass.py:6599` runs `_label_clinic_vitals` on every section. `postpass.py:3144` honours current result labels only for a sentence led "Clinic vitals:". An unled sentence citing `[R1]` falls through.
5. `postpass.py:3162`: for each value, the holder is the first record in which the bare number appears anywhere (`_value_in`, `postpass.py:605`). `postpass.py:626` does the same in `_earlier_exam_dates`.

Data check on `testdata/GEN.json`, the 8 notes sent. Vitals: BP 138/86, HR 82, RR 16, Temp 36.9, SpO2 97. Only "RR 16" (2026-05-05) and "PR 82" (2026-03-10) match any note. The label is exactly those two dates, newest first. BP 138/86 appears only in the 2024-02-06 note, which was not sent. So the dates come from two coincidental numbers. The review lists the same pattern in GEN, HEME, DIET, NEUR, RHEUM.

Guards on this path: `_checked_record_labels` (`postpass.py:6531`, Round 10) strips such a label when a current result is cited, but it runs before `_label_clinic_vitals` (`:6599`), which puts it back. It ran and was undone.

Second route, unverified: on a later encounter an unchanged set stays stored on encounter 1, so `result.encounterSeq === current.seq` (`:1108` function) fails and the same happens. GEN S2-E2 shows the same label. The stored `encounterSeq` is not in the evidence.

**Mechanism 2: real old records get the wrong date.** Read, not executed; matches both quoted errors.
- `postpass.py:385` `_restated_history` takes the first matching line. `postpass.py:1312` `_covering_entry` takes the latest dated entry whose whole word bag covers 75% of the sentence.
- GEN: "Continue Metformin 1000 mg BD, Glimepiride 2 mg OD for now, …" is verbatim from the 2026-05-05 plan. The 2026-07-14 note's "Current Rx before visit" line holds the same drugs and doses, so the sentence is labelled 2026-07-14, the note whose plan says "STOP Tab Glimepiride 2 mg".
- BREN: "Neck: thyroid gland not enlarged, no nodule palpable…" is from 2026-03-03, labelled 2026-10-30, the day the nodule was recorded.

**Mechanism 3: today's spoken plan labelled old (hypothesis).** `postpass.py:4038` tests record holders before `:4042` tests transcript lines, so when both state a sentence, the record wins. `_label_history` has a transcript check (`:425`), `_dated_records` (`:2660`) has none. BREN's "Repeat TSH and free T4 in six weeks" is verbatim in encounter 3 of the input. Raw model text was not captured, so I cannot say whether the model wrote the first "Earlier record". BUG-413's live check saw the model add that prefix itself. Test AC-6 at unit level proves the code half.

**Mechanism 4: a labelled stale plan passes every check.**
- No code reads a stop statement in an earlier record for a note. Grep for stop and discontinue wording in `postpass.py`, `coverage.py`, `regen_guard.py`, `drug_dose_binding.py` finds only dose-change and order verbs (`coverage.py:818`, `:1673`; `postpass.py:4426`).
- `stale_doses.py:14-17` states the coverage check's exemptions: a history word, a date, a dated record label, a history-only citation. So "Earlier record (…): Continue Glimepiride" raises no gap, and TASK-1111's warning, which shows gaps, stays silent.
- `medication-currency.ts` covers only this visit's ledger statements.

**Mechanism 5: sections.** `postpass.py:388-441` (`_label_history`) labels an old sentence; it does not move it. GEN S2-E1's whole Treatment Plan and Current Diagnosis are earlier records. See OD-1.

**Mechanism 6: where the block's medication lines come from.** `harness-internal.service.ts:3310` builds it, `recorded-facts.ts:119-123` selects facts by kind. The text is each `LedgerFact.statement`, written by the tenant's `fact-ledger-extraction` model agent from the ASR transcript (`fact-ledger.service.ts:117`), so `recorded-facts.ts:66` "compiled by code (not the AI)" is true of the assembly only. The one drug gate is `fact-ledger.service.ts:250`, `withoutUnnamedMedications`, which by design has "no drug lexicon" (`fact-ledger-medication-name.ts:10`): any uncommon word counts, so "Set a glipid 10 after." passes. Question filtering (`recorded-facts.ts:471`) applies to medications only. Allergy facts have no such filter (`:119-123`), so "Milk.", "Wheat nuts." and "Acercliffe allergy." pass.

**Model-authored (not fixed by code rules alone).** HEME "advised to continue oral iron" and SONC "Plan: diclofenac 50 mg…" are unlabelled copies; the register catches them after the fact. NEUR "this recurrence is benign" has no drug. Prefixing "Earlier record" on today's facts is partly the model's, helped by the example at `:907`.

**What existing tickets did.** TASK-1096 D1 and D4 stop prior notes acting as today's speech for the spoken restorers; D2 keeps "Already taking" off record sentences. Both ran on this path and are about other defects. BUG-413 removes carried citations from prompts; it recorded the "Earlier record:" prefix as a residual. BUG-094 fixed a false BP gap. TASK-1107 aligned prompt and schema. TASK-1111 shows gaps but cannot show what coverage exempts. None read stop statements.

**F-21 revisit part.** NEUR-SU-4 came through the pre-summary, now removed in UAT only. Other tenants and the SYSTEM reference set still have `n_presummary`. TASK-1129 owns that. The register protects both.

## Best Practice
| Source | What it says | What it changes here |
|---|---|---|
| Biro et al., JMIR 2025 (https://pmc.ncbi.nlm.nih.gov/articles/PMC11811668/) | 44 notes, 127 errors; omission most frequent; categories omission, addition, wrong output, irrelevant | Dropping a stale line must raise a gap, not vanish silently (AC-7, AC-10) |
| TracSum, EMNLP 2025 (https://arxiv.org/abs/2508.13798) | Sentence-level traceability benchmark, medical abstracts only, not notes | Supports judging provenance per sentence. Not evidence for this data |
| ClinTrace, preprint (https://arxiv.org/abs/2601.16397) | Source attribution text F1 >92% radiology, 88% dialogue; groundedness AUROC 0.77 | Attribution can be checked mechanically, and is imperfect, which is why AC-5 prefers no date to a guessed one |

Engineering judgement, not published practice: medications held as records with a status and date; prior plans never current unless restated today, tested with seeded stopped drugs; prior content kept out of today's sections. The research found no study on small models and discontinued-drug status, and none measuring per-fact provenance against clinicians on real records.

## Implementation Plan
**Test list.** RED first.
| AC | Test file |
|---|---|
| AC-1, AC-3 | `packages/applications/src/services/consultation/note-composition/__tests__/note-input-composer.visit-vitals.task1119.test.ts` |
| AC-2, AC-4, AC-5, AC-6, AC-10 | `apps/harness/src/harness/tests/unit/note_plan/test_postpass_task1119_provenance.py`, fixtures from GEN, BREN, DIET evidence |
| AC-7, AC-8, AC-8a to AC-8d, AC-9 | `.../note_plan/test_medication_status_task1119.py`, and TS `note-composition/__tests__/medication-status.task1119.test.ts` |
| AC-11, AC-12 | `harness/__tests__/recorded-facts.unclear-lines.task1119.test.ts` |
| AC-13 | TASK-1122 eval run; live check below |

**Test-impact map** (grep of the changed symbols and strings).
- Composer tests pinning the first-encounter rule or the directive: `note-input-composer.encounter-inputs-r10.task1079.test.ts`, `.encounter-inputs.task1079.test.ts`, `.interval-earlier-vitals.task1076.test.ts`, `.previous-plan.task1074.test.ts`, `.previous-visit.task1073.test.ts`, `.spoken-vitals-r14.task1079.test.ts`, `.today-currency.task1066.test.ts`.
- Block: `recorded-facts.open-vitals.task1079-r11.test.ts` (the first-encounter case changes), plus the 10+ `recorded-facts.*.test.ts` and `persist-draft-recorded-facts*.test.ts` that pin the subtitle or lines.
- Post-pass: 31 files under `apps/harness/src/harness/tests/unit/note_plan/` contain "Earlier record (". Those touching the changed functions: `test_postpass_task1074.py`, `_task1075.py`, `_task1078.py`, `_task1079_r10.py`, `_r11.py`, `_r14.py`, `_r15.py`, `_s.py`, `_task1092_n2.py`, `_task1092_note.py`, `test_regen_guard_task1079_r17.py`, fixtures `r17c_`, `r19b_`, `r20_fixture_task1092.py`. A test that expects a coincidental date is outdated: update it and say why. Do not weaken one that pins a true old record.

**File order.** No database change.
1. `note-composition/medication-status.ts` (new): reads dated records and returns `{drug, stoppedOn, sourceDate}`. One implementation, in TS, because the composer holds the records and TASK-1122's pre-summary guards are TS.
2. `note-composition/note-plan.types.ts` and `apps/harness/.../note_plan/models.py` (`NotePlanV1`, `:201`): additive optional field carrying the register. Include it in the plan digest beside `identity` (`note-input-composer.service.ts:1390`).
3. `note-input-composer.service.ts`: one shared "this visit's set" predicate by date, used at `:1110` and `:907`; export for `recorded-facts.ts:190`. Add a directive line listing stopped drugs. Day comparison: use the tenant time zone (`resolveSameDayPrequelTimeZone`), since smoke6 opened at 2026-11-01T20:09Z for a 2026-11-02 IST visit.
4. `postpass.py`: `_label_clinic_vitals` and `_earlier_exam_dates` honour current labels and match by vital; `_covering_entry` and `_restated_history` use largest share, tie means undated (the policy already at `:2637`); `_checked_record_labels` tests transcript lines before holders.
5. `note_plan/medication_status_guard.py` (new), called from `postprocess_note` (`postpass.py:6470`), and `coverage.py` removes the exemption for register drugs.
6. `recorded-facts.ts`: the Unclear line and subtitle. Per OD-2.
7. UAT and reference templates, per OD-1 (content, through the console or scripts, not a seed literal for tenants).

**Stage ③ gates.** `pnpm turbo run build lint typecheck test --filter=...[dev-2.3 base]`; `pnpm harness:test`. `execute_plan` runs in an activity (`activities.py:2286`, `interpreter/nodes/core.py:2096`), and `workflows.py` does not change, so no `workflow.patched()` gate is needed. Run `test_replay_compat.py` once, because a plan model gains a field. No API route, no DB, no vocabulary change.

**Rollback.** Code only; revert. The plan field is optional, and cached plans expire by digest. A template change (OD-1) rolls back by re-pinning the earlier version.

**Parallel lanes.** Owns: `medication-status.ts`, `note-plan.types.ts` (field), the four named post-pass functions, `recorded-facts.ts`. Conflicts: TASK-1121 and TASK-1122 also add calls in `postprocess_note`, and TASK-1122 reads the register: merge 1119 first. TASK-1097 (if started) shares `postpass.py`. TASK-1123 and TASK-1125 feed OD-2 and later allergy checks, and are not blockers.

**Model tier.** Discovery and test-impact: `sonnet`. Post-pass and register: `opus`, high effort. Verdict on the live review: `opus`, plus a clinician (TASK-1122 OD).

**Re-verify on the cluster.** `E2E/scripts/07-consultation-path.mjs` (GEN, BREN, DIET cpC), `13-alaas-ui-e2e.mjs` in all departments, then the hand-review method of `results/ui-e2e-accuracy-review.md`. No model load needed.

## Implementation Summary

**Register (reuse this, TASK-1121 and TASK-1122).** Read off the dated earlier records in TS, carried on the plan, read in Python. Nothing else is shared.

```ts
// packages/applications/src/services/consultation/note-composition/medication-status.ts
stoppedMedicationRegister({ records: DatedRecord[], todayLines: string[], consultationDay: string | null }): StoppedMedication[]
datedRecordsOf(background: {key, text}[], consultationDay: string | null): DatedRecord[]   // previous_visits + same_day_prequel; never a pre-summary
drugVocabulary(records: DatedRecord[]): Set<string>                                         // words the records bind to a dose or a form; no lexicon
type StoppedMedication = { drug: string; route: 'oral'|'parenteral'|'topical'|'inhaled'|null; stoppedOn: string|null; sourceDate: string; status: 'stopped'|'stop_planned' }
```

```python
# apps/harness/src/harness/services/note_plan
plan.stopped_medications: list[StoppedMedication] | None                                    # models.py; None when empty
medication_status_guard.stated_as_current(sentence, entry, *, history_section) -> bool      # pure: does this sentence state the drug as current?
medication_status_guard.stopped_drug_gaps(plan, sections, keys, texts) -> list[CoverageGap] # what the stored text still states
postpass.stopped_drugs_out(plan, sections, keys, texts, gaps) -> None                       # in place: the removal, one call line in postprocess_note
```

Semantics a caller can rely on: `status: 'stopped'` is a record stating a stop and nothing since restarting it, today's transcript included. `stop_planned` is a plan whose time has passed or cannot be worked out: never remove on it, only raise. A planned stop still due, and a hold with an end ("held 5 days then restarted", "held for 3 days"), is no entry. A route the entry names excludes a stated other route: oral iron stopped says nothing of IV iron. Wording: the gap detail contains "an earlier record stopped it on" or "an earlier record (<date>) planned to stop it", which `note-coverage-gaps.ts` categorises as `medication`, so safety-critical.

**What each mechanism became.**
1. Vitals (AC-1, AC-3): `visitVitalsSetIndex` decides by date; an undated set at a first encounter is this visit's (the ticket's recommended default); a dated set with no consultation day is not claimed. `ISO_DATE` now reads a timestamp's date too: `recorded 2026-10-20T09:10:00+05:30` used to read as undated, so a real old set passed as current. The block's `clinicReadings` lost its `current < 2` rule; `loadOpenVitals` takes the same one day of slack. The one-day slack replaces the plan's tenant time zone lookup: it covers the IST and US cases, tested, with no new read.
2. Post-pass (AC-2, AC-4): `_label_clinic_vitals` and `_label_earlier_exam` honour current result labels; a value matches a record only as the same vital; an unled set labels only when records state every reading. A reading this visit's results state is this visit's, cited or not.
3. Dating (AC-5): `_restated_history`, `_covering_entry`, `_entry_date_of` and `_earlier_exam_dates` take the largest share, and a tie between dates gives no date. `_checked_record_labels` re-dates a model's label by the line it was copied from.
4. Transcript first (AC-6): `_checked_record_labels` tests transcript lines before record holders, except a sentence copied word for word from a record that a line only says in other words (round 11 follow-up, `test_e_a_record_with_no_current_statement_keeps_its_label`).
5. Guard (AC-7 to AC-9): `medication_status_guard.py`, one call line at the end of `postprocess_note`, run again in the executor after the write-backs, which can restore a removed sentence. The drug's list item goes; a clause that is no list goes whole; other clauses and the record label stay. The removed words are in the gap. `check_coverage` exempts neither a label nor a date for a register drug. It stays with a non-removing gap on a `stop_planned` entry, or when a cited transcript line says the patient takes it. A question or refusal cited does not save it. `settle_coverage` keeps these gaps on an `unchecked` report, where post-pass flags were otherwise dropped.
6. Sections (AC-10, OD-1 a): no code default by title, per the recommendation. `section_rules` now also reads a section's `instruction` (`headings[].instruction`): a shape-built template renders no `**Title**` block, so a `SOURCE:` line published in a UAT shape would otherwise never fire. `record_left_in_today_only_gaps` raises a gap when no heading takes the record.
7. Block (AC-11, AC-12, OD-2): `fact-line-clarity.ts`, used by `renderRecordedFacts` and the composer's Today block. New subtitle. `harness-internal.service.ts` reads the evidence.

**Decisions where the plan did not say, or that the owner may want to see.**
- A drug is a word the records bind to a dose or form, so no drug lexicon. The stop vocabulary and the guard's word lists are code, like the post-pass's other grammars (`_RECORD_FRAMING`: "a lexicon of the post-pass, not a setting"). If the owner reads the wave's "a lexicon is config" rule as covering English grammar, this needs a decision; I read it as covering drugs and taxonomies.
- A stop's time having passed is `stop_planned`, never a removal: AC-8b only rules on a stop not yet due, and a plan is not proof it happened.
- An old order in a history section, dated on or before the stop, stays and raises a gap ("carries an old order"). AC-10 moves such sentences to history, AC-9 keeps history, and the review still counted SONC's as an error, so it is raised rather than removed. A past statement with no order ("controlled on metformin + glimepiride") raises nothing.
- OD-2 with no evidence at all (no earlier record and no NER span): the check does not run. Every line of a first-time patient would otherwise read as unclear, and the Today block would tell the model not to state any. If the owner wants the stricter reading, drop `hasEvidence`.
- A patient saying they still take a stopped drug is no restart: it stays on the register, and the cited sentence stays with a gap.
- `_label_held_short_facts` keeps its newest-date rule for short facts; the ticket names four functions and it is not one.

**Replay of the saved notes (proxy for AC-13, not AC-13).** The whole post-pass and the register over the 17 reviewed notes in `evidence/13-ui-e2e`, whose text had already passed the old post-pass, with plans built from `testdata`: today's vitals labelled earlier 9 to 0; a register drug stated as current outside a history section 6 to 0, in GEN S1-E1, GEN S2-E1 (2), HEME S1-E1 (2), DERM S1-E1; BREN's neck exam re-dated from 2026-10-30 to 2026-03-03. The register over all 13 test-data files matched my reading of their records; no clinician has checked it. The saved transcripts are one unsegmented blob, so the replay's cited-line support is weaker than live. SONC's "Plan: diclofenac" sits in History labelled 2026-02-16 and stays, with the old-order gap. NEUR's "this recurrence is benign" has no drug and stays until OD-1 content is published.

**Acceptance.**
| AC | State | Proof |
|---|---|---|
| AC-1 | Met | `note-input-composer.visit-vitals.task1119.test.ts`, `recorded-facts.unclear-lines.task1119.test.ts` |
| AC-2 | Met | `test_postpass_task1119_provenance.py::TestAc2CurrentResultLabel` |
| AC-3 | Met | composer test, `TestAc3OldSetKept`, block test |
| AC-4 | Met | `TestAc4ReadingsMatchedAsReadings` |
| AC-5 | Met | `TestAc5BestMatchDates` (GEN, BREN, ties) |
| AC-6 | Met | `TestAc6TranscriptWins` (BREN, DIET) |
| AC-7 | Met | `test_medication_status_task1119.py` (glimepiride, montelukast, oral iron, diclofenac, hydroxychloroquine), executor test |
| AC-8 | Met | `medication-status.task1119.test.ts` |
| AC-8a | Met | same (DERM spray and eight other non-stops) |
| AC-8b | Met | same, plus `TestAc8bPlannedStop` |
| AC-8c | Met | same (telmisartan, furosemide) |
| AC-8d | Met | same, plus `TestAc8dOtherRoute` |
| AC-9 | Met | `TestAc9History` |
| AC-10 | Met in code; NOT RUN on UAT | `TestAc10PlanSections`. Fires only once templates carry SOURCE lines: orchestrator list below |
| AC-11 | Met | `recorded-facts.unclear-lines.task1119.test.ts`, composer test |
| AC-12 | Met | same |
| AC-13 | NOT RUN | Needs live notes on the frozen set of TASK-1122. Proxy above |

**Orchestrator follow-ups.**
- Template content for OD-1 (a), not applied here. In the UAT shapes (`TASK-1118 scripts/data/doc-templates/*.json`), prepend to each section's `instruction`. Plan headings, `- SOURCE: today's transcript only.`: Plan of Care (bren_new, diet_new, diet_revisit, gen_new, heme_new, neph_new, neur_new, surg_new), Plan of Care – Current (bren_revisit, surg_revisit), Follow-Up & Monitoring Strategy (bren_revisit, surg_revisit), Treatment Plan, Investigations Ordered (derm_new, orth_new), Follow-Up Advice (derm_new), Updated Treatment Plan, Follow-Up Investigations, Next Follow-Up Advice (derm_revisit), Treatment Plan, Follow-up Plan, Doctor's Instructions & Orders (gen_revisit), Plan of Care / Further Management, Follow-up and Monitoring Strategy (heme_revisit), Updated Plan of Care (neph_revisit), Treatment Advice (neur_new), Current Plan (orth_revisit), Plan (rheum_new, rheum_revisit, sonc_new, sonc_revisit), Advice (rheum_revisit, sonc_new), MDT Plan (sonc_new), Adjuvant Treatment Plan, Follow-Up Plan (sonc_revisit). History headings, `- SOURCE: prior record permitted here. Date every entry.`: Past Medical & Surgical History, Treatment History (bren_new, surg_new), Treatment History & Response (bren_revisit, surg_revisit), Past History (gen_new, orth_new, rheum_new), Drug History (gen_new), Treatment History (derm_new, heme_new, rheum_new), Past Medical History (derm_new), Patient History (diet_new), Past Medical / Surgical History (heme_revisit), History (neph_new, neur_new, sonc_new), Treatment / Surgery History (sonc_new). `derm_revisit`, `diet_revisit`, `gen_revisit`, `neph_revisit`, `neur_revisit`, `orth_revisit`, `rheum_revisit`, `sonc_revisit` have no history-titled heading: pick their record home (for example gen_revisit's Last Visit Complaints or Previous Diagnosis) or those notes keep the record in place with a gap. `neur_revisit` has no plan-titled heading by this match: name it by hand. Needs clinical sign-off; check the SYSTEM reference set too (the ArcaAI seed already has 22 such lines).
- Generated artifacts: none. No route, schema, migration or vocabulary change. `workflows.py` untouched.
- Stage ③: `test_replay_compat` ran here once since a plan model gained a field; see below. E2E re-verify per this ticket's plan (`07-consultation-path.mjs`, `13-alaas-ui-e2e.mjs`) needs the cluster: NOT RUN.
- `tests/contracts/note-plan.fixture.json` carries a case with the field, so both parity suites parse it.
- For TASK-1122: "Copies the model writes in note sections" stay out of AC-11. `restore_missing_facts` can still write a garbled critical fact from the ledger.

**Files.** New: `note-composition/medication-status.ts`, `note-composition/fact-line-clarity.ts`, `apps/harness/.../note_plan/medication_status_guard.py`, and 6 test files: 4 TS `*.task1119.test.ts`, 2 Python `test_*task1119*.py`. Changed: `note-composition/note-input-composer.service.ts`, `note-plan.types.ts`, `harness/recorded-facts.ts`, `harness/harness-internal.service.ts`, `history/note-coverage-gaps.ts`, `note_plan/postpass.py`, `coverage.py`, `models.py`, `executor.py`, `template_rules.py`, `tests/contracts/note-plan.fixture.json`.

**Tests updated, with the reason.**
- `note-input-composer.encounter-inputs.task1079.test.ts` "a single encounter is unchanged", `recorded-facts.open-vitals.task1079-r11.test.ts` "a first encounter keeps its own rule": both pinned the first-encounter rule F-17(c) found wrong.
- 5 `recorded-facts.*` / `persist-draft-recorded-facts*` tests: the subtitle string, AC-12.

**Gate evidence (stage ②).**
- RED: `medication-status.task1119.test.ts` ERR_MODULE_NOT_FOUND; composer `Tests 7 failed | 4 passed (11)`; provenance `16 failed, 4 passed`; guard, saved-note fixtures `5 failed, 43 passed`; block and categoriser `Tests 11 failed | 5 passed (16)`.
- TS related, `vitest related <changed> tests/contracts/note-plan-parity.contract.test.ts --run`: 17625 passed, 3 pending, 0 failed, 5671 suites. `@arcaai/async-contract` and `@arcaai/room` were built in this worktree first; without them 141 files fail to resolve the packages. After the final prettier pass, the 12 changed test files: `Tests 135 passed (135)`.
- `pnpm --filter @arcaai/applications typecheck`: clean. ESLint on the changed source: 0 errors, 4 warnings, all `.catch()` lines this ticket did not write.
- Python `pytest src/harness/tests/unit`: `5149 passed`. `-k replay_compat`: `58 passed`. ruff clean, black clean on the changed files, mypy clean on `medication_status_guard.py` and `template_rules.py`.
- NOT RUN: AC-13 and the cluster re-verify (need live notes, cluster); Playwright e2e (none written, no route changed); `packages/ui` out of scope.

**Fix lane after the independent review (branch `fix-clinical`, 2026-11-03).** Fixtures: `test_clinical_guard_review.py`, `medication-status.task1119.test.ts`.
- Item 3, the register: a conditional stop is none, whether the condition follows the drug ("Stop allopurinol if rash develops") or leads the clause. Hours, before, during and an imperative stop for a period are a pause ("Hold metformin for 48 hours after contrast", "Stop aspirin 5 days before colonoscopy"). The guard no longer removes "Continue metformin 500 mg BD" on them.
- A later "Tab Metformin 1-0-1" clears a stop. A clinician's "go back to metformin" clears it today, and a cited line saying so keeps the sentence.
- Item 4: no sentence ends after Tab, Cap, Inj or Syp, and the route word is read past its full stop, so "Inj. iron 200 mg given" is another route. Stopped metformin takes all of "Tab. Metformin 500 mg BD."
- Removing a list's first item keeps its verb only for another drug: "Continue metformin, review in 2 weeks" is "Review in 2 weeks".
- A sentence stating the stop stays ("A previous medication, amlodipine, was discontinued"), found by the replay. A record label must state the reading.
- Configuration: `notADrugWords` and `stopWords` are in `consultation.note.clinicalGuards`. `stoppedMedicationRegister` and `drugVocabulary` take them; with none the register is empty and no sentence is removed. New signature: `stoppedMedicationRegister({ records, todayLines, consultationDay, vocabulary })`, `drugVocabulary(records, words)`.
- Replay: stopped drug as current, live 7 to 4, text 0 to 0; today's vitals labelled earlier, live 8 to 0 (`python -m harness.eval.note_replay`).

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
| 2026-11-02 | Owner go-ahead for the P0 and P1 wave, in chat 2026-11-02: "lets align sub-agents or sub-sessions for maximizing parallel tasks, you can go with P0, P1". The owner did not answer the ODs one by one, so the ticket's recommended answers apply as reversible defaults: OD-1, OD-2 and OD-3 as recommended. |
| 2026-11-02 | Built on branch `task-1119`. OD-1, OD-2, OD-3 applied as recommended. AC-1 to AC-12 met in tests, AC-10 awaits template content, AC-13 NOT RUN. Status Review. |
| 2026-11-03 | Fix lane `fix-clinical`: review items 3, 4, the also-fix list and the configuration move. An unchecked report with a stopped-drug gap now says `gaps`, so `test_with_no_fact_ledger…` changed. Status Review. |
| 2026-11-03 | Merged to `dev-2.3` at `610cc361a` on the owner's go-ahead. Not pushed or deployed. Post-merge gates are in the TASK-1118 fix-tickets index. |
