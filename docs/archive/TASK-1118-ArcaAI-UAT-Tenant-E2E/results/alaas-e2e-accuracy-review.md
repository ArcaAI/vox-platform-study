# TASK-1118 — Clinical accuracy review of the ALaaSv3 voiced e2e notes (live ASR → gemma-4-e2b)

## Summary
- **None of the 9 notes can be used as written.** Mean recall is 0.29 on the facts the streamed script could supply, and the mean score is 1.2/5. 7 notes score 1 (unsafe) and 2 score 2. For comparison, the text-input new-visit summary (SU-3) had recall 0.76.
- **13 critical errors.** Worst cases: ORTH S2-E2 (vitamin D "6 000 IU × 5 more doses", the plan says "left knee KL grade 2", a made-up drug "lumstelax"), HEME S1 (denied bone pain, lump and headache written as present; oral iron shown as current), and GEN S2-E1 ("Continue Glimepiride 2 mg", a drug stopped for hypoglycaemia).
- **ASR causes most critical errors (a = 7/13).** The abstractor causes 4/13, mostly by turning a denied symptom or a question into a positive finding (b). Old prior-note plans that bring back stopped drugs cause 2/13 (d). No critical error came from a date label alone (c), but there are 14 minor ones.
- The worst omissions are just as dangerous as the errors. The GEN revisit drops the only drug change (telmisartan 40 → 80 mg). The HEME revisit drops the H. pylori result and its eradication regimen. No note includes the day's spoken vitals, and the revisits fall back on the stale input vitals instead.
- Next step: fix ASR (Malayalam drift, numbers, drug names) before tuning the abstractor. Then add a drug-status guard, so that a drug marked stopped in a prior note is never written as "Continue". Also add a guard so that a question is never written as a finding.

## Method
- Same method as `results/accuracy-review.md` §Method: recall is scored 1 / 0.5 / 0 per ground-truth must-include fact, CRITICAL vs MINOR as defined there, and the score is 5 as-is, 3 after edits, 1 unsafe (2 = needs a substantial rewrite).
- **Source of truth.** The script for the encounters that were actually streamed, plus the inputs sent at open (previous notes N01–N08, vitals, investigations). Notes were never scored against the ASR text.
  - S1 streamed only `encounters_new_visit[0]` (the history). Must-include facts that need the exam, X-ray or plan encounters are **N/A**. The recall column shows achievable/total, and the raw value over all facts is given in each case.
  - S2-E1 is scored on the revisit facts in `encounters_revisit[0]`. S2-E2 is scored on all `revisit_must_include` facts (E1 + E2).
- **Cause codes:**
  - (a) the ASR error is in the transcript and carried into the note;
  - (b) abstractor invention or misattribution;
  - (c) wrong date or provenance label;
  - (d) prior-note or input content written as today's.
- All encounters ran on 2026-11-02, so a revisit cannot be checked for its "6 weeks later" dates. The input vitals and labs (dated around 2026-11-02 and 2026-10-28) were re-sent at every revisit open.
- **Recap frames.** HEME and ORTH S2 used a new regNo, so S2-E1 is encounter 1 and the recap appears only at E2 open. GEN used one patient: S2-E1 is encounter 2, S2-E2 is encounter 3, and the recap of encounter 1 is stored with S2-E1.
- The automated keyword recall in `report.json` (for example ORTH S2-E2 = 0.58) is much higher than this review's. Do not use it as an accuracy measure.

## Scores
| Dept | Note | Recall (achievable) | Raw | #crit | #minor | Score | Dominant cause |
|---|---|---|---|---|---|---|---|
| GEN | S1 | 0.50 (10/15) | 0.33 | 0 | 4 | 2 | omission; d |
| GEN | S2-E1 (enc 2) | 0.30 (5/11) | — | 2 | 10 | 1 | d (crit), a (minor) |
| GEN | S2-E2 (enc 3) | 0.32 (11/11) | 0.32 | 1 | 10 | 1 | a |
| HEME | S1 | 0.25 (8/14) | 0.14 | 3 | 7 | 1 | a |
| HEME | S2-E1 | 0.07 (7/12) | — | 2 | 8 | 1 | b |
| HEME | S2-E2 | 0.21 (12/12) | 0.21 | 1 | 9 | 1 | a |
| ORTH | S1 | 0.42 (6/15) | 0.17 | 1 | 6 | 1 | d |
| ORTH | S2-E1 | 0.36 (7/12) | — | 0 | 7 | 2 | a |
| ORTH | S2-E2 | 0.21 (12/12) | 0.21 | 3 | 7 | 1 | a |

- **Critical errors by cause:** a 7, b 4, c 0, d 2 (13 in total).
- **Minor errors by cause:** a 27, b 13, c 14, d 14 (68 in total).
- **Must-not traps hit:**
  - GEN: glimepiride shown as active (S2-E1).
  - HEME: oral iron shown as current (S1).
  - ORTH: weight "75 4" given as the current weight instead of 72.5 (S2-E1 and S2-E2).
- **Format problems found in all 9 notes:**
  - **Demographics:** no note has the name, age or sex, although all three were sent at open. HEME and ORTH write "Patient Details: Not discussed" or "not explicitly provided beyond metadata"; GEN has no Patient Details heading.
  - **Placeholders:**
    - "Not discussed" for Examination or Vitals in GEN S1, HEME S1 and ORTH S1, even though vitals were supplied;
    - "Prepared By & Signatories: Not specified / Not discussed" in HEME S2-E1 and S2-E2.
  - **Malayalam script:** GEN S2-E1 and GEN S2-E2 ("എം. പഗ്ലിഫ്ലാസിൻ" for empagliflozin), the HEME recap ("forty-ന്റെ നിന്റെ 40-") and the GEN encounter-2 recap.
  - **"Today's Recorded Facts":** this code-compiled block copies raw ASR questions as medication facts ("Any drowsiness or gidden is from the pregabulin").

## GEN — Mohanan, T2DM with painful neuropathy (one patient across S1 and S2)

**S1 (recall 0.50, score 2).**
- **Present:**
  - the drug list and the T2DM/HTN/dyslipidaemia years (from prior notes, labelled);
  - the full lab panel (from the input).
- **Missing:**
  - polyuria, nocturia ×3 and polydipsia;
  - the 4 kg weight loss;
  - blurred vision and the missed July eye review;
  - the 6–7/10 night pain;
  - right side worse;
  - fatigue duration.
- **Partly present:** vitals appear only inside Past History.
- **MINOR:**
  - "Earlier record (2026-05-05): On examination on 2026-11-02, BP was 138/86…" — the input vitals are filed under a 6-month-old note (c).
  - "come to the couch and remove the socks to the other side" (a).
  - The Plan of Care repeats old plans: "Review in 5-6 weeks… pneumococcal vaccine advised for next visit" (d).
  - The Current Diagnosis is the 2026-05-05 list, with no neuropathy (d).
- The pre-summary (not scored) says "Continue Metformin 1000 mg BD and Glimepiride 2 mg OD". This error surfaces in S2-E1.

**S2-E1 = encounter 2 (recall 0.30, score 1).**
- **Present:** itching for 3 days in mid-November (0.5), sleepiness that resolved (0.5, contradicted elsewhere in the note).
- **Missing:**
  - "no hypo, home readings 128/176";
  - the 2026-11-20 ophthalmology result;
  - the 2–3/10 pain score.
- **CRITICAL:**
  - "Earlier record (2026-07-14): Continue Glimepiride 2 mg OD before breakfast" appears in both Treatment Plan and Orders. It is a stopped drug shown as active (d), and the label is wrong too: the 2026-07-14 note stopped it.
  - The recap of encounter 1 says "There is no weight loss, clothes are loose". The patient lost 4 kg; the question "any weight loss?" was turned into a negative (b).
- **MINOR:**
  - Recap: "now about 366kg" (a).
  - "Hypertension (since 2006)" (a; script 2017).
  - "No drowsiness or giddiness from pregabulin in the first week" (b).
  - "Home readings are around 100 and 10" — this is the lowest reading, 110 (b).
  - "burning sensation is last and now only occurs twice at night" (a).
  - "Encounter 1…: Advised to wear closed footwear" — this advice is from the 2026-05-05 note (c).
  - "Earlier record (2026-05-05): Measured vitals on 2026-11-02" (c).
  - "Review in 6 months with repeat fundus and OCT… (2026-11-02)" — January advice re-dated to today (c).
  - "Review in 10 weeks, or earlier if headache persists" (d).
  - Recap: "kidney pain live in a life" (a).

**S2-E2 = encounter 3 (recall 0.32, score 1).**
- **Present:** NCS "confirming diabetic neuropathy" (0.5), "ACR 48mg/gmg" (0.5), "Weight is down from 74 to 72.5" (0.5).
- **Missing:**
  - **the telmisartan increase from 40 to 80 mg OD, the only drug change of the visit.** Telmisartan is also absent from the Current Medications list;
  - BP 132/82 (the nurse's line is missing from the ASR);
  - eGFR 80, K 4.4, A2;
  - the ophthalmology result;
  - itching / no UTI;
  - methylcobalamin.
- **Encounter separation is weak.** Encounter 1 is summarised, encounter 2 survives only as two "Earlier today" lines, and encounter 3 is mixed with 2026-05-05 counselling.
- **CRITICAL:** "Metformin with ten milligram twice daily. [S479 E3]" in Today's Recorded Facts (a). The dose is 1000 mg.
- **MINOR:**
  - "Hypertension (since 2006)" (a).
  - "The patient is not increasing pregabulin" — the doctor's decision is attributed to the patient (b).
  - "Cure daily vomiting or low sugars" (a).
  - "albumin, U, R, and pressure creatinine and potassium in two weeks" (a).
  - "Keep the same diet and walking by the end of March" (b).
  - "Earlier record (2026-05-05): Measured vitals: BP 138/86" (c).
  - The unlabelled 2026-05-05 counselling is written as today's orders (d).
  - "about three out of ten at night" (b).
  - Encounter-1 citation "[S410-S432]" (c).
  - "M. Paglifazin" (a).

## HEME — Anitha Sebastian, new thrombocytopenia → ITP with H. pylori (S2 = new regNo)

**S1 (recall 0.25, score 1).**
- **Present:** gum bleeding on brushing for about 2 weeks, bruising for about 2 weeks.
- **Missing:**
  - **heavy menstrual bleeding** (7 days, clots, 6 pads, night changes);
  - the history of IDA, thalassaemia trait excluded, oral iron intolerance and IV iron in February;
  - dengue in 2024;
  - surgical history;
  - **all input vitals and labs** (there is no Reports section, so platelets of 52 are absent).
- **CRITICAL:**
  - "Patient also reported body pain, new bone pain, a new lump" — the patient said "No bone pain. No lumps"; the ASR gave "New bone pain new lump" (a).
  - "…headache, and blaring of vision" — the ASR correctly gave "no headache and no vision problem" (b). In a patient with platelets of 52 this suggests an intracranial bleed.
  - "Taking the iron tablet a layer [S67 E1]" in Treatment History and Plan of Care. Oral iron was formally stopped for intolerance; "a layer" is the ASR for "earlier" (a).
- **MINOR:**
  - "discoloration on mitral areas and arms" (a; thighs).
  - "No 1 got the ion injection" — reads as a denial of IV iron (a).
  - "Trentonics" (a).
  - "no lavender" (a).
  - The plan says "Refer urgently to the Hemato-Oncology clinic (Dr Sanjay Varma)", but this visit is that clinic (d).
  - The diagnosis "Microcytic hypochromic anaemia (from 2025-12-18)" was superseded (d).
  - The input vitals note "Mild pallor; petechiae on shins" is filed under Treatment History (c).

**S2-E1 (recall 0.07, score 1).**
- **Present:** only old bruises fading and no gum bleeding (0.5).
- **Missing:**
  - Hb 11.2 and platelets 49;
  - the smear;
  - DAT, HIV, HBsAg, HCV, ANA and APS antibodies negative;
  - **H. pylori positive**;
  - the USG (spleen 10.8 cm);
  - papaya leaf juice and methylcobalamin adherence.
- **CRITICAL:**
  - "Mild joint pains and rash on mouth. Weight loss." — the patient answered "None. Weight same."; the ASR has "none same" (b). This points towards SLE or a malignancy.
  - "New bruises have been present for about 6 weeks" — the script says "The new bruises have stopped coming"; the ASR dropped "stopped" (a).
- **MINOR:**
  - "low ferritin (38 ng/mL)" — this is within the reference range (b).
  - The interpretation uses the October Hb of 10.6 as today's (d).
  - "Earlier record (2025-12-18): Measured vitals on 2026-11-02" (c).
  - "Repeat CBC and ferritin after 4 weeks (2025-11-20 plan)" (c).
  - "Avoid intramuscular injections (Today block)" (c).
  - "The patient will try to treat ultrasound, abdomen" (a).
  - Thalassaemia exclusion dated 2025-12-18 instead of 2026-02-05 (c).
  - Recap: "December liver enzyme", "cells, cells 0.5 5, 6" (a).

**S2-E2 (recall 0.21, score 1).**
- **Present:** exam (0.5: no fresh bruises, no lymph nodes, no spleen), tranexamic acid (0.5), "Review in 4 weeks with CBC" (0.5).
- **Missing:**
  - **the H. pylori eradication regimen** (pantoprazole 40 BD, amoxicillin 1 g BD, clarithromycin 500 BD for 14 days);
  - methylcobalamin completion;
  - all E1 results;
  - "no steroids, IVIG or eltrombopag".
- **Encounter separation:** E1 is reduced to three junk lines.
- **CRITICAL:** "Come immediately if platelets fall below 30,000,000 or any bleeding on the wall" — the threshold is off by 1000× (a).
- **MINOR:**
  - "BP, 120/7" (a).
  - "Recent vital signs showed mild pallor and petechiae on shins" — the doctor said "no petechiae today" (d).
  - The 2026-10-30 complaints are written as Presenting Complaints (d).
  - "Liver enzymes were noted on December 2026" (a).
  - "Ultrasound and abdomen treatment was planned" (a).
  - "the patient does not start them unless needed" (b).
  - The heavy-menstrual-bleeding history from prior notes is cited as "[S3 E1]" (c).
  - "Whether to start a platelet-raising drug" — no decision is given (b).
  - "Review in 4 weeks with CBC if platelets fall below…" — written as a conditional (b).

## ORTH — Suresh Kurup, right knee OA KL3 (S2 = new regNo)

**S1 (recall 0.42, score 1).**
- **Present:** right medial knee pain for 4 months from July (1).
- **Partly present:** stairs, stiffness and evening puffiness (0.5); Dolo (0.5); comorbidities and drugs (0.5; HbA1c 8.1 is absent, duloxetine garbled).
- **Missing:**
  - walking 300 m;
  - pain 6/10 and 2/10;
  - grinding;
  - mother's bilateral knee surgery;
  - all input labs and vitals.
- **CRITICAL:** "Earlier record (2026-04-17): Continue tab pregabalin 75 mg BD… (from previous encounter)". Pregabalin was stopped on 2026-09-18 for pedal oedema, and the patient said so today (d).
- **MINOR:**
  - "Pain is also present in the back, and it loosens after sitting" — the patient said the knee pain is distinct from his back pain and that it loosens after the first few steps (b).
  - "apply this to the aortic valve" for Volini spray (a).
  - "Dulox 16th 30 once a day" (a).
  - The 04-17 lumbosacral X-ray is listed under Investigations Ordered (d).
  - "Review Date: Earlier record: 2026-11-02" (c).
  - The 10-30 NSAID advice is labelled 2026-04-17 (c).

**S2-E1 (recall 0.36, score 2).**
- **Present:** pain 6 → "3.5" (0.5), "walking distance is good" (0.5), HbA1c after 3 months (1).
- **Missing:**
  - 1 km walking and the stairs;
  - weight 72.5;
  - **Zerodol-P self-medication and the advice against it**;
  - calcium 9.2, phosphorus 3.4, ALP 98, CRP 2.1.
- **MINOR:**
  - "Weight 75 4" (a).
  - "sometimes fever" — the patient said "No fever" (a).
  - "Calcium: take 1 tablet of P5 now only when needed maybe 2 times a week" — the Zerodol-P and paracetamol schedule is merged into calcium (b).
  - "core strengthening exercises", from the old back physiotherapy (d).
  - "3.5 out of 10" (a).
  - The input CRP of 6.4 is shown, while the 2.1 spoken today is not (d).
  - Recap: "start blood sugar to 1.5 30 or 20 after the new M M.S" (a).

**S2-E2 (recall 0.21, score 1).**
- **Present:** flexion 125, mild medial joint line tenderness, no effusion (0.5); "next review in 3 months" (0.5, contradicted by "3 weeks").
- **Missing:**
  - Zerodol-P;
  - the normal bone profile and CRP;
  - the diclofenac gel plan;
  - the 68 kg target;
  - the physician HbA1c.
- **CRITICAL:**
  - "Vitamin D6 000 IU weekly for 5 more doses" — the plan is 60,000 IU with 2 doses left (a).
  - "Stop tab lumstelax 6.5 mg, 650, 650, all three tablets a day continued for 4 weeks then as needed" — the drug name is made up, and it reads as scheduled paracetamol continuing when it should stop (a).
  - "Review of left knee KL grade 2 in 3 weeks… pain reduced to 6/10" — wrong side, wrong grade, wrong interval and wrong pain score (b).
- **MINOR:**
  - "Right knee range of motion extension is 15 degrees" (a; it is 0).
  - "Weight 75 4" (a).
  - "Increase metformin to 1000 mg BD", from the 10-30 note (d).
  - "hip movements are stable" (b).
  - "Add the 3" (a).
  - Input CRP 6.4 (d).
  - "3.5 out of 10 on a bad day" (b).

## ASR quality (S1 transcripts; whisper ml-en, Indian-English `say` voices)
The coarse word-fidelity scores were GEN 0.80, HEME 0.80 and ORTH 0.85. The ASR fails on exactly the tokens that matter: numbers, drug names and doses. It also drifts into Malayalam script mid-sentence and invents speaker labels ("Dr. Malcolm Bell:", "Dr. Kyle Klarich:", "Dr. Sharonne Hayes:").

| Dept | Script | ASR |
|---|---|---|
| GEN | "lost about six kilo, no no, four kilo only. 78 to 74" | "abouts 366kg. 366kg… only 6kg, only 7.5kg 178 70 to 70 178 to 75" |
| GEN | "Metformin one thousand, morning and night. Sitagliptin" | "Tommy, 10,000 1.5 മോൾ kommen 1000 morning and night cyto-glipid cyto glyptin" |
| GEN | "Telmisartan how much? — Forty" | "Tell me, Sergeant, how much? 40, 40, 40 I think Yes 140" |
| GEN | "Pressure since 2017" | "Pressure since 2,000 2006 Seventeen 17" |
| GEN | "Fasting one sixty, one seventy. After food, around two twenty" | "60 once after right of So the risk of around 2 around to 20 around 220" |
| HEME | "platelets went to forty thousand… one sixty-eight thousand. Now fifty-two" | "the 6122.5 000-40,000-ൽ 000.000 … even in June TSH 000 now of 150, 150, 150" |
| HEME | "No bone pain. No lumps." | "New bone pain new lump" |
| HEME | "aspirin, ibuprofen, diclofenac… only paracetamol… tranexamic tablet" | "any as any aspect?… Dick Love Ponac… only carcinoma say to Maul… Trentonics, the Trenton" |
| HEME | "in February I got the iron injection" | "February, no Juan Gotti 1 got the ion injection" |
| HEME | "Gallbladder removal in 2023… two caesareans, 2012 and 2016" | "goal bladder removal surgery 20 000,000.000 3 by laparous coupe… 2020… 2016" |
| ORTH | "Dolo 650 once or twice a day… a spray, Volini" | "Dolos… or twice a day Only 7.5 some relief to apply this to the aortic valve" |
| ORTH | "pregabalin… Now I take duloxetine thirty once a day" | "gave trigable in… Now I take Dulox it's a team 30 16:30 once a day 16th 30" |
| ORTH | "sugar since 2023… 1000 twice a day… telmisartan 40" | "sugars 20, 20, 20 20, 23… 1-1000 twice a day pressure or Treasure… Tell me 140" |
| ORTH | "HbA1c 8.1… Atorvastatin 20 at night" | "8.5 0.1… വൻ.1… cholesterol October Dr. Malcolm Bell: That in 20… 10-20 at night" |
| ORTH | "seventy-six kilos a year back. Now seventy-four" | "around 6.5 76,000 000kg… Now 75 4.5… 4kg today" |

## Verdict
- **The live path is much worse than the text path.** Recall falls from 0.76 to 0.29.
- **Most of that loss comes from the ASR.** It is the main cause of the wrong numbers, wrong drug names and doses, and the reversed negatives.
- **The abstractor adds two failures of its own:**
  - it writes a question or a denied symptom as a finding;
  - it brings back old prior-note plans, including stopped drugs (glimepiride, pregabalin).
- **Inputs already sent at open are ignored or misfiled.** No note puts the input vitals or labs in today's examination or reports sections.

Per-case detail: `results/alaas-e2e-accuracy-review.json`.
