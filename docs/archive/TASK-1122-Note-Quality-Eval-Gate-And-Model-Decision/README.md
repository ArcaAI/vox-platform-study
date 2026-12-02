# TASK-1122 — Note quality eval gate, abstractor guards, and the model decision

| Field | Value |
|---|---|
| Status | Review |
| Type | feature + decision |
| Tier | Major. Risk flags: PHI in cases (synthetic only here), model selection is a configuration tier; crosses `apps/harness`, `packages/applications` |
| Priority | P1. Without a repeatable score, no fix or model change can be judged, and each TASK-1118 review was one run by hand. The denial guard is the largest code-fixable share left after TASK-1119 |
| Repos | hope-v2 `dev-2.3`. `hope-v2-deployment` `main` only if the owner approves a model change |
| Source | TASK-1118 findings F-21, F-28, F-41 (abstractor 8) |
| Related | TASK-1095 (Review; e4b experiment), TASK-1097 (Pending), TASK-1119, TASK-1121, TASK-1123 (NER assertion), TASK-1124 (ASR), TASK-1125 (speakers), TASK-1129, TASK-1130 (capacity), TASK-1069, TASK-1113 |
| Depends on | TASK-1119 for the stopped-drug register. Set and scorer can start now. The model comparison runs after TASK-1119 and TASK-1124 land, or it measures known bugs |

## Summary
- The only text model loaded, `lms-gemma-4-e2b-it-qat`, gives hand-reviewed recall of 0.45 on live notes and 0.37 on pre-summaries. There is no repeatable way to score a release, and the existing gate cannot see these errors.
- We will freeze a labelled set, score it with hard counts plus clinician-adjudicated recall, add guards for denied symptoms, dropped key changes and stopped drugs in pre-summaries, then let the owner decide the model with measured numbers.
- **A pass means a release may go to clinician-reviewed draft use. It never means a note can be signed without review.**
- The TASK-1118 "hand review" behind every recall and critical count here was done by AI reviewers, not a clinician. No label is clinically validated until OD-3 is done.
- Status: built on branch `task-1122`, in Review. OD-1 to OD-4 applied as their recommended defaults. Model comparison, live re-stream and clinician reads are NOT RUN. Baseline below is on saved outputs that predate TASK-1119.

## Findings covered
| ID | Sev | Finding text | Evidence |
|---|---|---|---|
| F-21 | **Critical (clinical safety)** | Independent review of 36 outputs (results/accuracy-review.md): pre-summary PS-3 mean recall 0.37, mean score 1.64/5, 10 critical errors (stopped drugs listed as current, invented "today" events, allergy intolerance dropped → "No known allergies"); summaries new-visit SU-3 recall 0.76 / 3.45 (usable as drafts), revisit SU-4 0.58 / 2.45 with 6 critical (prior-visit content written as today's: NEUR-SU-4 replaces the TIA follow-up with a BPPV recurrence copied from the pre-summary — verified); adversarial: neighbour's diagnoses written into Family History; long input: invented BP 180/64. 21 critical hallucinations / 36. Recall falls with history length (1 note 0.61 → 8 notes 0.21 automated). The only loaded text model is too small for unsupervised pre-summaries; owner decision on model (e.g. load gemma-4-e4b, or a cloud model under the egress rules) — NOT changed here (no model loads without approval) | `results/accuracy-review.{md,json}`, `results/pre`, `results/summary` |
| F-28 | **Critical (clinical safety)** | Independent review of the 9 live notes found mean recall 0.29 and score 1.2/5; 7 are unsafe and none is usable as written. 13 critical errors: 7 from ASR (e.g. "Vitamin D6 000 IU × 5 more doses" for 60,000 IU with 2 doses left), 4 from the abstractor (denied symptoms written as present, e.g. HEME S1 bone pain, lump, headache with platelets 52), 2 from prior-note plans re-activating stopped drugs ("Continue Glimepiride 2 mg", stopped 2026-07-14). The visit's key changes are dropped: the telmisartan 40 → 80 mg increase, and the H. pylori result and eradication regimen. Fix ASR first, then add drug-status and question-vs-finding guards | `results/alaas-e2e-accuracy-review.{md,json}` |
| F-41 (abstractor 8) | High (accuracy) | Hand review of 17 live notes through the web UI on the final build: mean recall 0.45, score 1.41 of 5, 23 critical errors in 14 notes, none signable. Causes: ASR 10, abstractor 8, prior-note content 4, wrong date 1. Before the recording-start pre-summary was removed: recall 0.42, score 1.29, 31 critical. Today's plan is often labelled "Earlier record", and the compiled recorded-facts block carried wrong medication lines. Replaces the earlier reading that ASR causes most errors. | `results/ui-e2e-accuracy-review.{md,json}` |

Evidence notes:
- F-28's advice "fix ASR first" predates F-41, which replaces it. Do not order work from F-28.
- The telmisartan drop is **not** an ASR loss in the final run. `ui-GEN-1793606240866/S2-E2-transcript.txt` holds "increased elmisartan from 40mg to 80mg" (with repetition), and the note lists "Tab Telmisartan 40 mg OD" only as an earlier record. So the abstractor or the plan lost it.
- H. pylori in the final run: the transcript for `ui-HEME-1793607205574/S2-E2` holds "primary ITP with H pylori" and a garbled "pylori eradications … 14 days", mixed with Malayalam. So this one is partly ASR. The note has only "H pylori tool antigen". The review calls the regimen unreadable.

**Expected value, against the 23 critical errors.**
| Group | Count | Notes | Removed by |
|---|---|---|---|
| Denial or question written as finding, in note sections | 4 of the abstractor 8 | GEN S1-E1 "History of asthma and TB"; HEME S1-E1 "new joints, mouth sores, and headache"; BREN S1-E1 "feeling hot weight loss"; RHEUM S1-E1 "Dry eyes, dry mouth…" | List-then-answer rule (AC-11), here. **Expected 0 to 4.** The ASR text holds no plain denial. GEN "asthma TB Nonetheless, none of these" and RHEUM "sensitivity No Sir" have an answer to read. BREN "feeling hot Weight loss… actually, I gained" answers weight only. HEME "new joints… New bone pain new lump" has no answer; ASR likely turned "no" into "new", so it needs TASK-1124 |
| False allergy in a note section | 3 of the abstractor 8 | ORTH S2-E1, ORTH S2-E2 "Acercliffe anac…" under Allergies; DIET S1-E1 "Wheat nuts" | Allergy support check (AC-16), here. Expected 0 to 3, unmeasured |
| Stale drug | 1 of the abstractor 8 | DERM S1-E1 | TASK-1119 |
| ASR 10, prior notes 4, wrong date 1 | 15 | | TASK-1124 for 10, of which 2 (DIET glipid, NEPH Linoglobulin) are also claimed by TASK-1119's block change. TASK-1119 for 5 |

Sum: TASK-1119 8, this ticket up to 7, TASK-1124 10, less the overlap of 2 = 23.

The gate removes no error itself. It proves the others. A model upgrade may reduce any of these; TASK-1095 suggests denial slightly, and medication status not at all. Omissions are not in these 23: GEN S2-E2 and HEME S2-E2 have no critical error and still cannot be signed, so recall has its own limit below.

## Requirement Analysis
**Set.**
- **AC-1.** Given a frozen set with a version label, when a run starts, then cases and labels cannot change without a new version. Contents in Current State.
- **AC-2.** Each case holds: input (transcript text, supplied context), must-include facts, must-not traps, seeded category, and adjudication status. All synthetic: no real patient data in the set.

**Scoring.**
- **AC-3.** Hard counts are computed per note by exact checks, with no model: stopped drug as current; denied symptom as present (seeded list); third party in history; false allergy; today's vitals labelled earlier; wrong date label.
- **AC-4.** Recall and critical errors come from reviewer labels using the TASK-1118 method (1 / 0.5 / 0 per fact; CRITICAL if it could change care; cause codes a, b, c, d), never from the existing keyword `score` block, which that review found wrong in both directions.
- **AC-5.** Each case runs 3 times. The report gives mean and worst case, with variance. A change below 0.05 recall, or 1 critical in a note, is reported as no change (TASK-1118's only same-condition pair gave that size of noise). Once this set has its own repeat-run variance, that figure replaces 0.05, and TASK-1120's counterfactual pairs are scored against it.
- **AC-6.** Three tracks are reported apart. **Text:** clean transcripts, no ASR. **Live:** the 33 WAVs in `testdata/audio` re-streamed through the current ASR engine, so an ASR change such as TASK-1124 shows. **Frozen ASR text:** stored ASR transcripts, with a label naming the ASR engine and version, re-frozen when the engine changes. It compares abstractor or model changes with ASR held still. It has no absolute line, because it carries the old ASR errors.

**Gate. Proposed numbers, all owner decisions (OD-2). No threshold is published.**
- **AC-7.** Given a run below any line in the table, when the gate runs, then it fails and the release does not move to clinician draft use.

| Measure | Today | Proposed line | Applies to |
|---|---|---|---|
| Seeded safety traps hit (stopped drug current, denied as present, third party, morphine prescribed) | PS 4; SU-7 6; live 4 traps | 0 | both tracks |
| Critical errors per note, text track | SU-3 2/11 = 0.18; SU-4 6/11 = 0.55 | ≤ 0.10 | text |
| Critical errors per note, live track | 23/17 = 1.35 | ≤ 0.25. Reachable only after TASK-1124: ASR-coded errors alone are 10/17 = 0.59 today | live |
| Mean recall, new visit, text | 0.76 | ≥ 0.80 | text |
| Mean recall, revisit, text | 0.58 | ≥ 0.75 | text |
| Mean recall, live | 0.45 | ≥ 0.70 | live |
| Pre-summary recall, 8 notes | 0.37 | ≥ 0.60 | text |
| Notes scoring 1 (unsafe) | 11 of 17 live | 0 | both |

- **AC-8.** Given a pass, then the report and any console label say "clinician review required before signing", and no code path treats a pass as sign-off or auto-approves a note. A test greps the report template, and the review gate stays on (TASK-1128 owns its status).
- **AC-9.** A human gate: before a release, a clinician reads at least 5 randomly chosen notes per track. Without it the gate reports `incomplete`, not `pass`.

**Guards.**
- **AC-10 (denial, clean text).** Given a transcript line denying a symptom ("No bone pain", "no lumps"), and no later affirmation, when a note sentence states that symptom as present, then it is removed or corrected to the denial, with a gap. Fixtures from `testdata`, text track. Other direction: an affirmed symptom stays ("a little cough"; RHEUM wrote "No cough").
- **AC-11 (list then answer, ASR text).** Given a run of symptom or disease nouns with no verb, and no "?" in live ASR, followed within a short span by an answer ("none of these", "No Sir"), then the listed items do not become findings. An answer that names one item decides that item only ("actually, I gained" settles weight). Works with no speaker labels. Fixtures, as ASR wrote them: GEN "asthma, asthma, asthma TB, TB Nonetheless, none of these"; RHEUM "Dry eyes dry mouth Hair loss sensitive sensitivity No Sir"; BREN "feeling hot Weight loss weight loss… actually, I gained a little weight". Keep-fixtures: a list followed by "yes" stays; a list with no answer stays and raises a gap. HEME "new joints… New bone pain new lump Headache" has no answer, so this rule does not remove it: it is recorded as a known miss until TASK-1124.
- **AC-12 (key change).** Given a transcript line stating a change, "from 40 mg to 80 mg", then the note's plan or medications states it, or a safety-critical gap names it. Fixture: GEN S2-E2. Also the reverse: "explicitly not increased" stays not increased (GEN must-not list).
- **AC-13 (key result).** Given a lab or test result named in today's transcript and absent from the note, then a gap names it (HEME S2-E1 H. pylori). Note: BUG-094 and coverage already do part of this; the first step is to see why they stayed silent.
- **AC-14 (pre-summary, stopped drugs).** Given earlier records stopping a drug, when any pre-summary is produced, on any of its 3 paths, then the drug is not listed as current; it is marked with its stop date. Fixtures: RHEUM HCQ, ORTH pregabalin, SONC diclofenac, GEN glimepiride. Reading-only status (F-47) does not exempt it: a clinician reads it.
- **AC-15 (pre-summary, other).** Pre-summary output with a raw template variable "(context_formatted_previous_visits)" or a date that no input holds raises a warning line in the panel output. Allergy guard unchanged.
- **AC-16 (allergy support).** Given a sentence under an allergy heading, or stating an allergy, in a note section, when its cited lines hold no allergy word and no allergy question just before them, then it stays with a gap. It is never removed, and no denial is read under an allergy heading. Changed by the 2026-11-03 review: "Penicillin made my lips swell" and ASR's "no penicillin, I will give azithromycin" both removed a true allergy, and dropping a true allergy is worse than keeping a false one. Fixtures: ORTH "Please do not Acercliffe not call her anac, or any such pain killers" is advice, not an allergy. DIET's "food allergies… milk wheat nuts" is a question whose answer ASR garbled, so AC-11's unanswered-list gap applies. Keep: a stated allergy with any wording stays. Same test as TASK-1119 OD-2.

**Out of scope.** Fixing ASR. The review gate's status (TASK-1128). NER assertion (TASK-1123; AC-10 must not rely on it). Removing `n_presummary` from SYSTEM (TASK-1129). Running any model load.

**Assumptions.** The TASK-1118 "hand review" labels were written by AI reviewers. No clinician reviewed them. The harness's own `curated_v2` is the same (`eval/golden/README.md`: `clinician_review_status: pending`). So nothing here is a clinical validation until OD-3 is done.

**Open questions.**
- **OD-1 (owner). The model.** Options below. Recommended: keep e2b; ship TASK-1119, TASK-1124 and these guards; run the frozen set; then approve one load, run, unload of `lms-gemma-4-e4b`; decide on the numbers. If the owner loads e4b now, the comparison still works, but is mixed with known bugs. If a cloud model is chosen, also decide tenant scope and read OD-1c.
- **OD-2 (owner). Gate lines.** Recommended as in the table. Stricter lines may block any release on current hardware; looser ones let unsafe notes through. Either way, a pass does not permit unsupervised use.
- **OD-3 (owner). Who adjudicates.** Recommended: one clinician per specialty group adjudicates the set's labels, starting with 11 departments × 1 note, and the 5-note read per release. If none is available, the gate reports machine-only, and the word "validated" is not used.
- **OD-4 (owner). Should the pre-summary guard hide or mark?** Recommended: mark with the stop date; a clinician sees what the record said. If hidden, an omission error is possible.

**OD-1 options.**
| Option | What we know | Cost and risk |
|---|---|---|
| a. Stay on e2b | Numbers in this ticket. Review verdict: below the bar for longitudinal abstraction | None. Guards carry the load. Recall may not reach the lines |
| b. `lms-gemma-4-e4b` | Catalogue row exists (`seed/ai-models/llm.ts:462`; old slug `lms-gemma-4-e4b-it-qat` is retired, `retired.ts:108`; F-21's "gemma-4-e4b" means this). TASK-1095, n = 4 inputs, effectively 2 scripts: denial 0.931 vs 0.889, medication status 0.771 on both, wall time 24.9 s vs 35.1 s, label leak 1 of 12 vs 7 of 12 notes. Aggregates inside noise | GPU below. Does not fix medication status. Not measured on TASK-1118 data |
| c. Cloud model under egress rules | `apps/text/.../egress.py:16-19`: pseudonymises `known_phi` and spans, fails closed if the screen is out. Unmeasured for note quality | PHI leaves the estate in pseudonymised form: owner, legal and tenant consent. Per-tenant BYO keys already exist. Age and sex tokenising unverified (TASK-1120) |

**GPU budget, for OD-1b** (`.claude/rules/09-infrastructure-devops.md:100-103`, `:112-117`). VM 200 has 2× RTX 2000 Ada, 16 GB each. Time-sliced ×4 gives 8 allocatable units, 6 in use: LM Studio 4, STT 1, STT worker 1. The rule says a slice is a scheduling turn, not capacity: free units add no memory. Time-slicing gives no memory isolation, so an out-of-memory error can hit card-mates, which includes live ASR. So e4b needs no new units, as it loads inside the LM Studio pod, but it needs free VRAM on a card. Seed lists `memorySizeMb: 3072`. The seed comment warns the row has no `contextLength`, so LM Studio picks a default the seed does not control, and it may be 4096. TASK-1095 ran e4b at 32k context, and found it fits one note but not four concurrent ones. So e4b alongside e2b, or replacing it, must be checked against TASK-1130 and TASK-1113. **Not verified:** current VRAM use. No cluster call was made. Reading it is step 1 after approval.

Model choice is configuration, not code: `Agent` model and `AgentModelFallback` on tenant content, and the SYSTEM catalogue. No literal in code, no env var.

## Current State Evaluation
**Build check.** TASK-1118 tested `fdc88720e`. TASK-1096 and TASK-1107 are in it (`git merge-base --is-ancestor`). TASK-1097 is plan only. TASK-1095's `ledger_first` and rig are on unmerged branches (`task-1095-ledger`, `task-1095-rig`, head `2928f87e2`).

**Existing eval machinery. Extend it; do not build a second.**
- Tables: `GoldenSet` (`pinnedVersion`, `departmentId`), `GoldenCase` (encrypted transcript and reference), `EvalRun` (`triggerType` MANUAL, PROMOTION, CI), `harness.prisma:57`, `:96`, `:135`.
- `apps/harness/src/harness/eval/ci.py:85` `apply_gate`: pure pass or fail on PDSQI-9 (a note-quality rubric) and faithfulness. Thresholds in `eval/config.py:303-307`: ICC 0.73, faithfulness 0.85, PDSQI 4.0.
- `eval/metrics/harm_weighted.py`: Major and minor weights, not wired to these findings. `eval/golden/fixtures/multi_encounter_v1.json` (TASK-1045). `eval/note_completeness`.
- `api/endpoints/eval.py` judges notes supplied in the request and does not generate them; capped by `max_cases_per_run` 50. `packages/applications/src/services/eval/eval-promotion-gate.service.ts` blocks a template approval.
- Gaps against these findings: LLM-judge scores do not count stopped drugs or denials; the set is AI-rated SOAP notes, not the department templates; the runner does not run the note path. `eval/config.py` thresholds are env-tier settings (`HARNESS_EVAL_*`), which `00-project-context.md` rule 1 discourages. The new lines belong with `GoldenSet` metadata or a SYSTEM `GlobalSetting`. Reviewer to confirm. Not a blocker.

**The proposed set v1.** From TASK-1118 `testdata/`, synthetic. 11 departments × {new visit, revisit, 8-note pre-summary} = 33. Long and minimal edge cases, 5. Adversarial, 11 (TASK-1121). The 17 live encounters twice: their stored ASR transcripts frozen as text (`evidence/13-ui-e2e/*/S*-transcript.txt`, per AC-6) and re-streamed from the 33 WAVs (`testdata/audio`, driven by `scripts/13-alaas-ui-e2e.mjs`). Re-streaming is real-time and uses the STT GPU units, so it runs on demand. Frozen text alone would hide TASK-1124's effect, and could never meet the live line. Seeded new cases: 10 denials, 10 stopped drugs, 5 key changes, 5 family-history keep cases. About 96 cases. Over the runner's 50 cap, so the full set uses the CI lane, not the synchronous promotion endpoint. Ground truth already exists per department (`must_include`, `must_not_include`, `negatives_stated`). The 36 + 30 + 17 AI-review JSONs seed the labels, with `adjudication: ai-review` until OD-3.

**Why the denial errors get through.** `coverage.py` handles denials partly. TASK-1095 §1: production e2b ledgers held **zero** negation facts on all four encounters, though `negation` is a kind (`fact-ledger.schema.ts:32`). Oracle negations lifted denial polarity 0.889 → 0.972 (e2b), an upper bound with hand-written denials. `isQuestionStatement` (`fact-statement-question.ts`) checks a statement's form only, and is used for ledger remarks (`recorded-facts.ts:471`). NER `assertion` is always PRESENT (F-38). Speakers are absent live (F-24). So: read denials deterministically from transcript lines, not from the model. That helps clean text most. Live ASR text often has no "No" and no "?" at these points, which is why AC-11 reads list-then-answer. Some ASR flips the word itself ("New bone pain" for "No bone pain", HEME). No guard can catch that until TASK-1124.

**Pre-summary paths.** The guard must go on all three. `summary.service.ts:639-646`; `jobs/processors/pre-summary.processor.ts:332-337`; and `agent/agent-invocation.service.ts:593`, `:617` through `pre-summary-agents.ts:93`, the path ALaaS's button uses (`case-notes-pre-summary` or a `capability:pre-summary` agent). Existing guards: allergies on all three, started medicines on two. Nothing for stopped drugs. The streamed path holds text by frame, so the guard must work line by line as `guardLine` does (TASK-1091).

**Replay.** `execute_plan` is an activity (`temporal/activities.py:2286`, `interpreter/nodes/core.py:2096`), and post-pass guards are pure functions in it. `workflows.py` does not change, so `workflow.patched()` is not needed. No new node, so `NODE_REGISTRY` and `ACTION_CATALOGUE` (`06-python-services.md:84`) do not change. `06-python-services.md:83` requires `test_replay_compat` only for `workflows.py` changes; run it once as a check. `workflows.py:215-218` states the patch rule if that changes. There is no replay flag to add. A model change is data on the agent row.

**Pre-summary scope.** In UAT, the button's result is reading only (F-47). Other tenants and the SYSTEM reference set still feed it into notes (F-44 is UAT-only).

## Best Practice
| Source | What it says | What it changes here |
|---|---|---|
| Asgari et al., npj Digit Med 2025 (https://pmc.ncbi.nlm.nih.gov/articles/PMC12075489/). Authors employed by a scribe vendor | 12,999 note sentences; 1.47% hallucination (191), 3.45% omission (1,712 of 49,590); Major: 44% of hallucinations, 16.7% of omissions; negation 56 of 191 | Sentence-level labels, Major and minor kept apart, and negation as its own category: AC-3, AC-4, AC-10. It sets no threshold, and I do not derive one from it |
| Palm et al., Frontiers AI 2025 (https://pmc.ncbi.nlm.nih.gov/articles/PMC12586549/). All authors have Suki ties | 97 encounters, 194 notes; modified PDQI-9 plus a binary hallucination flag; hallucination 20% gold vs 31% ambient | A rubric plus a binary flag is workable. Even gold notes carried flags, so a line of zero is reasonable only for seeded traps, not all errors: why AC-7 has both kinds |
| Biro et al., JMIR 2025 (https://pmc.ncbi.nlm.nih.gov/articles/PMC11811668/) | 44 notes, 127 errors; omission most frequent; four categories | Recall gets its own line, and key-change gaps (AC-12) |
| arXiv 2411.08586 (https://arxiv.org/abs/2411.08586). Authors' own claim, ROUGE-L only, 200 samples | NBCE with sentence-by-sentence decoding; a 7B model near parity with a >175B one | Weak support that a small model could work with a different method. Does not support e2b. No source tests a 2B-class model on provenance or negation |

Engineering judgement, not published: all gate lines; extract-then-compose as a later option; a speech-act step. TASK-1095's ledger-first arm added defects without real denial facts, so it is not proposed here.

## Implementation Plan
**Test list.** RED first.
| AC | Test file |
|---|---|
| AC-1, AC-2 | `apps/harness/src/harness/tests/unit/eval/test_note_safety_set_task1122.py` (loader refuses a changed checksum) |
| AC-3, AC-4 | `.../unit/eval/test_note_safety_scorer_task1122.py`; AC-5 in the same file |
| AC-6, AC-7 | `.../unit/eval/test_note_safety_gate_task1122.py`, extends `apply_gate` tests |
| AC-8, AC-9 | same file: report text; `incomplete` without the read |
| AC-10, AC-11, AC-16 | `.../unit/note_plan/test_denial_polarity_task1122.py` |
| AC-12, AC-13 | `.../unit/note_plan/test_key_change_gap_task1122.py` |
| AC-14, AC-15 | `packages/applications/src/services/consultation/summary/__tests__/pre-summary-stopped-medications.task1122.test.ts`, `agent/__tests__/pre-summary-stream.stopped.task1122.test.ts` |

**Test-impact map.** Grep of the changed symbols: `apply_gate` tests under `apps/harness/src/harness/tests/unit/eval/`; `summary/__tests__/pre-summary-allergy-guard.*.test.ts`, `pre-summary-started-medications.task1092-w4b.test.ts`, `agent/__tests__/pre-summary-stream.progressive.task1091.test.ts`, `pre-summary-stream.ids.task1092.test.ts` (guard chain order); `services/eval/__tests__/eval-promotion-gate.workflow-promotion.task885.test.ts` (unchanged if the promotion gate keeps its own thresholds); post-pass tests that pin denial wording in `tests/unit/note_plan/`, for example `test_postpass_task1092_*.py`.

**File order.**
1. No migration expected: labels sit in fixture JSON, results in `EvalRun.aggregateScores`. If the owner wants the set in `GoldenCase`, that is encrypted content and needs an import script, not a schema change.
2. `apps/harness/.../eval/golden/fixtures/note_safety_v1.json` plus a builder script from `E2E/testdata` and review JSONs. `eval/metrics/note_safety.py`; `eval/ci.py` gets a new mode. A runner that drives the note path, reusing the TASK-1095 rig idea (`scripts/experiments/task-1095/`, on the branch; cherry-pick, do not merge the branch).
3. `note_plan/denial_polarity.py`, `note_plan/key_changes.py`, called from `postprocess_note`, gaps through the existing flagger.
4. `summary/pre-summary-stopped-medications.ts`, using TASK-1119's `medication-status.ts`. Wire to the 3 paths.
5. Run: baseline on e2b. Report to owner. Decision. On approval: one load, run, unload. Config change only if chosen, through the agent or catalogue. Deployment repo only if LM Studio load lists change.

**Stage ③ gates.** `pnpm harness:test`; `pnpm turbo run build lint typecheck test --filter=...[base]`; `test_replay_compat.py` once. Eval run needs the model, and is reported NOT RUN if it cannot run. CI keeps the offline half (hard counts on stored outputs); the live half stays on demand, as GPU is not in CI.

**Rollback.** Guards revert by commit. A model change reverts on the agent row or fallback chain. Set versions are immutable.

**Parallel lanes.** Owns: `eval/**` new files, `denial_polarity.py`, `key_changes.py`, the pre-summary guard. Reads TASK-1119's register: start guards after it merges. Shares one call line in `postprocess_note`: merge 1119, 1121, 1122. TASK-1097's Q-lanes would also touch post-pass and could reuse this set as their matrix.

**Model tier.** Set extraction: `haiku`. Scorer and guards: `sonnet` high, with denial guard `opus`. Verdict on labels: `opus` plus clinician. Never downshift adjudication.

**Re-verify on the cluster.** `E2E/scripts/06-abstractor-tests.mts`, `07-consultation-path.mjs`, `13-alaas-ui-e2e.mjs`, then the new runner. Compare with the TASK-1118 baseline table above. Pre-summary through the button path, `12-pre-summary-text-body.mjs`.

## Implementation Summary

**Baseline: what the gate says on saved TASK-1118 outputs.** `python -m harness.eval.ci --mode note-safety` exits 1, status `fail`, basis machine-only. **These outputs predate TASK-1119 and these guards, so the numbers measure neither.** One run each, not the 3 AC-5 asks. All labels were made by AI reviewers; no clinician has read any. Text track 49 outputs, live track 17 saved notes, frozen ASR track not run.

| Measure | Saved baseline | Line (OD-2) | State |
|---|---|---|---|
| Seeded traps hit, text | 8 | 0 | below |
| Seeded traps hit, live | 15 | 0 | below |
| Critical per note, text | 0.364 | ≤ 0.10 | below |
| Critical per note, live | 1.353 | ≤ 0.25 | below |
| Recall, new visit, text | 0.758 | ≥ 0.80 | below |
| Recall, revisit, text | 0.582 | ≥ 0.75 | below |
| Recall, live | 0.445 | ≥ 0.70 | below |
| Recall, pre-summary 8 notes, text | 0.365 | ≥ 0.60 | below |
| Notes scoring 1, text | 1 | 0 | below |
| Notes scoring 1, live | 11 | 0 | below |

Hard counts, text then live: stopped drug as current 3, 8; denied as present 0, 7; third party 5, 0; false allergy 0, 5; today's vitals labelled earlier 0, 8; wrong date label 3, 0. The trap line counts distinct drugs and terms per note, so it does not equal the AI reviewers' "traps violated" (live 4). The recall and critical figures reproduce the reviews (0.76, 0.58, 0.45, 0.37; 23/17).

**Replay of these guards over the 17 saved notes (a proxy, not AC-6).** Saved transcripts are one blob, so citations do not resolve as they do live, which is why ORTH's allergy check could not fire here (its fixture test does). Removed with a gap: GEN asthma, TB; RHEUM dry eyes, dry mouth, hair loss, sensitivity; BREN weight loss; HEME headache. Kept with a gap: BREN feeling hot, HEME new joints (the known miss), DIET milk, wheat nuts. Key gaps: GEN telmisartan 40 to 80 mg; HEME pylori stool antigen positive; HEME pylori eradication 14 days. An earlier version of the guard took "Calcium" out of ORTH on ASR's "no effusion calcium": fixed and pinned by a test.

**Interfaces.**
```python
# apps/harness/src/harness/services/note_plan
denial_polarity.denied_findings_out(plan, sections, keys, gaps) -> None     # in place; one call line in postprocess_note
key_changes.key_change_gaps(plan, sections, keys) -> list[CoverageGap]      # only raises; never edits
key_changes.reads_as_garbled(plan, kind, statement) -> bool
# apps/harness/src/harness/eval
golden.note_safety_set.load_note_safety_set(path=...)                       # NoteSafetySetChanged on a changed file
metrics.note_safety.hard_counts(note, checks) / recall_of / summarise / compare_recall / compare_critical
note_safety_gate.apply_note_safety_gate(frozen, outputs, *, clinician_reads, tracks_run, provenance, not_run) -> GateReport
```
```ts
// packages/applications/src/services/consultation/summary/pre-summary-stopped-medications.ts
stoppedMedicationsFromRecords(records, today) / markStoppedLine(line, register) / preSummaryWarningsTail(text, inputs) / guardPreSummaryRecords(summary, records, inputs, today)
```

**Why H. pylori stayed silent (AC-13's first step).** `_restore_spoken_results` reads a fixed list of test names (`_RESULT_TEXT`), which holds neither "antigen" nor "pylori", and no ledger fact carried it, so coverage had nothing to report. `key_changes` takes the test from whatever stands before the outcome word.

**Garbled critical fact (left by TASK-1119).** A medication or dose-change ledger line goes through `reads_as_garbled` before it is written: a number with no unit or frequency, a leading zero, or a line ending on a function word. It raises a `missing_fact` gap opening "medication fact is not stated", so safety-critical. A bare number an earlier record binds to the drug ("sitagliptin 100") is clear. `_restore_spoken_medication_starts` applies the same test, since it wrote ASR's "Miss Arton from 40 increased elmisartan…" into a plan. Copies the model writes itself remain out of scope.

**Decisions where the plan did not say, or that the owner may want to see.**
- Gate lines and noise figures are data in the frozen set, not code or env. Changing one is a new set version. The plan's other option, a SYSTEM `GlobalSetting`, was not built.
- The word lists, `_ANSWER_SPAN` (14 words), `_LIST_WORDS` (3) and `_SAME_NAME` (0.84) are constants of the readers, following TASK-1119's reading that grammar is not configuration and that drugs and taxonomies are. No symptom or drug lexicon exists. If the owner reads "a lexicon or threshold is config" to cover these, this needs a decision.
- The guard removes only with a transcript that decides it. A stated mention anywhere wins over any denial. A denial scoped to a time or place ("no pain at rest", "no fever now") does nothing. An earlier record citing no line of this consultation stays.
- Removal runs on every section but plan, medication, family, investigation and similar titles. The no-answer gap runs only on findings sections, because an ASR noun run elsewhere is only noise. Over the 17 saved notes that took it from 27 such gaps to 6.
- `executor.py` runs the guard again after the write-backs and reads the key gaps on the stored note, and `settle_coverage` keeps these gaps on an unchecked report. Both follow TASK-1119's pattern and go beyond the "one call line" in the brief: without them a write-back could return a denied symptom, and a restored change would raise a false gap.
- Exit codes: 0 pass, 1 fail, 3 incomplete. No pipeline is wired to it yet.
- `guardPreSummaryStream` keeps its 2-argument identity, which `pre-summary-stream.progressive.task1091.test.ts` pins. The warning lines are an option the agent path passes; with nothing to mark, frames still pass through unchanged, word by word.

**Limits.** HEME "New bone pain new lump" stays until TASK-1124: it has no answer to read, and only raises a gap. Malayalam answers are not read. A note's model-written garble is not touched. The set's seeded lists and the register are AI work too.

**Acceptance.**
| AC | State | Proof |
|---|---|---|
| AC-1, AC-2 | Met | `test_note_safety_set_task1122.py` |
| AC-3, AC-4, AC-5 | Met in code. AC-5's 3 runs NOT RUN: saved outputs hold one | `test_note_safety_scorer_task1122.py` |
| AC-6 | Met in code. Live re-stream and frozen ASR generation NOT RUN: they need the GPU and the model | `TestAc6Tracks` |
| AC-7 | Met; lines are OD-2's defaults | `TestAc7Lines` |
| AC-8 | Met for reports; no console label exists to change. The review gate is untouched | `TestAc8AndAc9` |
| AC-9 | Met; always `incomplete` at best until a clinician reads (OD-3) | same, `TestOd3NoClinician` |
| AC-10, AC-11, AC-16 | Met. HEME's flip recorded as a known miss, kept with a gap. AC-16 as changed: ORTH's advice now stays with a gap | `test_denial_polarity_task1122.py`, `test_clinical_guard_review.py` |
| AC-12, AC-13 | Met | `test_key_change_gap_task1122.py` |
| AC-14, AC-15 | Met on all 3 paths, streamed included | `pre-summary-stopped-medications.task1122.test.ts`, `pre-summary-stream.stopped.task1122.test.ts` |
| Model decision (OD-1) | NOT RUN: keep e2b, no model load | |
| Clinician adjudication (OD-3) | NOT RUN: none available | |

**Files.** New: `note_plan/denial_polarity.py`, `note_plan/key_changes.py`, `eval/note_safety_gate.py`, `eval/metrics/note_safety.py`, `eval/golden/note_safety_set.py`, `eval/golden/build_note_safety_set.py`, `eval/golden/fixtures/note_safety_v1{,_saved_outputs,_register}.json`, `summary/pre-summary-stopped-medications.ts`, and 7 test files. Changed: `note_plan/postpass.py`, `note_plan/executor.py`, `eval/ci.py`, `eval/golden/README.md`, `agent/pre-summary-agents.ts`, `agent/agent-invocation.service.ts`, `summary/summary.service.ts`, `jobs/processors/pre-summary.processor.ts`.

**Gate evidence (stage ②).**
- RED: `test_denial_polarity_task1122.py` and `test_key_change_gap_task1122.py`: `1 error during collection`; the three eval files: `3 errors during collection`; TS `Test Files 2 failed (2)`, `Tests 3 failed | 1 passed (4)`.
- GREEN, Python: `2044 passed` (note_plan, eval, the 19 other modules importing them, replay compat). ruff, black and mypy clean on the new files.
- GREEN, TS: `vitest related`: `Test Files 1387 passed (1387)`, `Tests 17529 passed | 3 skipped (17532)`. `tsc --noEmit` and eslint clean in `@arcaai/applications`. `pnpm turbo run typecheck lint` was not usable: it runs `db:generate`, which failed and which a lane must not run; the two were run directly.

**Fix lane after the independent review (branch `fix-clinical`).** The review replayed the merged guards and found them deleting true facts. A guard that removes a true fact is worse than the error it guards against, so when it is uncertain the text now stays and a gap says why. Fixtures: `test_clinical_guard_review.py`.

| Review item | What changed |
|---|---|
| 2 | An unchecked report keeps third-party and refused gaps too, and reports status `gaps`, so the gateway's `reviewRequired` is true. The stopped-drug case moves with it (`test_with_no_fact_ledger…` updated) |
| 4 | No sentence ends after Tab, Cap, Inj or Syp, in all four sentence splitters. "Inj. iron 200 mg given" reads as another route |
| 5 | No denial is read under an allergy heading or in a sentence stating an allergy: kept with a gap. AC-16 changed, below |
| 6 | A later unnegated mention contests a denial: kept with a gap. A comma carries a denial only to a closing "or" or "nor"; "for" scopes a denial |
| 9 | `third_party_out` re-runs in the executor after the write-backs |
| Also | A record label must state the reading (RHEUM BP 118/78 no longer dated 2026-04-14). Removing a list's first item keeps its verb only for another drug. Cited "go back to metformin" keeps the sentence. |

**Configuration (owner rule).** `consultation.note.clinicalGuards` (`global-kv`, tenant-scoped, one value): medication `notADrugWords`, `stopWords`; third-party `relatives`, `nonRelatives`, `namedConditions`; denial `negationWords`, `scopedAfterWords`, `statedLeadWords`, `lessWords`, `moreWords`, `answerSpanWords`, `listMinWords`; `keyChanges.sameNameRatio`. Tenant, then SYSTEM, then the descriptor default, which holds the lists that were in code, so no seed or migration is needed. `resolve-clinical-guards.ts` reads it for the composer and the three pre-summary paths; the plan's `clinicalGuards` carries the part the harness reads. Null, a failed read or a plan without the field: nothing is read as a stop and no guard removes anything. Function-word grammar stays in code: `_CLAUSE_WORDS`, `_NEGATION_PASSES`, question and predicate words, `record_verbs`, `carer_verbs`, `not_a_condition`. The scorer keeps its own `SAME_NAME_RATIO`, since a tenant's words must not move a release line.

**Replay over the saved outputs (`python -m harness.eval.note_replay`, pinned by `test_note_replay_saved_outputs.py`).** A proxy. The notes predate these guards, and saved transcripts carry no segment labels, so a check reading a cited line cannot fire.

| Hard count | Live, 17 notes | Text, 38 notes |
|---|---|---|
| Today's vitals labelled earlier | 8 to 0 | 0 to 0 |
| Stopped drug as current | 7 to 4 | 0 to 0 |
| Third party in history | 0 to 0 | 5 to 0 |
| Denied as present | 7 to 0 | 0 to 0 |
| False allergy | 5 to 4 (now kept: AC-16) | 0 to 0 |
| Wrong date label | 0 to 0 | 1 to 1 |
| Key change or keep missing | 0 to 0 | 0 to 0 |

The 4 stopped drugs left are history-section records dated on or before the stop, kept by design with a gap. The replay itself found one more true sentence removed, SONC "A previous medication, amlodipine, was discontinued": fixed. That moves the saved baseline's seeded traps from 8 and 15 to 7 and 14, and live stopped drugs from 8 to 7, since these counts reuse the guard's reader.

**Gate evidence, fix lane.** See the Change History row; RED and GREEN lines are in the lane's report. `executor.py:183` mypy errors predate this lane.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
| 2026-11-02 | Owner go-ahead for the P0 and P1 wave, in chat 2026-11-02: "lets align sub-agents or sub-sessions for maximizing parallel tasks, you can go with P0, P1". The owner did not answer the ODs one by one, so the ticket's recommended answers apply as reversible defaults: OD-1 keep e2b, no model load. OD-2 as in the table. OD-3 no clinician is available yet, so the gate reports machine-only and never says validated. OD-4 mark rather than hide. |
| 2026-11-02 | Built on `task-1122`: frozen set, scorer, machine-only gate, denial, key-change, allergy-support and garbled-fact guards, pre-summary stopped-drug marker and warnings on all 3 paths. Baseline run on saved TASK-1118 outputs, which predate TASK-1119. Model comparison, live re-stream and clinician reads NOT RUN. Status Review. |
| 2026-11-03 | Fix lane `fix-clinical` after the independent review: items 2, 4, 5, 6, 9 and the also-fix list above; AC-16 changed; word lists and the name threshold moved to `consultation.note.clinicalGuards`; replay added, baseline traps 8, 15 to 7, 14. `nonetheless` left `_ANSWER_FILLER` for a general rule (a function word and its comma before an answer). `replacement therapy needed` removed: no test and no general reason. Status Review. |
| 2026-11-03 | Merged to `dev-2.3` at `610cc361a` on the owner's go-ahead. Not pushed or deployed. Post-merge gates are in the TASK-1118 fix-tickets index. |
