# syntax=docker/dockerfile:1
# STT Service Dockerfile
# Multi-stage build for optimized production image
#
# Built from the REPO ROOT context so the CPU stages can consume the single uv
# workspace lock (/uv.lock):
#   docker build -f apps/stt/docker/Dockerfile --target runtime -t stt:api.
#   docker build -f apps/stt/docker/Dockerfile --target ml-runtime -t stt:ml.
#   docker build -f apps/stt/docker/Dockerfile --target worker -t stt:worker.
#
# Build targets:
#   - runtime: Lightweight API server (no ML dependencies, CPU only) → workspace lock
#   - ml-runtime: Full ML inference stack (CUDA GPU with CPU fallback) → GPU override install
#   - worker: Dramatiq worker extending ml-runtime
#
# Requires hope-python-base first (for CPU stages):
#   docker build -t hope-python-base infrastructure/docker/python-base/
#
# CPU vs GPU dependency sourcing:
#   - CPU `runtime` installs stt's BASE deps from the unified workspace lock,
#     so it stays version-consistent with every other HOPE Python service.
#   - GPU `ml-runtime`/`worker` install stt[ml-gpu] with a Dockerfile
#     override that skips redundant nvidia-* wheels (the CUDA libs come from the
#     nvidia/cuda base image). This GPU path is NOT covered by `uv sync --frozen`
#     and must be validated on a GPU CI runner. `[nemo]` is deliberately NOT in
#     this venv — the root pyproject declares it as conflicting with `[ml]`/
#     `[ml-gpu]` (TASK-944); see the note in the ml-builder stage.
#   - GPU `ml-runtime`/`worker` additionally COMPILE pywhispercpp from source
#     (GGML_CUDA=1, pinned CUDA arch) because no CUDA wheel is published; the
#     ml-builder stage therefore needs the CUDA -devel base for nvcc.

# Base image is parameterized so CI can inject the registry-qualified tag while
# local builds default to the locally-built `hope-python-base:latest`.
ARG BASE_IMAGE=hope-python-base:latest

# CUDA architectures whisper.cpp's kernels are compiled for, and the value baked
# into the runtime image so the load-time preflight can check it against the card
# the pod was actually given. Declared globally and re-declared in each stage that
# needs it, so the compiled set and the asserted set can never disagree. Full
# reasoning at the pywhispercpp install below.
ARG CUDA_ARCHITECTURES="86-real;89-real;89-virtual"

# =============================================================================
# Stage 1: Builder — base Python packages from the workspace lock (CPU, no ML)
# =============================================================================
FROM ${BASE_IMAGE} AS builder

# Layer 1: install ONLY stt's base deps from the workspace lock.
COPY pyproject.toml uv.lock ./
COPY apps/stt/pyproject.toml ./apps/stt/
COPY apps/guardrail/pyproject.toml ./apps/guardrail/
COPY apps/nlp/pyproject.toml ./apps/nlp/
COPY apps/text/pyproject.toml ./apps/text/
COPY apps/harness/pyproject.toml ./apps/harness/
COPY apps/tts/pyproject.toml ./apps/tts/
# Shared model-lifecycle package. `--no-install-project` skips only
# the TARGET package, not its workspace path dependencies (verified: omitting
# this COPY fails layer 1 with "Distribution not found"). Dependency-free and
# rarely changed, so it costs no meaningful layer-cache churn.
COPY packages/py-runtime-models ./packages/py-runtime-models
# Shared env-file loader (`hope-env`). Same workspace path-dependency
# rule as py-runtime-models above: every service now declares `hope-env`, so
# `uv sync` needs it on disk or layer 1 fails with "Distribution not found at:
# file:///app/packages/py-env". Dependency-light and rarely changed.
COPY packages/py-env ./packages/py-env
# Shared OTEL trace-propagation helpers (`hope-otel`). Same workspace
# path-dependency rule: stt now declares `hope-otel`, so `uv sync` needs it on
# disk or layer 1 fails with "Distribution not found at:
# file:///app/packages/py-otel". Its only dep (opentelemetry-api) is already in
# the lock, so it costs no meaningful layer-cache churn.
COPY packages/py-otel ./packages/py-otel
# Shared logging & tracing runtime (`hope-obs`, TASK-987). Same workspace
# path-dependency rule: stt now declares `hope-obs`, so `uv sync` needs it on
# disk or layer 1 fails with "Distribution not found at:
# file:///app/packages/py-obs". Its deps (structlog, the opentelemetry SDK/
# exporter/instrumentation packages) are already in the lock via stt's own
# direct dependencies, so it costs no meaningful layer-cache churn.
COPY packages/py-obs ./packages/py-obs
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --package stt --no-dev --no-install-project --no-editable

# Layer 2: copy source + install the package itself.
COPY apps/stt/README.md ./apps/stt/
COPY apps/stt/src ./apps/stt/src
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --package stt --no-dev --no-editable

RUN find /app/.venv/lib -type d -name "__pycache__" -exec rm -rf {} + 2>/dev/null || true \
    && find /app/.venv/lib -type d -name "*.egg-info" -exec rm -rf {} + 2>/dev/null || true \
    && find /app/.venv/lib \( -name "*.pyc" -o -name "*.pyo" \) -type f -delete 2>/dev/null || true

# =============================================================================
# Stage 2: ML Builder — unified ML packages (CUDA-capable, CPU fallback)
# =============================================================================
# Uses the CUDA *devel* base (not -runtime) because whisper.cpp's CUDA backend
# is compiled from source here and needs nvcc, which only ships in -devel. This
# is builder-only: the shipped ml-runtime stage stays on -runtime, whose CUDA
# math libs (libcudart/libcublas) are what ggml-cuda links against.
# Installs stt[ml-gpu] directly (fresh resolve) with an override that skips
# nvidia-* wheels already provided by the base image. transformers/optimum are
# pinned by stt's pyproject ([ml]) so they match the workspace lock — and nothing
# below may override them back down (TASK-944).
# =============================================================================
FROM nvidia/cuda:12.8.1-cudnn-devel-ubuntu22.04 AS ml-builder

WORKDIR /build

# Build toolchain only — deliberately NO apt python. Ubuntu 22.04's `python3.11`
# package is 3.11.0rc1, a RELEASE CANDIDATE, and this image used to both build and
# ship against it while every CPU service got a real 3.11.x from
# python:3.11-slim-trixie. The interpreter now comes from uv
# (python-build-standalone) so both halves of the fleet run a stable, pinned 3.11.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update \
    && apt-get install -y --no-install-recommends \
        build-essential \
        cmake git

COPY --from=ghcr.io/astral-sh/uv:0.11.33 /uv /uvx /bin/

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_NO_INSTALLER_METADATA=1 \
    UV_PYTHON_INSTALL_DIR=/opt/python \
    UV_HTTP_TIMEOUT=900
# UV_HTTP_TIMEOUT is uv's per-read deadline and it defaults to 30s. `torch` is a
# 846.9 MiB wheel: on a build runner whose link stalls for longer than that, uv
# aborts and RESTARTS THE DOWNLOAD FROM ZERO, so it can never finish and the job
# dies at the 30-minute wall having made no progress. Measured on pipeline #1135
# (2026-09-07): two runs, both cancelled mid-`torch`, the trace showing
# `Downloading torch (846.9MiB)` printed twice in one job — the restart. The
# smaller `torchaudio` (3.8 MiB) succeeded both times because it fits between
# stalls. Raising the JOB timeout alone does not help; it only buys more restarts.

# The venv holds a SYMLINK to this interpreter, so ml-runtime must copy /opt/python
# alongside /opt/venv at the identical path or the link dangles.
# Patch pinned per 09-infrastructure-devops (pin tags, no floating refs). This runs
# before any expensive layer, so if uv 0.11.7's manifest predates this patch the
# build fails in seconds — drop to `3.11` or bump uv.
# `-VV` prints the resolved build to the log as evidence it is not an RC.
RUN uv python install 3.11.15 \
    && uv venv --python 3.11.15 /opt/venv \
    && /opt/venv/bin/python -VV

ENV PATH="/opt/venv/bin:$PATH"

# Workspace scaffolding: stt's pyproject declares hope-runtime-models / hope-env
# as `workspace = true` sources, so even this fresh (non-frozen) GPU resolve needs
# the workspace root (root pyproject.toml + uv.lock) and those path members on
# disk — the same set the CPU `builder` stage and the text/harness Dockerfiles copy.
# Without it, `uv pip install` fails: "hope-runtime-models references a workspace
# in tool.uv.sources, but is not a workspace member".
COPY pyproject.toml uv.lock ./
COPY apps/stt/pyproject.toml apps/stt/README.md ./apps/stt/
COPY apps/guardrail/pyproject.toml ./apps/guardrail/
COPY apps/nlp/pyproject.toml ./apps/nlp/
COPY apps/text/pyproject.toml ./apps/text/
COPY apps/harness/pyproject.toml ./apps/harness/
COPY apps/tts/pyproject.toml ./apps/tts/
COPY packages/py-runtime-models ./packages/py-runtime-models
COPY packages/py-env ./packages/py-env
COPY packages/py-otel ./packages/py-otel
COPY packages/py-obs ./packages/py-obs
# Generate overrides that tell uv to skip most nvidia-* pip packages and triton.
#
# Why this is safe (verified by codebase audit of apps/stt/src/):
#   - Zero direct imports of any nvidia.* Python package
#   - Zero torch.compile() calls → triton not needed
#   - Most CUDA libs (cublas, cudnn, cufft, curand, nvrtc, cusparse, cusolver)
#     are already provided as system libraries by the nvidia/cuda base image
#   - The codebase is 100% inference-only: torch.no_grad(), model.generate(),
#     .to(device), torch.cuda.is_available() — no training, no autograd
#
# EXCEPTIONS — packages NOT skipped (must come from pip):
#   - nvidia-cusparselt-cu12: torch >=2.8.0 unconditionally loads
#     libcusparseLt.so.0 at import time (via torch._C), and the runtime
#     base image does NOT bundle cuSPARSELt (~287 MB).
#   - nvidia-cuda-cupti-cu12: torch >=2.8.0 unconditionally loads
#     libcupti.so.12 at import time (via torch._C). CUPTI is only shipped
#     in nvidia/cuda *devel* images, not the runtime variant (~15 MB).
#   - nvidia-nccl-cu12: torch >=2.8.0 unconditionally loads libnccl.so.2
#     at import time (via libtorch_cuda.so). Not shipped in the runtime
#     base image (~300 MB).
#
# This prevents ~2.6 GB of redundant downloads that the old approach
# (install-then-uninstall) was wasting on every uncached build.
RUN printf '%s\n' \
        'nvidia-cublas-cu12 ; sys_platform == "never"' \
        'nvidia-cuda-nvrtc-cu12 ; sys_platform == "never"' \
        'nvidia-cuda-runtime-cu12 ; sys_platform == "never"' \
        'nvidia-cudnn-cu12 ; sys_platform == "never"' \
        'nvidia-cufft-cu12 ; sys_platform == "never"' \
        'nvidia-curand-cu12 ; sys_platform == "never"' \
        'nvidia-cusolver-cu12 ; sys_platform == "never"' \
        'nvidia-cusparse-cu12 ; sys_platform == "never"' \
        'nvidia-nvjitlink-cu12 ; sys_platform == "never"' \
        'nvidia-cufile-cu12 ; sys_platform == "never"' \
        'nvidia-nvtx-cu12 ; sys_platform == "never"' \
        'triton ; sys_platform == "never"' \
        'flash-attn ; sys_platform == "never"' \
    > /tmp/cuda-overrides.txt

# Install torch + torchaudio first (--no-deps) to avoid pulling their
# nvidia-* transitive deps. Then install remaining ML-GPU deps with
# --override to skip nvidia-*/triton entirely during resolution.
RUN --mount=type=cache,target=/root/.cache/uv \
    uv pip install --python /opt/venv/bin/python --no-deps \
        "torch>=2.8.0,<2.9.0" \
        "torchaudio>=2.8.0,<2.9.0"

RUN --mount=type=cache,target=/root/.cache/uv \
    uv pip install --python /opt/venv/bin/python --only-binary flash-attn \
        "flash-attn>=2.8.3" \
    || echo "WARNING: flash-attn prebuilt wheel not available, skipping (attention will use default PyTorch SDPA path)"

# LAYER ORDER IS LOAD-BEARING: the source is copied HERE, below the 846.9 MiB
# `torch` install above, not above it. `torch` is pinned and changes only when
# uv.lock does; the source changes on every commit. With the COPY above the
# install, ANY edit under apps/stt/src invalidated the registry layer cache for
# torch and forced a fresh 846.9 MiB pull — which is exactly what took pipeline
# #1135 down on 2026-09-07 (13 lanes of STT source changes -> cache miss -> the
# download could not finish inside the job wall). The non-ML `builder` stage in
# this same file already gets this right (deps via --no-install-project, source
# after); this stage now matches it. Only the local-package install below needs
# the source, so nothing above it does.
COPY apps/stt/src ./apps/stt/src

RUN --mount=type=cache,target=/root/.cache/uv \
    uv pip install --python /opt/venv/bin/python \
        --override /tmp/cuda-overrides.txt \
        "./apps/stt[ml-gpu]"

# TASK-1030 — DeepFilterNet3, the second denoise engine. Upstream is frozen at 0.5.6
# (2023-08-31) and `deepfilternet` hard-pins numpy<2 / packaging<24, so it CANNOT go
# through the `[ml-gpu]` resolve above. The pins are stale, not real: 0.5.6 was proven
# on numpy 2.4.6 + torch 2.8 (SNR 1.4 → 16.5 dB on a 2 s sample). So the Rust core
# `deepfilterlib` (which only asks numpy>=1.22) installs normally, its two genuinely
# missing runtime deps are named, and `deepfilternet` itself goes in --no-deps.
# The gate below is what makes that safe: if a future numpy/torch breaks it, the
# build fails here — never a session at runtime.
# Weights are NOT in this image: the `deepfilternet3` AiModel row publishes them to
# the models bucket and stt loads them from `local_path` (never `init_df`'s download).
RUN --mount=type=cache,target=/root/.cache/uv \
    uv pip install --python /opt/venv/bin/python \
        "deepfilterlib==0.5.6" "loguru>=0.5,<1" "appdirs>=1.4,<2" \
    && uv pip install --python /opt/venv/bin/python --no-deps "deepfilternet==0.5.6"

# TASK-1030 build gate — BOTH denoise engines must actually process audio in this
# venv. RNNoise denoises 1 s of noise end to end; DeepFilterNet3 runs its Rust STFT
# analysis/synthesis (libdf) and imports the torch-side enhance module. The DFN3
# network itself needs the bucket checkpoint, which the cluster verification covers.
RUN /opt/venv/bin/python - <<'PY'
import numpy as np
import pyrnnoise
noise = (np.random.default_rng(0).standard_normal((1, 48000)) * 3000).astype(np.int16)
frames = list(pyrnnoise.RNNoise(sample_rate=48000).denoise_chunk(noise))
assert frames, "pyrnnoise produced no frames"
from libdf import DF
import df.enhance  # noqa: F401 — the module stt imports at session start
state = DF(sr=48000, fft_size=960, hop_size=480, nb_bands=32, min_nb_erb_freqs=2)
spec = state.analysis(np.random.default_rng(1).standard_normal((1, 48000)).astype(np.float32))
out = state.synthesis(spec)
assert out.shape[-1] == 48000, out.shape
print(f"denoise build gate OK: rnnoise frames={len(frames)}, libdf roundtrip={out.shape}, numpy={np.__version__}")
PY

# `./apps/stt[nemo]` USED TO BE INSTALLED HERE, into this same venv, with an
# additional `transformers==5.5.4` override. Both are gone — TASK-944.
#
# The repo root `pyproject.toml` `[tool.uv].conflicts` DECLARES `stt[ml]` ⇄ `stt[nemo]`
# and `stt[ml-gpu]` ⇄ `stt[nemo]` as conflicting extras, and `uv.lock` resolves them
# apart: `ml`/`ml-gpu` on **torch 2.8.0** with torchvision, `nemo` on **torch 2.12.1**
# with none. Installing both into one venv is not "two extras, both available" — the
# second install re-resolves the shared pins of the first. torch went 2.8 -> 2.12 while
# the torchvision 0.23.x wheel `[ml]` had pinned FOR torch 2.8 stayed behind, and an
# ABI-mismatched torchvision raises `RuntimeError` on import.
#
# That is what produced the production symptom (measured on hope-v2-dev 2026-09-10,
# every cold streaming session): transformers reaches torchvision through
# `video_processing_utils` -> `models.auto.processing_auto`, `_LazyModule.__getattr__`
# catches exactly `(ModuleNotFoundError, RuntimeError)`, and the speaker-embedding warm
# died on
#     Missing required package for HuggingFace loader: Could not import module
#     'AutoProcessor'. Are this object's requirements defined correctly?
# after burning 9.33 s of torch + transformers cold import — with diarization / voice
# profiles silently disabled for the rest of the session. `[ml]`'s own comment
# ("pyannote.audio 4.x hard-pins torch==2.8.0 ... Do NOT upgrade torch past 2.8.x") was
# correct; this step was quietly violating it at build time.
#
# The `nemo` extra is NOT deleted from `apps/stt/pyproject.toml`. Its consumer —
# `models/nemo_loader.py` (the NeMo ASR engine) — lazy-imports and fails CLOSED with a
# named error, so the `nemo` engine now degrades honestly instead of appearing installed
# on a venv whose torch had been swapped under pyannote. (Its other former consumer, the
# Sortformer diarizer, was retired by TASK-980.) A nemo-capable image is a SEPARATE build
# target on its own venv, which is exactly what the declared conflict means; it must never
# be layered onto this one.
# `apps/stt/tests/unit/test_task944_ml_runtime_extra_conflicts.py` keeps it that way.

# whisper.cpp WITH CUDA — must run AFTER [ml-gpu] so it does not resolve the
# CPU wheel back over it.
#
# The PyPI `pywhispercpp` wheels are prebuilt CPU-only ggml (Metal on macOS, plain
# CPU on manylinux). whisper.cpp does NOT error when asked for a GPU it wasn't
# compiled for — it logs `use gpu = 1` and silently decodes on the CPU thread pool.
# So `context_params={"use_gpu": True}` in models/whisper_cpp_loader.py was a no-op
# and the platform-default ml-en GGUF pipeline ran on whisper_cpp_num_threads CPU
# threads while torch/onnxruntime-gpu held an idle CUDA context.
#
# Upstream documents CUDA support as a source build gated on GGML_CUDA=1. Its
# setup.py accepts CMAKE_ARGS as explicit CMake definitions; pass the complete set
# below through that channel so the static-link options are not implicit.
#
#   GGML_CUDA=1 enable ggml's CUDA backend.
#   CMAKE_CUDA_ARCHITECTURES pinned deliberately: ggml defaults to `native`, which
#                            probes the BUILDER's GPU — on a GPU-less CI runner that
#                            yields a wrong-arch or CPU-only build, failing silently
#                            exactly like the wheel did.
#
#                            It used to be the single value `89` (Ada Lovelace:
#                            RTX 2000 Ada / L4 / 4090) with a comment reading
#                            "update with the deploy GPU" — a note nobody reads
#                            while writing a cluster plan. The AWS plan's `g5` is
#                            an A10G, sm_86, and an sm_89-only build has NO
#                            runnable kernel on it: whisper.cpp does not error,
#                            it logs `use gpu = 1` and decodes on the CPU thread
#                            pool. The list is now a build arg covering both,
#                            plus PTX so a NEWER card JIT-compiles rather than
#                            falling back:
#                              86-real     SASS for A10G / A6000 / 3090
#                              89-real     SASS for the RTX 2000 Ada on VM 200
#                              89-virtual  PTX, JIT-compiled on sm_89 and above
#                            A card OLDER than sm_86 (a T4, sm_75) is still not
#                            covered, deliberately — every extra arch costs build
#                            time and image size, and that case is now a loud
#                            failure at container start instead of silent CPU
#                            decode. Override per build with
#                            `--build-arg CUDA_ARCHITECTURES=...`.
#   BUILD_SHARED_LIBS=OFF REQUIRED, not an optimization. Upstream's CMakeLists is
#                            `add_subdirectory(whisper.cpp)` + link `whisper`, with no
#                            install rule and no RPATH, so a shared whisper.cpp build
#                            leaves `_pywhispercpp.so` linked against a libwhisper.so.1
#                            that is never copied into site-packages —
#                            `ImportError: libwhisper.so.1: cannot open shared object
#                            file` at import. The published wheels only work because
#                            cibuildwheel runs `auditwheel repair` to vendor it; a
#                            source install gets no such repair. Static-linking whisper
#                            + ggml into the extension removes the dangling reference
#                            entirely and keeps everything inside /opt/venv, which is
#                            all the ml-runtime stage copies. CUDA itself stays
#                            dynamic (libcudart/libcublas from the -runtime base).
#   CMAKE_POSITION_INDEPENDENT_CODE static archives must be -fPIC to link into a
#                            shared Python extension; not guaranteed by default and
#                            the failure is a link-time relocation error.
#
# Set inline rather than as ENV: with setup.py's env->define conversion, a persistent
# ENV would leak these defines into any later source build in this stage.
#
# The semicolons are CMake's list separator and survive the shell because the
# whole assignment is double-quoted: `;` is only a command separator while a
# command is being PARSED, never in the result of a parameter expansion, so the
# list reaches setup.py as a single token.
#
# NO uv CACHE ON THIS STEP, and that is the whole point of the two flags below.
# uv keys a built wheel on the SOURCE (git url + resolved commit + interpreter tag);
# the build ENVIRONMENT, and therefore CMAKE_ARGS, is not part of that key. So the
# compile silently does not happen: uv hands back the wheel an earlier pipeline
# built for a DIFFERENT architecture list and the image ships kernels nobody asked
# for. Measured in job 20337 (2026-09-19): this step completed in 8.5s with
# "Prepared 1 package in 13ms" — no compiler ran — and the extension it installed
# carried sm_89 images only, exactly the value this list replaced.
#
# Neither `--reinstall-package` nor `--refresh-package` closes it: the first
# reinstalls FROM the cache, and the second was measured (same job) still serving
# the stale wheel. The cache mount is therefore dropped and `--no-cache` passed, so
# the source build is the only way this line can succeed. The cost is a real
# whisper.cpp compile whenever this layer runs; the DOCKER layer cache still skips
# the whole step when nothing above it changed, which is where the reuse belongs —
# a cache that cannot see CMAKE_ARGS must never be the thing deciding whether to
# rebuild.
ARG CUDA_ARCHITECTURES
RUN CMAKE_ARGS="-DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=${CUDA_ARCHITECTURES} -DBUILD_SHARED_LIBS=OFF -DCMAKE_POSITION_INDEPENDENT_CODE=ON" \
    uv pip install --python /opt/venv/bin/python \
        --no-cache \
        --reinstall-package pywhispercpp \
        "pywhispercpp @ git+https://github.com/absadiki/pywhispercpp@v1.5.0"

# Build-time gate, in two halves that prove different things.
#
# `ldd` proves LINKAGE: the extension resolves libcudart/libcublas and carries no
# dangling libwhisper. It cannot be an import test — the CUDA driver library
# (libcuda.so.1) is injected by the NVIDIA container runtime on a GPU node and is
# intentionally absent from this driverless devel builder.
#
# `cuobjdump` proves the KERNELS: which GPU architectures the compiled device
# code can actually run on. That is a different question, and it is the one that
# was never asked — an sm_89-only extension links perfectly on an sm_86 card and
# then silently decodes on the CPU.
#
# The kernel half has three outcomes, deliberately not two. A listing that LACKS
# a requested architecture is conclusive and fails the build. A missing cuobjdump
# or an empty listing is INCONCLUSIVE and only warns: this gate must never be the
# thing that takes the only STT build path down over a toolchain assumption, and
# docker/cuda-preflight.py re-checks the same property at container start on the
# node that actually holds the card.
RUN set -eu; \
    ext=$(find /opt/venv/lib/python3.11/site-packages -type f -name '_pywhispercpp*.so' -print -quit); \
    test -n "$ext" \
      || { echo "FATAL: pywhispercpp extension was not installed"; exit 1; }; \
    echo "pywhispercpp extension: $ext"; \
    ldd_output=$(ldd "$ext"); \
    printf '%s\n' "$ldd_output"; \
    if printf '%s\n' "$ldd_output" | grep -q 'libwhisper.so'; then \
      echo "FATAL: pywhispercpp retains a libwhisper shared-library dependency; the runtime image copies only /opt/venv"; \
      exit 1; \
    fi; \
    printf '%s\n' "$ldd_output" | grep -qiE "libcudart|libcublas" \
      || { echo "FATAL: pywhispercpp linked no CUDA runtime — whisper.cpp would fall back to CPU"; exit 1; }; \
    cuobjdump=$(command -v cuobjdump 2>/dev/null || echo /usr/local/cuda/bin/cuobjdump); \
    if [ ! -x "$cuobjdump" ]; then \
      echo "WARNING: cuobjdump not found — kernel-arch gate skipped, checked at container start instead"; \
    else \
      elf_list=$("$cuobjdump" --list-elf "$ext" 2>/dev/null || true); \
      if [ -z "$elf_list" ]; then \
        echo "WARNING: cuobjdump listed no ELF images — kernel-arch gate inconclusive"; \
      else \
        printf '%s\n' "$elf_list"; \
        for arch in $(printf '%s' "${CUDA_ARCHITECTURES}" | tr ';,' '  '); do \
          case "$arch" in ""|*-virtual) continue ;; esac; \
          sm="sm_${arch%-real}"; \
          printf '%s\n' "$elf_list" | grep -q "$sm" \
            || { echo "FATAL: no $sm kernel image in $ext (CUDA_ARCHITECTURES=${CUDA_ARCHITECTURES})"; exit 1; }; \
        done; \
        echo "kernel images present for: ${CUDA_ARCHITECTURES}"; \
      fi; \
    fi

# The workspace path deps (hope-runtime-models, hope-env, hope-otel, hope-obs)
# resolve as EDITABLE under `uv pip install` (tool.uv.sources workspace=true) —
# an `__editable__.<pkg>.pth` in site-packages whose sole content is an absolute
# path to the build tree (/build/packages/*/src). The ml-runtime/worker stages
# copy ONLY /opt/venv (never /build), so that link dangles at import time:
# `ModuleNotFoundError: No module named 'hope_env'`. Re-install all as plain,
# baked-in wheels so their code lives INSIDE site-packages and survives the
# venv-only copy — the `uv pip install` analogue of the CPU builder's
# `uv sync --no-editable`. --no-sources treats the paths as ordinary local dirs
# (not workspace members, so no editable link); --no-deps skips the already-
# resolved dependency tree; --reinstall-package overwrites the editable install.
RUN --mount=type=cache,target=/root/.cache/uv \
    uv pip install --python /opt/venv/bin/python \
        --no-deps --no-sources \
        --reinstall-package hope-runtime-models \
        --reinstall-package hope-env \
        --reinstall-package hope-otel \
        --reinstall-package hope-obs \
        ./packages/py-runtime-models ./packages/py-env ./packages/py-otel ./packages/py-obs

RUN find /opt/venv \( \
        -name "__pycache__" \
        -o -name "*.egg-info" \
    \) -type d -exec rm -rf {} + 2>/dev/null || true \
    && find /opt/venv \( \
        -name "*.pyc" -o -name "*.pyo" \
        -o -name "*.mo" -o -name "*.ipynb" \
    \) -type f -delete 2>/dev/null || true \
    && rm -rf /opt/venv/lib/python3.11/site-packages/torch/test \
              /opt/venv/lib/python3.11/site-packages/torch/utils/benchmark \
              /opt/venv/lib/python3.11/site-packages/caffe2 \
       2>/dev/null || true

# =============================================================================
# Stage 3: Runtime — lightweight API server (CPU only, no ML deps)
# =============================================================================
FROM ${BASE_IMAGE} AS runtime

LABEL org.opencontainers.image.title="stt" \
    org.opencontainers.image.description="High-availability Speech-to-Text service"

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update \
    && apt-get install -y --no-install-recommends libsndfile1 ffmpeg

COPY --from=builder --chown=hope:hope /app/.venv /app/.venv
COPY --chown=hope:hope apps/stt/src ./src

ENV PYTHONPATH=/app/src

USER hope

EXPOSE 8861

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://localhost:8861/api/v1/health')"]

CMD ["uvicorn", "stt.main:app", "--host", "0.0.0.0", "--port", "8861"]

# =============================================================================
# Stage 4: ML Runtime — full inference stack (GPU with CPU fallback)
# =============================================================================
FROM nvidia/cuda:12.8.1-cudnn-runtime-ubuntu22.04 AS ml-runtime

LABEL org.opencontainers.image.title="stt-ml" \
    org.opencontainers.image.description="STT ML runtime (CUDA GPU with automatic CPU fallback)" \
    org.opencontainers.image.vendor="ARCA AI"

WORKDIR /app

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update \
    && apt-get install -y --no-install-recommends \
        libsndfile1 ffmpeg \
    && groupadd --gid 1001 hope \
    && useradd --uid 1001 --gid hope --create-home --shell /bin/bash hope \
    && mkdir -p /models && chown -R hope:hope /app /models

# Interpreter AND venv both come from ml-builder — no apt python here either (it
# would be the same 3.11.0rc1). /opt/python must land at the builder's
# UV_PYTHON_INSTALL_DIR path, because /opt/venv symlinks into it.
COPY --from=ml-builder --chown=hope:hope /opt/python /opt/python
COPY --from=ml-builder --chown=hope:hope /opt/venv /opt/venv
COPY --chown=hope:hope apps/stt/src ./src
# Load-time CUDA gate, run from CMD below. Kept out of src/ on purpose: it is a
# property of the IMAGE (which architectures were compiled into it), not of the
# application, and it must be runnable before a single application module is
# imported.
COPY --chown=hope:hope apps/stt/docker/cuda-preflight.py ./docker/cuda-preflight.py

# ── Bake build identity, LAST layer ─────────────────────────────────────────
# These args change on every commit; kept below every COPY/RUN so they never
# invalidate the layer cache above them. Written to /app/build-info.json per
# NOTE: this stage is shared by BOTH build-stt (SERVICE_NAME=stt-ml-runtime,
# --target ml-runtime) and build-stt-worker (SERVICE_NAME=stt-worker,
# --target worker, which FROMs this stage). Each is a separate CI build
# invocation with its own --build-arg BUILD_SERVICE, so the value baked here
# is always the one that matches the target actually being built — no
# duplicate write is needed in the `worker` stage below. The CPU-only
# `runtime` stage above is not built by CI (dev-only, no SERVICE_NAME/build
# job in .gitlab/ci/build.yml, not in the build-info schema's service enum)
# and deliberately does not bake this file.
ARG BUILD_SERVICE
ARG BUILD_VERSION
ARG BUILD_RELEASE_TAG
ARG BUILD_GIT_BRANCH
ARG BUILD_GIT_SHA
ARG BUILD_AT
ARG BUILD_CI_PIPELINE_ID
ARG BUILD_CI_PIPELINE_URL
RUN set -eu; \
    release_tag=$( [ -n "${BUILD_RELEASE_TAG:-}" ] && printf '"%s"' "${BUILD_RELEASE_TAG}" || printf 'null' ); \
    pipeline_id=$( [ -n "${BUILD_CI_PIPELINE_ID:-}" ] && printf '"%s"' "${BUILD_CI_PIPELINE_ID}" || printf 'null' ); \
    pipeline_url=$( [ -n "${BUILD_CI_PIPELINE_URL:-}" ] && printf '"%s"' "${BUILD_CI_PIPELINE_URL}" || printf 'null' ); \
    printf '{"service":"%s","version":"%s","releaseTag":%s,"gitBranch":"%s","gitCommitSha":"%s","buildAt":"%s","ciPipelineId":%s,"ciPipelineUrl":%s}\n' \
      "${BUILD_SERVICE}" "${BUILD_VERSION}" "${release_tag}" "${BUILD_GIT_BRANCH}" "${BUILD_GIT_SHA}" "${BUILD_AT}" "${pipeline_id}" "${pipeline_url}" \
      > /app/build-info.json && \
    chown hope:hope /app/build-info.json

USER hope

# HF_HOME below is the STANDALONE default and is DELIBERATELY OVERRIDDEN in the
# cluster. `/models` is created and chowned to `hope` above, so a plain
# `docker run` of this image has a writable cache.
#
# The deployed Deployment (arca/hope-v2-deployment, deployment/k8s/base/stt.yaml)
# points the cache at the s3fs-mounted models BUCKET instead:
#   HF_HOME=/mnt/models-bucket/hf
#   HF_HUB_CACHE=/mnt/models-bucket/hf/hub
#   HUGGINGFACE_CACHE_DIR=/mnt/models-bucket/hf/hub   <- the one apps/stt reads
#   HF_HUB_OFFLINE=1
# with s3://hope-models mounted read-only at /mnt/models-bucket by a native s3fs
# sidecar (TASK-855). Host env beats image env (00-project-context.md
# §Precedence), so the HF_HOME line below is INERT in every deployed environment
# — when a cached weight is missing, look at the manifest and the bucket, not
# here.
#
# The node-local `models-cache` hostPath this comment used to describe is RETIRED
# — nothing mounts it and nothing reads it, so its path is deliberately not
# repeated here. Guarded by tests/test_hf_home_manifest_divergence_task817.py,
# which pins the live bucket paths AND asserts the retired one is gone. The
# previous version of that test required the retired path, so the test and this
# comment agreed with each other and with nothing else.
#
# Note the value below is a WRITABLE path, which is why the manifest must also
# set HF_HUB_OFFLINE=1: without it an absent weight is a silent download attempt
# into an ephemeral cache rather than a named failure.
ARG CUDA_ARCHITECTURES
ENV STT_CUDA_ARCHITECTURES="${CUDA_ARCHITECTURES}" \
    PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/app/src \
    HF_HOME=/models/hf-cache \
    NVIDIA_VISIBLE_DEVICES=all \
    NVIDIA_DRIVER_CAPABILITIES=compute,utility \
    OTEL_SERVICE_NAME=stt \
    OTEL_EXPORTER_ENDPOINT=http://localhost:4317 \
    OTEL_ENABLED=false \
    METRICS_ENABLED=true

EXPOSE 8861

HEALTHCHECK --interval=30s --timeout=10s --start-period=120s --retries=3 \
    CMD ["/opt/venv/bin/python", "-c", "import urllib.request; urllib.request.urlopen('http://localhost:8861/api/v1/health')"]

# The preflight runs BEFORE the server and `exec`s it, so uvicorn still becomes
# PID 1 and still receives SIGTERM directly — the preStop drain hook in the
# deployment repo depends on that. A CPU-only host skips the check and continues;
# only a GPU that this image has no kernels for stops the boot. See
# docker/cuda-preflight.py.
CMD ["/bin/sh", "-c", "/opt/venv/bin/python /app/docker/cuda-preflight.py && exec /opt/venv/bin/python -m uvicorn stt.main:app --host 0.0.0.0 --port 8861"]

# =============================================================================
# Stage 5: Worker — Dramatiq worker extending ml-runtime
# =============================================================================
FROM ml-runtime AS worker

# The worker binds NO HTTP port, but only overrides CMD — so it inherits
# ml-runtime's HEALTHCHECK, which GETs http://localhost:8861/api/v1/health.
# Nothing listens on 8861 in this container, so that check can never pass and
# the worker reports unhealthy forever under `docker run` / compose. Kubernetes
# ignores Docker HEALTHCHECK entirely and uses the manifest's probes, so this is
# a defect in the ARTIFACT rather than a cluster fault — but it is still a
# defect, and an image that lies about its own health is worse than one that
# says nothing.
#
# apps/harness/Dockerfile answers the same inheritance with `HEALTHCHECK NONE`,
# which is the minimum correct fix. We can now do better without adding a
# surface: the worker writes a per-process liveness heartbeat (see
# src/stt/worker.py — what a fresh file does and does not prove is documented
# there), so the same signal Kubernetes will exec-probe is available locally.
#
# The check requires EVERY heartbeat file to be fresh, not merely one: with
# `--processes N` each worker process writes its own file named after its PID,
# and "at least one is fresh" would let a healthy fork mask a hung sibling —
# precisely the blind spot the :9191 exporter probe already had.
#
# Keep this in sync with the manifest's exec probe in arca/hope-v2-deployment.
HEALTHCHECK --interval=30s --timeout=10s --start-period=120s --retries=3 \
    CMD ["/bin/sh", "-c", "d=/tmp/stt-worker-heartbeat; n=$(find $d -type f 2>/dev/null | wc -l); [ $n -gt 0 ] && [ $(find $d -type f -mmin -1 | wc -l) -eq $n ]"]

# ── WHY `--processes 1`, AND WHERE THESE TWO NUMBERS COME FROM ──────────────
#
# This was `--processes 2`. The dramatiq CLI FORKS that many children and each
# child imports this module independently, so 2 meant two model caches and two
# CUDA contexts — on the same cards a clinician's realtime session is decoding
# on. The pod requests exactly ONE `nvidia.com/gpu` unit, which under the
# cluster's ×3 time-slicing is a SLICE of a shared card with no memory isolation
# (09-infrastructure-devops.md §Topology): a second context there does not buy
# parallelism, it buys contention and a second copy of every resident weight.
# Batch work is the thing that should yield, so the worker holds one context.
#
# `--threads 4` is NOT an independent opinion: it transcribes
# `stt.workers.concurrency`, whose registered default is 4
# (packages/applications/.../service-runtime.descriptors.ts, mapped to
# `worker_threads` in stt/core/control_plane.py). Two facts make it a literal
# here anyway, and both are worth knowing before changing it:
#
#   1. A CLI argument is read before any Python in this image runs, so it cannot
#      be fetched from the control plane — it is bootstrap floor by construction,
#      like `replicas`. Deploy-time overrides belong in the Deployment's `args:`,
#      the same place `replicas` lives; the manifest sets none today, so this CMD
#      is what runs.
#   2. `stt.worker.main()` DOES resolve the governed value
#      (`resolve_worker_concurrency`) — but the image runs
#      `python -m dramatiq stt.worker`, not `main()`, so that resolution never
#      executes in the deployed worker and this literal is the live value. That
#      divergence is a real defect and it is NOT fixed here (it lives in
#      apps/stt/src, another lane's file); keeping the literal equal to the
#      descriptor's default is what stops it becoming a SILENT one.
#
# There is deliberately NO descriptor for the PROCESS count and none is invented
# here: a new env var would be exactly the ungoverned config surface
# 09-infrastructure-devops.md §Configuration Tiers forbids. If one is ever wanted
# it belongs beside `stt.workers.concurrency` as `stt.workers.processes` — but
# note it can never take effect without a restart, which is the test that says a
# value is deploy-shaped rather than control-plane-shaped.
# `--skip-logging` (TASK-1180 PY-12): without it the dramatiq CLI calls
# `logging.basicConfig` with its own plain-text format in the parent AND pipes
# every child's records through it, so worker lines reached Loki as text.
# `stt.worker` installs the hope_obs JSON chain itself (configure_worker_observability).
CMD ["/bin/sh", "-c", "/opt/venv/bin/python /app/docker/cuda-preflight.py && exec /opt/venv/bin/python -m dramatiq stt.worker --processes 1 --threads 4 --skip-logging"]
