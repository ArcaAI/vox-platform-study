# TASK-1118 — Clinical accuracy review of the UI e2e notes (admin UI, live ASR, stubbed EMR)

## Summary
- **No note can be signed as written.** Mean recall is 0.42 on the facts the audio and supplied notes could provide, and the mean score is 1.29/5: 13 notes score 1, 3 score 2, 1 scores 3, none scores 5.
- **31 critical errors in 16 of 17 notes** (a 11, b 11, c 2, d 7), plus 164 minor errors (a 49, b 27, c 39, d 49) and 7 must-not traps hit.
- Worst: HEME S2-E2 (platelets 40, H. pylori regimen lost, IVIG in the plan), HEME S1-E1 (denied bone pain, lumps and headache written as present), RHEUM S1-E1 ("Blood insulin 2ml", false "No known allergies").
- Recall comes mostly from old notes, not from today's speech: SONC and BREN score highest because their latest prior note was very full. Facts said only today are mostly lost, even when the ASR has them.
- Next step: stop stale exam, plan and drug lines from filling today's sections, add a guard so a question or a denial never becomes a finding, then fix ASR numbers and drug names.

## Scores
| Dept | Note | Recall | Achievable/total | #Crit | #Minor | Traps | Score | Main cause |
|---|---|---|---|---|---|---|---|---|
| GEN | S1-E1 | 0.28 | 9/15 | 2 | 7 | 1 | 1 | c/d (crit) |
| GEN | S2-E1 | 0.10 | 5/11 | 1 | 8 | 0 | 1 | b (crit) |
| GEN | S2-E2 | 0.32 | 11/11 | 1 | 10 | 0 | 1 | a (crit) |
| HEME | S1-E1 | 0.38 | 8/14 | 4 | 9 | 1 | 1 | a (crit) |
| HEME | S2-E1 | 0.07 | 7/12 | 2 | 11 | 0 | 1 | b/d (crit) |
| HEME | S2-E2 | 0.21 | 12/12 | 5 | 11 | 1 | 1 | b (crit) |
| ORTH | S1-E1 | 0.33 | 6/15 | 1 | 8 | 0 | 1 | d (crit) |
| ORTH | S2-E1 | 0.36 | 7/12 | 1 | 9 | 1 | 1 | b (crit) |
| ORTH | S2-E2 | 0.33 | 12/12 | 2 | 13 | 2 | 1 | a/b (crit) |
| BREN | S1-E1 | 0.72 | 9/15 | 2 | 11 | 0 | 2 | b/d (crit) |
| DERM | S1-E1 | 0.57 | 7/15 | 1 | 10 | 0 | 2 | b (crit) |
| DIET | S1-E1 | 0.45 | 10/15 | 0 | 11 | 0 | 2 | d (minor) |
| NEPH | S1-E1 | 0.50 | 7/15 | 2 | 11 | 0 | 1 | a/c (crit) |
| NEUR | S1-E1 | 0.50 | 7/15 | 1 | 10 | 1 | 1 | d (crit) |
| RHEUM | S1-E1 | 0.65 | 10/15 | 3 | 10 | 0 | 1 | a/b/d (crit) |
| SONC | S1-E1 | 0.86 | 11/15 | 2 | 6 | 0 | 3 | a (crit) |
| SURG | S1-E1 | 0.44 | 8/15 | 1 | 9 | 0 | 1 | a (crit) |
| **Mean / total** | | **0.42** | | **31** | **164** | **7** | **1.29** | |

- **Critical by cause:** a (ASR) 11, b (abstractor) 11, c (date or provenance label) 2, d (old content written as today's) 7.
- **Minor by cause:** a 49, b 27, c 39, d 49.
- **Rerun:** SONC S1-E1 and SURG S1-E1 come from the rerun `ui-*-1793605006462`, because their earlier runs shared one patient number (UI99355939) through a test harness bug, which made those scores invalid.
- Fact-by-fact scores and all quotes: `results/ui-e2e-accuracy-review.json`.

## Worst cases

**HEME S2-E2 (recall 0.21, 5 critical, score 1).** Platelets are wrong and the main treatment of the visit is missing.
- "CBC on 2026-11-02 showed platelets of 40 x 10³/uL": the value is 49 thousand (a).
- "...and then 1500 micro gram daily for the remaining six weeks": methylcobalamin is attached to tranexamic acid (b).
- "Revisit in 6 weeks": the plan is 4 weeks. The note cites encounter 1 segment S3, the "six weeks" in the greeting (b).
- "New bruises appearing... gum bleeding on brushing": unlabelled as today's complaint. New bruises stopped and gums have not bled for 3 weeks (d).
- An orphan Malayalam-script IVIG line sits in Plan of Care (b, trap). The doctor said none of these drugs is needed.
- The eradication regimen (pantoprazole, amoxicillin, clarithromycin) is absent. Its drug names are in Malayalam script or garbled in the ASR. The ASR stops before "Review in four weeks".

**HEME S1-E1 (recall 0.38, 4 critical, score 1).** Platelets of 52, and every denied red flag is written as present.
- "She experiences body pain, night sweats, drenching sweat, bone pain, new lumps, headache, and blaring of vision": the patient denied all of these except a past body ache. The ASR itself has "no headache and no vision problem" (a and b).
- "New joint pains were noted": the patient said no joint pain (a).
- "Gave to patients iron tablets." under today's Medications: oral iron was stopped for intolerance (a, trap).
- No platelet count, no today's vitals, no surgical history.

**RHEUM S1-E1 (recall 0.65, 3 critical, score 1).** Decent recall hides dangerous lines.
- "Blood insulin 2ml mouth, mouth on the other side": ASR for "blood in stools, mouth ulcers", listed under Treatment History and Medications (a).
- "Earlier record: No known allergies documented.": sulfasalazine is a recorded intolerance. The ASR ended on the question, before the answer (b).
- "Hydroxychloroquine 200 mg BD since Feb-2024": stopped in April, and the stop is not mentioned (d).

**ORTH S2-E2 (recall 0.33, 2 critical, score 1).**
- "A load injection was given today": the doctor said there is no need for the injection today. The ASR kept that (b, trap).
- "extension is 15 degrees": extension 0, flexion 125 (a).
- The stop-scheduled-paracetamol, gel, vitamin D and calcium instructions were all in the ASR and all dropped.

**NEPH S1-E1 (recall 0.50, 2 critical, score 1).**
- "Earlier record (2026-09-02): Medicines: telmisartan 40 mg once daily... metformin 500 mg twice daily": this list is from 2025-11-15. The wrong date makes two stopped drugs current in CKD G4 (c).
- "sometimes 100/90 mmHg": the wife said sometimes 160 (a).

**NEUR S1-E1 (recall 0.50, 1 critical, score 1).** Two TIAs read as a BPPV follow-up: "this recurrence is benign and fully treatable" (d), Epley "performed today", review in 3 months. Mouth deviation, drooling and the dates are missing, though the ASR has them.

**HEME S2-E1 (recall 0.07, 2 critical, score 1).** Every result read out in this encounter is absent. "Tiredness. Joint pains. Rash. Mouth ulcers. Weight loss." turns the doctor's question into complaints (b).

**GEN.** S1-E1 "Continue Metformin 1000 mg BD and Glimepiride 2 mg OD" (d, trap). S2-E1 "Use M. Pgliflazin cream" (b). S2-E2 "Metformin two milligram twice daily" (a) with telmisartan 40 to 80 mg missing.

**SURG S1-E1 (recall 0.44, 1 critical, score 1).** "Pain for the last 2 weeks" is the whole presenting complaint; she has been pain free for 2 weeks (a). The 6 attacks this year and today's vitals are absent.

## Patterns
- **Prior notes dominate.** The notes that score best (SONC, BREN, RHEUM) do so through copied earlier records. DIET pastes eight notes into Patient History, and NEPH does the same into History.
- **The code-compiled "Today's Recorded Facts" block adds errors.** It carries five of the wrong medication lines: "Gave to patients iron tablets.", "Blood insulin 2ml...", "Metformin two milligram...", "Levothyroxine 16, 15, 15, 15 20...", "Other amlodipine 1". It also lists questions and advice under Allergies.
- **Date labels are unreliable.** "Earlier record (date)" often names the wrong note, or a date older than the content, such as a vitals line from today labelled 2026-05-05. The labels cannot be trusted for provenance.
- **Today's section titles hold old findings.** BREN, NEUR and ORTH S1-E1 exam sections contain findings from earlier visits, some dated only in brackets and some not at all.
- **Demographics are missing.** No note gives name, age and sex together, although name, date of birth and sex were sent at open. "Not discussed" is common, including for sections that were discussed (ORTH family history, DERM aggravating factors).
- **Malayalam script reaches the note** in HEME S2-E2 and SURG. GEN S2-E2 has none, unlike the earlier run.
- **ASR loses the first or last line of some recordings.** GEN S2-E2 lost the nurse's vitals line, HEME S2-E2 lost the closing plan lines, RHEUM S1-E1 lost the allergy answer.

## Method
- Same method as `results/alaas-e2e-accuracy-review.md`: recall 1 / 0.5 / 0 per ground-truth must-include fact, CRITICAL if it could change care, otherwise MINOR, cause codes a/b/c/d, score 5 as-is, 3 after edits, 2 needs a substantial rewrite, 1 unsafe. No API or model was called. All patients are synthetic.
- **Runs reviewed:** the newest run per department with `maxSeconds` null and notes. `ui-GEN-1793595650730`, `ui-HEME-1793597168472`, `ui-ORTH-1793597168474`, `ui-BREN-1793598333258`, `ui-DERM-1793598333259`, `ui-DIET-1793598333258`, `ui-NEPH-1793598871907`, `ui-NEUR-1793598871908`, `ui-RHEUM-1793598871907`, `ui-SONC-1793605006462`, `ui-SURG-1793605006462`.
- **What the run supplied.** `scripts/13-alaas-ui-e2e.mjs` sends the first 8 previous notes and six vitals (BP, pulse, RR, temperature, SpO2) through the EMR stub, with `testdata` investigations and weight not sent. S1-E1 streamed only the history encounter.
- **N/A rule.** A fact is N/A if neither the streamed audio nor the supplied notes and vitals could provide it. Today's exam, today's diagnosis and today's plan are N/A in S1-E1 even when an older note has similar words. Reports found in a supplied note (for example BREN USG and labs, SONC imaging and histology) count as achievable. A partly suppliable fact is scored on the suppliable part. S2-E1 is scored on facts from `encounters_revisit[0]`, and S2-E2 on all revisit facts, as in the earlier review.
- **Scoring threshold.** A fact with about three quarters of its elements present and correct scores 1, so a single missing qualifier does not drop it to 0.5. Vitals filed in the wrong section score 0.5.
- **Score judgement.** A note scores 1 when a critical error could plausibly be signed and acted on. BREN, DERM (2) and SONC (3) have critical errors that are visibly garbled, dated, or contradicted in the same note, and better recall.
- **Comparison.** The 9 GEN, HEME and ORTH notes here average recall 0.26 and score 1.0. The earlier ALaaS review of those departments reported 0.29 and 1.2. The runs differ in inputs (no investigations here, and GEN is a fresh patient per scenario), so this is not a like-for-like comparison.
