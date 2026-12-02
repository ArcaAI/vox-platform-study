# TASK-1190 — CUDA base images, the warm-up job and runner image hygiene

| | |
|---|---|
| Status | In Progress (part 1 done; part 2 implemented 2026-11-24, GPU proof pending on dev) |
| Type | infrastructure · **Major** for part 2 (risk flags: infra/deploy, GPU runtime images) |
| Branch | `dev-2.3` |
| Related | TASK-1189 (retention), hub review `work/hope-v2/research/image-build-cache-retention-review.md` items 3 and 5 |

## Requirement Analysis

Owner (2026-11-24): three CUDA images are a waste; review the Dockerfiles and the pipeline. Remove
every runner image that building hope-v2 images does not need.

**Acceptance criteria**
- AC-1: No CI job pulls a base image into the runner's host daemon (BuildKit pulls its own).
- AC-2: The runner VM holds only images that a CI job of hope-v2 or hope-v2-deployment runs as its job image.
- AC-3 (part 2): the GPU images use the fewest CUDA bases that still build and pass `cuda-preflight.py` on a GPU node.

**Out of scope:** the BuildKit layer cache size (hub item 7), vLLM (its own pinned `vllm/vllm-openai`).

## Current State Evaluation (2026-11-24)

| Base | Size | Used by | Why |
|---|---|---|---|
| `nvidia/cuda:12.8.1-cudnn-devel-ubuntu22.04` | 10.4 GB | `apps/stt/docker/Dockerfile:104` `ml-builder` | `nvcc` for whisper.cpp `GGML_CUDA=ON` (`:382`) |
| `nvidia/cuda:12.8.1-cudnn-runtime-ubuntu22.04` | 4.45 GB | stt `ml-runtime` (`:501`) → `stt-ml-runtime`, `stt-worker` | cuDNN/cuBLAS as system libs; the `nvidia-*` wheels are skipped (`:170-202`) |
| `nvidia/cuda:12.8.1-runtime-ubuntu24.04` | 3.41 GB | `infrastructure/docker/lmstudio/Dockerfile:47` | CUDA 12 runtime for the llmster `+cuda12` engine; no cuDNN |

- `nlp-gpu` uses no CUDA base: torch's wheels carry the CUDA runtime (`apps/nlp/Dockerfile:20-26`).
- The three bases share NO layers: two Ubuntu releases, and devel vs runtime.
- `warm-up-base-images` (`.gitlab/ci/build.yml`) `docker pull`ed all three plus six other bases into
  the runner's host daemon. The builds run in a `docker-container` BuildKit builder, which never reads
  the host's images, so the pulls only cost disk (~19 GB). None of the tags is pinned by digest.

## Part 1 — done (2026-11-24)

- `build.yml`: the pull loop is removed. The job keeps its other half (reclaiming orphaned buildx
  builders) and is renamed `buildx-housekeeping`; its 22 `needs:` references follow.
- Runner VM 411 (owner instruction in chat, 2026-11-24: "which one are not required for building
  hope-v2 apps/services images, we must remove"): removed the three CUDA bases, `uv:0.11.33`,
  `python:3.11-slim-trixie`, `node:24-slim`/`node:24-bookworm-slim`, `nginx:1.30.4-alpine`,
  `node:22-alpine` and 2 dangling images. Disk: 197G used / 36G free → 179G used / 54G free.
- Kept: every job image of either repo's CI. hope-v2-deployment's CI uses `alpine:3.20`,
  `kubeconform:v0.6.7`, `prom/prometheus:v3.10.0` and `gitleaks:v8.21.2`, so those stay.

## Part 2 — consolidation investigation (2026-11-24)

### What the GPU images are today (registry, build `sha-f0366027`, compressed)

| Image | Size | Base | Big layers | Shares layers with |
|---|---|---|---|---|
| `vllm` | 9.29 GB | `vllm/vllm-openai:v0.33.0` (torch for CUDA 13) | 3.9 GB | nothing |
| `stt-ml-runtime` = `stt-worker` | 4.98 GB | `cuda:12.8.1-cudnn-runtime-ubuntu22.04` | base ~2.9 GB + venv 2.08 GB | each other only (worker FROMs ml-runtime) |
| `nlp-gpu` | 4.15 GB | `hope-python-base` (no CUDA base) | one 4.08 GB venv: torch 2.8.0 + every `nvidia-*-cu12` wheel | nothing |
| `lmstudio` | 3.79 GB | `cuda:12.8.1-runtime-ubuntu24.04` | CUDA base 1.96 GB + llmster 1.35 GB + 0.32 GB | nothing |

The GPU node pulls and stores ~22.2 GB of these per release, and no two of the four families share a byte.
`stt` (torch 2.8.0, cu12) and `nlp-gpu` (torch 2.8.0, cu12) carry the SAME torch and CUDA wheels twice in different forms.

### Findings
1. **lmstudio does not need the CUDA runtime base.** Its `+cuda12` engine bundles its own
   `libcudart.so.12`, `libcublas.so.12` and `libcublasLt.so.12`
   (`.bundle/bin/extensions/backends/vendor/linux-llama-cuda12-vendor-v1/`, listed from the image's
   layers on 2026-11-24), byte-identical in size to the copies in the base's 1.96 GB layer. It needs
   only the driver, which the NVIDIA runtime injects.
2. **stt and nlp-gpu need the same CUDA stack.** uv.lock: torch 2.8.0, cuBLAS 12.8.4.1, cuDNN 9.10.2.21,
   NCCL 2.27.3, cuSPARSELt 0.7.1. stt also uses onnxruntime-gpu 1.28.0 and ctranslate2 4.8.1 (faster-whisper),
   which load cuBLAS 12 / cuDNN 9 from the library path, and pywhispercpp built with `GGML_CUDA=ON`
   (needs cudart/cuBLAS at runtime, `nvcc` at build time). nlp-gpu already proves the wheel route:
   torch's `nvidia-*` wheels on plain Debian, no CUDA base.
3. **stt resolves its GPU deps outside the lock** (`uv pip install "./apps/stt[ml-gpu]"` with
   `torch>=2.8.0,<2.9.0`, `apps/stt/docker/Dockerfile:216-232`), so its torch can drift from nlp-gpu's.
4. **vllm cannot join.** vLLM ships its own torch built for CUDA 13; sharing would tie stt/nlp to vLLM releases.
5. `.build-vllm` (`infrastructure/docker/vllm`, vLLM v0.28 text-gen) is a disabled template; not built.

### Stock images considered

| Candidate | amd64 compressed | Verdict |
|---|---|---|
| `nvidia/cuda:12.8.1-base-ubuntu24.04` | 0.10 GB | **Use for lmstudio** (cudart + the NVIDIA env vars; the engine brings the rest) |
| `nvidia/cuda:12.8.1-runtime-ubuntu24.04` | 2.16 GB | today's lmstudio base; duplicates the engine's libs |
| `nvidia/cuda:12.8.1-cudnn-runtime-ubuntu22.04/24.04` | 2.86 GB | today's stt base; replaced by the wheels |
| `nvidia/cuda:12.8.1-devel-ubuntu24.04` | 5.16 GB | **stt build stage only** (nvcc for whisper.cpp); never shipped; no cuDNN needed |
| `nvidia/cuda:12.8.1-cudnn-devel-ubuntu22.04` | 5.85 GB | today's stt build stage |
| `pytorch/pytorch:2.8.0-cuda12.8-cudnn9-runtime` | 4.29 GB | No: conda Python, bypasses our uv.lock hashes; no smaller than a base built from our own lock |
| `pytorch/pytorch:2.8.0-cuda12.8-cudnn9-devel` | 9.40 GB | No |
| `vllm/vllm-openai:v0.33.0` | 9.74 GB | keep for vllm only |

### Recommendation

**Step A: lmstudio onto `nvidia/cuda:12.8.1-base-ubuntu24.04@sha256:…`** (one-line base change).
Image ~3.8 → ~1.8 GB; build pulls 2 GB less. Proof: the entrypoint's `HOPE_EXPECT_ACCEL=cuda` check passes
and one completion runs on the dev GPU. Revert = one line.

**Step B: one shared torch layer for stt and nlp-gpu.** New image `hope-torch-cu128`
FROM `hope-python-base`: one layer holding torch/torchaudio/torchvision 2.8.x and the `nvidia-*-cu12`
wheels, installed `--frozen` from uv.lock into a fixed venv. Rebuilt only when uv.lock's torch/nvidia
pins or python-base change (`rules:changes`, tagged by content).
- nlp-gpu and stt's `ml-runtime` both FROM it, and install their remaining packages with a `RUN` in the
  final stage. Not `COPY --from=builder /opt/venv`: a copied venv re-ships torch in a new layer and
  shares nothing.
- stt stops skipping the `nvidia-*` wheels and resolves `[ml-gpu]` from the lock (fixes finding 3).
  `LD_LIBRARY_PATH` lists the wheels' `nvidia/*/lib` dirs for ctranslate2, onnxruntime-gpu and whisper.cpp.
- whisper.cpp: build a pywhispercpp wheel in a stage FROM `cuda:12.8.1-devel-ubuntu24.04` (no cuDNN;
  glibc 2.39 ≤ trixie's 2.41) and install that wheel. That stage stays cached until whisper.cpp changes.

Estimated result per release (compressed): shared torch layer ~3.7 GB + stt delta ~1.0-1.3 GB +
nlp-gpu delta ~0.4 GB + lmstudio ~1.8 GB + vllm 9.3 GB ≈ **16 GB instead of 22.2 GB**. That's ~6 GB
less on the GPU node and in the registry per version, and 3 CUDA bases become 1 small runtime base
plus 1 build-only devel base. The estimates come from today's layer sizes; a proof of concept measures them.
Cold stt builds stop pulling 8.7 GB of CUDA bases plus torch; nlp-gpu stops downloading ~3.5 GB of wheels.

Risks for B: the library path for ctranslate2/onnxruntime-gpu (they look for system libs), and
pywhispercpp's CUDA build moving to a wheel. Proof on the dev GPU: `cuda-preflight.py`, one
transcription each through faster-whisper, whisper.cpp and the ONNX VAD/denoise path, and one nlp-gpu
NER call with `NLP_INFERENCE_DEVICE=cuda`.

Order: A first (small, independent), then B behind a proof of concept.

## Approval
- 2026-11-24, owner in chat: "Do A and B" (both steps of the recommendation above).
- 2026-11-24, owner in chat, for landing: merge into `dev-2.3` (deployment repo too if needed), tell the
  scaling-experiment sessions, and clear the runner VM's images and caches before the pipeline runs.

## Part 2 — implementation (2026-11-24)

**Step A.** `infrastructure/docker/lmstudio/Dockerfile`: `BASE_IMAGE` →
`nvidia/cuda:12.8.1-base-ubuntu24.04@sha256:133c78a0…` (index digest).

**Step B.**

| File | Change |
|---|---|
| `infrastructure/docker/torch-cu128/Dockerfile` (new) | `hope-torch-cu128`: hope-python-base + the locked torch set in `/app/.venv`, one layer. A `select` stage runs `uv export --frozen` (stt[ml-gpu]) and keeps 16 requirements, so the install layer re-runs only when that set changes |
| `infrastructure/docker/torch-cu128/select_torch.py` (new) | keeps torch, triton and the 14 `nvidia-*-cu12` only. Not torch's small pure-Python deps: production stt runs newer ones than uv.lock (fsspec 2026.9.0 vs 2024.12.0). Not torchaudio/torchvision: transformers imports torchvision whenever present (TASK-944) and nlp has no pillow |
| `infrastructure/docker/torch-cu128/hope_torch_base.py` (new, `hope-torch-base` in the image) | `record` / `check` / `freeze` / `strip` / `verify`: strip uses each package's own `RECORD`, and `verify` fails the build unless the final venv has exactly the package set the builder installed |
| `apps/nlp/Dockerfile` | `cuda`: sync `--inexact` on the base venv, then `check` + `freeze` + `strip`; production runs `verify`. `cpu` unchanged |
| `apps/stt/docker/Dockerfile` | new `whisper-wheel` stage on `cuda:12.8.1-devel-ubuntu24.04@sha256:520292db…` builds pywhispercpp as a wheel (same CMAKE_ARGS, `--no-cache`, ldd + cuobjdump gates); `ml-builder` FROM `hope-torch-cu128`, resolves `-r apps/stt/pyproject.toml --extra ml-gpu` as before but `--constraint`-pinned to the base set, installs the wheel, checks CUDA libs resolve from the wheels; `ml-runtime` FROM `hope-torch-cu128`, venv `/opt/venv` → `/app/.venv`, no `chown -R /app` |
| `.gitlab/ci/build.yml` | `build-torch-base` (stage base, needs `build-python-base`); `build-nlp-gpu` / `build-stt` / `build-stt-worker` use it; stt change rules include both base dirs |
| `.github/services.json`, `.github/scripts/image-plan.py`, `.github/workflows/build.yml` | GitHub mirror: `hope-torch-cu128` is a second-level base (`torchBase: "<BUILD_ARG>"` on consumers); hash chain python-base → torch → consumer; `torch-base` job; local build in PR mode |
| `apps/stt/tests/unit/test_dockerfile_pywhispercpp_build.py` | extension lookup moved to the unpacked wheel (outdated expectation); new test for the wheel-library linkage check |

### Build evidence — NUC (native amd64, Docker 29.6 / BuildKit 0.31, no GPU), 2026-11-24

All six images built: python-base 5 s, hope-torch-cu128 790 s, nlp-gpu 277 s, stt-ml-runtime 998 s,
stt-worker 984 s, lmstudio 270 s (local Docker Desktop cache evicted between builds; CI keeps a 100 GB cache).

| Gate | Output |
|---|---|
| whisper-wheel kernels | `kernel images present for: 86-real;89-real;89-virtual` |
| whisper-wheel linkage | `libcudart.so.12`, `libcublas.so.12`, `libcublasLt.so.12` => `/usr/local/cuda/lib64/…` |
| stt ml-builder linkage | the same three => `/app/.venv/lib/python3.11/site-packages/nvidia/{cuda_runtime,cublas}/lib/…` |
| stt denoise | `denoise build gate OK: rnnoise frames=100, libdf roundtrip=(1, 48000), numpy=2.4.6` |
| stt base | `all 16 base packages unchanged` · `stripped 16 base packages (12219 files)` · `final venv matches the build venv (203 packages)` |
| nlp-gpu base | `all 16 base packages unchanged` · `stripped 16 base packages (12219 files)` · `final venv matches the build venv (139 packages)` |
| lmstudio | `OK: CPU engine 'llama.cpp-linux-x86_64-avx2-2.66.0' and CUDA engine 'llama.cpp-linux-x86_64-nvidia-cuda12-avx2-2.66.0' are baked in`; loader tests pass |

Layer sharing (`docker image inspect … RootFS.Layers`): nlp-gpu, stt-ml-runtime and stt-worker each contain
all 11 layers of hope-torch-cu128, including the 6.73 GB (uncompressed) torch layer. On top: stt 1.67 GB venv
+ 447 MB apt (ffmpeg, libsndfile); nlp-gpu 1.1 GB venv.

NOT RUN here (no NVIDIA GPU on the NUC): `cuda-preflight.py`, a transcription, an nlp-gpu NER call on CUDA,
an LM Studio completion. They run on the dev GPU after `promote-dev`.

### Finding during the build: stt's lock is behind production (2026-11-24)
The first NUC build synced stt[ml-gpu] from uv.lock (`--frozen`), and the existing denoise gate failed:
`pyrnnoise` → `audiolab` 0.5.1 imports `av.option`, which the locked PyAV 18.1.0 no longer has. The image dev
runs (`stt-ml-runtime:sha-f0366027`, venv layer listed from the registry) has audiolab 0.5.2, pyrnnoise
0.4.6, av 18.1.1, onnxruntime-gpu 1.32.0, ctranslate2 4.9.1, transformers 5.24.0, fsspec 2026.9.0. uv.lock
has older versions of all of these. So stt keeps its unlocked resolve (same versions as production), now
constrained to the base's pins. **Follow-up:** upgrade uv.lock for stt[ml-gpu] and move stt to
`uv sync --frozen`; that change touches every Python service's lock and needs its own test pass.

### Runner VM 411 reset before the first pipeline (owner instruction, 2026-11-24)
Owner: "before pipeline run, make sure you cleanup all images in the gitlab-runners VMs, and cache also".
All four runners (ids 1-4) run on this one VM (10.10.1.111). No job was running.
- Removed the BuildKit builder `buildx_buildkit_cibuilder-r20` and its cache volume (~106 GB), all 15 images
  (4.3 GB), host build cache (0 B). Docker now holds 0 images, 0 volumes, 0 containers.
- Disk: 179 GB used / 54 GB free → 75 GB used / 159 GB free.
- NOT done (needs sudo, which the agent account lacks): `/srv/gitlab-runner/pnpm-store` (7.1 GB, root-owned,
  mounted into CI jobs), and ~57 GB in root-only paths that `du` cannot read.
- Not on this VM, untouched: the MinIO `gitlab-runner-cache` bucket (19 GB) and the registry's `*/cache`
  BuildKit caches, which the first builds will still import from.

## Change History
- 2026-11-24: ticket opened; part 1 done; part 2 proposed.
- 2026-11-24: part 2 investigated (registry layer sizes, lmstudio layer listing, Docker Hub sizes); recommendation A (lmstudio base) + B (shared torch layer).
- 2026-11-24: pipeline #1780 (a2427f21) built all images incl. `hope-torch-cu128`; `scan-nlp-gpu` failed once on a Trivy DB download timeout (cache wiped by the reset), passed on retry; `promote-dev` pinned 16 digests (deployment `77580ad`). `verify-dev` failed: the dev cluster network (192.168.112.x) was unreachable from 16:05Z (Cloudflare 1033), not a deploy fault.
- 2026-11-25: runner VM 411 local cache `/cache` pruned at owner request (keep only #1780-era caches and current keys): 72 stale keys removed (old `pnpm-lock-*` per-lockfile keys, retired un-suffixed `pip-*`/`uv-nlp`, `arca/smith`, `tap/test-docker`). Kept: BuildKit state volume (99 GB), all 19 images, `pnpm-lock-28867c9b…-2` and the `pip-*-2`/`uv-*-2` keys (6.0 GB). Root 172 → 121 GB used. Owner to run `fstrim -av` to return space to the thin pool.
