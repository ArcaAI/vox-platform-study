#!/usr/bin/env bash
# TASK-1164 AC-2 — one envelope run of the vllm shell on a bare GPU host (EXPERIMENT ONLY).
#
# Starts the stub control plane (scripts/stub_control_plane.py) and the shell (one uvicorn,
# one engine) against ONE GPU, samples that GPU's memory every 250 ms, runs
# scripts/bench_concurrency.py, then stops the shell and checks the memory came back.
#
# Every knob is an env var so a sweep is a loop over this script:
#   VENV         python env holding vllm + hope_vllm            (required)
#   OUT          output directory for this run                  (required)
#   SLUG         registered slug the bench sends                (required)
#   LOCAL_PATH   checkpoint directory (HF layout)               (required)
#   WAV          16 kHz mono PCM16 WAV the streams cut from     (required)
#   LANGUAGE     Whisper language token                         (default ml)
#   VRAM_GIB     engine.vramGiB                                 (default 6)
#   MAX_NUM_SEQS engine.maxNumSeqs                              (default 64)
#   ENFORCE_EAGER engine.enforceEager true|false                (default false)
#   QUANT        quantization null|"fp8"                        (default null)
#   LADDER       bench ladder                                   (default 1,4,8,16,32,64)
#   DURATION_S   seconds of audio per stream per step           (default 42)
#   GPU          physical GPU index — the ONLY card used        (default 0)
#   GPU_BUSY_MIB refuse to start if that card already uses more (default 1024)
#
# The shared secret is read from $HOME/task1164.token (never argv, never the repo).
set -euo pipefail

: "${VENV:?}" "${OUT:?}" "${SLUG:?}" "${LOCAL_PATH:?}" "${WAV:?}"
LANGUAGE="${LANGUAGE:-ml}"
VRAM_GIB="${VRAM_GIB:-6}"
MAX_NUM_SEQS="${MAX_NUM_SEQS:-64}"
ENFORCE_EAGER="${ENFORCE_EAGER:-false}"
QUANT="${QUANT:-null}"
LADDER="${LADDER:-1,4,8,16,32,64}"
DURATION_S="${DURATION_S:-42}"
GPU="${GPU:-0}"
GPU_BUSY_MIB="${GPU_BUSY_MIB:-1024}"
SHELL_PORT="${SHELL_PORT:-18867}"
STUB_PORT="${STUB_PORT:-18868}"
TENANT=00000000-0000-0000-0000-000000000000
HERE="$(cd "$(dirname "$0")" && pwd)"

mkdir -p "$OUT"
INTERNAL_ACCESS_TOKEN="$(cat "$HOME/task1164.token")"
export INTERNAL_ACCESS_TOKEN VLLM_BENCH_TOKEN="$INTERNAL_ACCESS_TOKEN"

gpu_used() { nvidia-smi -i "$GPU" --query-gpu=memory.used --format=csv,noheader,nounits | tr -d ' '; }

before="$(gpu_used)"
if (( before > GPU_BUSY_MIB )); then
  echo "GPU$GPU already holds ${before} MiB (> ${GPU_BUSY_MIB}); not competing" >&2
  exit 3
fi

# Stub config: one spec, one pool sized to this engine.
"$VENV/bin/python" - "$OUT/stub.json" <<PY
import json, sys
spec = {
  "slug": "$SLUG", "kind": "asr",
  "runtimeKey": "task1164-$SLUG:v-$VRAM_GIB-$MAX_NUM_SEQS-$ENFORCE_EAGER-$QUANT",
  "tenantId": "$TENANT", "localPath": "$LOCAL_PATH", "sourceUri": "hf:experiment/$SLUG",
  "sourceRevision": None, "checksum": None, "format": "SAFETENSOR",
  "computeType": "float16", "quantization": $( [ "$QUANT" = null ] && echo None || echo "\"$QUANT\"" ),
  "maxModelLen": None,
  "engine": {"vramGiB": $VRAM_GIB, "maxNumSeqs": $MAX_NUM_SEQS,
             "enforceEager": $( [ "$ENFORCE_EAGER" = true ] && echo True || echo False )},
}
pools = {"default": {"acceptedKinds": ["asr"], "pins": [], "vramBudgetGiB": $VRAM_GIB,
                     "maxResidentEngines": 1, "inflightFactor": 2}}
json.dump({"specs": {"$SLUG": spec}, "settings": {"vllm.pools": pools}}, open(sys.argv[1], "w"), indent=2)
PY

pids=()
# Every child runs in its OWN process group (setsid) and is killed as a group: vLLM's
# EngineCore is a separate process, and killing only uvicorn while an engine is still
# loading leaves EngineCore orphaned and holding GPU memory.
cleanup() {
  for p in "${pids[@]}"; do kill -- "-$p" 2>/dev/null || kill "$p" 2>/dev/null || true; done
  for p in "${pids[@]}"; do wait "$p" 2>/dev/null || true; done
}
trap cleanup EXIT

setsid "$VENV/bin/python" "$HERE/stub_control_plane.py" --config "$OUT/stub.json" --port "$STUB_PORT" \
  > "$OUT/stub.log" 2>&1 &
pids+=($!)

# Outside the image, flashinfer JIT-compiles its sampling kernels on first use: it needs the
# venv's `ninja` on PATH and an nvcc matching torch's CUDA (CUDA_HOME, e.g. /usr/local/cuda-13).
PATH="$VENV/bin:${CUDA_HOME:+$CUDA_HOME/bin:}$PATH" \
CUDA_VISIBLE_DEVICES="$GPU" NODE_ENV=production LOG_LEVEL=warning \
  VLLM_API_GATEWAY_URL="http://127.0.0.1:$STUB_PORT/api/v1" VLLM_POOL=default \
  setsid "$VENV/bin/python" -m uvicorn --factory hope_vllm.main:create_app \
  --host 127.0.0.1 --port "$SHELL_PORT" --workers 1 --timeout-graceful-shutdown 20 \
  > "$OUT/shell.log" 2>&1 &
shell_pid=$!
pids+=("$shell_pid")

for _ in $(seq 120); do
  curl -sf "http://127.0.0.1:$SHELL_PORT/api/v1/health/live" >/dev/null && break
  sleep 1
done

nvidia-smi -i "$GPU" --query-gpu=memory.used --format=csv,noheader,nounits -lms 250 \
  > "$OUT/vram.log" &
pids+=($!)

"$VENV/bin/python" "$HERE/bench_concurrency.py" \
  --base-url "http://127.0.0.1:$SHELL_PORT" --tenant-id "$TENANT" --model "$SLUG" \
  --wav "$WAV" --language "$LANGUAGE" --ladder "$LADDER" --duration-s "$DURATION_S" \
  --pause-s 3 --timeout-s 900 --output "$OUT/bench.json" | tee "$OUT/bench.md"

curl -s -H "X-Service-Token: $INTERNAL_ACCESS_TOKEN" "http://127.0.0.1:$SHELL_PORT/api/v1/engines" \
  > "$OUT/engines.json" || true

kill -- "-$shell_pid" 2>/dev/null || kill "$shell_pid"; wait "$shell_pid" 2>/dev/null || true
for _ in $(seq 30); do (( $(gpu_used) <= before + 64 )) && break; sleep 1; done
after="$(gpu_used)"
peak="$(sort -n "$OUT/vram.log" | tail -1)"
printf '{"gpu":%s,"before_mib":%s,"peak_mib":%s,"after_mib":%s}\n' "$GPU" "$before" "$peak" "$after" \
  | tee "$OUT/vram.json"
