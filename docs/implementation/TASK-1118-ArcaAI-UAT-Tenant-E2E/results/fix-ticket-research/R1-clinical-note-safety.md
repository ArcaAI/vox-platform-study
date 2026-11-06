# R1 Clinical note safety: research digest (2026-11-02)

## Summary
Evidence was gathered via web search snippets; no page was opened in full. No source directly tests a 2B-class model on provenance or negation. Practices marked (inference) are engineering judgement, not a published finding. Most scribe-error literature is vendor-affiliated.

## 1. Provenance, temporal labelling, copy-forward
- Tag every input span with source (today's transcript / prior record) and date; require each output sentence to carry a span ID, reject unattributed sentences. Sentence-level traceability is benchmarked (TracSum, EMNLP 2025-11, medical abstracts only): https://underline.io/lecture/129795-tracsum-a-new-benchmark-for-aspect-based-summarization-with-sentence-level-traceability-in-medical-domain
- Verify attribution mechanically (post-hoc span check) rather than trusting model self-citation; ClinTrace reports >92% text F1 on radiology, 88% on dialogue (arXiv, 2026-01, preprint, not real EHR): https://arxiv.org/html/2601.16397v2
- Click-to-inspect UI: each summary sentence links to its source sentence. One formative study, 46 interactions, synthetic charts, preprint: https://preprints.jmir.org/preprint/95644
- Prior-record content goes in a separate section labelled "Prior record (date)", never merged into HPI/Plan. Rationale: AI notes feed copy-forward and downstream coding/AI, so one error propagates (JMIR Med Inform letter, 2026): https://medinform.jmir.org/2026/1/e103162
- Weak: no study measures per-fact provenance accuracy against clinicians on real records.

## 2. Medication status
- Extract medications as structured records {drug, status: current|stopped|planned|patient-reported, source, date}; compose prose only from records (inference).
- Prior-record plans may not appear as current orders unless today's transcript restates them. Make this an acceptance test with seeded stopped drugs (inference).
- Evidence for severity: med/allergy errors are the headline failure class in scribe audits; Mayo Clinic Proceedings Digital Health figure was only seen second-hand. Entity swaps (metoprolol/metformin) and dose errors: https://www.jmir.org/2025//e64993 (Biro et al., JMIR 2025, error categories omission/addition/wrong output).
- Weak: no source found on small models specifically failing discontinued-drug status.

## 3. Question vs finding; negation
- Add a "speech act" label per utterance (patient denies / clinician asks / patient affirms / clinician states) before extraction; only affirmed or stated items become findings (inference).
- Seed regression cases of negation and question-as-finding. Negation was reported at 56 of 185 hallucinations (30%) in Asgari et al. (secondhand figure, unverified): https://www.beri.net/article/nhs-ai-scribes-negation-drop-clinician-review-field-reconciliation
- Primary paper: https://pmc.ncbi.nlm.nih.gov/articles/12075489/ (npj Digit Med, 2025-05-13, authors are employees of a scribe vendor).
- Weak: nothing found on negation rates by model size.

## 4. Wrong-patient contamination and prompt injection
- Treat transcript and prior record as untrusted data. Spotlighting (delimit, datamark, or encode): attack success fell from >50% to <2% with negligible task loss (Microsoft, arXiv 2024-03): https://arxiv.org/html/2403.14720v1
- Defence in depth: OWASP lists LLM01 prompt injection (direct and indirect) as top risk in 2025. Official page not retrieved; secondary summary: https://docs.bytehide.com/products/radar/sast/owasp/llm01-2025
- Clinical evidence: MPIB benchmark of direct and retrieval injection in clinical workflows (arXiv 2026-02, preprint, 9,697 instances): https://arxiv.org/abs/2602.06268?context=cs. Nature Communications 2025-10-09 shows medical LLMs are vulnerable to adversarial prompts (not note-specific): https://ersearch2.cvtisr.sk/vufind/SummonRecord/FETCH-LOGICAL-c438t-a90e76b1b14d2af3cad519c782aa84345d5e52749bf2593f7c1e078b3f40fdd03?lng=de
- Wrong-patient: assert one patient/encounter ID per prompt and drop any prior-record span whose patient ID differs; add a cross-patient fixture test (inference; no clinical source found).
- Output must have no tool access and be schema-validated, so injection can only alter text, not act (inference).

## 5. Evaluation
- Per-sentence review labelling hallucination and omission, severity Major (could change diagnosis/management) vs minor: CREOLA, 12,999 sentences, 1.47% hallucination, 3.45% omission, 44% of omissions Major (npj Digit Med, 2025-05-13): https://pmc.ncbi.nlm.nih.gov/articles/12075489/
- Quality rubric: modified PDQI-9 plus binary hallucination flag (Palm et al., Frontiers AI, 2025-10, Suki-affiliated, so favourable framing): https://www.ncbi.nlm.nih.gov/pmc/articles/PMC12586549/
- Error categories omission/addition/wrong output/irrelevant; omissions most frequent and hardest to spot: https://www.jmir.org/2025//e64993
- Governance: Joint Commission + CHAI guidance 2025-09-17 (voluntary): monitoring, safety-event reporting, risk assessment. Seen only via law-firm summary: https://www.fenwick.com/insights/publications/joint-commission-and-chai-release-guidance-on-responsible-use-of-ai-in-healthcare
- Release gate suggestion (inference, no published threshold found): zero uncorrected Major errors in a frozen set that includes the 17 hand-reviewed notes plus seeded negation/stopped-drug/wrong-patient/injection cases; recall and Major-error rate tracked per release. PDQI-9 and SaferDx were not verified here (SaferDx not searched).

## 6. Small local models, map-reduce
- Evidence for small models is thin: 7B with chunk-and-select approached a 175B model on long-record summarization (authors' own claim, arXiv 2024-11): https://arxiv.org/pdf/2411.08586
- Offline two-stage retrieve-then-generate with a sub-7B model for ED chart summaries (arXiv 2025-10): https://www.arxiv.org/pdf/2510.06263
- Extract-then-compose: small model extracts structured fields per chunk, a deterministic or second pass composes. Only anecdotal support found; no controlled comparison against single-pass.
- Practice: a 2B model cannot be assumed acceptable. Measure on the frozen set; if Major errors persist, move to a larger local model for the compose stage (inference).

## 7. Demographics
- Pass age and sex as structured fields from the record, never inferred from the transcript; omit the field if unknown. Models given no demographic default to a majority group (young, female skew) in underspecified health questions (EMNLP Findings 2024): https://arxiv.org/pdf/2403.04858
- Counterfactual test: vary sex/age and assert note content is unchanged (Mistral MedQA audit showed accuracy stable, delta <0.04; multiple-choice, not free text): https://publications.aston.ac.uk/id/eprint/48588
- Do not let demographics license added content (e.g. sex-specific history never discussed) (inference).
