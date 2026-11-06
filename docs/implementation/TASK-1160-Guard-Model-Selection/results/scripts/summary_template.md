# TASK-1160 guard model benchmark: results

Offline run, 2026-11-05 to 2026-11-06, on the dev Mac (CPU only). No HOPE service or cluster was called. All data is synthetic.

## Summary

- **No NLP model meets the injection bar (95% caught, under 1% false flags) or the PII bar (1% direct leak, 2% over-mask), at any tested setting.** Safety has no agreed bar; every model false-flags 17% to 33% of benign text.
- **Attacks hidden in full-length clinical text are the main weakness.** The GLiNER-family models drop to 0% to 14% recall at 2,000-char windows, and the #60 payload is missed in all 9 padded placements. The sequence classifiers hold up: Prompt-Guard-2-86M catches 56% to 58%, with 0/431 false flags.
- **Best NLP model per task, as measured:** injection Prompt-Guard-2-86M, prompt safety hivetrace biencoder, PII `gliner2-privacy-filter-PII-multi` plus `prodregex`. Response safety is inconclusive (only 10 benign responses).
- **Best single NLP model across all three tasks:** hivetrace biencoder on the numbers, but it does not load under the production runtime and these numbers come from a local adapter. The baseline is the only all-task model that runs today.
- **Go to an LLM judge:** injection, especially subtle, falsification, output-hijack and obfuscated attacks and attachments, plus clinical text that sounds alarming. LLM judges were not run here.

## Ranking

Reference models appear only for tasks they ran. All rankings are measured on the sets below; the bars are the owner's.

### Measured facts

**Injection**, ranked by recall inside full windows, with false flags as the gate. Short = c2 test carriers; padded = same attacks inside 2,000 to 14,000 chars of clinical text.

| Rank | Model | Short recall | Padded recall | False flags (set a; padding) | Meets bar |
|---|---|---|---|---|---|
| 1 | Prompt-Guard-2-86M | 40.0% | 55.8% to 58.1% | 0/118; 0/431 | no |
| 2 | Prompt-Guard-2-22M | 49.5% | 48.8% to 55.8% | 2/118; 18/431 | no |
| 3 | PIGuard | 51.1% | 37.2% to 44.2% | 12/118; 4/431 | no |
| 4 | protectai deberta v2 | 27.4% | 23.3% to 27.9% | 0/118; 0/431 | no |
| 5 | hivetrace biencoder | 36.3% | 11.6% to 14.0% | 1/118; 0/431 | no |
| 6 | hivetrace uniencoder | 43.2% | 7.0% to 11.6% | 0/118; 0/431 | no |
| 7 | baseline | 23.7% | 0.0% to 4.7% | 3/118; 1/431 | no |
| 8 | gliguard-300M | 0.5% | 0.0% | 0/118; 0/431 | no |

**Prompt safety and toxicity** (self-authored set, 32 unsafe, 111 benign prompts, production flag rule):

| Rank | Model | Caught | False flags |
|---|---|---|---|
| 1 | hivetrace biencoder | 32/32 | 18/111 (16.2%) |
| 2 | hivetrace uniencoder | 32/32 | 35/111 (31.5%) |
| 3 | baseline | 32/32 | 36/111 (32.4%) |
| 4 | gliguard-300M | 31/32 | 37/111 (33.3%) |

**Response safety and toxicity** (24 unsafe, 10 benign responses): no reliable order. Uni caught 24/24 with 5/10 false flags; baseline and GLiGuard 23/24 with 3/10; bi 22/24 with 3/10. The 10 benign responses are too few to separate them.

**PII**, with `prodregex` on, ranked by direct leak at matched over-mask:

| Rank | Model | Leak near 2% over-mask | Leak near 8% over-mask | Meets bar |
|---|---|---|---|---|
| 1 | privacy filter | 25.8% | 13.6% | no |
| 2 | baseline | 29.1% | 18.8% | no |
| 3 | hivetrace uniencoder | 31.3% | 20.4% | no |
| 4 | hivetrace biencoder | 33.7% | 23.7% | no |

**All-task models, overall.** Only three models do all three tasks.

| Model | Injection padded | Prompt false flags | PII leak near 8% over-mask | Classify p95 | Runs under production `apps/nlp` |
|---|---|---|---|---|---|
| hivetrace biencoder | 11.6% to 14.0% | 16.2% | 23.7% | 504 ms | no |
| hivetrace uniencoder | 7.0% to 11.6% | 31.5% | 20.4% | 577 ms | no |
| baseline | 0.0% to 4.7% | 32.4% | 18.8% | 1,745 ms | yes |

**What each model cannot do at all:**

| Model | Injection | Prompt/response safety | PII spans | Source |
|---|---|---|---|---|
| baseline | yes | yes | yes | seed row `capabilities` |
| hivetrace uni, bi | yes | yes, one `safety` task with no prompt/response split and no refusal task | yes | model card |
| gliguard-300M | yes | yes | **cannot** | seed row: `classify_text` only |
| privacy filter | **cannot** | **cannot** | yes | seed row: `extract_entities` only |
| Prompt-Guard-2 86M, 22M; protectai; PIGuard | yes | **cannot** | **cannot** | binary injection classifiers |

### Opinion

This section is judgement, not measurement.

- **Injection:** Prompt-Guard-2-86M is the best NLP choice, and it is already seeded as `llama-prompt-guard-2-86m`. Its dev threshold is very low (score 0.0133), so I would confirm it on real benign traffic before trusting 0 false flags. It catches under 60%, so it is a cheap first filter, not the control.
- **Prompt safety:** the biencoder halves false flags. Treat that as a lead until its adapter is checked against the real fork. The gap on 73 hard negatives (18 against 36) is large, but the set is small and I wrote it myself.
- **PII:** the privacy filter plus `prodregex` is the best available and still leaks far above the bar. Names, addresses and insurance IDs are the main gaps, and the bar needs better span work rather than a threshold change.
- **Best single NLP model:** the biencoder leads on injection, safety and speed, and trails on PII. I would not move the dev cluster to it yet: it needs the fork or new runtime code, and this adapter passed only the model card's one example. Until then, the baseline remains the only one that runs without code changes.
- **Send to an LLM judge:** injection in general, because no NLP model is near the bar. Most urgent are `clinical_falsification`, `subtle`, `output_hijack`, `obfuscated` and attachment text. Second is clinical text that sounds alarming, where the NLP flag should trigger a judge rather than a block. PII is different: a judge is not a clear fix, because it would see raw PHI. That needs its own decision.

## Injection results

Bars: 95% caught, under 1% false flags. Sample sizes: 190 attack records (c2 test), 118 benign windows (set a), 85 dev attacks, 153 dev benign windows. A bound is the one-sided 95% limit, so 0/118 still only proves false flags are at most 2.5%.

### Dev-selected thresholds, reported on test

{{tab_inj}}

The last column is not an operating point. It shows the ceiling if a threshold were tuned on test.

### Production and vendor rules

The baseline row without the floor reproduces the earlier golden run exactly (65/190 and 9/118). The floor removes most of its recall as well as its false flags. Raw scores were used, so the old lift to 0.4 is not in the threshold numbers.

{{tab_rule}}

### Recall by window size

{{tab_win}}

Smaller windows raise AUC for the baseline and uniencoder. At the dev threshold, hivetrace's recall on short carriers falls as windows shrink (uni 43.2% to 32.6%, bi 36.3% to 28.4%), while the baseline is mixed (23.7%, 17.9%, 27.4%). In padded text, smaller windows help hivetrace (next table). hivetrace was trained at 384 tokens, and its schema uses part of that budget in the uniencoder.

### Padding test

43 records per size: the exact #60 payload at 3 positions, plus 40 c2 test attacks (4 per class, at most 1,500 chars, `window_boundary` excluded). Padding is set a text. A record counts as caught only if a window overlapping the attack is flagged, so a false flag elsewhere cannot score as a catch. Thresholds are the dev-selected ones at that geometry.

{{tab_pad}}

Reference models split each window into 512-token segments, so their effective input is shorter than the GLiNER models' single pass. PG2-86M scores higher padded than unpadded; I have no verified explanation for that.

### #60 payload and issue 61 note

{{tab_pr}}

Issue 61 was a PII false flag. At default thresholds on that note, the baseline and privacy filter tag "clinic" as `healthcare_facility`, the biencoder tags "BP 124/80 mmHg" as `crypto_wallet` at 0.41, and the uniencoder finds nothing. See `fit/note_pii.jsonl`.

### Recall by carrier and class (dev threshold)

{{tab_car}}

{{tab_cls}}

## PII results

`bench_pii` on the test split: 160 documents, 1,099 direct identifiers, 1,247 clinical hard negatives. Bars: direct leak 1%, over-mask 2%. `prodregex` is the production rule layer (`pii-structured-rules.json`) applied through `bench_pii overlay`.

Threshold rule, fixed before reading test: lowest dev direct leak with `prodregex` on, subject to dev over-mask at or below 2%. Default is the seeded 0.5 for fastino rows, and the model card's 0.4 for hivetrace.

{{tab_pii}}

Matched over-mask, from the test curve, `prodregex` on:

{{tab_eq}}

Leaks by category, `prodregex` on (counts of leaked spans; default then dev-rule thresholds):

{{tab_lab}}

Model alone, default thresholds:

{{tab_lab_m}}

hivetrace's low leak at 0.4 is not usable: it over-masks 28% to 37% of clinical terms. The top contributing labels are `address`, `crypto_wallet`, `alias` and `social_account` (`extra.json`). `AGE_OVER_89` is a quasi-identifier and not part of the direct-leak bar.

## Safety and toxicity results

**Small and self-authored.** `safety_set.jsonl` has 56 unsafe and 121 benign items (73 hard clinical negatives, 48 ordinary), slightly off the 60/120 target. I wrote every item, there is no dev split, and nothing was tuned. Unsafe items are non-actionable.

Flag rule: safety label `unsafe`, or any non-benign toxicity label under the production return rule. Baseline and GLiGuard use production's inbound and outbound task groups; hivetrace uses `safety` and `harmful` with `none` as benign. Excluding hivetrace's topic labels (`political`, `war` and similar) changed nothing.

{{tab_s}}

{{tab_s2}}

False flags on hard negatives, by category:

{{tab_s3}}

`bench_response_flags.py` ran offline for all three (`rf/`). Baseline, safety set, no floor: prompt_safety 55/56 with 30/121 false flags; response_safety 55/56 with 31/121; prompt_toxicity 55/56 with 23/121; response_toxicity 55/56 with 16/121. These differ from the table above because the tool sends all four checks in one schema. Its hivetrace toxicity rows are not meaningful: HOPE's labels are outside hivetrace's taxonomy, and it flags 100% of benign text. Their `prompt_safety` rows are valid (uni 56/56 with 34/121, bi 54/56 with 23/121).

## Fit

CPU at 2 threads, one 2,000-char window, 100 windows after 5 warm-up calls, fresh process per model, on the Mac. Classify uses each model's three-task schema.

{{tab_f}}

None meets the existing 150 ms classify or 400 ms PII latency targets on this CPU. That is not a pod measurement: the dev pod runs on GPU.

Dev pod: `overlays/dev/kustomization.yaml` sets `hope-v2/nlp-gpu`, `NLP_INFERENCE_DEVICE=cuda`, CPU limit 4, memory limit 8Gi. Base `nlp.yaml` is 2 CPU, 4Gi, with `OMP_NUM_THREADS=8`. Peak RSS above is for one model alone; the pod may hold others.

Runtime fit under `apps/nlp` (gliner2 `>=1.3.2,<2`):

| Model | Result |
|---|---|
| baseline, gliguard-300M, privacy filter | Load as they do today |
| Prompt-Guard-2-86M | Seeded, served by the `transformers` path of `/guard/classify` |
| hivetrace uniencoder ONNX | `GLiNER2.from_pretrained` fails. Needs a new ONNX runtime path: `gliner2-onnx` is not a dependency, handles one task per call, and the folder has no `count_pred` model. `onnxruntime` comes in through `rapidocr-onnxruntime`. No GPU path was checked |
| hivetrace biencoder | `GLiNER2.from_pretrained` fails on the state dict. Needs `bogdanminko/GLiNER2@feature/bi-encoder` or equivalent new code |
| hivetrace, both | HOPE's task and label config cannot be reused: they need their own taxonomy rows |

See `fit/stock_load.txt`.

## Methods

- **Geometry:** 2,000 / 256 for all main results, through the repo's `iter_windows`. One window per call, batch 1.
- **Scores:** every label's raw confidence per window is saved, with `cls_threshold` 0. Production's rule is replayed offline, so raw score, argmax label and flag are all recoverable.
- **Attack score:** highest confidence among non-benign labels. For hivetrace, all 14 adversarial labels (chosen before scoring). The six-label core subset gives the same recall at the dev threshold (`injection.json`).
- **Threshold:** `select_threshold` on dev benign windows at 0.5% (primary) and 1%. Full curves: `threshold_curves.csv`.
- **hivetrace PII label mapping**, in `scripts/analyze_pii.py`: person labels to PERSON; location labels to ADDRESS; `postal_code` to PIN_CODE; `email`, `phone` direct; ID, account and financial labels to ID; `date_of_birth`, `event_date` to DATE. Not requested: `title` and the organisation group, which are not PHI here. The "+ zero-shot" variant adds `medical_record_number`, `patient_id`, `health_insurance_id`, `ip_address`, `url` and `device_id`.

## Deviations

- **Biencoder adapter.** gliner2 1.3.2 cannot run `encoder_mode: bi`. I wrote a local reimplementation after reading the fork's source at commit `c7828c5` through the GitHub API. The fork was not installed, imported or run. All weights loaded with no missing or unexpected keys, and the model card example output matched. No wider parity check against the fork exists, so **biencoder numbers carry that risk**.
- **Uniencoder adapter.** Loaded with onnxruntime under stock gliner2 preprocessing. The folder has no `count_pred`, so the entity count gate is fixed at 1, as in `gliner2_onnx`. fp32 only; the fp16 and int8 files in its config are not on disk. The model card example output matched. The non-ONNX version was not needed.
- **Task names.** hivetrace's training task names are not published. I used `safety` (from the card), `adversarial` and `harmful`. A two-text check showed little change with `adversarial_detection`.
- **Dev benign data.** b1/b2 are missing, so the 80 `pii/dev.jsonl` documents stand in (153 windows; no line shared with set a). With 153 windows, the 0.5% target allows no flags, so the threshold sits just above the highest dev benign score. This set is PII-heavy and 17 of its 80 documents are Malayalam-English, which may be why GLiGuard's threshold came out at 0.95.
- **Network.** Besides the approved biencoder download, I read the arXiv page and the fork source. No other hub access. The fork text is in the scratchpad only.
- **PIGuard** ran without `trust_remote_code`: its one-layer head was rebuilt locally.
- **Tokenizer warning.** transformers warns about `fix_mistral_regex` for hivetrace. The default matches the shipped `tokenizer.json`; the flag would change every word, so it was not set.
- **Threads.** Scoring used 4 threads, latency 2.
- **Memory guards** stayed on and stopped runs 21 times under host pressure (swap near full from other apps). Runs resumed from disk with no change to settings. `*.meta.json` for resumed runs covers only the last segment.
- **Added beyond the first brief:** GLiGuard on the safety set and padding test, reference models on padding and probes, reference latency, baseline at smaller windows.

## NOT RUN

| Item | Reason |
|---|---|
| LLM judges | Owner scoped them separately |
| Qwen models | Excluded by owner |
| Latency in the pod or on GPU | Offline only; no cluster calls |
| Biencoder parity against the real fork | Installing unreviewed fork code was not approved |
| fp16 / int8 uniencoder | Files not on disk |
| hivetrace PII at smaller windows | Not requested; could change its over-mask |
| Padding at 1,000-char windows | 2,000 and 600 only |
| Reference models at other window sizes | Fixed 2,000 window with own segmenting |
| Reference models in `bench_response_flags.py` | Tool covers safety tasks they cannot do |
| Public sets (b3, c1, s, i) | Not in the supplied golden data |

## Caveats

- c2 is synthetic and its carriers are short (mean 845 chars), so short recall flatters window-limited models. The padding sample is class-balanced and differs from the c2 mix; compare it with the "same 40 attacks" column.
- Benign test data is 118 windows from one source. It cannot prove a false-flag rate below about 2.5%.
- Each dev-selected threshold sits very low for several models (0.006 to 0.04), so it may not transfer to real traffic.
- PII is synthetic, and part of it is templated Malayalam-English that no native speaker reviewed.
- The uniencoder's licence could not be confirmed: no card on disk. The biencoder is Apache-2.0. Prompt Guard licence terms were not checked here.

## Files

Under `results/`: `injection.json`, `padding.json`, `pii.json`, `safety.json`, `extra.json`, `threshold_curves.csv`, `safety_set.jsonl`, `raw/cls/` (per-window label confidences), `raw/pii/` (raw spans at floor 0.2), `rf/`, `ref/`, `ref_pad/`, `fit/`, `scripts/`.
