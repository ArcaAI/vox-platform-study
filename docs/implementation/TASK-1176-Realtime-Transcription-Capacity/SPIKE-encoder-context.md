# TASK-1176 D-14 spike: shorter encoder context for the vLLM Whisper fine-tune

## Summary

- **Status: Part 1 done (recipe built and checked on CPU, scripts and data ready); Part 2 (GPU) not run yet.** It waits for GPU 0 of the GPU host, which the TASK-1176 load proof holds.
- Recipe for N encoder positions: `config.json` `max_source_positions` 1500 to N; `preprocessor_config.json` `chunk_length` 30 to N/50, `n_samples` and `nb_max_frames` to match; `model.safetensors` `model.encoder.embed_positions.weight` cut to its first N rows. Nothing else changes.
- Both variants (750 = 15 s, 500 = 10 s) are built on the host and pass every CPU check. Whether vLLM loads and decodes them is the first GPU step.
- Next: on "GPU 0 is free", baseline throughput, then each variant, then accuracy and W-10, under the heat guard.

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

Not run yet (Part 2).

## Not run

| Part | Why | What would let it run |
|---|---|---|
| Woodman-2 code-switched clips (TASK-994's main set; 20 copies under `~/task1164-fixtures/ml` on the GPU host, source `~/Desktop/lab/Woodman-2`) | Its source is one recording, "Probiotic_Foods_Dr_Manoj_Johnson.wav", transcribed by Sarvam AI's batch API and force-aligned. Nothing on disk says where the recording comes from or that it is public; the references are machine transcripts, not ground truth. So it could not be established that it is not customer audio | The owner confirms the recording is a public talk (not a customer or patient recording) and accepts machine references |
| `~/Downloads/ml-test` (TASK-594, 23 clips, the second TASK-994 set) | Its own report (`docs/test-result/ml-en-accuracy-report-01.md:7`) says it contains clinical transcripts and is to be treated as PHI | Not to be used for this spike |
| Code-switched speech in general | The two public Malayalam sets are monolingual read speech, and the fine-tune was trained on both (model card, TASK-1164 lane G), so their absolute error is not a held-out figure; agreement with the baseline still is meaningful | A public or synthetic code-switched set, or the Woodman-2 confirmation above |

## Left on the GPU host

As of the end of Part 1 (nothing runs; GPU 0 untouched):

| Item | Size |
|---|---|
| `~/task1176-ctx-spike/ctx750`, `~/task1176-ctx-spike/ctx500` (derived checkpoints) | 1.5 GB each |
| `~/task1176-ctx-spike/data/` (the 56 synthetic pieces as `payload.xz` and `windows.json`; all from the TASK-1118 set in git) | 9.5 MB |
| `~/task1176-ctx-spike/*.py` (the three scripts, identical to the evidence copies) | small |

Disk: `/` has 23 GB free with the folder (3.0 GB) in place. GPU 0 at the end of Part 1: 9,067 MiB (pool engine 5,090, NLP 3,966), utilisation 0 %, 56 C.

All of it is removed in step 11.
