# TASK-1164 lane G: GPU proof (AC-1) and performance envelope (AC-2)

## Summary

`apps/vllm` served its first real requests on GPU: `dell` GPU0 (RTX 2000 Ada 16 GB, sm_89), 2026-11-07.
**AC-1 met for the ml-en checkpoint.** vLLM matches an HF transformers greedy decode of the same weights:
0.406 vs 0.413 WER against ground truth on the TASK-994 fixtures, with 30/30 short clips identical.
**AC-2 measured.** Use fp16 with CUDA graphs (`enforceEager` false), `maxNumSeqs` 64 and `vramGiB` 6 (8 for large-v3); fp8 and eager are both worse.
0.33.0 is within noise of 0.30.0 and the shell works unchanged on it.
**Not run on `dell`:** the Docker image build. Docker's data root shares `/dev/vdb` with the cluster, and one vLLM image would cross kubelet's 85 % image-GC line (§6). The orchestrator decided the venv route (2026-11-07). CI already builds the 0.30.0 image; the 0.33.0 image build is a CI follow-up.
**AC-5 met for Cohere-Transcribe** (`transcription` family, 0.30.0): English WER 0.011, identical to HF transformers, and a wrong family is refused `FAMILY_UNSUPPORTED` (409) with no GPU allocation. The three follow-ups the first run found are **fixed and re-verified** on trial `cb976944e`: lane F `c3c218ba6`, lane R `dcf643b23` (§AC-5.1).
**Python 3.12 (the image's interpreter):** the 0.30.0 rerun on 3.12 matches the 3.11 results: AC-1 identical clip for clip, envelope within noise (§2a).
Every run used a host venv with the same pinned vLLM and this branch's shell code instead.

## 1. Setup (what was actually run)

| Item | Value |
|---|---|
| Host / GPU | `dell` (the live dev k3s node), **GPU0 only** (`CUDA_VISIBLE_DEVICES=0`), RTX 2000 Ada 16 380 MiB, driver 590.48.01. GPU0 sat at 4 MiB before and after every run |
| Engine | vLLM **0.30.0** (torch 2.13.0+cu130, transformers 5.17.0) and **0.33.0** (torch 2.14.0+cu130), each in its own `uv` venv under `~` on the root disk. Python 3.11.17 for the main runs (the shell declares `<3.12`). Then a **Python 3.12.15** 0.30.0 venv, matching the image, with `requires-python` relaxed to `<3.13` in a copy, as the Dockerfile's `--ignore-requires-python` does. That install was unlocked, so it resolved transformers 5.22.2 (the lock pins 5.17.0) |
| Shell | this branch's `hope_vllm` (`uvicorn --factory hope_vllm.main:create_app`), unmodified |
| Control plane | `apps/vllm/scripts/stub_control_plane.py`: serves `serving-spec` + `effective-config` from a JSON file, specs validated against `hope_vllm.spec.ResolvedServingSpec` |
| Models (fp16 safetensors, read-only from `/mnt/data/models-cache`) | `ml-en-turbo` = `taphuynh/whisper-turbo-ml-en-codeswitch-fullft-2607.29.1-fp16` (vocab-pruned, 23 641 tokens) · `openai-large-v3-turbo` · `openai-large-v3` |
| Out-of-image setup needed | flashinfer JIT-compiles its sampling kernels on first use: the venv's `ninja` on `PATH` + `CUDA_HOME=/usr/local/cuda-13` (`bench_envelope.sh` does both). The first build took ~2 min (0.30) and longer than 120 s (0.33), then was cached |

Scripts: `bench_correctness.py` (AC-1), `bench_envelope.sh` + `bench_concurrency.py` (AC-2), `bench_residency.sh` (two engines / evict).

## 2. AC-1: correctness (`ac1_results_vllm030.json`, `ac1_results_vllm033.json`, `ac1_results_fp8.json`)

Clip sets (audio outside git):

- `ml`: 20 TASK-994 ml-en clips (Woodman-2 `output_aligned`, 9.5–21.8 s, 276.9 s total, aligned ground truth).
- `ml_short`: 15 `thennal/msc` clips (≤ 12 s).
- `ml_gmasc`: 15 `thennal/GMaSC` clips (≤ 12 s).
- `en`: the three repo clinical fixtures `apps/stt/tests/e2e/fixtures/clinical/*` (22–26 s).

The ml-en fine-tune was **trained on MSC and GMaSC** (model card), so its absolute WER there is not a held-out number. Only the parity column means something on those two sets.
Reference: HF transformers greedy decode (`num_beams=1`, forced language, `max_new_tokens=440`) of the **same checkpoint directory**, plus faster-whisper/CT2 (`beam_size=1`) where a CT2 sibling exists.
Corpus WER / CER after NFC, lower-case and punctuation stripping.

| model | set | vLLM 0.30 vs truth | vLLM 0.33 vs truth | HF vs truth | CT2 vs truth | vLLM 0.30 vs HF | identical (0.30) | `x_hope.truncation` (0.30) |
|---|---|---|---|---|---|---|---|---|
| ml-en-turbo | ml (20) | 0.406 / 0.317 | 0.403 / 0.308 | 0.413 / 0.317 | 0.639 / 0.580 ¹ | 0.040 / 0.018 | 11/20 | 9× `token_budget_exhausted` |
| ml-en-turbo | ml_short (15) | 0.018 / 0.002 | 0.018 / 0.002 | 0.018 / 0.002 | 0.018 / 0.002 | 0.000 / 0.000 | 15/15 | 0 |
| ml-en-turbo | ml_gmasc (15) | 0.000 / 0.000 | 0.000 / 0.000 | 0.000 / 0.000 | 0.021 / 0.019 | 0.000 / 0.000 | 15/15 | 0 |
| ml-en-turbo | en (3) | 0.076 / 0.032 | 0.076 / 0.032 | 0.071 / 0.028 | 0.071 / 0.028 | 0.006 / 0.004 | 2/3 | 0 |
| openai-large-v3-turbo | en (3) | 0.005 / 0.007 | 0.005 / 0.007 | 0.005 / 0.007 | 0.005 / 0.007 | 0.000 / 0.000 | 3/3 | 0 |
| openai-large-v3 | en (3) | 0.016 / 0.008 | 0.016 / 0.008 | 0.016 / 0.008 | — | 0.000 / 0.000 | 3/3 | 0 |
| openai-large-v3-turbo | ml (20) | 1.029 / 0.888 | 1.029 / 0.891 | 1.082 / 0.995 | 0.992 / 0.962 | — ² | 0/20 | 20× `token_budget_exhausted` |
| openai-large-v3 | ml (20) | 1.163 / 0.986 | 1.177 / 0.987 | 1.060 / 0.920 | — | — ² | 1/20 | 13 (both reasons) |

Errors: 0 HTTP errors across all 159 shell requests per version.
fp8 (0.30, ml-en): ml 0.413 / 0.319 against truth, but 0.103 / 0.042 against HF (fp16: 0.040 / 0.018). English 0.103 / 0.055 against truth (fp16: 0.076 / 0.032). **fp8 costs accuracy.**

¹ **CT2 is not a fair reference for this checkpoint on long clips.** Two findings:
(a) CTranslate2 decides `is_multilingual` from the vocab size (≥ 51 865). The pruned ml-en checkpoint therefore reads as English-only, and faster-whisper silently forces `language="en"`.
The same check exists in `apps/stt/src/stt/streaming/faster_whisper_batch_decoder.py:283`, which logs `stt.asr_batch.english_only_model` and decodes this model as `en`.
The harness proxies the flag (`--force-multilingual`) to get a real `ml` decode.
(b) Even then, CT2 stops at ~224 decoder tokens on this checkpoint: 224 tokens at default, 222 with `max_new_tokens=440`, ending mid-UTF-8 sequence.
So on 10–20 s Malayalam clips its text is ~half length. On the short sets (no budget pressure) CT2 = HF = vLLM.

² Base OpenAI Whisper does not handle Malayalam: it loops until the token budget is spent. Its WER is above 1 and pairwise parity is meaningless; the rows are kept only for the truncation flags.

**Truncation.** Whisper's decoder context is 448 tokens. Byte-level BPE spends roughly 1–2 tokens per Malayalam character, so the ml-en model exhausts the budget on 9 of the 20 TASK-994 clips (> ~12 s).
Every one is flagged `finish_reason: length` / `token_budget_exhausted`, and HF truncates the same clips the same way.
STT's ~7 s windows stay well inside the budget; no envelope request below flagged truncation. The `short_output_for_voiced_audio` heuristic fired only on the looping base models.

### 2a. Python 3.12 rerun (`ac1_results_vllm030py312.json`, `ac2_envelope.json` → `vllm030py312/*`)

vLLM 0.30.0 on Python 3.12.15 with the same shell code: all 159 AC-1 requests return 200, with **the same WER/CER as the 3.11 run in every row** (ml-en ml 0.406 / 0.317, 11/20 identical to HF; en 0.076 / 0.032). There were no tracebacks.
Envelope (ml-en, seqs 64, graphs): N=48 p50 2282 / p95 3525 ms, N=64 saturation 52.40 audio-s/s, peak 6068 MiB, cold 25.9 s. The 3.11 run gave 2256 / 3559 ms, 52.40, 6068 MiB.
The first warm on 3.12 took 151 s, because flashinfer JIT-rebuilt its kernels for the new interpreter.
Running the pure-Python shared packages on 3.12, as the image does with `--ignore-requires-python`, showed no fault.

## 3. AC-2: envelope (`ac2_envelope.json`)

`bench_concurrency.py` runs N realtime streams, each posting 7 s windows on the real-time schedule, 6 windows per stream per step. Pass = keeps up, no errors and commit p99 ≤ 15 s.
ml runs use the 20 TASK-994 clips concatenated (276.9 s); English runs use `apps/stt/tests/e2e/fixtures/20260206_…_en.wav`. Peak VRAM is GPU0 `memory.used` sampled every 250 ms.
RTF at saturation = 1 / (audio-s/s): 52.6 audio-s/s ⇒ RTF 0.019.

### ml-en-turbo, ml audio (fp16, `vramGiB` 6)

| vLLM | config | p50 / p95 ms @N=1 | @N=16 | @N=32 | @N=48 | max passing N | saturation audio-s/s (N=64) | peak VRAM MiB | cold load s |
|---|---|---|---|---|---|---|---|---|---|
| 0.30.0 | seqs 64, graphs | 771 / 1000 | 733 / 1154 | 1015 / 1554 | 2256 / 3559 ³ | **48** ³ | **52.6** | 6068 | 25.3 |
| 0.30.0 | seqs 64, **eager** | 2113 / 2785 | 2100 / 3403 | 2782 / 4300 | — | 32 ⁴ | 50.4 | 6054 | 22.8 |
| 0.30.0 | seqs 32, graphs | 790 / 1018 | 723 / 1144 | 1015 / 1532 | — | 32 ⁴ | 51.6 | 6036 | 33.1 |
| 0.30.0 | seqs 16, graphs | 762 / 992 | 732 / 1189 | 1024 / 1677 | — | 32 ⁴ | 48.1 (74× 429 at N=64) | 6052 | 32.2 |
| 0.30.0 | seqs 64, graphs, **fp8** | 715 / 899 | 788 / 1191 | 1108 / 1677 | — | 32 ⁴ | 48.4 | 6062 | 45.4 |
| 0.33.0 | seqs 64, graphs | 815 / 1033 | 780 / 1245 | 1064 / 1729 | 2323 / 3675 | **48** | **52.4** | 6116 | 26.9 |
| 0.33.0 | seqs 64, **eager** | 2191 / 3091 | 2197 / 3556 | 2791 / 4495 | 4098 / 6564 | 48 | 49.3 | 6102 | 25.0 |
| 0.33.0 | seqs 64, graphs, **fp8** | 680 / 910 | 747 / 1178 | 1090 / 1702 | 3507 / 5821 | 48 | 48.9 | 6092 | 47.4 |

³ From the repeat run with the 40/48 steps (`mlen_s64_graph_fine`): N=40 p95 2095 ms, N=64 52.4 audio-s/s.
⁴ That run's ladder was 1/4/8/16/32/64 (no 40/48 step). 64 failed, so "32" is a ladder floor, not a measured limit.

### Base models, English audio (0.30.0, fp16, graphs, seqs 64)

| model | `vramGiB` | p50 / p95 ms @N=1 | @N=32 | @N=64 | @N=96 | max passing N | saturation audio-s/s | peak VRAM MiB | cold load s |
|---|---|---|---|---|---|---|---|---|---|
| openai-large-v3-turbo | 6 | 164 / 207 | 152 / 171 | 235 / 254 | 5241 / 8396 | **96** (128 fails) | **80.7** | 6070 | 25.9 |
| openai-large-v3-turbo, seqs 128 | 6 | — | — | 241 / 287 | 5629 / 8633 | 96 | 79.7 | 5966 | 36.6 |
| openai-large-v3 | 8 | 303 / 324 | 398 / 475 | 4860 / 7608 | — | **64** (near saturation) | 55.6 | 8068 | 28.1 |

**Reading.**
- Capacity is set by **output tokens**, not audio length. The same turbo backbone carries ~80 audio-s/s of English but ~52 of Malayalam.
- `max_num_seqs` above 32 changes nothing until saturation. 16 is too small: at 64 streams the shell's own `maxNumSeqs × inflightFactor` admission returns 429.
- CUDA graphs (`enforceEager` false) are worth ~3× latency at low load. fp8 is no faster on sm_89 for these small models and costs accuracy (§2).
- Peak VRAM sits at the reservation (`vramGiB` ⇒ `gpu_memory_utilization`) plus ~100 MiB in every run. The pool's GiB accounting matches the card.

**Recommended `serving` for the model rows (dev sm_89):**

| model | `vramGiB` | `maxNumSeqs` | `enforceEager` | quantization |
|---|---|---|---|---|
| ml-en (arcaai-whisper-large-ml-en-vllm) | 6 | 64 | false | none (fp16) |
| openai large-v3-turbo | 6 | 64 | false | none (fp16) |
| openai large-v3 | 8 | 64 | false | none (fp16) |

Per-GPU planning on this card: **≈ 40–48 concurrent ml-en streams** (p95 ≤ 3.6 s), ≈ 64–96 English turbo streams.
Production is an A6000 (sm_86): fp8 is refused there anyway (TASK-1010 OD-11), and these numbers do not transfer.

## 4. vLLM 0.30.0 vs 0.33.0 (OD-4)

- Shell: works unchanged on 0.33.0. Same `AsyncEngineArgs` path, same decoder, all 159 AC-1 requests returned 200.
- Accuracy: equal (ml-en 0.403 / 0.308 vs 0.406 / 0.317; short and English sets identical).
- Throughput: equal within run-to-run noise (52.4 vs 52.6 audio-s/s; N=48 p95 3675 vs 3559 ms). 0.33 is ~3–5 % slower on low-load latency.
- Cold load: equal (26.9 vs 25.3 s).

**Recommendation: no measured performance reason to move. Upgrading is acceptable on equality** (OD-4's "equal or better" is met), and 0.31+ carries the >30 s offline-crash fix (#57769).
It still depends on the 0.33.0 image (`VLLM_IMAGE=vllm/vllm-openai:v0.33.0@sha256:…`) building and passing the Trivy gate. That is a **CI follow-up**: no image was built on `dell` (§6). The 0.33.0 result here is the venv engine.

## 5. Two engines on one card, and evict → load (`residency/`)

**Two resident.** Pool `vramBudgetGiB` 12, `maxResidentEngines` 2. ml-en (6) then openai-turbo (6): GPU0 6028 → **12 051 MiB** (peak 12 133). `/api/v1/engines` lists both.
With N streams on each model concurrently (ml audio to both): at 16 + 16 both pass (ml-en p95 2.9 s, turbo p95 6.5 s); at 32 + 32 both fail (24.2 + 20.9 audio-s/s).
The engines **time-share the GPU**: two resident engines give model variety, not capacity. Combined ≈ 45 audio-s/s, below one engine's 52.

**Evict → load.** Pool budget 6, `maxResidentEngines` 1. Warm A, then B, then A, with GPU0 sampled every 100 ms (`vram_trace.csv.gz`):

| warm | wall s | `load_seconds` | GPU0 back to baseline (4 MiB) | GPU0 after |
|---|---|---|---|---|
| ml-en (cold) | 23.5 | 23.5 | — | 6028 |
| openai-turbo (evicts ml-en) | 18.0 | 16.7 | **+1.3 s** after the request | 6028 |
| ml-en (evicts turbo) | 16.4 | 15.2 | **+1.2 s** | 6028 |

Memory is actually freed: release-before-build reaches 4 MiB before the next engine allocates. The counters read `hope_vllm_engine_evictions_total 2`, `hope_vllm_engine_loads_total{result="loaded"} 3`.
Switching models costs ~1.3 s eviction plus a ~15–17 s load on this host with warm compile caches.

## 6. Not run, and why

| Item | Why |
|---|---|
| `docker build -f apps/vllm/Dockerfile` (0.30.0 and 0.33.0) | Docker's data root on `dell` is `/mnt/data/docker`, on `/dev/vdb`, the same disk as k3s containerd and every PVC. That disk had 103.0 GB free of 527.3 GB (80.5 % used). Kubelet `imageGCHighThresholdPercent` is 85, which leaves ~24 GB before k3s starts deleting unused cluster images. vllm-openai amd64 is 8.73 GB (0.30) / 9.74 GB (0.33) compressed, ~25–30 GB stored. Orchestrator decision (2026-11-07): build no image on `dell` and do not let `/dev/vdb` grow. **0.30.0: CI already builds this Dockerfile** (the dev overlay pins `hope-v2/vllm@sha256:7f9699…`), so only the on-`dell` build is NOT RUN. **0.33.0: image build is a CI follow-up.** The Dockerfile is unchanged and its stale "AUTHORED, NOT YET BUILT" header stays, since there is no on-hardware proof of the image itself. Python 3.12 is covered by §2a; the image's preinstalled flashinfer and its non-root user remain unproven on GPU |
| CT2 reference on long ml-en clips | not comparable (§2 note ¹) |

## AC-5: Cohere-Transcribe through the `transcription` family (`ac5_*`)

Run on 2026-11-07, vLLM **0.30.0** (py3.11 venv, locked; 0.33.0 was not needed). The code is the orchestrator's trial merge `71ca104aa` (lane F `c5964722c` + lane R `fcf6a0d3e` + lane B), whose `apps/vllm/src` was copied to `dell` and installed editable.
Lane F's and lane R's commits are **not** in this branch.

| Item | Value |
|---|---|
| Spec (`ac5_spec.json`) | `family: "transcription"`, `kind: asr`, `computeType: bfloat16` (the checkpoint is BF16, 4.13 GB), `vramGiB` 8, `maxNumSeqs` 64. Validates against lane F's `hope_vllm.spec.ResolvedServingSpec` |
| Checkpoint | `CohereLabs/cohere-transcribe-03-2026` @ `0a928bea…` (`CohereAsrForConditionalGeneration`, registered in vLLM 0.30.0) |
| Languages | `en fr de es pt it nl pl el ar ko ja vi zh` (vLLM `ISO639_1_SUPPORTED_LANGS`, same as `config.json`). **No Malayalam, so the ml sets were skipped** |
| `max_audio_clip_s` | **35** (`SpeechToTextConfig` = `hf_config.max_audio_clip_s`, `overlap_chunk_second` 5, `sample_rate` 16000) |
| Load | cold 173.7 s, first load of this architecture with compile + JIT. GPU0 7889 MiB resident; peak 8063 MiB under load |

**Correctness (`ac5_score_en.json`)**, English clinical fixtures (3 clips, 72.0 s). HF reference = transformers 5.17.0 native `CohereAsrForConditionalGeneration` + `CohereAsrProcessor` on the same directory: greedy, bf16, punctuation on, no remote code.

| decoder | WER / CER vs truth | vs HF | identical | finish |
|---|---|---|---|---|
| vLLM 0.30.0 (run 1) | 0.011 / 0.013 | 0.000 / 0.000 | 3/3 | `stop` ×3 |
| vLLM 0.30.0 (run 2) | 0.011 / 0.013 | 0.000 / 0.000 | 3/3 | `stop` ×3 |
| HF transformers | 0.011 / 0.013 | — | — | — |

Decode 368–393 ms per 22–26 s clip once warm. `x_hope.truncation` is `null` for this family; the Whisper heuristics are not applied, by design. The HF reference needed `librosa` (CohereAsrFeatureExtractor), which was added to the venv after the serving runs.

**Envelope (`ac5_bench_en.json`)**, 7 s windows, English WAV: N=1 p50 157 / p95 199 ms; N=32 155 / 180 ms; N=48 153 / 280 ms; N=64 1859 / 3066 ms. All pass, 63.8 audio-s/s at N=64, peak 8063 MiB.

**Cases (`ac5_cases.json`):**

| case | result |
|---|---|
| family `transcription` on `distilgpt2` (GPT2LMHeadModel, no `SupportsTranscription`), `/v1/audio/transcriptions` | **409** `model_not_servable`, message `FAMILY_UNSUPPORTED — … GPT2LMHeadModel does not implement SupportsTranscription`. No 500, and GPU0 stayed at 4 MiB: refused before any weights load |
| same model, `POST /api/v1/engines/warm` | **503** `{"detail":{"code":"FAMILY_UNSUPPORTED"}}`. Inconsistent with the 409 on the OpenAI route. **Fixed in `dcf643b23`** (§AC-5.1) |
| language omitted | 200; vLLM logs "Defaulting to language='en'" |
| **`language=ml`** (not in `supported_languages`) | **200**, decoded with an `<|ml|>` prompt (English transcript of English audio). vLLM 0.30.0's `SupportsTranscription.validate_language` (`interfaces.py:1361`) only WARNS for a valid ISO 639-1 code the model does not support, and raises only for non-ISO codes. **The adapter's `400 unsupported_language` therefore never fires for e.g. `ml`** **Fixed in `c3c218ba6`** (§AC-5.1) |
| 29.0 s clip | 200, transcribed |
| **32.0 s clip** (inside Cohere's 35 s) | **400 `audio_too_long`**: the route's global 30 s window (`audio.MAX_WINDOW_SECONDS`) refuses it before the engine's own 35 s limit is consulted, so Cohere can never use 30–35 s. The message also says "Whisper encodes at most 30s", which is wrong for this family. **Fixed in `c3c218ba6`** (§AC-5.1) |
| 40.0 s clip (over 35 s) | 400 `audio_too_long`, the same 30 s refusal. Never split, never cut |

### AC-5.1: re-run on the fixes (`ac5_cases_v2.json`, `ac5_score_en_v2*.json`)

Re-run on 2026-11-07 on trial merge **`cb976944e`**: lane F `c3c218ba6` ("refuse languages outside supported_languages; clip limit is per engine") + lane R `dcf643b23` ("warm answers 409 for a model that can never be built") + lane B. Its `apps/vllm/src` was copied to `dell` as before, with vLLM 0.30.0 on GPU0 only.
Engines: Cohere 8 GiB, ml-en Whisper 6 GiB, one resident at a time.

| case | expected | got | |
|---|---|---|---|
| distilgpt2 (`family: transcription`), `POST /api/v1/engines/warm` | 409 FAMILY_UNSUPPORTED | **409** `{"detail":{"code":"FAMILY_UNSUPPORTED"}}`, GPU0 still 4 MiB | PASS (fixed, `dcf643b23`) |
| distilgpt2, `/v1/audio/transcriptions` | 409 | **409** `model_not_servable` / FAMILY_UNSUPPORTED | PASS |
| Cohere, `language=ml` | 400 unsupported_language | **400** `unsupported_language`, message lists the 14 supported codes | PASS (fixed, `c3c218ba6`) |
| Cohere, language omitted | 200 | **200** | PASS |
| Cohere, 29 s | 200 | **200** | PASS |
| Cohere, 32 s (inside 35 s) | 200 | **200**, `finish_reason: stop` | PASS (fixed, `c3c218ba6`) |
| Cohere, 40 s | 400 naming 35 s | **400** `audio_too_long`: "model 'cohere-transcribe' decodes at most 35s in one window" | PASS (fixed, `c3c218ba6`) |
| Whisper ml-en, 31 s | 400 at 30 s | **400** `audio_too_long`: "model 'ml-en-turbo' decodes at most 30s in one window" | PASS |
| Whisper ml-en, 29 s | 200 | **200** | PASS (control) |

**English correctness, no regression:** WER / CER 0.011 / 0.013 vs truth, **3/3 identical to HF** (`ac5_score_en_v2b.json`).
The first post-fix set run (`ac5_score_en_v2.json`) gave 0.016 / 0.016 and 2/3 identical. `medication_review_01` began "Patient is…" instead of "The patient is…", a one-word difference.
Five immediate repeats of that clip (3 with `language=en`, 2 without) and the full set re-run all returned "The patient…", identical to HF. So this is bf16 greedy-decode non-determinism (1 of 9 post-fix decodes of the clip), not a prompt change.

## 7. Safety record

GPU0 only, every engine ≤ 8 GiB, two-engine phase 12.1 GiB total on GPU0. Nothing touched k3s, LM Studio, GPU1 or time-slicing, and nothing was written to `/dev/vdb`.
One incident: a failed 0.33 warm left an orphaned `VLLM::EngineCore` (my own, 2018 MiB on GPU0) for ~2 min. It was killed by pid, and the scripts now start each child in its own process group and kill the group (`setsid`).
State at the end: GPU0 4 MiB, no process of this lane running, only the two pre-existing Docker containers present. `/dev/vdb` was never written. The uv cache (`~/task1164-uvcache`) is deleted. The root disk has 26 GB free (guard ≥ 15 GB). The three venvs stay on `/` for the Cohere-Transcribe follow-up: 0.30/3.11, 0.33/3.11 and 0.30/3.12.
