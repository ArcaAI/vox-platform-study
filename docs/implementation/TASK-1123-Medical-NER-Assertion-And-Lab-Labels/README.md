# TASK-1123 — Medical NER: assertion never computed on agent runs, and false LAB_VALUE labels

| Field | Value |
|---|---|
| Status | Pending |
| Type | bugfix |
| Tier | Major. Risk flags: public API (agent-run output changes), config tier (model-row taxonomy), crosses gateway, harness and `apps/nlp` |
| Priority | P1. A denied symptom reads as present on every agent run. Notes do not read this field today, so this does not directly cause note errors (see Current State) |
| Repos | hope-v2 `dev-2.3` |
| Source | TASK-1118 findings F-38; F-09 for the platform-managed parameters |
| Related | BUG-062 (same area; known limitation, overlaps the "no global floor" decision), TASK-1132 (F-09 explanation; no overlap in files), TASK-1122 (abstractor denial guards; separate cause), TASK-1125 (role labels could later feed assertion), TASK-1124 (ASR flips negatives before NER sees them) |
| Depends on | None |

## Summary
The agent-run route never sends the clinical taxonomy to `apps/nlp`, so the assertion pass is skipped and every entity keeps the schema default PRESENT. The workflow `core.agent` NER node has the same gap.
We will forward the taxonomy from the model row, measure the rule engine on a labelled set, and add config-driven LAB_VALUE validation.
Status: not started. Next step: owner decides OD-1 to OD-3 and OD-6.

## Findings covered
| ID | Severity | Finding text | Evidence |
|---|---|---|---|
| F-38 | High (accuracy) | Medical NER agent. Direct runs in 11 departments: 1,705 entities, 2.5–2.9 s each, every offset exact. But `assertion` is PRESENT on all 1,705, so denied symptoms read as present (0 of 5 checked were right). Hand review of 3 departments: drugs found 100%, medication labels 90% correct, lab values found 97%, lab labels only 43% correct ("Not", "good" and pain scores labelled LAB_VALUE). | E2E/results/15-ner-direct.json, E2E/results/edge-ner-accuracy-review.md |
| F-09 | Info (by design, undocumented in console) | Agents / platform-managed params. A tenant cannot set NER `threshold`/`aggregation` nor ANY `SPEECH_TO_TEXT` parameter (decoding.languageMode, beamSize, fallback.*, audioFrontEnd.*): `POST /admin/agents` → 403 "These agent parameters are managed by the platform … send the stored value back unchanged, or omit it". Cloning an existing agent's parameters verbatim into a NEW agent is therefore refused. | E2E/results/05-agents-ner.json, 05-agents-asr.json |

E2E = docs/implementation/TASK-1118-ArcaAI-UAT-Tenant-E2E.

**Numbers re-checked in `15-ner-direct.json`:**
- 1,705 entities, all with exact offsets, all PRESENT. Confirmed.
- **Timing differs from the finding.** Runs took 2.6–3.6 s, not 2.5–2.9 s, and this is per RUN, not per entity. `scripts/15-ner-direct.mjs` polls every 2 s, so these are upper bounds, not latency measurements.
- 719 of 1,705 entities score below 0.5; the lowest is 0.07. Entities carry only `text`, `label`, `start`, `end`, `score`, `assertion`: no ontology codes.

**Hand review, 3 departments, one run each (`edge-ner-accuracy-review.md` §E):**
| Dept | Drug recall | MEDICATION precision | LAB_VALUE precision |
|---|---|---|---|
| GEN | 8/8 | 0.80 | 0.29 |
| HEME | 7/7 | 1.00 | 1.00 |
| NEPH | 10/10 | 0.88 | 0.27 |
| All | 25/25 | 0.90 (43 of 48) | 0.43 (16 of 37) |

Lab values found: 15.5 of 16 (97%). Counting vitals as correct, LAB_VALUE precision is 0.62. Wrong LAB_VALUE spans include "Not", "good", "three", "six", "seven" (pain scores), "kilo", "not fit", "two", "less", "poor", "ten" (cigarettes). Value error: "one seventy" cut to "seventy". Denied items, all PRESENT: wounds, burning, lumps, weight loss, palpitations. Denied or stopped drugs (HEME aspirin, ibuprofen, diclofenac; GEN glimepiride; NEPH telmisartan, metformin) also read PRESENT.

## Requirement Analysis
Thresholds below are proposals; see OD-2. The eval set is new: `E2E/testdata` transcripts in all 11 departments, hand-labelled (TL-1).

- **AC-1** Given an agent run on a NER agent whose model row declares `clinicalTaxonomy`, when `invokeNer` calls `apps/nlp`, then the request body carries that taxonomy unchanged.
- **AC-2** Given the row declares none, when the agent runs, then no taxonomy is sent, and the run's response shows the assertion was not computed rather than a default PRESENT (OD-3).
- **AC-3** Given the workflow `core.agent` NER node runs, when it calls `apps/nlp`, then it forwards the same taxonomy.
- **AC-4** Given "No, no wounds.", "No lumps.", "no palpitations." on any of those paths, when entities are returned, then `wounds`, `lumps` and `palpitations` are ABSENT.
- **AC-5** Given the labelled eval set, when assertion is scored, then ABSENT recall is at least 0.90 and precision at least 0.85, reported per label.
- **AC-6** Given "No fever but a cough", when entities are returned, then `cough` is not ABSENT (a clause break ends negation).
- **AC-7** Given a LAB_VALUE span with no digit, no recognised result word and no lab cue (configured on the row), when the validator runs, then it is not returned as LAB_VALUE.
- **AC-8** Given the labelled eval set, when labels are scored, then LAB_VALUE precision is at least 0.85 (now 0.43), lab-value recall at least 0.90 (now 0.97), drug recall stays 1.00 and MEDICATION precision at least 0.90.
- **AC-9** Given no label rules on the row, when the validator runs, then output is byte-identical to today (no literal taxonomy in code).
- **AC-10** Given forwarding also enables the linker (`token_classifier.py:239`) and real vitals bands (`:264`), when an agent run is measured by `inferenceMs`/`totalMs` before and after on the eval set, then the three passes together add at most 200 ms at p95 per run, with the first uncached call reported separately. The 2.6–3.6 s in TASK-1118 is poll-bound and cannot be the baseline.
- **AC-11** Given a taxonomy reaches the agent route, when entities return, then `codes` and `vitals` are mapped in the response, the additive change is documented, and on the labelled set no code is attached to a span whose label is wrong for that code type ("Rice", "water" as MEDICATION).
- **AC-12** Given "Any aspirin, ibuprofen, diclofenac, any blood thinner?\nPatient: No, doctor." (HEME) or "Glimepiride?\nPatient: Stopped in July. Not taking." (GEN), when assertion runs, then those drugs are not PRESENT: denied is ABSENT, stopped is HISTORICAL (OD-5). On the labelled set, at least 0.90 of denied or stopped drug mentions are not PRESENT.
- **AC-13** Given "No fever? Cough for a week.", when assertion runs, then `cough` is not ABSENT (`?` ends scope); and given "Any fever?" with no answer, `fever` is not PRESENT. Scope terminators come from the row, not a code literal.

**Out of scope**
- Changing the NER checkpoint or adding a learned assertion model (see OD-4).
- Note composition. Denied symptoms written as present in notes belong to TASK-1122.
- Fixing ASR negation flips ("No bone pain" heard as "New bone pain"), which belong to TASK-1124.
- A global confidence floor (BUG-062 OD-1 refused it).

**Assumptions**
- The `medical-ner` row on the dev cluster carries the seed's `clinicalTaxonomy`. Unverified: no database calls were allowed.
- All test data is synthetic. Results on these transcripts do not prove accuracy on real clinical speech.

**Open questions**
- **OD-1 (owner):** should agent runs apply the live-lane hygiene (`sanitizeLiveEntities`) too? Recommended: no. Add a separate, config-driven label validator, and keep raw output available. If the owner says yes, agent-run entity counts fall for every API caller, and that needs a changelog entry.
- **OD-2 (owner):** accept the thresholds in AC-5, AC-8, AC-10 and AC-12? Recommended: yes for the synthetic set, as a release gate only for this ticket. If lower, the ticket can close sooner, but the review's "do not use NER assertions" advice stays in force.
- **OD-3 (owner):** when no assertion pass ran, should the field be absent, or stay PRESENT? Recommended: absent (`assertion` omitted, or a `assertionComputed: false` marker). This changes the public response, and the schema default at `common.py:61-64`. If the owner keeps PRESENT, callers cannot tell "not checked" from "present", which is this defect.
- **OD-4 (owner):** if rules miss AC-5, evaluate an LLM or transformer assertion stage? Recommended: only after the numbers are in, as a new ticket. It uses GPU and adds latency.
- **OD-5 (owner):** extend the closed vocabulary (`PRESENT/ABSENT/HISTORICAL/FAMILY/HYPOTHETICAL`) with "conditional", "other person" or "stopped"? Recommended: not now; a stopped drug is HISTORICAL, which harness sensors still treat as a positive claim (`apps/harness/src/harness/sensors/base.py:88-95`). It is a public contract (`AGENT_NER_ASSERTIONS`, `packages/applications/src/services/agent/agent-invocation.service.ts:158`).

- **OD-6 (owner):** the assertion lexicon and label rules sit only on the SYSTEM model row, with no tenant tier. `00-project-context.md` rule 2 says tenant → platform default, and calls "super-admin-only" an exception that needs an owner decision. Recommended: accept platform-only for this ticket, since TASK-1036 OD-11 covers `threshold`/`aggregation` but not these new rules; and revisit when a tenant asks. If the owner wants tenant control: a tenant-owned override resolved by the gateway on absence → SYSTEM, which adds an admin surface and a DTO to this ticket. Today's memo cache is keyed on taxonomy JSON (`token_classifier.py:59-72`), so it needs no change.

## Current State Evaluation
**Is `assertion` computed at all? Yes, on some paths. On the tested path, no.**

| Path | Sends taxonomy? | Citation |
|---|---|---|
| Agent run (`POST /agents/:slug/runs`; TASK-1118 used this) | **No** | Body built at `packages/applications/src/services/agent/agent-invocation.service.ts:692-700`; no `clinical_taxonomy` key |
| Workflow `core.agent` NER node | **No** | `apps/harness/src/harness/temporal/interpreter/nodes/core.py:3470-3478` passes model, labels, threshold, aggregation; the client accepts `clinical_taxonomy` (`apps/harness/src/harness/services/nlp_client.py:91`, `:130`) |
| Harness NER activity | Yes | `apps/harness/src/harness/temporal/activities.py:1314`, `:1327` |
| Playground `text-analyses/entities` | Yes | `apps/api/src/modules/ai-inference/ai-inference.controller.ts:169`, `:180` |
| Live lane NER tool | Yes, through `modelSelection` | `packages/applications/src/services/consultation/live-documentation/live-tool-registry.ts:204`, `:219`; `packages/applications/src/services/consultation/shared/resolveNerModelSelection.ts:149-154` |

**Mechanism (read from code, not run):** `apps/nlp/src/nlp/services/token_classifier.py:220` uses an empty `ClinicalTaxonomy()` when none arrives. `:242` skips the pass unless `assertion_enabled` is true. `apps/nlp/src/nlp/schemas/clinical_taxonomy.py` documents that absent means skipped. `apps/nlp/src/nlp/schemas/common.py:61-64` defaults the field to PRESENT. So the gateway's own omission produces a constant. The same omission turns off ontology linking and vitals, which fits the missing `codes` in the evidence.

The seed row turns the pass on and holds the lexicon: `packages/database/src/prisma/db_main/seed/ai-models/nlp.ts:332`, `:583-626`. Root cause confidence: high from reading; confirm on the cluster with AC-4.

**The rule engine has its own limits, which forwarding will expose (read from `apps/nlp/src/nlp/services/assertion.py`; not measured):**
- `_classify_span` (`:109-117`) searches the entire sentence before the entity, and ABSENT outranks everything. There is no termination word, so "No fever but a cough" would mark cough ABSENT.
- Sentence scope cuts only at `.`, `;` and newline (`:128`). Not at `?` or at a speaker change. ASR text often has few full stops.
- It looks only before the entity. "Bone pain, no" is not caught.
- The FAMILY list has "mother", "father" (`nlp.ts`); "my mother gave me paracetamol" would read as FAMILY.
- Questions: "Any fever?" stays PRESENT. The review notes questions tagged as findings.
- Answers come after the entity, in the next turn. In the scripts a denial is often "Any aspirin...?\nPatient: No, doctor.". The engine reads only earlier text and stops at the newline, so AC-12 needs a question-to-answer rule. It may not be reachable with rules alone (OD-4). Live ASR text may also lack the `?`.
- "Stopped" and "not taking" drugs: "not" is a trigger; "stopped" is not. Stopped drugs may stay PRESENT.

**NER parameters:** `threshold` and `aggregation` are platform-managed, and `NAMED_ENTITY_RECOGNITION` exposes nothing to a tenant (`packages/workflow-contract/src/__tests__/agent-schemas.task1036.test.ts:115-116`; guard at `packages/applications/src/services/agent/agent.service.ts:1823-1829`). The UAT agent therefore omitted them (`E2E/scripts/05-create-agents.mjs`). The seed declares `threshold: 0.5` (`packages/database/src/prisma/db_main/seed/25-agents.ts:1087`), but `token_classifier.py` has no reference to `threshold`, so it appears inert for this checkpoint. That matches 719 entities below 0.5 and BUG-062's "keeps every span". Label set and lexicons are configuration on the model row under `00-project-context.md` §Configuration Principles, rule 1; so must be any new rule. The row is SYSTEM-tier shared-read; rule 2 calls for a tenant tier, and none is offered here. See OD-6.

**What depends on assertion downstream:**
- Harness sensors skip negated spans: `apps/harness/src/harness/sensors/base.py:83-95`; `apps/harness/src/harness/sensors/computational/entity_faithfulness.py:29-31`; `apps/harness/src/harness/sensors/inferential/entity_grounding.py:100-104`.
- Note eval: `apps/harness/src/harness/eval/draft_eval.py:169`.
- Persistence: `packages/applications/src/services/consultation/shared/namedEntityFromNlp.ts:67`; `packages/applications/src/services/consultation/harness/harness-internal.service.ts:1652`, `:3443`; `apps/harness/src/harness/services/api_client.py:368`.
- Agent Studio test panel shows it: `apps/admin-console/src/features/agents/components/task-panels/ner-panel.tsx:232`. A tester reads "Present" on a denied symptom.
- API and workflow callers of agent NER receive the constant.
- Note composer: no read of `.assertion` found under `apps/harness/src/harness/services/note_plan/`. ALaaS: no read in `apps/audio-stream-svc/src`, `apps/web_ui/src` or `components`. Live `entities` frames carry no `assertion` key (0 hits in `evidence/10-alaas-e2e/alaas-GEN-1793581863118/S1-E1.frames.jsonl`).
- So: a correct assertion will not by itself fix denied symptoms in notes.

**BUG-062, read first:** `0fb0ebae4` is an ancestor of `fdc88720e`, the commit pipeline 1559 built (`dev-fdc88720`), so it was in the tested build. It changed only a note on the console's NER tab. Its decisions: accept homonym mislabels as a model limitation, no model change, no global confidence floor, no shared-default change. Those explain why "Not" and "good" still appear: hygiene exists only on the live lanes (`packages/applications/src/services/consultation/live-documentation/realtime/entity-hygiene.ts:449`). This ticket respects them: no global floor, and validation is label-specific and row-configured. If you want a per-label score floor, that revisits OD-1 of BUG-062 and needs an owner decision.

## Best Practice
| Source | What it says | What it changes here |
|---|---|---|
| medspaCy README, https://github.com/medspacy/medspacy | ConText is described for negation and uncertainty; the project says it is in beta | Supports keeping a rule baseline, and adding termination. Not a reason to take on a beta dependency; we extend `assertion.py` |
| arXiv 2503.17425, https://arxiv.org/abs/2503.17425 and 2401.17602, https://arxiv.org/abs/2401.17602 | Both compare learned assertion models with rules on i2b2 notes | Motivates OD-4 only. Figures are not quoted: one is a vendor paper with a dropped label, the other a best-prompt result. i2b2 notes differ from spoken consultations |
| GLiNER, https://arxiv.org/abs/2311.08526 | Zero-shot NER; abstract does not discuss thresholds | Does not justify a threshold. No checkpoint change here |

Evidence is weak for LAB_VALUE validation and per-label thresholds: no study was found. Those rules are engineering judgement, and the labelled set decides whether they stay. A separate assertion stage, with "fixing everything-PRESENT" as the first test, is also judgement.

## Implementation Plan
**Test list (one per AC, seen RED first)**
| AC | Test | File |
|---|---|---|
| 1, 2 | Body carries or omits the taxonomy | `packages/applications/src/services/agent/__tests__/agent-invocation.ner.task1123.test.ts` (new) |
| 3 | NER node forwards taxonomy | `apps/harness/src/harness/tests/unit/temporal/test_core_agent_ner_task1123.py` (new) |
| 4, 6 | Seeded lexicon; denial and clause-break cases | `apps/nlp/tests/test_assertion.py` (extend) |
| 5, 8 | Eval scorer over the labelled set, per label | `apps/nlp/tests/eval/test_ner_gold_task1123.py` (new; TL-1 data) |
| 7, 9 | Validator with and without rules | `packages/applications/src/services/consultation/live-documentation/realtime/__tests__/entity-label-rules.task1123.test.ts` (new) |
| 10 | All three passes timed, before and after | `apps/nlp/tests/eval/test_ner_gold_task1123.py`; re-measured on the cluster |
| 11 | `codes`, `vitals` mapped; no code on a wrong-label span | `agent-invocation.ner.task1123.test.ts`; eval scorer |
| 12, 13 | Denied and stopped drugs; `?` scope; terminators from the row | `apps/nlp/tests/test_assertion.py`, eval scorer |

TL-1: label at least 300 mentions across 11 departments, including every denied item, every denied or stopped drug and every unanswered question in the ground truth. Two independent readers; record disagreements.

**Test-impact map (found by grep; expected changes)**
- `packages/applications/src/services/agent/__tests__/agent-invocation.ner.task930.test.ts`, `agent-invocation.ner.task1114.test.ts`, `agent-invocation.usage-detail.task957.test.ts`, `agent-invocation.abort-signal.task1038.test.ts`: body shape.
- `apps/api/src/modules/agent/__tests__/agent.controller.ner-metrics.task1114.test.ts`, `apps/admin-console/.../task-panels/__tests__/ner-panel.task1114.test.tsx`: PRESENT fixtures (OD-3).
- `apps/nlp/tests/test_internal_token_assertion_task892.py`, `test_token_classifier_aggregation.py`, `test_token_classifier_linking.py`, `clinical_taxonomy_fixture.py`.
- `apps/harness/src/harness/tests/unit/temporal/test_activities.py`, `tests/unit/services/test_nlp_client.py`.
- Linking and vitals will now run on agent routes: check callers of the response (`mapNerEntities`, `mapNerVitals`) and `apps/api/tests/e2e` specs that assert NER output (grep `classify/tokens`).

**File order (no schema change)**
1. Domain/seed: `packages/database/src/prisma/db_main/seed/ai-models/nlp.ts` (termination words and label rules on the row; `shared.ts` types); `apps/nlp/src/nlp/schemas/clinical_taxonomy.py` (`AssertionTaxonomy` gains terminators, absent means off).
2. NLP: `apps/nlp/src/nlp/services/assertion.py`.
3. Services: `agent-invocation.service.ts` `invokeNer`, reading via `readClinicalTaxonomy`. Confirm the resolved model exposes `metaData`. Not verified: if it does not, carry it on `ResolvedAgent`.
4. Harness: `temporal/interpreter/nodes/core.py` NER branch, plus the resolver facts it reads.
5. Label validator: shared function beside `entity-hygiene.ts`, applied per OD-1.
6. Console: `ner-panel.tsx` "not checked" state (per OD-3). UI rules 07, 10, 11 apply.

**Stage-③ gates:** `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`; `pnpm nlp:test`; `pnpm harness:test`; `test:e2e` for affected agent specs and the five generated artifacts if the response shape changes (`05-nestjs-api.md` §Definition of Done); harness replay-compat tests only if `workflows.py` changes (not expected; `core.py` node body only, confirm).

**Rollback:** remove the taxonomy from the row, or revert the gateway change. A reseed alone does not update an already-seeded dev stack; a row change needs an admin edit or re-sync. No migration.

**Parallel lanes.** This ticket owns the files above. Conflicts in this batch: `25-agents.ts` and `nlp.ts` are unlikely to overlap with 1124 (ASR rows). `apps/harness/.../core.py` is a large shared file: serialise with any 1129 or 1132 change there. `agent-invocation.service.ts` may overlap TASK-1132.

**Model tier:** sonnet for TL-1 labelling aid and test scaffolding; opus for assertion rule design and the eval verdict; a human reader checks the labels.

**Re-verify on the cluster:** `E2E/scripts/15-ner-direct.mjs` on `uat-medical-ner`, compared to `results/15-ner-direct.json`, then repeat the §E hand count. Needs no model load. The reference set may need a re-sync so tenant agents see the row: confirm.

## Implementation Summary
Not started.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
| 2026-11-02 | Owner go-ahead for the P0 and P1 wave, in chat 2026-11-02: "lets align sub-agents or sub-sessions for maximizing parallel tasks, you can go with P0, P1". The owner did not answer the ODs one by one, so the ticket's recommended answers apply as reversible defaults: OD-1 no, separate validator. OD-2 yes. OD-3 absent or marked. OD-4 not now. OD-5 not now. OD-6 platform-only for this ticket. |
