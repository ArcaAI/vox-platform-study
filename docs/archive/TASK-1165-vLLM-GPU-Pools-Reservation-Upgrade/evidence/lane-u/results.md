# TASK-1165 lane U: vLLM 0.33.0 GPU proof (AC-5)

## Summary

This branch's `hope_vllm` on vLLM **0.33.0** matches the 0.30.0 baseline on `dell` GPU0 (2026-11-08): ml-en WER/CER 0.403 / 0.308 (0.30: 0.406 / 0.317), and the short sets are 15/15 identical. The same 9 ml clips are flagged `token_budget_exhausted`, so #57035 changed nothing on our path.
The envelope is within noise: 53.1 audio-s/s at N=64 (0.30: 52.6). Cohere-Transcribe gives 0.011 WER, 3/3 identical to HF, in both runs. All four AC-5.1 cases pass. The registry `fp8` now loads as `fp8_per_tensor`, with no deprecation warning.
**Not run:** the Docker image build and the Trivy scan. They are a CI follow-up, for the reason recorded in TASK-1164 lane G §6.

## Setup

| Item | Value |
|---|---|
| Host / GPU | `dell`, **GPU0 only** (`CUDA_VISIBLE_DEVICES=0`), RTX 2000 Ada 16 GB, driver 590.48.01. GPU0 held **5006 MiB** before and after: the live `hope-vllm-asr` pod (pid 95310). Our engine added ~6.1 GiB on top of that |
| Engine | lane G's existing vLLM **0.33.0** venv (`~/hope-vllm-033`, torch 2.14.0+cu130, transformers 5.17.0, **Python 3.11.17**). No new venv was made: a 3.12 one (~9 GB) would have left the root disk below its 15 GB guard (25 GB free). Lane G showed 3.11 and 3.12 to be identical on 0.30 (TASK-1164 lane G §2a) |
| Shell | this branch's `apps/vllm/src`, `packages/py-env/src` and `packages/py-obs/src`, placed first on `PYTHONPATH`. Import provenance was checked (`hope_vllm.__file__` under `~/task1165-u`, `VLLM_QUANTIZATION["fp8"] == "fp8_per_tensor"`) |
| Control plane | `apps/vllm/scripts/stub_control_plane.py`. Specs: `ml-en-turbo` (whisper, fp16) and `cohere-transcribe` (transcription, bf16), both at `vramGiB` 6 with `maxNumSeqs` 64 and graphs on. Pool budget 6 GiB, one engine resident at a time |
| Method | the same as lane G: `bench_correctness.py` (shell, then score against lane G's HF reference hypotheses) and `bench_concurrency.py` (7 s windows, `ml_concat.wav`, 42 s per step) |

## AC-1: ml-en-turbo parity (`ac1/score_*.json`)

| set | 0.33 vs truth | 0.30 vs truth | 0.33 vs HF | identical to HF (0.33 / 0.30) | identical 0.33 = 0.30 | truncation flags (0.33 / 0.30) |
|---|---|---|---|---|---|---|
| ml (20) | 0.403 / 0.308 | 0.406 / 0.317 | 0.034 / 0.015 | 10 / 11 | 17/20 | 9 / 9, the **same clips**, `token_budget_exhausted` |
| ml_short (15) | 0.018 / 0.002 | 0.018 / 0.002 | 0.000 / 0.000 | 15 / 15 | 15/15 | 0 / 0 |
| ml_gmasc (15) | 0.000 / 0.000 | 0.000 / 0.000 | 0.000 / 0.000 | 15 / 15 | 15/15 | 0 / 0 |
| en (3) | 0.076 / 0.032 | 0.076 / 0.032 | 0.006 / 0.004 | 2 / 2 | 3/3 | 0 / 0 |

There were no HTTP errors. The ml numbers match lane G's 0.33 venv run exactly.

## Envelope (`envelope/bench.json`): ml-en-turbo, ml audio, fp16, graphs, seqs 64, `vramGiB` 6

| vLLM | p50 / p95 ms @N=1 | @N=32 | @N=64 | saturation audio-s/s (N=64) | peak engine VRAM MiB | cold load s |
|---|---|---|---|---|---|---|
| **0.33.0 (this run)** | 821 / 1109 | 1045 / 1601 | 6777 / 11772 (fails, as expected) | **53.1** | 6113 (11119 − 5006) | 37.2 ¹ |
| 0.30.0 (lane G) | 771 / 1000 | 1015 / 1554 | — | 52.6 | 6068 | 25.3 |
| 0.33.0 (lane G) | 815 / 1033 | 1064 / 1729 | — | 52.4 | 6116 | 26.9 |

¹ This was the first load in this session. A later re-warm of the same model took 26.5 s.
The live pod shared GPU0 during this run, so the low-load latencies carry that noise as well.

## Cohere-Transcribe English (`ac5/score_cohere_en.json`), bf16 at `vramGiB` 6

Run 1 and run 2 both give 0.011 / 0.013 against truth and 0.000 / 0.000 against HF: 3/3 identical, `finish_reason: stop` on all 3.
Cold load took 74.3 s, with 1.3 GiB of KV cache (14 170 tokens).

## AC-5.1 cases (`ac5/ac5_cases.json`)

| case | expected | got |
|---|---|---|
| Cohere `language=ml` | 400 | **400** `unsupported_language` (the 14 supported codes are listed) |
| Cohere, language omitted | 200 | **200** |
| Cohere 29 s | 200 | **200** |
| Cohere 32 s | 200 | **200**, `stop` |
| Cohere 40 s | 400 at 35 s | **400** `audio_too_long`, "decodes at most 35s" |
| Whisper ml-en 31 s | 400 at 30 s | **400** `audio_too_long`, "decodes at most 30s" |
| Whisper ml-en 29 s | 200 | **200** |

## fp8 → `fp8_per_tensor` (`fp8/score_*.json`)

The registry `quantization: fp8` now reaches vLLM as `quantization=fp8_per_tensor`. The engine log shows `Fp8PerTensorOnlineLinearMethod`, 156 layers quantised online, and no "fp8 is deprecated" warning.
ml: 0.416 / 0.329 against truth (0.30 fp8: 0.413 / 0.319). en: 0.098 / 0.053 (0.30 fp8: 0.103 / 0.055). fp8 still costs accuracy, as lane G found.

## Safety record

GPU0 only, with each engine at 6 GiB or less (GPU0 peak 11.2 GiB, including the live pod). GPU1, k3s and `/dev/vdb` were not touched.
No uv run happened and no uv cache was created. Every process was stopped through its pidfile (process-group kill). At the end GPU0 is back at 5006 MiB with only pid 95310, and the root disk has 25 GB free.
`~/task1165-u` (1.2 MB of sources and logs) stays on `dell`.
