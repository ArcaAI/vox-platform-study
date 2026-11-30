# syntax=docker/dockerfile:1
# =============================================================================
# hope-torch-cu128 — the shared torch + CUDA 12.8 layer for HOPE's GPU Python
# images (TASK-1190). Built from the REPO ROOT context.
# =============================================================================
# stt (ml-runtime, worker) and nlp-gpu both lock torch 2.8.0 and the same 14
# nvidia-*-cu12 wheels. Each used to ship its own copy (stt on a 2.9 GB
# cudnn-runtime base, nlp-gpu in a 4 GB venv layer) and the two shared nothing.
# Here they are installed ONCE, in ONE layer, into /app/.venv — the venv path
# hope-python-base already puts on PATH. A consumer:
#   1. builds FROM this image, syncs its own deps into /app/.venv
#      (`--inexact`), then `hope-torch-base check` (no base package moved),
#      `freeze /app/.venv/.hope-build-freeze.txt` and `strip`;
#   2. production stage FROM this image, COPY the stripped venv on top, then
#      `hope-torch-base verify /app/.venv/.hope-build-freeze.txt`.
# Never `chown -R` /app in a consumer: that rewrites this layer into a new one.
#
# The CUDA libraries come from the wheels, so no nvidia/cuda base is needed; the
# driver (libcuda.so.1) is injected by the NVIDIA container runtime.
# =============================================================================
ARG BASE_IMAGE=hope-python-base:latest

# ── Stage 1: pick the torch set out of the workspace lock ────────────────────
FROM ${BASE_IMAGE} AS select
WORKDIR /lock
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
COPY infrastructure/docker/torch-cu128/select_torch.py /select_torch.py
# Exported for stt[ml-gpu]; nlp locks the same torch/nvidia versions, and every
# consumer build proves it with `hope-torch-base check`.
RUN uv export --frozen --package stt --extra ml-gpu --no-dev --no-emit-workspace \
        --format requirements-txt -o /tmp/stt.txt \
    && python /select_torch.py /tmp/stt.txt /torch-requirements.txt

# ── Stage 2: the image ───────────────────────────────────────────────────────
FROM ${BASE_IMAGE}
LABEL org.opencontainers.image.vendor="ARCA AI" \
    org.opencontainers.image.title="hope-torch-cu128" \
    org.opencontainers.image.description="hope-python-base + torch 2.8 and its CUDA 12.8 wheels in /app/.venv"

# Only the selected requirements reach this stage, so an unrelated uv.lock edit
# leaves the file byte-identical and the 3.7 GB layer below a cache hit: GPU
# nodes then reuse the layer they already hold.
COPY --from=select /torch-requirements.txt /tmp/torch-requirements.txt
COPY infrastructure/docker/torch-cu128/hope_torch_base.py /usr/local/lib/hope_torch_base.py

# --no-deps + --require-hashes: exactly the locked set, verified. Tests and the
# benchmark tree are dropped in the same layer (stt always did this).
RUN --mount=type=cache,target=/root/.cache/uv \
    uv venv /app/.venv \
    && uv pip install --python /app/.venv/bin/python --no-deps --require-hashes \
        -r /tmp/torch-requirements.txt \
    && rm -rf /app/.venv/lib/python3.11/site-packages/torch/test \
              /app/.venv/lib/python3.11/site-packages/torch/utils/benchmark \
              /app/.venv/lib/python3.11/site-packages/caffe2 \
    && /app/.venv/bin/python /usr/local/lib/hope_torch_base.py record \
    && printf '#!/bin/sh\nexec /app/.venv/bin/python /usr/local/lib/hope_torch_base.py "$@"\n' \
        > /usr/local/bin/hope-torch-base \
    && chmod 0755 /usr/local/bin/hope-torch-base \
    && rm /tmp/torch-requirements.txt

# The CUDA libraries live in the wheels. torch finds them through its RPATH;
# ctranslate2, onnxruntime-gpu and whisper.cpp look on the library path.
ENV LD_LIBRARY_PATH=/app/.venv/lib/python3.11/site-packages/nvidia/cublas/lib:/app/.venv/lib/python3.11/site-packages/nvidia/cuda_runtime/lib:/app/.venv/lib/python3.11/site-packages/nvidia/cudnn/lib:/app/.venv/lib/python3.11/site-packages/nvidia/cufft/lib:/app/.venv/lib/python3.11/site-packages/nvidia/curand/lib:/app/.venv/lib/python3.11/site-packages/nvidia/cusolver/lib:/app/.venv/lib/python3.11/site-packages/nvidia/cusparse/lib:/app/.venv/lib/python3.11/site-packages/nvidia/cusparselt/lib:/app/.venv/lib/python3.11/site-packages/nvidia/nccl/lib:/app/.venv/lib/python3.11/site-packages/nvidia/nvjitlink/lib:/app/.venv/lib/python3.11/site-packages/nvidia/cuda_nvrtc/lib:/app/.venv/lib/python3.11/site-packages/nvidia/cuda_cupti/lib \
    NVIDIA_DRIVER_CAPABILITIES=compute,utility
