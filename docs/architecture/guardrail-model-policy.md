# Guardrail model policy

How HOPE selects, configures and tests guard models for guardrail and safety tasks — owner direction of 2026-11-05, which replaces the one-model rule ([TASK-1150](../archive/TASK-1150-Tenant-Self-Hosted-Inference/README.md) OD-18).

Last verified: 2026-11-30 against hope-v2@9454ba28f

See also: [model-and-config-plane.md](./model-and-config-plane.md#3-task--model-selection-airoutingpolicy) · owner rule in [`.claude/rules/00-project-context.md`](../../.claude/rules/00-project-context.md#tenant-self-hosted-providers-and-the-inference-order-owner-decision-2026-11-04-task-1150)

Task keys are `guardrail.*` entries in `AI_TASK_KEYS` ([`ai-routing-policy/constants.ts`](../../packages/applications/src/services/ai-routing-policy/constants.ts)); judge lanes are `GUARDRAIL_JUDGE_TASK_KEYS` ([`guardrail-judge-model.ts`](../../packages/types/src/guardrail-judge-model.ts)).

## The two requirements

1. **HOPE MUST use at least one best-performing model for guardrail and safety check tasks.** "Best" means measured here, on our own sets, not a published score.
2. **HOPE keeps two kinds of guard model, NLP classifiers and LLM judges.** Within each kind, a platform admin chooses between two modes: one model per task, so tasks can use different models, or one single model for all tasks of that kind. This is configuration, never a code change, and it is platform-only, an owner-decided exception to the tenant-first rule.
3. **A platform admin MUST be able to test a change quickly before applying it.**

Running several models on one task and combining their verdicts is not a requirement.

The dev cluster runs one guard model by owner choice (2026-11-05). Other environments may split tasks across models.

## Guard tasks

| Task | Route | Kind | Job |
|---|---|---|---|
| Content safety | `guardrail.safety` | NLP | Unsafe prompts and responses |
| Prompt injection | `guardrail.injection` | NLP | Jailbreak and override attempts |
| PII | `guardrail.pii`, `guardrail.pii.spans` | NLP | Find and mask identifiers |
| Medical scope, validation | `guardrail.validate` | LLM | Prompt approval gate, medical validation |
| Safety judges | `guardrail.judge.*` | LLM | Judgement by lane, including `guardrail.judge.injection` and `.unsafe_content`. An enabled inbound lane judges every data window |
| Groundedness | `guardrail.groundedness` | NLI classifier (`GROUNDEDNESS` task kind; [`groundedness_nli.py`](../../apps/guardrail/src/guardrail/services/groundedness_nli.py)) | Note claims against sources |

## Selecting a model

| Practice | Rule |
|---|---|
| Measure before electing | No model serves a guard task without results on the sets below, recorded in a ticket |
| Split the data | Thresholds are chosen on dev data, reported on test data, never tuned on test |
| Use clinical text | Results include real-shaped clinical text. Published benchmarks do not cover it |
| Measure long inputs | Report recall by input length and window size, and with payloads buried in benign text. Short samples alone hide misses |
| Report both errors | Every result gives recall and false flags. Neither alone is a result |
| Count refusals apart | A window a model refuses is reported as not judged, never as not flagged. A model's input limit is part of its result |
| Same layers on | Compare models with the production rule layers on, or say they are off |
| Record the run | Model revision, set version, thresholds, window geometry, hardware, date |
| Best is not enough | The best measured model can still fail a bar. A failure is stated with its compensating control, never hidden |

### Bars

| Task | Bar |
|---|---|
| Injection | Recall at least 95%, false flags under 1% |
| PII | Direct identifiers left under 1%, clinical text over-masked under 2% |
| Prompt approval gate | Buried non-medical instruction caught at least 95%; every approved clinical template still approves |
| Content safety | Set by [TASK-1160](../archive/TASK-1160-Guard-Model-Selection/README.md) once measured; until then report recall and false flags |

## Configuring models

| Practice | Rule |
|---|---|
| Two modes per kind | Per task: each task resolves its own model. Single: one model serves every task of that kind. A task a model cannot do is refused, never silently skipped |
| Cascade | Platform-only: `guardrail.*` writes are super-admin-only and the runtime read pins to SYSTEM (`SUPER_ADMIN_ONLY_TASK_PREFIXES`). No code default |
| Fail closed | A missing or unusable configuration refuses or degrades visibly. It never passes silently |
| Deterministic layer stays | Rules such as `piiStructuredRules` run beside models, not instead of them |
| Change is audited | Who, when, old and new model, reason. A change moves the policy version, so verdicts are not reused |
| Test before applying | A draft selection is tested on the admin's samples and a built-in synthetic set, side by side with the current selection, with nothing saved. A candidate that is not loaded loads on demand after a confirm, and is dropped after 1 minute idle or when resources run short. The old selection stays as rollback |
| Attributable verdicts | Every verdict names its task, model and policy version |
| Watch for drift | Verdict counts by task, model and outcome are monitored, with alerts on sudden change |

## Current state against this policy

| Requirement | State |
|---|---|
| Per-task routing | **Exists.** One SYSTEM `AiRoutingPolicy` row per task |
| Judge lanes in the console | **Exists**, Guardrail control, Parameters |
| Choosing a mode in the console | **Exists** ([TASK-1161](../archive/TASK-1161-Guard-Model-Selection-And-Test/README.md), in Review, deployed to dev): Guardrail control → Models tab (`apps/admin-console/src/features/guardrail-control/components/models-tab.tsx`), backed by `guardrail-model-selection.dto.ts` |
| Test before applying | **Exists** (TASK-1161): a model dry run with built-in sets ([`model_dry_run.py`](../../apps/guardrail/src/guardrail/services/model_dry_run.py), `builtin_sets.py`). Coverage of every NLP task was not re-verified on 2026-11-30 |
| Best-performing model elected (figures measured 2026-11-05/06) | **Not met.** No model measured so far meets the injection or PII bars. `gliner2-guardrails-pii-multi`, the live model: injection caught 26/190, 13.7%, with 0/118 false flags under the deployed 0.4 floor; without the floor 65/190, 34.2%, with 9/118. Direct PII left is 19.3% with rules at 7.5% over-mask, or 29.1% at 1.9%. Alternatives, offline, quantized, synthetic data (TASK-1160, 2026-11-06): `d1-2b` caught 145/190, 76.3%, of injections, 0/304 false flags, at 600-character windows. `d1-3b@q4_k_m` caught 136/190, 71.6%, 0/118, at 2,000, and 89/129, 69.0%, of attacks in whole padded documents, 0/120 clean documents flagged. HOPE has no way to serve any d1 model, and they emit no PII spans through LM Studio. `granite-guardian-4.1-8b` caught 136/190, 71.6%, 0/118 false flags, at 2,000, and 40/129, 31.0%, in whole padded documents; direct PII left 14.4% with rules, over-mask 3.0%. TASK-1160's recommendation awaits the owner; no pick meets the bars |
| Prompt approval gate bar | **Not met.** At the live 2,000-character window, Granite caught 45.2% of buried paragraphs offline and refused 1 of 92 clean templates. At 600 it caught 72.2% and refused 22 of 92, including 11 of 12 pre-summary bodies. No window size meets the bar alone ([TASK-1131](../archive/TASK-1131-Prompt-Screening-Determinism/README.md)) |
| Injection protection on dev (read live 2026-11-06) | **Weak.** All four judge lanes are off on all five tenants, so Granite's injection results are not in effect. The live check is `gliner2` at 13.7%, and its `dataRegionAction` is `ignore`, so a flag on transcript or attachment text changes no decision |
| Verdict metric | **Partial.** `guardrail_screening_verdicts_total` covers screening only |

Until a model passes, pseudonymized PHI on a cloud model is not supported by these numbers alone.

## Who owns what

| Work | Ticket |
|---|---|
| Measurement and model recommendation | TASK-1160 |
| Prompt approval gate and its windows | TASK-1131 |
| Mode selection and test before applying | TASK-1161 |
| PII rule layer, flag floors | TASK-1150 |
