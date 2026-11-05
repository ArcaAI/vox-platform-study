# Guardrail model policy

Owner direction, Tap Huynh, 2026-11-05. It replaces the one-model rule (TASK-1150 OD-18).

## The two requirements

1. **HOPE MUST use at least one best-performing model for guardrail and safety check tasks.** "Best" means measured here, on our own sets, not a published score.
2. **HOPE MUST let a platform admin configure guard and safety tasks with one or several models.** This is configuration, never a code change.

The dev cluster runs one guard model by owner choice (2026-11-05). Other environments may split tasks across models.

## Guard tasks

| Task | Route | Job |
|---|---|---|
| Content safety | `guardrail.safety` | Unsafe prompts and responses |
| Prompt injection | `guardrail.injection` | Jailbreak and override attempts |
| PII | `guardrail.pii`, `guardrail.pii.spans` | Find and mask identifiers |
| Medical scope, validation | `guardrail.validate` | Prompt approval gate, medical validation |
| Safety judges | `guardrail.judge.*` | Second-stage LLM judgement by lane |
| Groundedness | `guardrail.groundedness` | Note claims against sources |

## Selecting a model

| Practice | Rule |
|---|---|
| Measure before electing | No model serves a guard task without results on the sets below, recorded in a ticket |
| Split the data | Thresholds are chosen on dev data, reported on test data, never tuned on test |
| Use clinical text | Results include real-shaped clinical text. Published benchmarks do not cover it |
| Measure long inputs | Report recall by input length and window size, and with payloads buried in benign text. Short samples alone hide misses |
| Report both errors | Every result gives recall and false flags. Neither alone is a result |
| Same layers on | Compare models with the production rule layers on, or say they are off |
| Record the run | Model revision, set version, thresholds, window geometry, hardware, date |
| Best is not enough | The best measured model can still fail a bar. A failure is stated with its compensating control, never hidden |

### Bars

| Task | Bar |
|---|---|
| Injection | Recall at least 95%, false flags under 1% |
| PII | Direct identifiers left under 1%, clinical text over-masked under 2% |
| Prompt approval gate | Buried non-medical instruction caught at least 95%; every approved clinical template still approves |
| Content safety | Set by TASK-1160 once measured; until then report recall and false flags |

## Configuring models

| Practice | Rule |
|---|---|
| Per-task routing | Each task resolves its own model. One model may serve several tasks |
| Cascade | Tenant, then SYSTEM on absence (`00-project-context.md`). No code default |
| Fail closed | A missing or unusable configuration refuses or degrades visibly. It never passes silently |
| One or several | A task accepts one model, or several with a declared combination mode |
| Safety combines toward caution | For safety, injection and PII, any model flagging counts as a flag, unless an admin chooses otherwise and it is recorded |
| Availability is not agreement | A fallback serves when a model is down. It does not act as a second opinion |
| Deterministic layer stays | Rules such as `piiStructuredRules` run beside models, not instead of them |
| Change is audited | Who, when, old and new model, reason. A change moves the policy version, so verdicts are not reused |
| Check before activating | A candidate runs on the golden sets, then in shadow on live traffic with no effect, then is activated. The old election stays as rollback |
| Attributable verdicts | Every verdict names its task, model and policy version |
| Watch for drift | Verdict counts by task, model and outcome are monitored, with alerts on sudden change |

## Current state against this policy (2026-11-05)

| Requirement | State |
|---|---|
| Per-task routing | **Exists.** One `AiRoutingPolicy` row per task, tenant then SYSTEM |
| Judge lanes in the console | **Exists**, Guardrail control, Parameters |
| Several models on one task | **Missing.** `resolveDefault` answers "which one": no chain, no combination |
| Shadow evaluation before activating | **Missing** |
| Evaluation from the console | **Missing.** Benches are scripts under `apps/nlp/scripts` |
| Best-performing model elected | **Not met.** `gliner2-guardrails-pii-multi` fails both bars. Injection recall with the deployed 0.4 floor lies between 13.7% and 34.2%, false flags 0 to 7.6%; the 34.2% and 7.6% were measured without the floor (BUG-060 `threshold-sweep.md`). Direct PII left is 19.29% with rules, by replay of saved detections. TASK-1160 is measuring alternatives |
| Prompt approval gate bar | **Not met.** Buried instruction caught 4 of 13 in long prompts (TASK-1131) |
| Verdict metric | **Partial.** `guardrail_screening_verdicts_total` covers screening only |

Until a model passes, pseudonymized PHI on a cloud model is not supported by these numbers alone.

## Who owns what

| Work | Ticket |
|---|---|
| Measurement and model recommendation | TASK-1160 |
| Prompt approval gate and its windows | TASK-1131 |
| Multi-model configuration, shadow mode | Not yet ticketed |
| PII rule layer, flag floors | TASK-1150 |
