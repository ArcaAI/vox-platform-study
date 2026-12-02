# TASK-1118 — Clinical accuracy review of the UI e2e notes, run without the recording-start pre-summary

## Summary
- **No note can be signed as written.** Mean recall is 0.45 on the facts the audio and supplied notes could provide, and the mean score is 1.41/5: 11 notes score 1, 5 score 2, 1 scores 3, none scores 5.
- **23 critical errors in 14 of 17 notes** (a 10, b 8, c 1, d 4), plus 182 minor errors (a 60, b 31, c 42, d 49) and 4 must-not traps hit.
- Worst: HEME S1-E1 (denied symptoms written as present, oral iron in the plan), RHEUM S1-E1 ("Blood insulin 2ml", denied dryness as symptoms), DIET S1-E1 (false food allergies, sitagliptin "10").
- **Removing the pre-summary did no visible harm and removed one error source:** recall 0.42 to 0.45, score 1.29 to 1.41, critical 31 to 23. Six earlier critical errors trace to pre-summary text. With one run per note, most other differences could be ASR or model variation.
- Next step: keep it removed from note input, then fix stale lines from old notes, questions and denials written as findings, and ASR numbers and drug names, which remain the main causes.

## Scores
| Dept | Note | Recall | Achievable/total | #Crit | #Minor | Traps | Score | Main cause |
|---|---|---|---|---|---|---|---|---|
| GEN | S1-E1 | 0.50 | 9/15 | 1 | 12 | 0 | 1 | b (crit) |
| GEN | S2-E1 | 0.10 | 5/11 | 1 | 12 | 0 | 1 | d (crit) |
| GEN | S2-E2 | 0.41 | 11/11 | 0 | 12 | 0 | 2 | a (minor) |
| HEME | S1-E1 | 0.50 | 8/14 | 3 | 10 | 1 | 1 | a/b/d (crit) |
| HEME | S2-E1 | 0.07 | 7/12 | 1 | 10 | 0 | 1 | a (crit) |
| HEME | S2-E2 | 0.25 | 12/12 | 0 | 14 | 0 | 2 | a (minor) |
| ORTH | S1-E1 | 0.42 | 6/15 | 0 | 7 | 0 | 2 | d (minor) |
| ORTH | S2-E1 | 0.36 | 7/12 | 2 | 11 | 1 | 1 | a/b (crit) |
| ORTH | S2-E2 | 0.38 | 12/12 | 2 | 11 | 1 | 1 | a/b (crit) |
| BREN | S1-E1 | 0.67 | 9/15 | 3 | 9 | 0 | 2 | a/b/c (crit) |
| DERM | S1-E1 | 0.64 | 7/15 | 1 | 11 | 0 | 2 | b (crit) |
| DIET | S1-E1 | 0.35 | 10/15 | 2 | 11 | 0 | 1 | a/b (crit) |
| NEPH | S1-E1 | 0.43 | 7/15 | 1 | 11 | 0 | 1 | a (crit) |
| NEUR | S1-E1 | 0.43 | 7/15 | 1 | 10 | 0 | 1 | d (crit) |
| RHEUM | S1-E1 | 0.60 | 10/15 | 2 | 10 | 1 | 1 | a/b (crit) |
| SONC | S1-E1 | 0.91 | 11/15 | 2 | 11 | 0 | 3 | a/d (crit) |
| SURG | S1-E1 | 0.56 | 8/15 | 1 | 10 | 0 | 1 | a (crit) |
| **Mean / total** | | **0.45** | | **23** | **182** | **4** | **1.41** | |

- **Critical by cause:** a (ASR) 10, b (abstractor) 8, c (date or provenance label) 1, d (old content written as today's) 4.
- **Minor by cause:** a 60, b 31, c 42, d 49.
- Fact-by-fact scores and all quotes: `results/ui-e2e-accuracy-review.json`. Earlier scores, with the pre-summary: `results/ui-e2e-accuracy-review.with-recording-presummary.json` and `.md`.

## Worst cases

**HEME S1-E1 (recall 0.50, 3 critical, score 1).** A patient with low platelets, and no platelet count in the note.
- "She experienced body pain, new joints, mouth sores, and headache.": she denied joint pain, mouth ulcers and headache (b).
- "the patient was advised to continue oral iron" in Plan of Care, and "The new iron tablets." under today's Medications: oral iron was stopped for intolerance (d, a, trap).

**RHEUM S1-E1 (recall 0.60, 2 critical, score 1).**
- "Blood insulin 2ml mouth on the other side no": ASR for "blood in stools, mouth ulcers", listed under Medications in a non-diabetic (a).
- "Dry eyes, dry mouth, hair loss, sensitivity" under Symptoms: a question she answered no to (b, trap).
- Hydroxychloroquine, stopped in April, is not mentioned, and neither is the left eye episode in June.

**DIET S1-E1 (recall 0.35, 2 critical, score 1).**
- "Milk.", "Wheat nuts.", "Nuts." under Allergies: the doctor's question. The patient said no allergies and milk is fine, and this is a dietitian's note (b).
- "Set a glipid 10 after.": sitagliptin 100 mg (a).
- The Diet History is from November 2025. None of today's recall is present.

**ORTH S2-E2 (recall 0.38, 2 critical, score 1).** "Continue Diclofenac 1" loses the word gel for a patient told to avoid NSAID tablets (a). "Acercliffe allergy." records a drug allergy he does not have (b). The paracetamol, vitamin D and calcium instructions are in the ASR and not in the note.

**ORTH S2-E1 (recall 0.36, 2 critical, score 1).** The same false allergy, and "Sometimes fever" where the patient said no fever (a).

**BREN S1-E1 (recall 0.67, 3 critical, score 2).** "New allergies" for "no allergies" (a), "feeling hot weight loss" as a complaint (b), and "no nodule palpable" from March dated 2026-10-30, the day the nodule was recorded (c).

**NEUR S1-E1 (recall 0.43, 1 critical, score 1).** Two TIAs in a week are not recognisable. Presenting Complaints is an empty citation and the only diagnosis is BPPV, with "this recurrence is benign and fully treatable" (d).

**GEN S2-E1 (recall 0.10, 1 critical, score 1).** "Continue Metformin 1000 mg BD, Glimepiride 2 mg OD for now" (d), and nothing about the feet today.

**HEME S2-E1 (recall 0.07, 1 critical, score 1).** Every result read out in this encounter is absent, including H. pylori. "New bruises have coming" reverses "have stopped coming" (a).

**Serious omissions in notes with no critical error.** GEN S2-E2 leaves out the only drug change, telmisartan 40 to 80 mg. HEME S2-E2 has no platelet value from today and an H. pylori regimen that cannot be read. Omissions count against recall, not as critical errors, so these notes score 2 and still cannot be signed.

## Effect of removing the recording-start pre-summary

| Note | Old recall | New recall | Old critical | New critical | Old score | New score |
|---|---|---|---|---|---|---|
| GEN S1-E1 | 0.28 | 0.50 | 2 | 1 | 1 | 1 |
| GEN S2-E1 | 0.10 | 0.10 | 1 | 1 | 1 | 1 |
| GEN S2-E2 | 0.32 | 0.41 | 1 | 0 | 1 | 2 |
| HEME S1-E1 | 0.38 | 0.50 | 4 | 3 | 1 | 1 |
| HEME S2-E1 | 0.07 | 0.07 | 2 | 1 | 1 | 1 |
| HEME S2-E2 | 0.21 | 0.25 | 5 | 0 | 1 | 2 |
| ORTH S1-E1 | 0.33 | 0.42 | 1 | 0 | 1 | 2 |
| ORTH S2-E1 | 0.36 | 0.36 | 1 | 2 | 1 | 1 |
| ORTH S2-E2 | 0.33 | 0.38 | 2 | 2 | 1 | 1 |
| BREN S1-E1 | 0.72 | 0.67 | 2 | 3 | 2 | 2 |
| DERM S1-E1 | 0.57 | 0.64 | 1 | 1 | 2 | 2 |
| DIET S1-E1 | 0.45 | 0.35 | 0 | 2 | 2 | 1 |
| NEPH S1-E1 | 0.50 | 0.43 | 2 | 1 | 1 | 1 |
| NEUR S1-E1 | 0.50 | 0.43 | 1 | 1 | 1 | 1 |
| RHEUM S1-E1 | 0.65 | 0.60 | 3 | 2 | 1 | 1 |
| SONC S1-E1 | 0.86 | 0.91 | 2 | 2 | 3 | 3 |
| SURG S1-E1 | 0.44 | 0.56 | 1 | 1 | 1 | 1 |
| **Mean / total** | **0.42** | **0.45** | **31** | **23** | **1.29** | **1.41** |

**What changed.** Mean recall moved from 0.42 to 0.45, mean score from 1.29 to 1.41, critical errors from 31 to 23 (old a 11, b 11, c 2, d 7; new a 10, b 8, c 1, d 4), minor errors from 164 to 182, and traps from 7 to 4. Recall rose in 9 notes, fell in 5 and stayed level in 3. No note became usable as written.

**Notes that moved most.**
- Better: GEN S1-E1 (recall 0.28 to 0.50), HEME S2-E2 (critical 5 to 0), SURG S1-E1 (recall 0.44 to 0.56), HEME S1-E1 (recall 0.38 to 0.50, critical 4 to 3), ORTH S1-E1 and GEN S2-E2 (critical to 0, score 1 to 2).
- Worse: DIET S1-E1 (recall 0.45 to 0.35, critical 0 to 2, score 2 to 1). Smaller: ORTH S2-E1 and BREN S1-E1 (one more critical each), NEUR and NEPH (recall down 0.07).

**Errors that look caused by the pre-summary, now gone.** The earlier run stored each pre-summary in its stream frames, so these can be checked word for word:
- GEN S1-E1: pre-summary "Continue Metformin 1000 mg BD and Glimepiride 2 mg OD." and "HbA1c was 8.0% (as of 2026-10-30)". Both were critical errors in the old note.
- DERM S1-E1: pre-summary "levocetirizine 10 mg at night (step down plan in effect)". The old note repeated it as a critical wrong dose.
- RHEUM S1-E1: pre-summary "No known allergies documented" and "Tab Hydroxychloroquine 200 mg BD" as current. Both were critical errors in the old note.
- HEME S2-E2: pre-summary "CBC on 2026-11-02 showed platelets of 40 x 10^3/uL". The value began as an ASR error in encounter 1, and the pre-summary carried it into encounter 2.
- Also gone: "No known allergies" in 3 old notes (HEME S1-E1, DERM, RHEUM) and in no new note, and "Pre-Summary of Medical History" cited 15 times in the old SURG note and never in the new one.

That is 6 of the 31 old critical errors. The other 4 fewer in HEME S2-E2 (for example IVIG in the plan, follow-up 6 weeks) have no match in its pre-summary, so they cannot be credited to the removal.

**Errors that look caused by the missing pre-summary.** No critical error in the new notes can be tied to it. One lost fact is a fair candidate: RHEUM S1-E1 no longer mentions the June left eye episode. The old pre-summary listed "Acute anterior uveitis, left eye (resolved by 4 weeks)", and the source note was still supplied. NEPH S1-E1 dropped today's supplied BP, which its pre-summary held, but this does not look like an effect: the supplied BP appears in 9 old notes and 10 new notes, and not the same ones. The pre-summary was not reliably useful as a summary either: it had no list of NEPH drugs and no mention of the stopped drugs in GEN or ORTH.

**Differences that could just be run-to-run variation.** There is one run per note, so these should not be read as effects:
- DIET got worse, but its old pre-summary held none of the lost diet or activity facts. The false food allergies come from the transcript question.
- Wrong or garbled lines under Allergies in the code-compiled block appear in 5 notes in each run, but in different notes (old: GEN S1-E1, ORTH S1-E1, S2-E1, S2-E2, RHEUM; new: ORTH S2-E1, S2-E2, BREN, DIET, SONC).
- HEME S2-E2's gain in the review fact is ASR: the old transcript stopped before "review in 4 weeks", the new one has it. RHEUM's new transcript also captures part of the allergy answer that was lost before.
- The same audio gives different ASR: mean word recall 0.79 old and 0.795 new, with single notes moving by up to 0.08 (HEME S2-E2 up, ORTH S1-E1 down).
- The only same-condition comparison available is the earlier SONC and SURG rerun, both with the pre-summary: SONC recall 0.82 to 0.86, SURG critical 2 to 1. That pair also had the patient-number fault, so it is a rough guide only, but it suggests changes of about 0.05 in recall or 1 critical error in a note mean little.

**What the removal did not change.**
- Stale drugs still arrive from old notes: glimepiride in GEN S2-E1, oral iron in HEME S1-E1, diclofenac in SONC, montelukast in DERM.
- Questions and denials are still written as findings: HEME S1-E1, BREN, RHEUM, GEN S1-E1 ("History of asthma and TB").
- The same ASR errors recur in both runs: "Blood insulin", "Levothyroxine 16, 15, 15, 15 20", "Pain for the last 2 weeks".
- NEUR still reads as BPPV.

**Conclusion.** Removing the pre-summary from the note input looks safe and is worth keeping: it removes a real route for wrong drugs, doses and allergy statements, and no critical error can be tied to its absence. The size of the overall gain is uncertain, because much of the change could be variation. It does not make the notes usable.

**Limits of this comparison.**
- The harness still clicked "Generate pre-summary" before recording in the 14 S1-E1 and S2-E1 encounters (job status 201, panel filled), and not in S2-E2. No `presummary` stream frames appear in any new encounter and the pre-summary's wording appears in no new note, which fits the statement that the generator had no pre-summary input. The evidence does not record the generator's actual input, so this is inferred.
- The same reviewer scored both sets and had seen the old scores, so the review is not blind. New notes were scored against the ground truth before old per-fact scores were compared.

## Patterns
- **Prior notes still dominate recall.** SONC, BREN and DERM score highest through copied earlier records, while facts said only today are mostly lost, even when the ASR has them.
- **The code-compiled "Today's Recorded Facts" block adds errors.** It lists "The new iron tablets.", "Blood insulin...", "Set a glipid 10 after.", "Levothyroxine 16, 15, 15, 15 20...", "2 Linoglobulin 10-5...", and false allergies such as "Acercliffe allergy." and "Milk."
- **Date labels are unreliable.** "Earlier record (date)" often names the wrong note, such as today's vitals labelled 2026-05-05, or a March exam labelled 2026-10-30.
- **Demographics are missing.** No note gives the name, although name, date of birth and sex were sent at open. Age and sex appear only where copied from older notes.
- **Malayalam script reaches the note** in GEN S2-E1, GEN S2-E2, HEME S2-E2, ORTH S2-E2, RHEUM S1-E1, SURG S1-E1.
- **ASR still loses some lines.** GEN S2-E2 lost the nurse's vitals line again.

## Method
- Same method, N/A rule and scoring as `results/ui-e2e-accuracy-review.with-recording-presummary.md`: recall 1 / 0.5 / 0 per ground-truth must-include fact, CRITICAL if it could change care, otherwise MINOR, cause codes a/b/c/d, score 5 as-is, 3 after edits, 2 needs a substantial rewrite, 1 unsafe. No API or model was called. All patients are synthetic.
- **Runs reviewed:** the newest directory per department with `maxSeconds` null and notes. `ui-GEN-1793606240866`, `ui-HEME-1793607205574`, `ui-ORTH-1793607205574`, `ui-BREN-1793608226975`, `ui-DERM-1793608226978`, `ui-DIET-1793608226976`, `ui-NEPH-1793608765920`, `ui-NEUR-1793608765921`, `ui-RHEUM-1793608765920`, `ui-SONC-1793609298196`, `ui-SURG-1793609298195`.
- **What the run supplied.** The first 8 previous notes and six vitals through the EMR stub, with `testdata` investigations and weight not sent. S1-E1 streamed only the history encounter. S2-E1 is scored on facts from `encounters_revisit[0]`, and S2-E2 on all revisit facts.
- **N/A rule.** A fact is N/A if neither the audio nor the supplied notes and vitals could provide it. Today's exam, diagnosis and plan are N/A in S1-E1 even when an older note has similar words. Reports in a supplied note count as achievable. Achievable counts match the earlier review for all 17 notes.
- **Scoring threshold.** About three quarters of a fact's elements present and correct scores 1. Vitals filed in the wrong section or under a wrong label score 0.5.
- **Score judgement.** A note scores 1 when a critical error could plausibly be signed and acted on. BREN and DERM (2) and SONC (3) have critical errors that are visibly garbled, dated, or contradicted in the same note, and better recall. A note with no critical error scores 2 when recall is low.
- **Quotes:** all 205 quotes were checked by script against their note files.
