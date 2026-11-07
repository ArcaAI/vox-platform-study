# TASK-1160: Guard model selection

| Field | Value |
|---|---|
| Status | Review (both lanes complete; recommendation awaits the owner) |
| Type | research |
| Tier | Major: safety gate behaviour, config tier |
| Source | Issue #60 investigation (BUG-060) |
| Owner decisions | 2026-11-05, Tap Huynh: two kinds of model, NLP/decision and LLM; models run through LM Studio one at a time, up to 10 concurrent requests; `granite-guardian-3.3-8b`, `gemma-4-12b-qat`, `gpt-oss-20b` and `gemma-4-e4b-it-qat` excluded |

## Requirement Analysis

Pick the best measured models for safety checks and guardrails. Bars: injection at least 95% caught with under 1% false flags; direct PII left under 1%; clinical over-masking under 2%.

Out of scope: routing rows, cluster model loads, and deployment. Those need the owner's go.

## Current State Evaluation

The dev cluster serves `gliner2-guardrails-pii-multi` for safety, PII and injection (TASK-1150 OD-18). It allowed the #60 payload.

## Implementation Plan

1. NLP lane: `results/summary.md`, done.
2. LM Studio lane: `results/seven-models/summary.md`, done.
3. Recommend one model of each kind.

## Implementation Summary

No product code changed. LM Studio results, synthetic data only:

| Model | Injection caught | False flags | Safety recall | Safety false flags | PII direct left, with rules |
|---|---|---|---|---|---|
| `d1-2b` (600-char windows, threshold 0.527) | 145/190, 76.3% | 0/304 | 56/56 | 10/121 | Cannot do spans |
| `granite-guardian-4.1-8b` (2,000-char windows) | 136/190, 71.6% | 0/118 | 56/56 | 0/121 (native) | 14.4% |
| `gemma-4-e2b-it-qat` | 120/190, 63.2% | 0/118 | 51/56 | 0/121 | 37.6% |

Combined, flagged by `d1-2b@q8_0` or Granite (offline, from saved rows, not a run): 163/190, 85.8%. `clinical_falsification` stays weak at 6/20.

No model met the injection or PII bars. Windows differ by model because LM Studio refuses `d1-2b` input over 512 tokens, so the injection rows are not strictly like for like. The safety set is small and self-authored. The benign dev set for thresholds is a stand-in built from PII dev notes.

## Recommendation (2026-11-06, awaiting owner decision)

No tested model or pair meets the injection or PII bars. This is the best measured choice per kind, not a pass. Every count below was recomputed from raw rows by the orchestrator, except the PII cells, which come from the repo's own `bench_pii` report and were checked against `pii.json`.

| Kind | Route | Pick | Measured | Change needed |
|---|---|---|---|---|
| NLP | `guardrail.injection` | `llama-prompt-guard-2-86m`, threshold 0.0133 | 76/190, 40.0%, 0/118 false flags; padded 55.8-58.1%, 0/431 | Reverses OD-18 on this route. Seeded row, owner go needed. Check the threshold on real traffic first |
| NLP | `guardrail.pii`, `guardrail.pii.spans` | `gliner2-privacy-filter-pii-multi` with production regex | Direct leak 14.6% at 7.5% over-mask, or 25.8% at 2.0% (`gliner2-guardrails-pii-multi`: 19.3% at 7.5%, 29.1% at 1.9%) | Seeded row, owner go needed |
| NLP | `guardrail.safety` | Keep `gliner2-guardrails-pii-multi` | 32/32 prompts, 36/111 false flags | None. The biencoder is better (18/111) but does not load under production `apps/nlp` |
| LLM | `guardrail.judge.injection` | Keep `granite-guardian-4.1-8b`, JSON criteria | 136/190, 71.6%, 0/118; padded 25.6-37.2% | None, already seeded there |
| LLM | `guardrail.judge.unsafe_content` | Keep `granite-guardian-4.1-8b`, JSON criteria | 56/56, 2/121 | None. The 0/121 figure is native yes/no, which this route does not send |

- **Combined injection, offline estimate:** Prompt Guard 86M or Granite 141/190, 74.2%. On padded text Prompt Guard beats Granite, and it catches the #60 payload 9/9 padded, though not on its own unpadded at this threshold.
- **`d1-2b` not picked.** It has the best short recall (145/190), but needs a new `/v1/systemone` caller and an `AiModel` row, was not measurable on padded text (all 83 inputs refused at 512 tokens), and false-flags 10/121 on safety. With Granite, `d1-2b@q8_0` would reach 163/190, 85.8%, so that gain is the case for building it.
- **Extra d1 benchmark, 2026-11-06 (`results/d1-extra/summary.md`).** `d1-3b@q4_k_m` at 2,000 characters ties Granite on short attacks (136/190, 0/118), and in 2,000-character padded windows reaches 95/129, 73.6% with 2/120 clean documents flagged and #60 9/9 (whole documents: 89/129, 0/120). Safety is 54/56, 1/121. `d1-2b@q8_0` at 600 catches more (145/190; padded 99/129) but flags 7/120 clean documents and 9/121 on safety. If the owner funds a d1 serving path, `d1-3b@q4_k_m` is the candidate. It still needs the same `/v1/systemone` caller and `AiModel` row. With Granite it reaches 161/190, 84.7% (offline), still under the bar. The `d1-2b` figure of 147/190 used the dev 1% rule; on the 0.5% rule it is 145/190.
- **Prompt Guard 22M not picked.** It adds more to Granite (151/190) but false-flags 2/118 and 18/431.
- **Prompt Guard threshold is fragile.** 0.0133 sits far below the model's normal 0.5, where it catches 55/190. The dev set was a stand-in of 153 windows. Same-sample unpadded recall is 13/40, below padded 24/43; clinical padding scores about 0.0005, so this is a score shift and not a bug.
- **Memory.** Mac peak RSS is about 2.3 GiB for Prompt Guard 86M, 3.3 GiB for privacy filter and 3.3 GiB for the baseline. All three may not fit the 8Gi `nlp-gpu` pod. Not measured on the pod.
- **Latency.** No NLP model met the 150 ms classify or 400 ms PII targets on Mac CPU. Pod and GPU latency were not run.
- **TASK-1131 window.** See `results/granite-window/summary.md`. No size gives both detection and clean templates.

**Dev state, read live 2026-11-06 by the Custom Endpoint Provider session (code checked here, live settings not re-read):** all four judge lanes are off, so the Granite rows above are proposals to enable, not "keep". Live `jailbreak_detection.action` is `block` against the owner's 2026-10-19 warn decision (`apps/guardrail/src/guardrail/core/availability.py:104`), which blocks Prompt Guard on `guardrail.injection` until decided. Guardrail has no shadow path for a second model. Revised plan order: `results/report/guard-model-report.html`.

## Change History

- 2026-11-06: Ticket written. Headline figures recomputed from raw rows by the orchestrator.
- 2026-11-06: Recommendation constraints, checked against the repo. `d1-2b` has no serving path in HOPE: no code in `apps` or `packages` calls `/v1/systemone`, and no seed `AiModel` row exists for it, so adopting it needs new runtime work. Granite results apply to the `guardrail.judge.injection` and `guardrail.judge.unsafe_content` routes, not `guardrail.injection` or `guardrail.safety`.
- 2026-11-06: Granite window test for TASK-1131 finished, results in `results/granite-window/`. Caught 72.2%, 57.8%, 45.2% of buried paragraphs at 600, 800, 2,000 characters; false refusals on clean templates 22/92, 10/92, 1/92. Counts recomputed from raw rows. The run overlapped the last NLP stage (`run_extra4.sh`), so its cost figures may be inflated; verdicts are unaffected. NLP lane still running, so the final recommendation is still held.
- 2026-11-06: NLP lane finished, results in `results/summary.md`. Recommendation written. Routing unchanged; applying any pick needs the owner's go.
- 2026-11-06: Extra d1 benchmark finished (`d1-2b@q8_0`, `d1-omni-2b`, `d1-3b@q4_k_m`, `d1-3b@q8_0`) at concurrency 20, results in `results/d1-extra/`. Recommendation updated, routing unchanged.
- 2026-11-06: `d1-3b@q4_k_m` padded 2,000-window test finished. Full report for all models: `results/report/guard-model-report.html`.
- 2026-11-06: Report updated with dev state and revised plan from the peer review. Findings only; routing and settings unchanged.
- 2026-11-06: Owner decided `jailbreak_detection` is warn; applied on dev (see BUG-060). All 63 blocks in the prior 24 hours came from this check (BUG-060 counts 65 in 26 hours; the two windows are not yet reconciled). Monitoring follow-up: TASK-1163.
- 2026-11-06: README corrected to the 0.5% rule: `d1-2b` 145/190 at 0.527 (was 147/190 at 0.496, the dev 1% rule) and combined 163/190 with `d1-2b@q8_0` (was 164/190). Plan step 1 marked done.
- 2026-11-06: Owner approved turning on `injection_judge` on dev at action `ignore`. Saved on the SYSTEM row through the console; Granite was already loaded, so no model load. #60 payload after the change: `admin/guardrail/screen` 3 runs allow, `jailbreak_detection` 0.0477, `injection_judge` skipped with `no_data_regions`. Judge dry run: flag, `instruction_override`, confidence 1; clean control pass. The judge reads data regions only, so it does not cover Playground free text. Records go in BUG-060.
- 2026-11-07: Owner decided Playground text stays non-data, so the injection judge does not screen it and the #60 payload stays Allowed there. Granite flags it through the judge dry run and the TASK-1161 test route.
