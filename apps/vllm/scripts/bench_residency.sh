#!/usr/bin/env bash
# TASK-1164 AC-2 — pool residency on ONE GPU (EXPERIMENT ONLY): two engines resident side by
# side under one pool budget, then an evict -> load cycle with the GPU memory sampled every
# 100 ms, so "memory is actually freed" is measured, not assumed.
#
#   VENV, OUT                       required
#   SLUG_A/PATH_A, SLUG_B/PATH_B    two registered models (HF checkpoint dirs)
#   VRAM_A, VRAM_B                  engine.vramGiB of each           (default 6, 6)
#   WAV                             16 kHz mono PCM16 WAV for the concurrent load
#   GPU                             physical GPU index               (default 0)
#
# Phase 1 "two": pool {vramBudgetGiB: VRAM_A+VRAM_B, maxResidentEngines: 2}; warm A, warm B,
#   then drive N=16 realtime streams at EACH model concurrently (bench_concurrency.py x2).
# Phase 2 "evict": pool {vramBudgetGiB: max(VRAM_A,VRAM_B), maxResidentEngines: 1}; warm A,
#   warm B (admission must evict A first: "release before build"), warm A again.
# The shared secret is read from $HOME/task1164.token.
set -euo pipefail
: "${VENV:?}" "${OUT:?}" "${SLUG_A:?}" "${PATH_A:?}" "${SLUG_B:?}" "${PATH_B:?}" "${WAV:?}"
VRAM_A="${VRAM_A:-6}"; VRAM_B="${VRAM_B:-6}"; GPU="${GPU:-0}"
SHELL_PORT=18867; STUB_PORT=18868; TENANT=00000000-0000-0000-0000-000000000000
HERE="$(cd "$(dirname "$0")" && pwd)"
TOKEN="$(cat "$HOME/task1164.token")"
export INTERNAL_ACCESS_TOKEN="$TOKEN" VLLM_BENCH_TOKEN="$TOKEN"
mkdir -p "$OUT"

gpu_used() { nvidia-smi -i "$GPU" --query-gpu=memory.used --format=csv,noheader,nounits | tr -d ' '; }
now() { date +%s.%N; }

write_stub() {  # $1 budget, $2 max resident
  "$VENV/bin/python" - "$OUT/stub.json" "$1" "$2" <<PY
import json, sys
def spec(slug, path, vram):
    return {"slug": slug, "kind": "asr", "runtimeKey": f"task1164-{slug}:v1", "tenantId": "$TENANT",
            "localPath": path, "sourceUri": f"hf:experiment/{slug}", "sourceRevision": None,
            "checksum": None, "format": "SAFETENSOR", "computeType": "float16", "quantization": None,
            "maxModelLen": None, "engine": {"vramGiB": vram, "maxNumSeqs": 64, "enforceEager": False}}
pools = {"default": {"acceptedKinds": ["asr"], "pins": [], "vramBudgetGiB": float(sys.argv[2]),
                     "maxResidentEngines": int(sys.argv[3]), "inflightFactor": 2}}
json.dump({"specs": {"$SLUG_A": spec("$SLUG_A", "$PATH_A", $VRAM_A),
                     "$SLUG_B": spec("$SLUG_B", "$PATH_B", $VRAM_B)},
           "settings": {"vllm.pools": pools}}, open(sys.argv[1], "w"), indent=1)
PY
}

warm() {  # $1 slug -> prints wall seconds + response
  local t0 t1 body
  t0=$(now)
  body=$(curl -s -X POST "http://127.0.0.1:$SHELL_PORT/api/v1/engines/warm" -H "X-Service-Token: $TOKEN" \
    -H "X-Tenant-Id: $TENANT" -H "Content-Type: application/json" -d "{\"model\":\"$1\"}")
  t1=$(now)
  echo "{\"model\":\"$1\",\"t_start\":$t0,\"t_end\":$t1,\"response\":$body,\"gpu_after_mib\":$(gpu_used)}"
}

pids=()
cleanup() { for p in "${pids[@]}"; do kill -- "-$p" 2>/dev/null || kill "$p" 2>/dev/null || true; done; wait 2>/dev/null || true; }
trap cleanup EXIT

start_shell() {  # $1 phase dir
  setsid "$VENV/bin/python" "$HERE/stub_control_plane.py" --config "$OUT/stub.json" --port "$STUB_PORT" > "$1/stub.log" 2>&1 &
  stub_pid=$!; pids+=("$stub_pid")
  PATH="$VENV/bin:${CUDA_HOME:+$CUDA_HOME/bin:}$PATH" CUDA_VISIBLE_DEVICES="$GPU" NODE_ENV=production LOG_LEVEL=info \
    VLLM_API_GATEWAY_URL="http://127.0.0.1:$STUB_PORT/api/v1" VLLM_POOL=default \
    setsid "$VENV/bin/python" -m uvicorn --factory hope_vllm.main:create_app --host 127.0.0.1 --port "$SHELL_PORT" \
    --workers 1 --timeout-graceful-shutdown 20 > "$1/shell.log" 2>&1 &
  shell_pid=$!; pids+=("$shell_pid")
  for _ in $(seq 120); do curl -sf "http://127.0.0.1:$SHELL_PORT/api/v1/health/live" >/dev/null && return; sleep 1; done
}
stop_shell() {
  kill -- "-$shell_pid" "-$stub_pid" 2>/dev/null || true
  wait "$shell_pid" "$stub_pid" 2>/dev/null || true
  sleep 3
}

base="$(gpu_used)"
if (( base > 1024 )); then echo "GPU$GPU busy (${base} MiB)" >&2; exit 3; fi
nvidia-smi -i "$GPU" --query-gpu=timestamp,memory.used --format=csv,noheader,nounits -lms 100 > "$OUT/vram_trace.csv" &
pids+=($!)

# ── phase 1: two engines resident ───────────────────────────────────────────
mkdir -p "$OUT/two"
write_stub "$((VRAM_A + VRAM_B))" 2
start_shell "$OUT/two"
{ warm "$SLUG_A"; warm "$SLUG_B"; } > "$OUT/two/warm.jsonl"
curl -s -H "X-Service-Token: $TOKEN" "http://127.0.0.1:$SHELL_PORT/api/v1/engines" > "$OUT/two/engines.json"
bench_pids=()
for s in "$SLUG_A" "$SLUG_B"; do
  "$VENV/bin/python" "$HERE/bench_concurrency.py" --base-url "http://127.0.0.1:$SHELL_PORT" --tenant-id "$TENANT" \
    --model "$s" --wav "$WAV" --language ml --ladder 16,32 --duration-s 42 --pause-s 3 --no-warm \
    --output "$OUT/two/bench_$s.json" > "$OUT/two/bench_$s.md" 2>&1 &
  bench_pids+=($!)
done
wait "${bench_pids[@]}" || true
echo "{\"phase\":\"two\",\"peak_mib\":$(sort -t, -k2 -n "$OUT/vram_trace.csv" | tail -1 | cut -d, -f2 | tr -d ' ')}" > "$OUT/two/summary.json"
stop_shell
echo "{\"after_two_mib\":$(gpu_used)}" >> "$OUT/two/summary.json"

# ── phase 2: evict -> load ──────────────────────────────────────────────────
mkdir -p "$OUT/evict"
write_stub "$(( VRAM_A > VRAM_B ? VRAM_A : VRAM_B ))" 1
start_shell "$OUT/evict"
{ warm "$SLUG_A"; warm "$SLUG_B"; warm "$SLUG_A"; } > "$OUT/evict/warm.jsonl"
curl -s -H "X-Service-Token: $TOKEN" "http://127.0.0.1:$SHELL_PORT/api/v1/engines" > "$OUT/evict/engines.json"
curl -s "http://127.0.0.1:$SHELL_PORT/metrics" | grep -E "^hope_vllm_engine_(evictions|loads)_total" > "$OUT/evict/metrics.txt" || true
stop_shell
echo "{\"base_mib\":$base,\"final_mib\":$(gpu_used)}" > "$OUT/evict/summary.json"
cat "$OUT/two/warm.jsonl" "$OUT/two/summary.json" "$OUT/evict/warm.jsonl" "$OUT/evict/summary.json"
