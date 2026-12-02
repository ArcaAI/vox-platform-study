# TASK-1164: vLLM ASR serving completion

| Field | Value |
|---|---|
| Status | In Progress |
| Approval | 2026-11-07, Tap Huynh: "Approve, start lanes". OD-1 TASK-1164. OD-2 declarative load/unload. OD-3 Cohere-Transcribe. OD-5 build the image on `dell`. OD-4 and OD-6 as recommended (version by benchmark; dev rollout on a separate go) |
| Type | feature + infrastructure |
| Tier | Major: serving contract change (`ResolvedServingSpec`), residency control (admin authz surface), infra/deploy, GPU node shared with the live dev cluster |
| Source | Owner request, 2026-11-07: "finish vLLM implementation for handling whisper family or any ASR models … a shared image or vllm server where we can control model load, unload, batch inference, for maximizing performance, distribution deployment, and meets the hope-v2 platform integration". Experiments on the `gpu` VM. |
| Base | `dev-2.3` (app repo); `main` (hope-v2-deployment) |
| Builds on | TASK-1010 (spike), TASK-1021 Phase 1 (`apps/vllm`, archived), TASK-1055 (residency control, archived) |

## Summary

`apps/vllm` exists, passes its unit gates and builds in CI, but has **never served a request on a GPU**
(`hope-vllm-asr` is deployed on dev at `replicas: 0`). It serves Whisper only, has no admin load/unload,
no per-family prompt handling, and batch callers send 30 s windows one at a time. This ticket proves it
on real hardware, closes those four gaps, and rolls it out on dev behind an owner go.

## Current State Evaluation (2026-11-07)

| Area | State | Evidence |
|---|---|---|
| Service shell | OpenAI `/v1/audio/transcriptions`, `/v1/models`, pools with GiB admission, slug pins, LRU eviction, drain, metrics | `apps/vllm/README.md`, `engine/pool.py` |
| GPU proof | **never run**: Dockerfile says "authored, not yet built" in its header, but CI now builds it | `apps/vllm/Dockerfile:5`; dev overlay pins `hope-v2/vllm@sha256:7f9699…` |
| Dev deploy | `hope-v2-dev/hope-vllm-asr` 0/0, pool template `deployment/k8s/vllm-pool/` | `kubectl get deploy` on `dell` |
| Load / unload control | only `POST /api/v1/engines/warm` and `GET /api/v1/engines`; **no unload**; **vllm not in the TASK-1055 residency system** (`ResidencyAgentService = 'stt'\|'nlp'\|'lm-studio'\|'tts'`) | `engines.py:64,108`; `residency-agent.client.ts:37` |
| Model families | Whisper only: `build_decoder_prompt` hardcodes Whisper tokens; spec has no family field (`kind` = asr\|llm\|tts) | `vllm_backend.py:162`; `packages/types/src/serving-spec.ts` |
| Batch / long audio | STT batch calls vllm, but with **sequential** 30 s windows | `apps/stt/.../batch_service.py:2352`, `vllm_asr.py:284-287` |
| STT routing | one SYSTEM connection `base_url`, no pool selection | `apps/stt/src/stt/models/vllm_loader.py:80-120` |
| Seeded rows | `arcaai-whisper-large-ml-en-vllm` (only vllm ASR row), playground agent `realtime-transcription-vllm` | `seed/ai-models/audio.ts:423`, `seed/25-agents.ts:1328` |
| vLLM | pinned 0.30.0; upstream is at 0.33.0. 0.31 fixed the >30 s offline crash (#57769) and extended sleep mode. #53144 early-EOS and the `<\|prev\|>` prompt bug are **still open** upstream, so HOPE's own Whisper decoder stays | research 2026-11-07 |
| Families vLLM serves (`SupportsTranscription`) | Whisper, Voxtral, Gemma3n, Granite Speech, Qwen3-ASR, Cohere-Transcribe, Canary-1b-v2, GLM-ASR, FunASR, FireRedASR2, Nemotron-3.5-Transcribe, Qwen3-Omni. **Not** Parakeet/Nemotron RNNT (NeMo), MedASR | vLLM `docs/models/supported_models.md` |

### The `gpu` VM

`ssh gpu` is **`dell`, the dev k3s node itself**. It has 2× RTX 2000 Ada 16 GB (sm_89), 48 cores, 62 GB RAM and
Docker. GPU1 holds the cluster's LM Studio (≈8.3 GB), and GPU0 was idle at 4 MiB. Both cards are time-sliced
across `hope-stt` / `hope-stt-worker` / `hope-lmstudio`. Production is ONE A6000 48 GB (sm_86), so dev numbers
do not transfer ([[gpu-estate-dev-vs-prod]]).

Weights on the box (HF cache layout):

- `/mnt/data/models-cache/models--taphuynh--whisper-turbo-ml-en-codeswitch-fullft-2607.29.1-fp16`: the fp16 ml-en checkpoint TASK-1021's rollout was blocked on.
- `/mnt/data/models-cache/{,hf-cache/}models--openai--whisper-large-v3-turbo` and `hf-cache/models--openai--whisper-large-v3`.
- `hf-cache/models--CohereLabs--cohere-transcribe-03-2026`, `hf-cache/models--microsoft--VibeVoice-ASR`, `hf-cache/models--google--medasr`, `hf-cache/models--nvidia--nemotron-3.5-asr-streaming-0.6b`.
- `/mnt/shared/huggingface/hub` (CIFS share): whisper tiny/medium, and others.

Docker on `dell` cannot pull `registry.taphuynh.dev` (no login).

## Requirement Analysis

**Acceptance criteria**

- **AC-1 GPU proof.** Given the vLLM image on `dell` GPU0 and the fp16 ml-en and openai large-v3-turbo checkpoints, when the TASK-994 ml-en fixtures and an English clip are posted to `/v1/audio/transcriptions`, then the text matches the reference decoder (CT2/whisper.cpp) within an agreed WER delta, and `x_hope.truncation` is recorded.
- **AC-2 Performance envelope.** Given the bench (`scripts/bench_concurrency.py`) at concurrency 1/4/8/16/32/64, then p50/p95 latency, RTF and throughput are recorded for: `enforce_eager` on/off, `max_num_seqs` 16/32/64, fp16 vs fp8 (sm_89), vLLM 0.30.0 vs 0.33.0. The pool default and the model row's `serving` block are set from the measured best.
- **AC-3 Load.** Given a platform admin in the console's model-residency screen, when they load or pin a vllm-served ASR model, then every replica of the target pool makes it resident. Readiness reports per replica, and a model too large for the pool's budget is refused with `VRAM_BUDGET_EXCEEDED` before any replica tries.
- **AC-4 Unload.** Given a resident vllm model, when the admin unloads it, then each replica drains in-flight leases, shuts the engine down and frees its GPU memory, and `/v1/models` no longer lists it. Unloading a pinned model without `force` is refused.
- **AC-5 Any ASR family.** Given an `AiModel` row whose serving facts name a family other than Whisper (proof model: see OD-3), when a request names its slug, then the shell builds the prompt through vLLM's own `SupportsTranscription` interface and returns OpenAI-shaped text. Whisper keeps HOPE's decoder. An unsupported family is refused `409 model_not_servable / FAMILY_UNSUPPORTED` before load.
- **AC-6 Batch.** Given a batch file of N × 30 s windows, when stt-worker transcribes it through vllm, then windows are submitted concurrently, bounded by the connection's `max_concurrent`. Output order and text are identical to the sequential path, and wall time drops measurably (recorded).
- **AC-7 Distribution.** Given the deployment repo, then each GPU-bearing environment can run N identical replicas of a pool behind one Service, pinned per GPU (`CUDA_VISIBLE_DEVICES`) on dev. Dev `hope-vllm-asr` runs at `replicas: 1` with the ml-en model published to the bucket and pinned, and a live STT session through the `realtime-transcription-vllm` agent produces a transcript (rollout only on an owner go).
- **AC-8 Platform rules.** Tenant → SYSTEM resolution, `X-Tenant-Id` mandatory, no tenant in metric labels, no transcript logged, and no new env var beyond the bootstrap floor. These stay true and covered by tests.

**Out of scope**

- LLM and TTS on vLLM (TASK-1021 Phase 2).
- NeMo-only models (Parakeet, Nemotron streaming RNNT), MedASR, and true streaming ASR (Voxtral/Qwen3 Realtime).
- Multi-node autoscaling or a router (production-stack / llm-d). Distribution here means replicas behind a Service plus per-GPU pools.
- Loading any model on the **production** cluster.

**Assumptions**

- Experiments on `dell` use GPU0 only, capped at ≤ 10 GiB, outside k3s (plain `docker run`), and stopped when done. They never touch cluster workloads, the time-slicing config, or LM Studio.
- The stub control plane used for experiments (serves `serving-spec` + `effective-config` from a JSON file) is an experiment script under `apps/vllm/scripts/`, never shipped in the image.

## Open questions (owner) and recommended answers

| # | Question | Recommendation |
|---|---|---|
| OD-1 | Ticket number TASK-1164? | Yes |
| OD-2 | How does load/unload reach N replicas? | **Declarative.** Admin load/pin/unload writes the pool's `pins` / `evictions` in `vllm.pools` (global-kv). Each replica converges on `arca:config:invalidate`, and reports residency through a Redis heartbeat the gateway aggregates. Imperative per-pod calls through a Service land on a random pod (TASK-1055 lesson: "residency is per pod"). |
| OD-3 | Which non-Whisper family proves AC-5? | **Cohere-Transcribe** (already on `dell`, in vLLM's transcription table). Qwen3-ASR would be a second proof, but needs a download. |
| OD-4 | vLLM version | Benchmark 0.30.0 vs 0.33.0 on `dell` (AC-2). Upgrade only if 0.33 is equal or better and the image still clears the Trivy gate. |
| OD-5 | Experiment image | **Build the image on `dell`** from this repo (also proves the Dockerfile outside CI). The alternative is a `docker login` you do on `dell`. |
| OD-6 | Dev rollout | Flip `replicas: 1`, publish the ml-en checkpoint to the bucket and run the live e2e only after AC-1..6 are green, on a separate owner go. |

## Implementation Plan

Lanes run in parallel, each in its own git worktree off `dev-2.3`, after approval. The frozen contract (written
first, by the orchestrator, before lanes start):

- **C-1 serving spec:** `ResolvedServingSpec` gains `family: "whisper" | "transcription"` (default `whisper`, derived server-side from `AiModel._metadata.serving.family`). Change set: TS guard, pydantic mirror, `tests/contracts/resolved-serving-spec.fixture.json`.
- **C-2 pool config:** `vllm.pools.<pool>` gains `evict: string[]` (slugs to unload; `force` semantics = drop leases after the drain window). Heartbeat key `vllm:residency:<pool>:<pod>` (TTL 30 s) = the existing `GET /api/v1/engines` snapshot.

| Lane | Owns | Work | Gate |
|---|---|---|---|
| **G: GPU experiment** (`dell`) | `apps/vllm/scripts/stub_control_plane.py`, `apps/vllm/scripts/bench_*`, results under this ticket's `evidence/` | Build the image on `dell`; run AC-1 (correctness vs reference) and AC-2 (envelope, 0.30 vs 0.33, fp8, eager, num_seqs); then AC-5 live once lane F lands. GPU0 only. | numbers pasted in README |
| **R: residency (vllm side)** | `apps/vllm/src/hope_vllm/engine/pool.py`, `core/control_plane.py`, new `core/residency_heartbeat.py`, `api/endpoints/engines.py` + tests | Converge on `pins` + `evict`; explicit unload (drain, shutdown, free); heartbeat; `POST /api/v1/engines/unload` for single-replica/dev use | ② `pnpm vllm:test`, lint, typecheck |
| **A: residency (gateway side)** | `packages/applications/src/services/model-residency/**`, `apps/api/src/modules/model-residency/**`, contract fixture `model-residency-*.fixture.json` | Add `vllm` as a declarative residency target: load/pin/unload write `vllm.pools` + publish invalidate; readiness aggregates heartbeats; budget pre-check | ② vitest related, typecheck, lint; ③ e2e for model-residency specs + five generated artifacts |
| **F: family adapter** | `apps/vllm/src/hope_vllm/engine/{base,vllm_backend,factory}.py`, new `engine/transcription_adapter.py`, `spec.py`, `packages/types/src/serving-spec.ts`, gateway serving-spec mapper, contract fixture | `family` field (C-1); generic adapter over vLLM `SupportsTranscription.get_generation_prompt` with `max_audio_clip_s` from the model's `SpeechToTextConfig`; `FAMILY_UNSUPPORTED` | ② vllm + related vitest |
| **B: batch concurrency** | `apps/stt/src/stt/streaming/vllm_asr.py` (`vllm_recognize_windows`), `apps/stt/.../batch_service.py` vllm branch + tests | Concurrent window submission bounded by `max_concurrent`, order-preserving | ② stt modules importing them |
| **D: deployment** (after G numbers) | hope-v2-deployment branch `task-1164/vllm-asr` | Per-GPU pool sizing from G, dev `replicas: 1` staged behind OD-6, prod A6000 overlay sized separately | `kustomize build` dev/prod |

Merge order: C-1/C-2 contract commit → F, R, B (disjoint) → A (needs C-2 and R's heartbeat) → stage ③ → D.
Lane R and lane F both live in `apps/vllm` but on disjoint files. `pool.py` belongs to R alone, and F only adds a factory branch.

**Test-impact map (to refine per lane):** `apps/vllm/src/hope_vllm/tests/unit/test_{spec,engine_pool,pool_lifecycle,vllm_backend,openai_transcriptions,control_plane,effective_config}.py`; `tests/contracts/resolved-serving-spec.fixture.json` + its TS parity test; `tests/contracts/model-residency-*.fixture.json` + `model-residency` service/controller specs and e2e; `apps/stt` tests for `vllm_asr` and the batch vllm branch; `vllm.pools` default declared on both sides (TS + `core/config.py`).

## Implementation Summary

Code lanes F, R, B, G, A and C are merged into `dev-2.3`; lane D is merged into hope-v2-deployment `main` (`ac5892c`). Nothing is pushed. The dev rollout (OD-6) is open and needs an owner go. The console runtime check (rule 13) is NOT RUN: the local dev stack is down.

| AC | State | Evidence |
|---|---|---|
| AC-1 GPU proof | **Met** (ml-en, `dell` GPU0, vLLM 0.30.0) | vLLM 0.406 vs HF 0.413 WER on 20 TASK-994 clips; 30/30 short clips identical. `evidence/lane-g/results.md` §2 |
| AC-2 Envelope | **Measured** | fp16 + CUDA graphs, `maxNumSeqs` 64, `vramGiB` 6 (8 for large-v3): 52.4 audio-s/s at N=64, peak 6068 MiB. fp8 costs accuracy. 0.33.0 within noise of 0.30.0, so OD-4 stays on 0.30.0. §3 |
| AC-3 Load | **Met** in code and unit tests; console runtime check NOT RUN | `vllm.pools.pins` write through the settings lane, `VRAM_BUDGET_EXCEEDED` before any write, per-replica readiness from heartbeats |
| AC-4 Unload | **Met** in code and unit tests; console runtime check NOT RUN | `evict` + drain ≤ 25 s + shutdown; `ENGINE_PINNED` without `force`; `POST /api/v1/engines/unload` for single replicas |
| AC-5 Any ASR family | **Met** (Cohere-Transcribe) | English WER 0.011, identical to HF; `FAMILY_UNSUPPORTED` 409 on both routes; per-engine clip limit (Whisper 30 s, Cohere 35 s); unsupported languages refused. §AC-5, §AC-5.1 |
| AC-6 Batch | **Met** | Windows already concurrent on dev-2.3; orphan-window race on failure fixed; 10 windows × 200 ms: 2016 → 202 ms |
| AC-7 Distribution | **Met; rolled out on dev 2026-11-08** (live STT-agent session still to run) | Lane D `cb2ee23`: Redis egress 6379 + `REDIS_URL` (same Redis, DB 0 as the gateway; the pool had no Redis access before); dev pinned to GPU0 with the TASK-1031 pattern (`NVIDIA_VISIBLE_DEVICES=all`, `CUDA_VISIBLE_DEVICES=0`, no `nvidia.com/gpu` request); N replicas behind one Service share the card (continuity, not throughput); `replicas: 0` everywhere; runbook §6c. No prod overlay: prod already asks for 6 GPU units on one A6000 with no time-slicing (gaps listed in §6c) |
| AC-8 Platform rules | Held | No new env var; no tenant in metric labels; SYSTEM-only, platform-admin-only residency surface |

**Merges into `dev-2.3`:** F `6c2b17f26`, R `a29a5591e`, B `20ffb1e36`, G `2c6f03b73`, A (lane A `647402caa` + merge), follow-up `68fa0df82` (heartbeat reads concurrent, rule 01 performance), C `f0990ae58` + merge (vLLM pools panel on the model-residency screen: pools, per-replica status, load/pin/unload with reason, all nine refusals named, force unload after `ENGINE_PINNED`, refetch until convergence or 60 s). Console after merge: `vitest run src/features/model-residency` 32 files / 308 tests passed; typecheck and lint clean.

**Known gap:** "Load model" takes a typed slug and pool; no endpoint lists vLLM-servable models, so there is no picker yet. The gateway validates the slug (`MODEL_UNKNOWN`, `MODEL_NOT_SERVABLE`, `KIND_NOT_ACCEPTED`).

**Contracts:** C-1 `ResolvedServingSpec.family` (`tests/contracts/resolved-serving-spec.fixture.json`); C-2 `vllm.pools.<pool>.evict` + heartbeat `vllm:residency:<pool>:<pod>` (`tests/contracts/vllm-residency-heartbeat.fixture.json`).

**New admin routes:** `GET admin/model-residency/vllm`, `POST admin/model-residency/vllm/load`, `POST admin/model-residency/vllm/unload`, `PUT admin/model-residency/vllm/pins`. Artifacts regenerated: route-manifest, openapi, both portal files, vox-node admin.

**Stage ③ (2026-11-08, on merged `dev-2.3`):**
- `pnpm turbo run build lint typecheck test --filter='...[dedb0f286]'`: `Tasks: 43 successful, 43 total` (10 packages, 8m41s)
- `pytest apps/vllm/src/hope_vllm/tests/`: `453 passed`; `pytest apps/stt/tests/unit`: `4557 passed`
- `api:openapi:check` OK; `api:portal:check` no drift (admin 834, business 239 ops); `vox-node gen:admin:check` no drift; route-manifest + openapi regenerate with no diff
- e2e: **no affected spec exists**. No Playwright spec covers model-residency (TASK-1055 routes included); authz is covered by the controller and service unit tests
- Trap: after C-1, `@arcaai/types` must be rebuilt before `@arcaai/applications` typechecks (stale `dist`)

**Deployment gates (hope-v2-deployment `main` after the merge, run as CI runs them):** dev, staging, prod, standalone, aws-dev and aws-prod all render; kubeconform 0 invalid on all six; `check-config-refs` 251 refs resolve; `check-secret-keys` 620 refs resolve; capacity (aws-prod, aws-dev, dev limits-only) holds; envfrom-coverage, probes, s3fs-argv and models-mount pass. Not run: orbstack (needs the gitignored `local/ca.crt`).

**Dev rollout (OD-6, owner go 2026-11-08):**
- Pushed hope-v2 `dev-2.3` (`ff8532467`, then `b1bbc202d`) and hope-v2-deployment `main`. Pipeline #1624 failed `env-drift-check` (lane G's `bench_correctness.py` read `VLLM_BENCH_TOKEN` directly); fixed in `b1bbc202d` by reading it like `bench_concurrency.py`, so no new env var. promote-dev `9ffb559` pinned `hope-v2/vllm@sha256:9a71e664…`.
- Model published from the console after the owner saved a Hugging Face read token on the SYSTEM model-registry connection (the first attempt was a 401: the repo is private): `arcaai-whisper-large-ml-en-vllm/float16-46458c8f8803/`, 1.4 GB, sha256 `9806f969…`.
- `replicas: 1` in `overlays/dev/vllm-asr` (deployment `c4975b1`). Pod `2/2 Running`, heartbeat `vllm:residency:asr:<pod>` live.
- Pinned through the new console panel (pool `asr`, reason recorded): `vllm.engine.loaded` after **98.5 s** (first JIT included), GPU0 4 → **5006 MiB**; the panel shows the replica `Loaded`, 5 of 6 GiB.
- In-cluster transcription (STT pod → `hope-vllm-asr:8867/v1/audio/transcriptions`, `cardiology_consult_01.wav`, 22 s): **200 in 0.58 s** (decode 419 ms), `finish_reason: stop`, no truncation; text matches the ground truth except `2`/`two`, `milligrams`/`mg` and capitalisation.
- Not yet run: a live realtime STT session through the `realtime-transcription-vllm` agent (needs a microphone in the console Playground).

**Before OD-6 (dev rollout):** (1) promote a new `hope-v2/vllm` image built from `dev-2.3`: the pinned dev digest is from `16723c51`, which has none of this ticket; (2) `nvidia-smi` on `ssh gpu` before scaling: STT and NLP place unplaced model loads on GPU0; (3) publish the ml-en checkpoint to the bucket and pin it through the console. Owner choice: a second pool instance on GPU1.

**NOT RUN:** the Docker image build on `dell` (disk: Docker's data root shares `/dev/vdb` with k3s at 80.5 %, image GC at 85 %); CI builds the 0.30.0 image. The 0.33.0 image is a CI follow-up, only if upgrading.

**Residual risks (lane A):** pools are read from the settings cache (≤ 45 s stale on a multi-node gateway); the gateway and vllm must share the Redis DB for heartbeats.

## Change History

- 2026-11-07: ticket opened; current state surveyed; plan written for approval.
- 2026-11-07: plan approved (see Approval). Lanes G, R, F, B started as parallel sessions in their own worktrees; A follows R, D follows G.
- 2026-11-07: lane G AC-1/AC-2 on `dell` (venv, not image: disk); lane G AC-5 found three adapter defects, fixed by F `c3c218ba6` and R `dcf643b23`, re-proven live (G `64c750966`).
- 2026-11-08: owner rule restated: every landed lane is merged into `dev-2.3` before any worktree or branch is removed. F, R, B, G, A merged; stage ③ green; the five lane worktrees and branches removed after the merge. Lane C (console vLLM panel) started in `../hope-v2-task-1164-console`.
- 2026-11-08: lane C (console vLLM panel) merged into `dev-2.3`; its worktree and branch removed after the merge.
- 2026-11-08: lane D (deployment) merged into hope-v2-deployment `main` (`ac5892c`), checks re-run there, worktree and branch removed. `apps/vllm/README.md` corrected: the image does install `redis`.
- 2026-11-08: dev rollout (OD-6): pushed both repos, fixed the env-drift failure, published the ml-en checkpoint, scaled `hope-vllm-asr` to 1, pinned the model through the console and transcribed a fixture in-cluster.
