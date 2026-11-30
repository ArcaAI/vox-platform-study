# syntax=docker/dockerfile:1
# ── vllm — HOPE inference shell on vLLM (TASK-1010 spike → TASK-1021) ───────
# OpenAI-compatible, pool-managed Whisper transcription on vLLM continuous batching
# (`POST /v1/audio/transcriptions`, `model=<slug>` resolved through the gateway).
# Linux amd64 + NVIDIA only.
#
# AUTHORED, NOT YET BUILT: the lane that wrote it had no Linux/CUDA builder. The first
# `docker build` is part of the GPU run (ticket README §Verification still open).
#
# Why this image does NOT follow the house `hope-python-base` + `uv sync --frozen`
# pattern: vLLM 0.33.0 hard-pins torch==2.14.0 and fastapi<0.137, which the monorepo's
# single uv.lock cannot hold next to the other services (every member requires
# fastapi>=0.141.1 — measured, see README "Dependency isolation"). So the ENGINE stack
# comes from vLLM's own digest-pinned image, and only the thin service shell is
# installed on top — CONSTRAINED to the image's installed versions, so nothing the
# engine depends on can move. A conflict fails this build loudly; it never upgrades
# torch/vllm/fastapi silently.
#
# The base image runs Python 3.12 (vLLM's Dockerfile, PYTHON_VERSION=3.12; 0.32+ needs >=3.11) while the
# shared packages declare requires-python <3.12 (house pin). The three local packages
# are therefore installed with --ignore-requires-python; they are pure Python and do
# not use 3.11-only behaviour. Verify on the first build (README open item).
#
# Build (from the repo root):
#   docker build -f apps/vllm/Dockerfile -t hope-vllm .
# Run (needs the NVIDIA container toolkit):
#   docker run --gpus all -p 8867:8867 -e INTERNAL_ACCESS_TOKEN=... \
#     -e VLLM_API_GATEWAY_URL=http://<gateway>:8868/api/v1 \
#     -v /path/to/models:/mnt/models-bucket:ro hope-vllm
# ─────────────────────────────────────────────────────────────────────────────

# vllm/vllm-openai:v0.33.0 (2026-11-02, TASK-1165) — CUDA 13.0.2 (13.0 only from 0.33),
# PyTorch 2.14.0+cu130, Python 3.12, vLLM in the system interpreter
# (/usr/local/lib/python3.12/dist-packages). Multi-arch index digest, verified against the
# Docker Hub API on 2026-11-08 (amd64: sha256:91ee972a…10b3).
ARG VLLM_IMAGE=vllm/vllm-openai:v0.33.0@sha256:d825baf9ce4b1b6bfc5ecc7b79880c7e6748c65a72d697ce3d47607aafa84c6e

FROM ${VLLM_IMAGE} AS production

LABEL maintainer="HOPE Team" \
    service="apps-vllm" \
    org.opencontainers.image.title="HOPE vllm (inference shell)" \
    org.opencontainers.image.description="OpenAI-compatible Whisper transcription on vLLM continuous batching (TASK-1021)"

WORKDIR /app

# Layer 0: security floors over the pinned base, so the CRITICAL Trivy gate (scan-vllm)
# passes without loosening it. Each floor is the first release that fixed a finding on the
# 0.30.0 base:
#   linux-libc-dev  6.8.0-147  CVE-2026-53398, -63940, -64535, -64564, -72399, -74345, -74394
#   certifi         2026.10.19 GHSA-6q48-6c7w-9gw2 (dist-packages copy)
#   pip             26.2.2     GHSA-6q48-6c7w-9gw2 (pip's vendored certifi 2026.6.17 -> 2026.10.19)
#   lmcache         0.5.6      CVE-2026-105192
#   pillow          13.0.0     CVE-2026-112393, -112398, -112403, -112900, -96639
#   uv              0.13.4     GHSA-hq85-5cpj-mr62
# The 0.33.0 base already ships every Python one at or above its floor (certifi 2026.10.23,
# pip 26.2.2, lmcache 0.5.6, pillow 13.0.0, uv 0.13.6; read from the image's layers on
# 2026-11-08), so the 0.30.0-era `pip install` pins are gone: pinning them now would
# DOWNGRADE certifi and uv. That also retires the lmcache -> grpcio==1.78.0 and the
# nvidia-nccl-cu13 restore steps (nothing here re-resolves torch any more; the base's own
# KV-connector layer already settled grpcio at 1.78.0). The floors are ASSERTED instead, so
# a later base bump that falls below one fails this build loudly rather than reopening a
# finding. Everything else stays CONSTRAINED to the base image's freeze (Layers 1-2), so
# torch/vllm/CUDA cannot move.
#   linux-libc-dev  6.8.0-151  CVE-2026-63825, -64523, -68426, -90162, -93221 (TASK-1184, pipeline 1741:
#                   a cached copy of this layer kept 6.8.0-149; the floor below changes the layer and
#                   fails the build if the mirror still serves an older package)
RUN apt-get update \
    && apt-get install -y --no-install-recommends --only-upgrade linux-libc-dev \
    && v="$(dpkg-query -W -f='${Version}' linux-libc-dev)" \
    && dpkg --compare-versions "$v" ge 6.8.0-151.151 \
    || { echo "linux-libc-dev $v is below the 6.8.0-151.151 security floor" >&2; exit 1; } \
    && rm -rf /var/lib/apt/lists/*
RUN python3 - <<'PY'
from importlib.metadata import version

from packaging.version import Version

FLOORS = {
    "certifi": "2026.10.19",
    "pip": "26.2.2",
    "lmcache": "0.5.6",
    "pillow": "13.0.0",
    "uv": "0.13.4",
}
low = {n: version(n) for n, floor in FLOORS.items() if Version(version(n)) < Version(floor)}
if low:
    raise SystemExit(f"base image is below a security floor: {low} (floors: {FLOORS})")
PY

# Layer 1: freeze what the base image ships, as plain name==version pins (`pip list
# --format=freeze` never emits file:// URLs, unlike `pip freeze` for a wheel install).
RUN python3 -m pip list --format=freeze > /tmp/image-constraints.txt

# Layer 2: the service shell's third-party deps, read from the three pyprojects (so
# they cannot drift from what the tests ran against) and resolved AGAINST the freeze.
COPY packages/py-env/pyproject.toml ./packages/py-env/pyproject.toml
COPY packages/py-obs/pyproject.toml ./packages/py-obs/pyproject.toml
COPY apps/vllm/pyproject.toml ./apps/vllm/pyproject.toml
# OpenTelemetry is the one family the shared `py-obs` floors ahead of this image (py-obs asks
# for >=1.44 / instrumentation >=0.65b0; vLLM 0.33.0 ships 1.40.0 / semconv 0.61b0, as 0.30.0
# did, because its own lmcache caps the API at <=1.40). Upgrading it here would half-upgrade the image's
# exporter packages, so every `opentelemetry-*` requirement is pinned to the image's own
# family instead: a package the image ships keeps its version, an instrumentation it lacks
# takes the image's semantic-conventions version. `hope_obs` runs unchanged on 1.40
# (TASK-1021: configure_observability + tracing verified inside the 0.30.0 base image).
RUN python3 - > /tmp/service-requirements.txt <<'PY'
import re
import tomllib

LOCAL = {"hope-env", "hope-obs"}


def canon(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


image = {}
with open("/tmp/image-constraints.txt") as fh:
    for line in fh:
        if "==" in line:
            name, version = line.strip().split("==", 1)
            image[canon(name)] = version
semconv = image["opentelemetry-semantic-conventions"]

for path in (
    "apps/vllm/pyproject.toml",
    "packages/py-env/pyproject.toml",
    "packages/py-obs/pyproject.toml",
):
    with open(path, "rb") as fh:
        for dep in tomllib.load(fh)["project"]["dependencies"]:
            name = canon(re.split(r"[\[<>=!~;\s]", dep, maxsplit=1)[0])
            if name in LOCAL:
                continue
            if name.startswith("opentelemetry-"):
                print(f"{name}=={image.get(name, semconv)}")
            else:
                print(dep)
PY
RUN --mount=type=cache,target=/root/.cache/pip \
    python3 -m pip install --constraint /tmp/image-constraints.txt \
        -r /tmp/service-requirements.txt

# The engine is sized from the model row's GiB against the device total, read through
# NVML (`pynvml`, which vLLM itself depends on as `nvidia-ml-py`). Fail the BUILD, not the
# first engine load, if a base-image bump ever drops it.
RUN python3 -c "import pynvml"

# Layer 3: the three local packages themselves — deps already satisfied above.
COPY packages/py-env ./packages/py-env
COPY packages/py-obs ./packages/py-obs
COPY apps/vllm/README.md ./apps/vllm/README.md
COPY apps/vllm/src ./apps/vllm/src
RUN python3 -m pip install --no-cache-dir --no-deps --ignore-requires-python \
        ./packages/py-env ./packages/py-obs ./apps/vllm \
    && rm -rf ./packages ./apps

# Non-root runtime. vLLM writes compile caches under $HOME, and HF_HOME is where an
# `sourceUri`-only spec downloads to — mount a PVC there so a restart does not re-pull.
# Published weights (`localPath`) are read from the read-only models bucket mount.
#
# Registry first (TASK-1010 OD-7): a pull is funded ONLY by the model owner's
# `model-registry:huggingface` credential, which the service fetches from the gateway and
# passes explicitly. HF_HUB_DISABLE_IMPLICIT_TOKEN=1 stops huggingface_hub from ever
# adding an ambient token (HF_TOKEN, a cached login) — do not set HF_TOKEN on this image.
# vLLM itself is only ever handed a local directory, so it never pulls at all.
RUN useradd --create-home --uid 10001 hope \
    && mkdir -p /app/.cache/huggingface \
    && chown -R hope:hope /app/.cache

ENV HOME=/home/hope \
    HF_HOME=/app/.cache/huggingface \
    HF_HUB_DISABLE_IMPLICIT_TOKEN=1 \
    NODE_ENV=production \
    LOG_LEVEL=info

# ── bake build identity, LAST layer ─────────────────────────────────────────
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

# Liveness is decode-independent (TASK-1007 D-2); a long start-period covers CUDA init.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD ["python3", "-c", "import urllib.request; urllib.request.urlopen('http://localhost:8867/api/v1/health/live')"]

EXPOSE 8867

# ONE process per GPU: the engine owns the card. Scale out with replicas, never workers.
# The graceful window (20 s) lets in-flight decodes finish after SIGTERM; the lifespan then
# closes the pool. terminationGracePeriodSeconds must exceed it (deployment repo).
ENTRYPOINT ["python3", "-m", "uvicorn", "--factory", "hope_vllm.main:create_app", "--host", "0.0.0.0", "--port", "8867", "--workers", "1", "--timeout-graceful-shutdown", "20"]
