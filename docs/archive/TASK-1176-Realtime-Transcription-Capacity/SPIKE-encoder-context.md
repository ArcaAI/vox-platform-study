# TASK-1176 D-14 spike: shorter encoder context for the vLLM Whisper fine-tune

## Summary

- **Verdict: not worth building as a straight swap.** A shorter context nearly doubles or triples requests per second on the same card (16 in flight, 7 s windows: 11.4 at 30 s, 22.2 at 15 s, 30.2 at 10 s), but it loses accuracy in the live `ml` mode (WER 14.6 % → 17.8 % at 15 s, 18.7 % at 10 s, without the 5 windows that hit the token limit) and starts to hit the token limit.
- Recipe (unchanged from Part 1): `config.json` `max_source_positions` 1500 to N; `preprocessor_config.json` `chunk_length` 30 to N/50 (`n_samples`, `nb_max_frames` to match); `model.encoder.embed_positions.weight` cut to its first N rows. vLLM 0.33.0 loads and serves both variants.
- Status: Part 2 run on 2026-11-11, 08:41 to 10:32 UTC. The verdict set is complete. It stopped under the memory rule when the NLP process on GPU 0 grew (cause unknown); the 10 s variant's 2 s-window steps, W-10 and one English-mode step are NOT RUN. GPU 0 is back to its two processes; the scratch folder and the spike's cache entries are removed.
- Next: only a fine-tune at 15 s context, proven on real code-switched audio, could reopen this (see Recommendation).

## Question

The served model (`arcaai-whisper-large-ml-en-vllm`, HF `taphuynh/whisper-turbo-ml-en-codeswitch-fullft-2607.29.1-fp16`, large-v3-turbo fine-tune: 32 encoder layers, 4 decoder layers, pruned vocabulary of 25,211 tokens) pads every request to 30 s, so every request pays one full 1500-position encoder pass (about 78 ms on dev GPU 0) although live requests carry at most 7 s of audio. On dev the pool finishes about 11 to 12 requests per second whatever the audio length (README §4.3).

1. Does a derived copy with a 15 s (750 positions) or 10 s (500 positions) encoder context finish more requests per second on the same card, and how much faster is one request?
2. What does it cost in accuracy on windows of up to 7 s?
3. (Standard W-10, current model only) Is a final longer than 7 s better decoded as one window or as 7 s windows joined?

Approval: owner decision D-14 (README §14.3, 2026-11-11), which names the derived copy of `arcaai-whisper-large-ml-en-vllm` on GPU 0 of the GPU host, under 10 GiB, removed afterwards.

## Recipe

For a variant with N encoder positions (N a multiple of 50, so the context is a whole number of seconds; Whisper makes 100 mel frames per second and the encoder's second convolution halves them):

| File | Key or tensor | Baseline | N = 750 (15 s) | N = 500 (10 s) |
|---|---|---|---|---|
| `config.json` | `max_source_positions` | 1500 | 750 | 500 |
| `preprocessor_config.json` | `chunk_length` (seconds) | 30 | 15 | 10 |
| `preprocessor_config.json` | `n_samples` (= `chunk_length` x 16000) | 480000 | 240000 | 160000 |
| `preprocessor_config.json` | `nb_max_frames` (= `n_samples` / `hop_length` 160 = 2N) | 3000 | 1500 | 1000 |
| `model.safetensors` | `model.encoder.embed_positions.weight`, shape [1500, 1280] | all rows | first 750 rows | first 500 rows |

Every other file of the snapshot (tokenizer files, `generation_config.json`, `pruned_tokenizer/`, and so on) is copied byte for byte, and every other tensor (586 of 587) is unchanged. The source snapshot under `/mnt/data/models-cache` is only read.

Built by `evidence/2026-11-11-ctx-spike-build_variant.py` (CPU only: `safetensors` + `json`) into `~/task1176-ctx-spike/ctx750` and `~/task1176-ctx-spike/ctx500` on the GPU host (1.5 GB each). CPU checks, all true for both variants (`evidence/2026-11-11-ctx-spike-variant-verify.json`):

| Check | 750 | 500 |
|---|---|---|
| Only `max_source_positions` changed in `config.json`; only `chunk_length`, `n_samples`, `nb_max_frames` in `preprocessor_config.json` | yes | yes |
| `nb_max_frames` = 2N and `n_samples` = `chunk_length` x 16000 | yes | yes |
| `WhisperFeatureExtractor.from_pretrained(<variant>)` loads those values (transformers 5.17.0) | 15 / 240000 / 1500 | 10 / 160000 / 1000 |
| A 7 s input is padded to 2N frames; a 40 s input is cut to 2N frames | [1, 128, 1500] | [1, 128, 1000] |
| Position table has N rows and equals the source's first N rows exactly | [750, 1280] | [500, 1280] |
| Same 587 tensor names as the source; the other 586 tensors identical | yes | yes |
| Other files byte-identical to the source | yes | yes |

The source position table equals the closed-form sinusoids (`transformers` `sinusoids(1500, 1280)`) to within float16 rounding (largest difference 0.00049), so it was not trained, and row i of the sinusoids does not depend on the table length: the first N rows are exactly the table a model built for N positions would have.

## What was verified in code

Read in the vLLM 0.33.0 and transformers 5.17.0 sources of the spike environment on the GPU host (`~/hope-vllm-033/apps/vllm/.venv`, Python 3.11; the same vLLM version as the dev pool). Line numbers are of that environment.

| Fact | Where | Verified or assumed |
|---|---|---|
| The number of encoder tokens a Whisper audio counts for (scheduler budget, placeholder length) is `hf_config.max_source_positions` | `vllm/model_executor/models/whisper.py:714-715` (`get_num_audio_tokens`), `:782-797` (the placeholder `[0]` is replaced by that many tokens) | verified |
| The encoder's position table is built with `max_source_positions` rows (sinusoid init, then overwritten by the checkpoint's tensor of the same name, so the checkpoint tensor must have exactly that many rows) | `whisper.py:514, 561-564`; loader `whisper.py:1040-1050` (`AutoWeightsLoader`, the only renames are `fc1/fc2`, the stacked `q/k/v` and `proj_out`) | table size verified; that a shape mismatch would refuse to load is the standard loader behaviour, assumed (the variants match, so it does not arise) |
| The encoder adds `embed_positions.weight[: T]` where T is the convolution output length, so it would accept fewer positions, but nothing upstream gives it fewer | `whisper.py:576` | verified |
| The processor runs `WhisperFeatureExtractor` with `truncation=True` and its default `padding="max_length"`, `max_length = n_samples`: every input becomes exactly `nb_max_frames` frames | `whisper.py:759-773`; `transformers/models/whisper/feature_extraction_whisper.py:193-304` | verified |
| `n_samples` and `nb_max_frames` are recomputed from `chunk_length` in the extractor's constructor, so `chunk_length` is the key that decides; the other two are set to the same values for consistency | `feature_extraction_whisper.py:89-92` | verified, and by loading (table above) |
| The cross-attention length of every decode step is set to `max_source_positions` from the config, so encoder output and cross-attention agree only if 2 x N frames go in | `vllm/v1/worker/gpu_model_runner.py:1911-1916`; `v1/worker/gpu/model_states/encoder_decoder.py:61-65` | verified; this is also why the context cannot be shortened per request without a separate model directory |
| Engine memory profiling uses a dummy audio of `chunk_length` seconds | `whisper.py:724-741` | verified |
| The encoder budget per scheduler step is `max_num_batched_tokens` (2048 by default, unset by the pool). At 1500 one audio fits per step; at 750 two fit; at 500 four fit | `vllm/config/scheduler.py:306-307`; README §5.1 | verified for 1500 (README §5.1); for the variants it follows from the same arithmetic and is recorded from the engine at start |
| The pool's decoder prompt is `<|startoftranscript|><|{lang}|><|transcribe|><|notimestamps|>` and the speech service sends the primary subtag of the agent's language, `ml` for `ml-en` | `apps/vllm/src/hope_vllm/engine/vllm_backend.py:184-187`; `apps/stt/src/stt/streaming/vllm_asr.py:360-374`; agent `decoding.languageMode: 'ml-en'` in `packages/database/src/prisma/db_main/seed/25-agents.ts:617` | verified |

To be proven by the first load (Part 2, step 8): that vLLM 0.33.0 builds the engine from a variant directory, profiles with the shorter dummy audio and decodes a known window to sensible text. Nothing in the code read suggests otherwise, but no part of vLLM was run.

## Measurement plan

Written before any GPU run. Everything below is Part 2 and waits for "GPU 0 is free".

**Environment and limits.** GPU host `dell`, GPU 0 only (`CUDA_VISIBLE_DEVICES=0`), the existing environment `~/hope-vllm-033/apps/vllm/.venv` (vLLM 0.33.0, torch 2.14.0+cu130), `PATH` with the environment's `bin` and `CUDA_HOME=/usr/local/cuda-13` (flashinfer compiles its sampling kernels on first use, TASK-1164). One spike engine at a time, 6 GiB (`gpu_memory_utilization` 0.375 of the 16 GiB card). At the Part 1 reading GPU 0 held 9,067 MiB: the dev pool's engine 5,090 MiB and the NLP service 3,966 MiB (more than the 2.3 GiB expected); that leaves about 7.2 GiB, so 6 GiB fits with about 1 GiB to spare. If it does not start, stop and report rather than raise the budget past what is free.

**Engine** (`evidence/2026-11-11-ctx-spike-ctx_spike.py`, `build_engine`): as `apps/vllm` builds it (`vllm_backend.py:332-357`): float16, `max_model_len` 448 (the model row's `maxModelLen`), `max_num_seqs` 64, one audio per prompt, stats on, request logging off, `max_num_batched_tokens` not set. Requests: the pool's decoder prompt with language `ml` (what the live path sends), temperature 0, `max_tokens` = 448 - 4 prompt tokens (4 checked with the checkpoint's tokenizer for `ml` and `en`).

**Heat and pool guard** (every GPU step): GPU 0 temperature read every 5 s (stricter than the 15 s asked); two readings of 88 C or more in a row stop new requests; each load phase at most 30 s for throughput steps and at most 60 s for decode phases (a longer set continues in a further phase); the card cooled to 58 C or below before every phase. The dev pool's `/metrics` (`hope-vllm-asr` ClusterIP, read-only GET) is read before every phase: it must show no running or waiting request and no change of its finished count over 3 s, else the phase waits. A phase during which the pool's finished count changed is marked in the output.

**Audio and references.**

| Set | What it is | Where | Used for | Reference |
|---|---|---|---|---|
| Synthetic English encounters | 33 WAVs voiced with macOS `say` (Indian English voices) from the synthetic TASK-1118 transcripts (`testdata/<DEPT>.json`, `"synthetic": true`) by `TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/09-make-audio.py`; 92 minutes, of which 18.4 minutes are used | in git; cut on the Mac and sent to the host scratch folder (below) | throughput stream, 232 accuracy windows, 56 W-10 pieces | exact, by alignment (below) |
| `thennal/msc` (15 clips, 2.2 to 6.7 s) and `thennal/GMaSC` (15 clips, 2.0 to 8.2 s) | public Malayalam speech datasets on Hugging Face, one read sentence per clip (named as such by TASK-1164 lane G, `docs/implementation/TASK-1164-vLLM-ASR-Serving-Completion/evidence/lane-g/results.md:30-35`); not patient or customer audio | `~/task1164-fixtures/ml_short`, `ml_gmasc` on the GPU host, read by path, not copied | accuracy (whole clips) and Malayalam W-10 pieces (consecutive clips joined with 300 ms silence) | the corpora's own transcripts |

Alignment of the synthetic set: the generator renders each transcript turn separately and joins them with exactly 350 ms of digital silence. Every run of at least 5,600 zero samples is therefore a turn boundary. A file is used only if its segment count equals its turn count; all 33 do (971 turns). W-10 pieces are runs of whole consecutive turns, gaps included, of 12 to 14 s (28 pieces) and 24 to 28 s (28 pieces), not overlapping, chosen with a fixed seed, with the joined turn texts as reference. The accuracy windows are every single turn of 1.0 to 7.0 s inside those pieces: 232 windows, mean 3.34 s (the live utterance averages 3.6 s). The throughput loop cuts its random windows from the same 18.4 minutes. Prepared by `evidence/2026-11-11-ctx-spike-prep_windows.py`.

Transport: the link from this Mac to the GPU host carried about 17 KB/s (4 MB took 233 s) and the host has no audio codec, so the audio travels as 8-bit mu-law (the G.711 curve, 37.9 dB signal-to-noise on this audio) packed with xz: 9.4 MB. Every engine decodes the same samples, so comparisons between engines are not affected; absolute error rates may differ slightly from the 16-bit originals. The full 300-window and 80-piece set first planned would have needed about 140 MB and was cut down for this reason.

The synthetic windows are decoded twice, with language `ml` (as served) and `en` (the audio's language). Scoring: Unicode NFC, lower case, punctuation and symbols removed, whitespace collapsed; corpus WER and CER. Repetition loop: a phrase of up to 4 words repeated 4 or more times in a row, or a 3 to 30 character sequence repeated 4 or more times.

**Steps.**

| # | Step | Engine | What is recorded |
|---|---|---|---|
| 7 | Throughput: closed loop, N requests always in flight, windows cut at random offsets from the synthetic stream; 7 s and 2 s windows; 1, 4, 16 in flight; 30 s per step, first 5 s discarded. One extra step with language `en`, 7 s, 16 in flight, comparable with the TASK-1174 spike | baseline (the snapshot under the models cache, unchanged) | requests/s, latency p50/p95, mean tokens, mean engine queue, prefill (encoder plus first decoder step) and decode time from vLLM's request stats, GPU utilisation, power, peak temperature, memory |
| 8 | Load proof, then the same throughput steps | 750, then 500 | as step 7, plus engine start time, memory after load and the encoder budget the engine reports |
| 9 | Accuracy: 232 synthetic windows x 2 languages + 30 public Malayalam clips, 16 in flight; the baseline twice (second pass in another order: the noise floor of batched float16 decoding) | all three | per engine and set: WER/CER against the reference, WER/CER against the baseline's first pass, windows identical to the baseline, empty outputs, outputs that hit the token limit, repetition loops (counts) |
| 10 | W-10: each piece decoded as one window and as windows of at most 7 s cut by the live path's splitter (`vllm_asr.split_windows`, whose algorithm the script copies; identical spans to the repo's own function on 80 test pieces, checked on CPU), texts joined. Pieces: the 56 synthetic ones in both languages, plus 12 public Malayalam pieces of consecutive clips of one set joined with 300 ms silence (8 of 12.1 to 13.9 s, 4 of 25.3 to 27.6 s) | baseline | WER/CER of both against the reference; token-limit hits and loops |
| 11 | Clean-up | - | processes stopped, scratch folder and new cache files removed, GPU 0 back to what it held before |

**Predictions** (from the idle request cost and a per-layer count of encoder work: 24·T·d² for the projections and MLP plus 4·T²·d for attention, d = 1280, which gives 750 positions 0.46 and 500 positions 0.30 of the 1500-position work; the convolutions are under 1 %):

| # | Prediction | Confirms the idea if | Refutes it if |
|---|---|---|---|
| P1 | Baseline reproduces dev: about 11 requests/s at 16 in flight, 7 s windows | 10 to 12.5 | outside: stop and report (step 7) |
| P2 | Mean prefill at 1 in flight: baseline about 78 ms; 750 about 36 to 50 ms; 500 about 24 to 38 ms | 750 at most 55 ms | 750 above 60 ms: the encoder is not the cost |
| P3 | Requests/s at 16 in flight, 7 s windows: 750 about 16 to 21 (x1.4 to x1.9); 500 about 19 to 28; the engine's CPU side may cap both near 20 | 750 at least 14 (x1.25) | 750 under 14 |
| P4 | 2 s windows: the same factors as 7 s, from a slightly higher base (fewer tokens) | factor within 20 % of the 7 s factor | - |
| P5 | Decode time per token barely changes (cross-attention over fewer positions is a small part of a decoder step) | within 20 % of baseline | - |
| P6 | Baseline noise floor (second pass against first): WER at most 0.01 | | |
| P7 | Accuracy 750 on windows up to 7 s: WER against the baseline at most 0.05; WER against the reference within 0.02 of the baseline's; empty, token-limit and loop counts within 1 % of windows of the baseline's. (whisper.cpp runs this fine-tune at `audioCtx` 768 and found it helped, TASK-994) | all three hold | WER against reference worse by more than 0.03, or failure counts up by more than 2 % of windows |
| P8 | Accuracy 500: a larger change than 750; WER against the reference within 0.05 of the baseline's; some more failures (reports on whisper.cpp: contexts below about 512 unstable) | within 0.05 | worse by more than 0.05 |
| P9 | W-10, synthetic English: one window and 7 s windows within 0.02 WER of each other at 14 s and at 28 s | within 0.02 | one window worse by more than 0.02 |
| P10 | W-10, public Malayalam pieces: one window worse than 7 s windows at 28 s (on whisper.cpp windows of 13 s and more deleted text on this fine-tune, TASK-934, TASK-994) | one window worse by 0.05 or more | no difference |

How the verdict will be read: option 3 is worth building if P3 holds for 750 and P7 holds; 500 only if it adds a clear further gain (more than 15 %) with P8 holding. The vLLM model row gets a 7 s final window (W-10) if P10 holds; if neither P9 nor P10 shows a penalty, it does not need one.

## Results

Measured 2026-11-11 on GPU 0 of `dell` (RTX 2000 Ada, 16 GiB), vLLM 0.33.0, beside the dev pool engine and the NLP service. Evidence (counts and timings only, no transcript text, no audio):

| File | Holds |
|---|---|
| `evidence/2026-11-11-ctx-spike-throughput.json` | every throughput step with its engine facts, plus the first 6 GiB attempt |
| `evidence/2026-11-11-ctx-spike-accuracy.json` | scores of the four decodes (`score`) and the per-window breakdown (`breakdown`) |
| `evidence/2026-11-11-ctx-spike-gpu-log.txt` | step start and end times, per-step memory and temperature from the 5 s samples, the NLP observation, clean-up |
| `evidence/2026-11-11-ctx-spike-ctx_spike.py`, `-go.sh`, `-queue.sh`, `-breakdown.py` | the scripts as run (`build_variant.py` and `prep_windows.py` unchanged from Part 1) |

### How the run differed from the plan

Each change below was made before the step it affects; all three engines were measured the same way in the same run, so the columns compare like with like. None of these numbers is comparable with the dev pool's numbers from the TASK-1176 load proof (another engine, another memory share, live traffic shape).

| Plan | As run | Why |
|---|---|---|
| One engine at 6 GiB, held loaded for all steps, cooled to 58 C between phases | First attempt exactly so (08:42 to 08:53, two steps). Then one engine process per step at 3.5 GiB (`gpu_memory_utilization` 0.219), loaded only after GPU 0 had cooled to 50 C with no spike engine on it, and exiting when its step ends; inside the process the phase starts at 55 C or below | TASK-1176 session's memory rule at 08:53: GPU 0 stood at 15.2 of 16 GiB with the 6 GiB engine, and the NLP process had grown by 1.6 GiB earlier that day. The 6 GiB engine held 4.14 GiB of KV cache (87 requests of 448 tokens at once); 3.5 GiB holds about 1.5 to 1.7 GiB (about 35 at once), still far above 16 in flight. The two 6 GiB steps agree with the 3.5 GiB ones (1 in flight: 6.04 vs 6.08 req/s; 4 in flight: 9.92 vs 9.92) |
| Heat guard in the script only | Plus a watchdog in the launcher (`go.sh`): GPU 0 sampled every 5 s with memory per process; the step's process group is killed at once if the NLP or pool process changes size or free memory falls under 300 MiB; the launcher refuses to start unless GPU 0 holds exactly those two processes at their recorded sizes and 0 % | same rule |
| Steps in plan order | Verdict steps first (16 in flight on 7 s windows and the accuracy decode, per engine), then the noise floor, then the rest of the ladder | TASK-1176 session: a stop for any reason should still leave a verdict |
| Decode phases at most 60 s, continued in further phases | One phase of at most 100 s per process (a stopped phase would have been finished by a fresh process with `--resume`); every decode finished in one phase (43 to 83 s) | no engine is held through a cool-down |
| Baseline decoded twice in different orders | Twice in the same order, each after its own load | the second pass is a fresh engine; a different order was not needed once the passes came out identical |

Engine facts (all three, from the engine at start): `max_num_batched_tokens` 2048, encoder budget 2048 tokens per step, `max_source_positions` 1500 / 750 / 500 as built, start 18 to 32 s, spike engine 3,582 to 3,656 MiB on the card, free memory never under 3,224 MiB, NLP 3,966 and pool 5,090 MiB in every sample of every step. No step hit the heat limit (peak 79 C during decodes, 77 C during throughput); the dev pool served 0 requests during every load phase.

**Load proof (plan step 8): both variants load and decode.** vLLM built each engine from the variant directory, reported 750 / 500 encoder positions, profiled with the shorter dummy audio, and decoded the warm-up windows and every measured window to text (no empty output anywhere).

### Throughput

Closed loop, language `ml`, random windows from the synthetic stream, 30 s per step with the first 5 s discarded. Prefill = encoder plus first decoder step; decode/token = time from first to last token divided by tokens; peak = GPU 0 temperature peak in the phase.

| Context | Window | In flight | Req/s | p50 s | p95 s | Prefill ms | Decode ms/token | Tokens | Token-limit hits / completed | Peak C |
|---|---|---|---|---|---|---|---|---|---|---|
| 30 s (1500) | 7 s | 1 | 6.08 | 0.154 | 0.172 | 76.4 | 2.45 | 29.3 | 0 / 152 | 72 |
| 30 s | 7 s | 4 | 9.92 | 0.390 | 0.493 | 107.9 | 9.01 | 29.0 | 1 / 248 | 75 |
| 30 s | 7 s | 16 | **11.44** | **1.249** | **1.747** | 149.3 | 37.95 | 28.6 | 1 / 286 | 75 |
| 30 s | 2 s | 1 | 8.48 | 0.115 | 0.130 | 79.2 | 2.50 | 9.4 | 0 / 212 | 74 |
| 30 s | 2 s | 4 | 11.16 | 0.353 | 0.436 | 131.8 | 19.51 | 9.2 | 0 / 279 | 75 |
| 30 s | 2 s | 16 | 12.00 | 1.246 | 1.581 | 165.5 | 82.94 | 9.2 | 0 / 300 | 74 |
| 15 s (750) | 7 s | 1 | 7.40 | 0.109 | 0.135 | 38.9 | 2.45 | 35.5 | 1 / 185 | 70 |
| 15 s | 7 s | 4 | 16.28 | 0.202 | 0.281 | 57.8 | 4.89 | 33.5 | 3 / 407 | 72 |
| 15 s | 7 s | 16 | **22.24** | **0.598** | **0.848** | 93.3 | 18.64 | 31.6 | 3 / 556 | 74 |
| 15 s | 2 s | 1 | 12.96 | 0.069 | 0.138 | 39.7 | 2.48 | 11.7 | 0 / 324 | 73 |
| 15 s | 2 s | 4 | 20.68 | 0.153 | 0.514 | 74.8 | 6.73 | 12.1 | 0 / 517 | 75 |
| 15 s | 2 s | 16 | 24.28 | 0.521 | 1.900 | 122.2 | 39.91 | 11.9 | 0 / 607 | 75 |
| 10 s (500) | 7 s | 1 | 8.32 | 0.105 | 0.128 | 36.0 | 2.43 | 31.9 | 1 / 208 | 69 |
| 10 s | 7 s | 4 | 19.00 | 0.182 | 0.259 | 47.6 | 4.55 | 30.7 | 1 / 475 | 72 |
| 10 s | 7 s | 16 | **30.20** | **0.450** | **0.658** | 69.6 | 14.08 | 30.6 | 1 / 755 | 73 |
| 10 s | 2 s | 1, 4, 16 | NOT RUN | | | | | | | |

Reading it:
- At 16 in flight the encoder is the cost: 15 s context gives ×1.94 the baseline's requests per second on 7 s windows and ×2.02 on 2 s windows; 10 s gives ×2.64 on 7 s windows. The baseline's rate barely depends on window length (11.4 vs 12.0), as an encoder-bound engine should.
- Under load, "decode ms/token" is mostly waiting for other requests' encoder passes scheduled between decode steps (alone it is 2.43 to 2.50 ms for every engine); it falls with the context for that reason.
- Knee: with three in-flight points the knee cannot be placed exactly. The baseline's p95 has already left the flat part at 4 in flight (0.172 → 0.493 s at 6 → 10 req/s); for 15 s and 10 s context p95 roughly doubles from 1 to 4 in flight (to 0.28 and 0.26 s at 16 and 19 req/s) and stays under 0.85 s at 22 and 30 req/s. The baseline needs 1.75 s at its 11.4.
- The variants write more tokens per 7 s window (31 to 36 vs 29) and hit the token limit more often; the same shows in the accuracy decodes below.

### Accuracy

232 synthetic windows (1 to 7 s, mean 3.34 s), each decoded in English mode (`en`, the audio's language) and Malayalam mode (`ml`, what the live path sends), plus 30 public Malayalam clips; 16 in flight; temperature 0. WER/CER are corpus figures after normalisation (Part 1 plan). Five windows (2 in `en` mode, 3 in `ml` mode) hit the 444-token limit in at least one engine, never in the baseline; one such window adds several hundred inserted words, so WER is given both ways, with all windows and without those five (230 `en` and 229 `ml` windows left).

| Context | WER `en` mode, all / without the 5 | WER `ml` mode, all / without the 5 | CER `en` / `ml` without the 5 | Windows changed vs baseline (`en` / `ml`, of 232) | Of the changed `ml` windows: worse / better / same vs reference | Token-limit hits (`en` + `ml`) | Loops (`en` + `ml`) | Empty |
|---|---|---|---|---|---|---|---|---|
| 30 s (1500) | 13.2 % / 13.3 % | 14.5 % / 14.6 % | 9.3 % / 10.6 % | 0 / 0 (noise floor: a second load decoded all 494 jobs identically) | - | 0 + 0 | 1 + 0 | 0 |
| 15 s (750) | 13.3 % / 13.4 % | 24.9 % / 17.8 % | 9.1 % / 14.1 % | 40 / 49 | 24 / 7 / 18 | 0 + 1 | 0 + 1 | 0 |
| 10 s (500) | 45.7 % / 14.3 % | 51.4 % / 18.7 % | 10.3 % / 15.3 % | 53 / 65 | 37 / 11 / 17 | 2 + 3 | 3 + 4 | 0 |

The six token-limit hits fall on five distinct windows: the 15 s context's one `ml` window is also one of the 10 s context's three. In `en` mode the changed windows split 17 worse / 11 better (15 s) and 27 / 14 (10 s).

By window length, `ml` mode, without the 5 (WER; windows changed vs baseline): 1 to 3 s (108 windows): 12.3 % / 17.8 % (20) / 20.6 % (27); 3 to 5 s (81): 15.2 % / 18.2 % (16) / 18.7 % (20); 5 to 7 s (40): 15.8 % / 17.3 % (11) / 17.0 % (15), for 30 s / 15 s / 10 s context. The loss is not concentrated in the longest windows; the shortest windows, which carry the most padding, lose most.

Mean tokens per window, `en` / `ml`: 14.5 / 15.8 (30 s), 14.0 / 20.9 (15 s), 18.7 / 25.8 (10 s).

Public Malayalam clips (`thennal/msc` 15, `thennal/GMaSC` 15; 2 to 8.2 s): all three engines give identical text on all 30 (WER 1.8 % and 0.0 %). This proves nothing about the variants: the fine-tune was trained on both sets, so these clips are memorised, not a held-out test.

### Predictions

| # | Prediction | Measured | Result |
|---|---|---|---|
| P1 | Baseline about 11 req/s at 16 in flight, 7 s (10 to 12.5) | 11.44 | confirmed |
| P2 | Prefill at 1 in flight: baseline about 78 ms; 750 36 to 50 (at most 55); 500 24 to 38 | 76.4 / 38.9 / 36.0 ms | confirmed (500 barely below 750: a fixed part dominates at one request) |
| P3 | 16 in flight, 7 s: 750 16 to 21 req/s (at least 14); 500 19 to 28; CPU cap near 20 | 22.24 (×1.94) / 30.20 (×2.64) | confirmed, above the predicted ranges; the CPU cap near 20 is refuted |
| P4 | 2 s windows: same factors as 7 s within 20 % | 750: ×2.02 vs ×1.94; 500 not run | confirmed for 750; NOT RUN for 500 |
| P5 | Decode time per token within 20 % of baseline | alone: 2.45 / 2.45 / 2.43 ms; under load it falls with the context (see Throughput) | confirmed for the decoder itself |
| P6 | Baseline noise floor WER at most 0.01 | 0.000: 494 of 494 identical | confirmed |
| P7 | 750: WER vs baseline at most 0.05; vs reference within 0.02 (refuted if worse by more than 0.03); failure counts within 1 % of windows | `en`: 0.043 vs baseline, +0.001 vs reference. `ml`: 0.131 vs baseline, +0.103 vs reference (+0.032 without the capped window); failures 1 token-limit + 1 loop in 232 (0.4 % each) | **refuted** in `ml` mode (the live mode); holds in `en` mode |
| P8 | 500: vs reference within 0.05 | `en` +0.326 / `ml` +0.369 with all windows; +0.011 / +0.040 without the five; 5 token-limit hits, 7 loops | **refuted** with all windows; within 0.05 only once the runaway windows are removed |
| P9 | W-10 synthetic: one window vs 7 s windows within 0.02 | - | NOT RUN |
| P10 | W-10 public Malayalam: one window worse at 28 s | - | NOT RUN |

Read against the rule set before the run ("option 3 is worth building if P3 holds for 750 and P7 holds"): P3 holds, P7 does not, so option 3 is not worth building as it stands. 500 adds a further 36 % of requests per second over 750 but fails P8.

### Observation: the NLP process grew during the run (cause unknown)

The NLP service's process on GPU 0 (python, pid 3694543) read 3,966 MiB in every 5 s sample of every step up to 10:09:19 UTC (end of the 10 s context's 4-in-flight step), and 5,162 MiB (+1,196 MiB) when the launcher checked again before the next step at 10:32:20 UTC; the launcher refused and the run stopped. No spike engine was on the card in that interval (GPU 0 was cooling between steps). Earlier the same day it had grown from 2,308 to 3,966 MiB at about 06:57 UTC (TASK-1176 session). The cause was not looked into. The run was not resumed, by decision of the TASK-1176 session (the `dev-2.3` push restarts the pool and NLP pods on that card).

### Verdict and recommendation

Cutting the encoder context is the lever the load proof pointed at: at 16 in flight it gives 1.9 times (15 s) to 2.6 times (10 s) the requests per second with half or less of the p95 latency, on the same card and memory. But a copy made only by trimming the position table is not the same model: in the live `ml` mode it changes about one window in five, more often for the worse, and WER rises by about 3 points at 15 s (more with the windows that run to the token limit), while 10 s adds runaway outputs in both modes. So it should not replace the served model. The idea would be worth reopening only as a fine-tune of the served model at 15 s context (padding to 15 s during training, so the encoder learns that context), checked with the same harness on real code-switched Malayalam-English audio of known, non-patient origin, with these acceptance bars: WER against the reference within 1 point of the 30 s model in `ml` mode, token-limit hits and loops no more frequent than the 30 s model's, and at least ×1.5 its requests per second at 16 in flight. Neither the training run nor such an audio set exists today.

## Not run

| Part | Why | What would let it run |
|---|---|---|
| 10 s context, 2 s windows at 1, 4 and 16 in flight | Stopped under the memory rule at 10:32:20 UTC, when the NLP process read 5,162 MiB instead of 3,966 (see Observation); not resumed by decision of the TASK-1176 session. The verdict set was complete | A fresh run with the new NLP size as reference; it would not change the verdict |
| W-10 on the baseline (plan step 10; P9, P10) | same | same; the harness (`ctx_spike.py w10`, `score-w10`) is in evidence |
| Baseline, 7 s windows, 16 in flight, language `en` (plan step 7 extra, comparable with TASK-1174) | same | same |
| Woodman-2 code-switched clips (TASK-994's main set; 20 copies under `~/task1164-fixtures/ml` on the GPU host, source `~/Desktop/lab/Woodman-2`) | Its source is one recording, "Probiotic_Foods_Dr_Manoj_Johnson.wav", transcribed by Sarvam AI's batch API and force-aligned. Nothing on disk says where the recording comes from or that it is public; the references are machine transcripts, not ground truth. So it could not be established that it is not customer audio | The owner confirms the recording is a public talk (not a customer or patient recording) and accepts machine references |
| `~/Downloads/ml-test` (TASK-594, 23 clips, the second TASK-994 set) | Its own report (`docs/test-result/ml-en-accuracy-report-01.md:7`) says it contains clinical transcripts and is to be treated as PHI | Not to be used for this spike |
| Code-switched speech in general | The two public Malayalam sets are monolingual read speech, and the fine-tune was trained on both (model card, TASK-1164 lane G), so their absolute error is not a held-out figure; agreement with the baseline still is meaningful | A public or synthetic code-switched set, or the Woodman-2 confirmation above |

## Left on the GPU host

Clean-up done 10:33 to 10:36 UTC (details in `evidence/2026-11-11-ctx-spike-gpu-log.txt`):

| Item | State |
|---|---|
| Spike processes | none left (engines, launchers, queue and the queue reporter all gone, checked 10:36) |
| GPU 0 at 10:35:23 | the two processes it had before the run, and nothing else: NLP python pid 3694543 at 5,162 MiB (it grew, see Observation) and pool `VLLM::EngineCore` pid 3703018 at 5,090 MiB; 10,263 MiB, 0 %, 47 C |
| `~/task1176-ctx-spike/` (derived checkpoints ctx750 and ctx500, the synthetic payload, decode outputs holding hypothesis text, logs, scripts) | removed, 3,043,064 KB |
| vLLM cache entries the spike made under `~/.cache/vllm` (two `torch_aot_compile` folders of 13.1 MB each, made by the 15 s and 10 s loads; two `torch_compile_cache` entries of 120 KB; `dummy_cache`) | removed; `~/.cache/vllm` is back to 285,696 KB, its size before the run (the baseline reused a compile left by the earlier TASK-1164 spike) |
| `/tmp` items owned by `dell`, made at the spike's 21 engine starts: 21 `tmp*` folders, 63 empty ZMQ socket files, one `vllm_dist_*` file of 1,142 bytes | **NOT removed**: the agent's permission check refused a pattern delete in `/tmp`. Harmless and under 1 MB; removable by hand or at reboot |
| Disk `/` | 26 GB free |

Nothing else was written on the host; the models cache under `/mnt/data/models-cache` was only read.
