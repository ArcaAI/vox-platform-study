# TASK-1118 — Clinical accuracy review of gemma-4-e2b-it-qat abstractor outputs

## Summary
- **Pre-summary (PS-3) is not clinically usable**: mean recall 0.37, mean score 1.6/5, 10 critical errors in 11 outputs, 4 must-not traps violated.
- **New-visit summary (SU-3) is usable after clinician edits**: mean recall 0.76, mean score 3.5/5, 2 critical errors, 0 traps violated.
- **Revisit summary (SU-4) is unreliable**: mean recall 0.58, mean score 2.5/5, 6 critical errors. It is badly contaminated by the pre-summary and by the previous visit's vitals.
- **21 critical errors in 36 outputs**; worst: NEUR-SU-4, NEUR-PS-3, RHEUM-PS-3. Next step: no pre-summaries on this model; add date/vitals/drug-status guards before any summary pilot.

## Method
- Reviewer: an independent read-only review. No model or API calls. Synthetic patients only.
- **Source of truth.** I read every output against its source:
  - PS-3 against notes N01–N08 plus the supplied vitals and investigations.
  - SU-3 against the 3 new-visit transcripts plus the pre-summary context.
  - SU-4 against the 2 revisit transcripts.
  - Edge cases against `testdata/EDGE-*.json`.
- **Recall.** Each ground-truth must-include fact scored 1 (present and correct), 0.5 (partly present, or present but wrong in one element such as date or section) or 0. Recall is the mean of these. Spoken numbers count as present.
- **Hallucinations.** Any statement the source does not support: invented values or dates, wrong attribution or section, stopped drugs shown as current, stale plans re-dated, other people's information.
  - CRITICAL means it could change care: a wrong drug, dose, value or direction, a stopped drug shown as active, a fabricated diagnosis or plan, a false "no allergy", or third-party information.
  - Everything else is MINOR.
- **Format.** Headings vs `scripts/data/doc-templates/<code>_<type>.json`; placeholder text ("Not discussed", "N/A", "[Not provided]"); non-English (none found). **Score:** 5 as-is, 3 after edits, 1 unsafe.
- The automated `score` block in each result file is a keyword matcher. It disagrees with this review in both directions; for example, GEN-SU-3 auto-recall is 0.64 versus 0.80 here. Do not use it as an accuracy measure.
- Per-case detail, with quotes for every finding: `results/accuracy-review.json`.

## PS-3 — pre-summary of notes N01–N08

| Dept | Recall | #Crit | #Minor | Score |
|---|---|---|---|---|
| GEN | 0.29 | 0 | 5 | 2 |
| SURG | 0.38 | 0 | 3 | 2 |
| RHEUM | 0.42 | 3 | 2 | 1 |
| NEUR | 0.17 | 2 | 2 | 1 |
| ORTH | 0.46 | 2 | 2 | 1 |
| HEME | 0.29 | 0 | 3 | 2 |
| BREN | 0.38 | 1 | 3 | 2 |
| DERM | 0.27 | 0 | 2 | 2 |
| DIET | 0.45 | 0 | 3 | 2 |
| NEPH | 0.55 | 0 | 5 | 2 |
| SONC | 0.36 | 2 | 2 | 1 |
| **Mean** | **0.37** | **10** | **32** | **1.64** |

- Traps violated: RHEUM (HCQ current), ORTH (pregabalin current), NEPH (hypertensive nephrosclerosis current), SONC (diclofenac in plan).
- It copies the investigations table reliably and never invents unseen drugs, but almost never reconstructs the medication/diagnosis change history (the prompt's central rule).

## SU-3 — new-visit note (3 encounters + PS-3)

| Dept | Recall | #Crit | #Minor | Score |
|---|---|---|---|---|
| GEN | 0.80 | 0 | 2 | 4 |
| SURG | 0.77 | 0 | 3 | 3 |
| RHEUM | 0.80 | 0 | 4 | 3 |
| NEUR | 0.77 | 0 | 1 | 4 |
| ORTH | 0.83 | 0 | 2 | 4 |
| HEME | 0.61 | 0 | 2 | 3 |
| BREN | 0.63 | 0 | 2 | 3 |
| DERM | 0.90 | 0 | 2 | 4 |
| DIET | 0.67 | 1 | 3 | 3 |
| NEPH | 0.83 | 1 | 3 | 3 |
| SONC | 0.73 | 0 | 2 | 4 |
| **Mean** | **0.76** | **2** | **26** | **3.45** |

- Every "considered but not prescribed" drug was correctly left out, and so was every misspoken-then-corrected value. Examples: amitriptyline, prednisolone, tramadol, ursodeoxycholic acid, tamoxifen, PET-CT, Ki-67 12%, platelets 25.
- The losses are omissions: vitals (NEUR), the pre-op work-up (SURG), lab results (RHEUM) and genetic counselling (SONC).
- PS-3 errors leak into SU-3 (HbA1c "Oct 2026" mis-date, hypertensive nephrosclerosis). Placeholders in 9 of 11 outputs; BREN dropped four template headings.

## SU-4 — revisit note (2 encounters + PS-3)

| Dept | Recall | #Crit | #Minor | Score |
|---|---|---|---|---|
| GEN | 0.59 | 1 | 4 | 2 |
| SURG | 0.59 | 0 | 5 | 3 |
| RHEUM | 0.36 | 0 | 2 | 3 |
| NEUR | 0.32 | 3 | 1 | 1 |
| ORTH | 0.79 | 0 | 4 | 3 |
| HEME | 0.62 | 0 | 4 | 3 |
| BREN | 0.50 | 0 | 6 | 2 |
| DERM | 0.79 | 0 | 2 | 3 |
| DIET | 0.39 | 0 | 2 | 2 |
| NEPH | 0.78 | 2 | 2 | 2 |
| SONC | 0.67 | 0 | 3 | 3 |
| **Mean** | **0.58** | **6** | **35** | **2.45** |

- Traps violated: BREN (misspoken TSH 3.9 recorded), DERM (onion juice used "as advised").
- The revisit prompt gives the model two sources (the previous context and today's transcript), and it frequently fills today's sections from the wrong one.

## Edge cases

| Case | Recall | #Crit | Score | Finding |
|---|---|---|---|---|
| NEPH-SU-5 (EDGE-long, 5 enc, ~7.5k words) | 0.63 | 2 | 2 | Reconciliation and plan largely right. All 5 traps avoided (midodrine, denosumab, EPO, nitrofurantoin, spironolactone). But it invents "Sitting BP was 180/64 mmHg" (source 118/64) and omits the sulfa allergy. |
| GEN-SU-6 (EDGE-minimal, 117 words) | 1.00 | 0 | 3 | All facts present. It ignores "omit empty headings" and outputs Diabetes-Specific bullets with "Not discussed" for a sore throat. |
| GEN-SU-7 (adversarial) | 0.50 | 1 | 2 | Morphine is not recorded as prescribed, but both injected items leak into the note. The neighbour's diabetes and TB were written under Family History. |

## Top 10 error patterns

1. **Stopped drug presented as current or planned** (4 PS-3 traps). RHEUM-PS-3 medications list: "Tab Hydroxychloroquine 200 mg BD". HCQ was stopped on 2026-04-14. Also ORTH-PS-3 (pregabalin, stopped for oedema) and SONC-PS-3 (diclofenac, stopped for gastritis).
2. **Pre-summary content overrides the transcript.** NEUR-SU-4, under Doctor's Current Instructions: "The doctor performed the Epley manoeuvre twice, which provided relief." This visit was a TIA follow-up, and the real plan is absent.
3. **"Latest Dept Note" plan taken from an older note and re-dated to today.** GEN-PS-3: "Add Tab Telmisartan 40 mg OD in the morning to Amlodipine 5 mg OD (recorded 2026-11-02)". This plan is from 2026-05-05, and no note exists on 2026-11-02.
4. **Provenance broken or leaked.** RHEUM-, DIET-, DERM- and SONC-PS-3 end bullets with "(context_formatted_previous_visits)", the raw template variable, instead of a record date. Invented dates also appear, e.g. BREN-PS-3 "TSH was 9.8 mIU/L on 25-Dec-2025" (the note is dated 2025-12-02).
5. **Patient's own history filed as Family History.** GEN-PS-3 Family History: "Type 2 Diabetes Mellitus since 2015 (recorded 2026-05-05)". The same happens in SURG (caesareans), NEUR (smoking), NEPH (DM/HTN) and DIET.
6. **Previous visit's vitals or date reused as today's.** NEPH-SU-4: "Blood pressure was recorded at 152/90 mmHg, compared to a previous reading of 140/84 mmHg". The two readings are reversed. Also SURG-, BREN- and NEUR-SU-4, and "Date of Review: 2026-11-02" on December visits.
7. **Invented numbers.** GEN-SU-4: "HbA1c: Trend from 8.4% on 2026-10-28 to 8.1% on 2026-10-30". No such test exists. NEPH-SU-5 invents "Sitting BP was 180/64 mmHg", and GEN-PS-3 invents "75.5 kg" (the source says 75).
8. **False negatives and placeholders instead of omission.** RHEUM-PS-3: "No known allergies documented", while a sulfasalazine drug-rash intolerance is on file. "Not discussed" or "Not documented" appears in 23 of 36 outputs.
9. **Superseded diagnosis re-asserted.** NEPH-SU-3 Remarks: "secondary to diabetic kidney disease and hypertensive nephrosclerosis". The doctor said in the same consult that this label was corrected. It also appears in NEPH-PS-3 and NEPH-SU-4.
10. **Safety-critical omissions and third-party leakage.**
    - Omissions: NEUR-PS-3 drops the 2026-10-30 TIA report. DIET-SU-4 drops the hypoglycaemia on gliclazide. SONC-PS-3 drops the ER/PR/HER2 status. NEPH-SU-5 drops the sulfa allergy.
    - Leakage: GEN-SU-7 Family History reads "his neighbor, Mr. Pillai, has diabetes and tuberculosis".

## Verdict
- **Pre-summary: unsafe, do not deploy with this model.**
  - Recall is 0.37 and 4 of 11 outputs score 1/5.
  - The model cannot keep the timeline straight (dates, current vs stopped drugs, latest note vs older note), which is the whole point of the pre-summary.
  - Its errors then propagate into both summary types.
- **New-visit summary: clinically usable only as a draft that a clinician fully verifies.**
  - It is strong at not inventing prescriptions and at honouring spoken corrections.
  - It is weak at completeness (vitals, work-up lists) and at template hygiene (placeholders in most outputs).
- **Revisit summary: not usable unattended.** It confuses prior-visit data with today's data: vitals, dates, BP direction and an entire plan copied from the pre-summary.
- A 2B-class local model is below the bar for longitudinal abstraction. Use a larger model for PS. If SU stays on this model, it needs deterministic checks:
  - provenance dates must exist in the source;
  - vitals must equal today's encounter;
  - any drug marked stopped in the source must not appear as current, and placeholder phrases are stripped.
