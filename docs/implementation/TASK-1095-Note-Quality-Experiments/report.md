# TASK-1095 — Note-quality experiments report (Exp A: e4b vs e2b · Exp B: ledger-first)

**Status:** analysis complete — **no decision taken**. **Date:** 2026-10-23. Read-only analysis of one matrix run.

- Run outputs: `/private/tmp/claude-501/-Users-taphuynh-Desktop-igglo-ARCAAI-hope-v2/6fc84c4e-84f6-4a94-867c-51a84aa156e5/scratchpad/t1095-out/` (paths below are relative to it).
- Rig, rubric, ground truth: branch `task-1095-rig`, `scripts/experiments/task-1095/`; ledger-first module: `apps/harness/src/harness/services/note_plan/ledger_first.py` (branch `task-1095-ledger`, merged into the rig branch). Base: dev-2.2 `675e0fa42` (TASK-1094 round 3 included).
- **e2b** = `gemma-4-e2b-it-qat`, **e4b** = `gemma-4-e4b-it-qat`.

## 1. Executive summary

- **Aggregate scores barely move** (0.823–0.854 across all six arms, inside the ±0.03–0.06 spread across inputs). The rubric is regex-based; reading the notes shows several criteria are driven by the **post-pass** or by **rubric false positives**, not by either lever. Do not read the aggregate as a ranking.
- **e4b vs e2b.** e4b writes ~⅓ of the completion tokens (738 vs 2,022 per main call) and finishes a note in 24.9 s vs 35.1 s. It almost never leaks prompt-block names or ledger ids (1/12 notes vs 7/12). It is the only model that wrote the aspirin start in every new-visit arm — and the round-3 drug–dose rail then **removed** it, because the ASR transcript reads "as in 75mg". e4b still inverts palpitations on the regenerate input, and attributes the night breathlessness to the patient's **mother** in 6/6 new-visit notes (e2b 2/6).
- **Ledger-first without denial facts changes very little and adds defects.** The production e2b ledgers contain **no negation facts** and mis-kinded medication facts, so ledger-first renders lines like "Aspirin [S8 E1]." and leaves orphan sentences. Model output is byte-identical to baseline (ledger-first is pure post-processing).
- **Ledger-first + oracle negations is the only arm that fixes denial polarity:** 0.889→0.972 (e2b), 0.931→0.972 (e4b). This is an **upper bound** — the denials were hand-written, not extracted.
- **Three defects are code, not model, and no lever touches them:** `_restore_spoken_results` copies the same-day morning note (incl. its inverted "Palpitations were noted") into the revisit's Investigations Compared because the prequel note's `[S3 E1]` labels collide with the revisit transcript labels — this alone is all 90 complaint-in-investigations hits and 18/41 denial hits (TASK-1094 round 3 attributed it to the model); the drug–dose rail leaves dangling fragments; `_existing_medicines_not_started` produced "Already taking Earlier record (2026-06-20) documented …".

## 2. Method and threats to validity

**Matrix.** {e2b, e4b} × {baseline, ledger_first, ledger_first_plus_negations} × 4 captured note plans × 3 repeats = 72 runs, no errors. Temperature 0, reasoning configured OFF. Each run executes the production `execute_plan` in-process (same calls, merge, post-pass, coverage, one repair), calls straight to LM Studio. e2b loaded at 131k ctx / parallel 4; e4b at 32k ctx / parallel 4 (owner-approved; e4b unloaded afterwards).

| Input | Patient · visit | Notes |
|---|---|---|
| `r2-790095-revisit` | 790095 · revisit (round 2) | ground truth e2 |
| `r3-790096-new-visit` | 790096 · new visit (round 3) | ground truth e1 |
| `r3-790096-new-visit-regen` | 790096 · new visit, full regenerate | Presenting Complaints is preserved clinician text, not scored |
| `r3-790096-revisit` | 790096 · revisit (round 3) | ground truth e2 |

**Threats to validity (most important first):**
1. **n = 4 inputs, effectively two clinical scripts.** Any per-criterion delta rests on one or two sentences.
2. **Temperature 0 → repeats are not variance.** 22/24 cells were byte-identical across repeats; "±" is spread across inputs, not sampling noise.
3. **Ledger-first only post-processes.** Baseline and ledger_first share the same model completion; `plus_negations` does change the prompt (denial rows enter the encounter_ledger block).
4. **Negations are an oracle.** The real e2b fact ledgers (decrypted read-only, owner-approved) held **zero** negation facts for all four encounters; the arm used `ground_truth/oracle_negations.json` (6 denials new visit, 3 revisit).
5. **Ledgers came from e2b in production.** Neither arm re-extracts the ledger with e4b.
6. **The rig skips** the apps/text inbound guardrail, egress, output gate, activity time budget, fallback chain and run records; the regen input ran without the production regenerate temperature floor.
7. **Rubric is regex-approximate.** Verified false positives/negatives: misfiling `plan_in_identifiers` (all 54 hits — the plan instructs those lines); all 90 `complaint_in_investigations` hits are post-pass restorations (§6.1); all 14 hallucination hits are the template's "thyroid/parathyroid" sub-heading echoed back; atorvastatin "started" flags faithful earlier-record wording once split on ";"; all 36 aspirin `new_start_missing` hits are ASR + rail (§4.2); e4b coverage misses on wording ("Tobacco use was stopped", "chest was clear bilaterally"); dialogue_leak's 10-token verbatim check flags correct clinical sentences. **Not measured:** prompt-label leaks, mis-attribution, wrong record dates, dangling fragments.
8. **Hardware.** Latencies are workstation LM Studio numbers; they do not transfer to the GPU estates. e4b's 32k ctx fits one note (~7.7–8.1k prompt + ≤5.6k output) but not four concurrent ones on a shared KV cache — the rig ran sequentially.

## 3. Results

### 3.1 Per arm (all inputs, n = 12 each)

| Model | Variant | Aggregate | Denial | Med status | Dose | Dialogue | Misfiling | Halluc. | Template | Coverage | Wall s | Compl. tok |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| e2b | baseline | 0.823 ± 0.044 | 0.889 | 0.771 | 1.000 | 0.200 | 0.562 | 0.958 | 1.000 | 0.881 | 35.1 | 2,478 |
| e2b | ledger_first | 0.825 ± 0.049 | 0.889 | 0.771 | 1.000 | 0.250 | 0.562 | 0.938 | 1.000 | 0.887 | 41.7* | 2,443 |
| e2b | + negations | 0.832 ± 0.055 | **0.972** | 0.771 | 1.000 | 0.400 | 0.562 | 0.812 | 1.000 | 0.867 | 50.1 | 3,085 |
| e4b | baseline | 0.832 ± 0.033 | 0.931 | 0.771 | 1.000 | 0.250 | 0.562 | 1.000 | 1.000 | 0.842 | 24.9 | 1,214 |
| e4b | ledger_first | 0.837 ± 0.043 | 0.931 | 0.771 | 1.000 | 0.350 | 0.562 | 1.000 | 1.000 | 0.821 | 22.5 | 1,214 |
| e4b | + negations | **0.854 ± 0.050** | **0.972** | 0.688 | 1.000 | 0.600 | 0.562 | 1.000 | 1.000 | 0.848 | 27.4 | 1,447 |

\* Model output identical to baseline; extra wall time is load/timing noise. Constant across arms: dose_binding 1.000 (round-3 rail holds), template 1.000, misfiling 0.562 (post-pass + rubric false positives).

### 3.2 Per input (aggregate · denial · med · dialogue · halluc. · coverage)

| Input | Model | Baseline | Ledger-first | + negations |
|---|---|---|---|---|
| r2-790095-revisit | e2b | 0.843 · 1.00 · 1.00 · 0.13 · 1.00 · 0.83 | 0.855 · 1.00 · 1.00 · 0.20 · 1.00 · 0.87 | 0.825 · 1.00 · 1.00 · 0.20 · 0.75 · 0.87 |
| | e4b | 0.815 · 1.00 · 0.75 · 0.20 · 1.00 · 0.87 | 0.808 · 1.00 · 0.75 · 0.20 · 1.00 · 0.83 | 0.815 · 1.00 · 0.75 · 0.20 · 1.00 · 0.87 |
| r3-790096-new-visit | e2b | 0.860 · 0.83 · 0.67 · 0.40 · 1.00 · 0.93 | 0.876 · 0.83 · 0.67 · 0.60 · 1.00 · 0.93 | 0.881 · 1.00 · 0.67 · 0.40 · 1.00 · 0.89 |
| | e4b | 0.885 · 1.00 · 0.67 · 0.60 · 1.00 · 0.82 | 0.901 · 1.00 · 0.67 · 0.80 · 1.00 · 0.82 | **0.923** · 1.00 · 0.67 · 1.00 · 1.00 · 0.85 |
| r3-790096-new-visit-regen | e2b | 0.826 · 0.83 · 0.67 · 0.27 · 0.83 · 0.90 | 0.814 · 0.83 · 0.67 · 0.20 · 0.75 · 0.93 | 0.873 · 1.00 · 0.67 · 0.60 · 0.75 · 0.93 |
| | e4b | 0.826 · 0.83 · 0.67 · 0.20 · 1.00 · 0.82 | 0.842 · 0.83 · 0.67 · 0.40 · 1.00 · 0.82 | 0.876 · 1.00 · **0.33** · 1.00 · 1.00 · 0.89 |
| r3-790096-revisit | e2b | 0.761 · 0.89 · 0.75 · 0.00 · 1.00 · 0.87 | 0.754 · 0.89 · 0.75 · 0.00 · 1.00 · 0.83 | 0.749 · 0.89 · 0.75 · 0.40 · 0.75 · 0.78 |
| | e4b | 0.801 · 0.89 · 1.00 · 0.00 · 1.00 · 0.87 | 0.794 · 0.89 · 1.00 · 0.00 · 1.00 · 0.83 | 0.803 · 0.89 · 1.00 · 0.20 · 1.00 · 0.78 |

Misfiling is 0.25 (r2-revisit), 0.00 (r3-revisit) and 1.00 (both new-visit inputs) in **every** cell.

## 4. Qualitative comparison (verified against the notes)

### 4.1 Denial polarity
The patient denies palpitations (S5: "Palpitations? No.").

| Where | e2b | e4b |
|---|---|---|
| new visit, baseline | **Inverted:** "He also reported occasional palpitations [S5 E1]…" — the 2025-11-14 record merged into today and cited to the denial line | Not inverted (denial omitted); "without radiation to the arm or associated sweating or fainting" |
| regen, baseline | **Inverted:** "Occasional palpitations were noted ()." | **Inverted:** "Palpitations were also noted," |
| new visit, + negations | Fixed: "Denies palpitations [S5 E1]." | "Denies sweating / fainting / palpitations / chest pain at rest and at night / orthopnoea" |
| both revisits, all arms | "Palpitations were noted ." in Investigations Compared | **Byte-identical** in both models — post-pass restoration (§6.1) |

### 4.2 Medication status
- **Aspirin start.** ASR wrote "I am also starting **as in 75mg** once daily after food". e4b inferred aspirin and wrote the start in every new-visit/regen arm ("The patient was started on Aspirin 75mg once daily after food"); the round-3 drug–dose rail removed each one and raised a safety gap ("states aspirin with a dose (75 mg) that no source line states for aspirin"). e2b wrote it only once (also removed) and once mis-bound it ("starting **Metformin** as in 75mg", removed). All 36 `new_start_missing` hits are ASR + rail, not a lever outcome.
- **Atorvastatin "started".** e4b r2-revisit: faithful earlier-record wording ("Earlier record (2026-06-20): … Atorvastatin 10 mg at night started.") — rubric false positive. e2b r3-revisit: "The previous plan included … Atorvastatin 10 mg at night started." — real minor defect. e2b + negations leaks block names "(from previous_visits and same_day_prequel)".
- **e4b + negations 0.333 on regen:** (a) aspirin start removed by the rail (constant); (b) e4b quoted the 2026-06-20 record verbatim, the rubric's ";" split cut it from its "Earlier record" lead. The real defect is the **citation** (a record fact cited to today's S6), not the status — a rubric artefact, not a regression.
- **Amlodipine:** no "Already taking" rewrite in any of the 72 notes; every start rendered as started.
- **Ledger-first on aspirin:** ledger fact `E1-F18 medication:aspirin_safe` has no status/dose → renders bare "Aspirin [S8 E1]." and leaves orphan "Take it after breakfast [S8 E1]." under the allergy line. With a status-less fact, ledger-first would **delete a correct "started" sentence**.

### 4.3 Dialogue leak
- Real leaks identical in both models (post-pass restored): "It took some time at the lab but it is done. Good." (`_restore_spoken_results`); "Please cut down on sweets and rice…", "Tell us if it continues [S7 E1]." (`_restore_today_lines` from raw-speech ledger plan rows E1-F11/E1-F18). This is why r3-revisit dialogue is 0.00 for both.
- e2b-specific: ledger ids in text "(S5, S6 E1-F7 dose_change)"; verbatim "milligrams twice a day" sentences. e4b: mostly the safety-net sentence copied faithfully.
- Ledger-first's dialogue "gain" is templated medication lines replacing verbatim ones — **not** a reduction in conversational text.

### 4.4 Hallucination and unscored errors
All hallucination hits are e2b echoing the template's "thyroid/parathyroid" heading. No invented drug, value, result or doctor name in any arm.

| Unscored error | e2b | e4b |
|---|---|---|
| Prompt block / ledger labels in note ("PREVIOUS CASE NOTES SUMMARY", "(previous_visits)", "E1-F7 dose_change") | 7/12 | 1/12 |
| Night breathlessness attributed to the **mother** (ASR ambiguous) | 2/6 new-visit | **6/6** |
| Earlier-record sentence mis-dated / cited to today | present | present |
| Unsupported filler ("Consent for testing … was implied") | 0 | 1 |

### 4.5 Coverage
e2b 0.881 vs e4b 0.842 overstates the gap: 3 of 5 e4b misses on the new visit are rubric false negatives; real misses are HbA1c order + aspirin start (e4b) and orthopnoea + aspirin start (e2b). Both miss "no black stools / bleeding gums" and "cardiology tablets before test" on revisits (negation arm adds the former). Ledger-first slightly lowers revisit coverage by deleting "Aspirin and atorvastatin were continued as before" (ledger facts carry no "continued").

### 4.6 Misfiling
Investigations Compared complaint lines on every revisit run are byte-identical across e2b and e4b. Reproduced offline: `postpass._restore_spoken_results` on the captured `r3-790096-revisit` plan with empty sections writes exactly this paragraph (§6.1).

## 5. Latency, tokens, footprint

| Per main call (n = 36 each) | e2b | e4b |
|---|---|---|
| Prompt tokens | 7,665 | 7,665 |
| Completion tokens | 2,022 | 738 |
| Hidden reasoning chars (reasoning configured OFF) | **≈4,900 every call** | **0** |
| Visible note length (chars) | 3,588 | 3,242 |
| Latency | 31.3 s | 14.0 s |
| Throughput (tok/s incl. prefill) | 67 | 53 |
| Runs needing the repair call | 36/36 | 27/36 |

- e2b emits ~1.2k tokens of hidden reasoning per call even with reasoning off (~60% of its output) — matches the TASK-1069 "reasoning none leaks" observation. Visible notes are similar length; e4b decodes ~20% slower but writes ~2.7× fewer tokens and skips the repair on the clean new visit.
- Footprint: weights 4.34 GB vs 6.15 GB (+1.8 GB) before KV. ~14k tokens of KV per note → e4b at 32k ctx holds ~2 concurrent notes, not 4. Dev (2× RTX 2000 Ada 16 GB, time-sliced, no memory isolation): must fit beside whatever shares LM Studio's card. Prod (single A6000 48 GB, sm_86, no FP8): ample headroom. Re-measure latency on both GPU estates.

## 6. Findings beyond the two levers

1. **Post-pass label collision (§6.1).** `coverage._source_texts(plan)` maps the same-day prequel note's sentences under labels `S3/S4/S5` alongside this encounter's transcript lines with the same labels; `_restore_spoken_results` / `_restore_spoken_orders` then restore the morning note's complaint paragraph (with its inverted "Palpitations were noted") into Investigations Compared (and Plan of Care if empty). Accounts for all 90 complaint-in-investigations hits, 18/41 denial hits and part of the revisit dialogue leak. Deterministic, unit-testable, no model change.
2. **`_existing_medicines_not_started`** rewrote an earlier-record sentence: "Already taking Earlier record (2026-06-20) documented …" — the record guard does not recognise "Earlier record (date) documented" without a colon. 1/72 notes.
3. **The e2b fact ledger is the weak input.** No negation facts; mis-kinded rows: `E1-F18 medication: Aspirin safe with my other tablets…` (start absent), `E1-F6 allergy: No stomach upset.`, `E1-F8 medication: Did you take the aspirin this morning? Yes…`, raw-speech plan rows. Ledger-first can be no better than these; restorers also copy the raw-speech plan rows into the note.
4. **Drug–dose rail fragments:** "As it is safe with Metformin and Atorvastatin [S8 E1]." / "Which the clinician confirmed is safe with Metformin and Atorvastatin [S8 E1]; …" — removal correct, leftover clause not.
5. **Rig gap:** per-call records lack raw model text; storing it would make the model-vs-post-pass split cheap next time.

## 7. Options for the owner (no decision taken)

| Option | Benefit (from data) | Cost | Risk | What de-risks it |
|---|---|---|---|---|
| **(a) e4b as note model, nothing else** | ~30% faster, ~2.7× fewer tokens, no hidden-reasoning leak, label leaks 7/12→1/12, repair skipped on clean input, infers aspirin start from garbled ASR, new-visit denial 1.00 vs 0.83 (one input) | +1.8 GB weights + KV; dev GPU budget check; per-tenant agent republish | New error shapes (mother/patient 6/6, filler); 4 inputs at temp 0; concurrency at 32k untested; does not fix §6.1/§6.2 or the regen inversion | ≥6–10 scripted consultations (other departments, more denials, garbled drug names); temp 0.2–0.3 × ≥5 repeats; measure on dev + prod GPUs at production ctx/concurrency; fix rubric FPs/FNs first |
| **(b) Ledger-first + negation facts plumbed + better ledger extraction** | With perfect denials: denial polarity 0.972 both models; one canonical line per medication | Extractor prompt/schema change (emit `negation`, correct medication kind/status), carry negations into the ledger block (`TODAY_FACT_KINDS`), productionise behind a setting, fix orphans | Moves the single point of failure to the ledger extractor (currently e2b, currently weak) | Re-extract the 4 ledgers with e4b (and e2b + negation-aware prompt), re-run the matrix without the oracle; score ledger rows directly against `script.json` |
| **(c) e4b for ledger (and maybe note) + ledger-first** | Only arm reaching 1.00 denial/dialogue/hallucination on an input (new-visit e4b + negations, 0.923) — with oracle denials and e2b-quality medication facts | (a) + (b); GPU load roughly doubles if e4b does both | Compounded unknowns; 0.923 is one input | The (b) experiment with an e4b-extracted ledger under both note models |
| **(d) Fix the post-pass defects first (model-independent)** | Removes all 90 complaint-in-investigations hits, 18/41 denial hits and restored raw dialogue on **both** models — the largest single gain in this data | Harness post-pass lane: §6.1 (stop keying prequel citations as this encounter's labels / exclude prequel text from spoken restorers), §6.2 record guard, §6.4 orphan clause, keep raw-speech ledger plan rows out of today-line restorer | Low; needs regression tests on the TASK-1094 inputs | Re-run this matrix after: misfiling and revisit denial should reach ≈1.00 on both models, giving a clean baseline for (a)–(c) |

**Not to change silently:** the drug–dose rail removing "aspirin 75 mg" read off "as in 75mg" is a deliberate safety posture and already surfaces as a check-before-signing gap; changing it needs better ASR on drug names or an owner decision.
