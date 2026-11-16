#!/usr/bin/env bash
# Optional, after setup.sh: fill the shared caches from this checkout's
# lockfiles, one download at a time, so the first CI run on a new host does
# not have every runner download the same packages at once.
#
#   .github/runners/warm-caches.sh          # from a checkout on the runner host
#
# Needs node + corepack and uv on PATH. If they are missing, it uses the copies
# the runners downloaded (so run it after the first CI job, or install them).
set -euo pipefail
RUNNER_BASE="${RUNNER_BASE:-$HOME/actions-runners}"
CACHE_DIR="${CACHE_DIR:-$RUNNER_BASE/cache}"
root="$(git rev-parse --show-toplevel)"
cd "$root"

if ! command -v node >/dev/null; then
  n=$(ls -d "$RUNNER_BASE"/runner-*/_work/_tool/node/*/x64/bin 2>/dev/null | sort -V | tail -1 || true)
  [ -n "$n" ] || { echo "node not found: install Node 24 or run one CI job first" >&2; exit 1; }
  PATH="$n:$PATH"
fi
if ! command -v uv >/dev/null; then
  u=$(ls -1 "$RUNNER_BASE"/runner-*/_work/_tool/uv/*/x86_64/uv 2>/dev/null | sort -V | tail -1 || true)
  [ -n "$u" ] || { echo "uv not found: install uv or run one CI job first" >&2; exit 1; }
  PATH="$(dirname "$u"):$PATH"
fi
export PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0

pm=$(jq -r '.packageManager | split("+")[0]' package.json)   # pnpm@x.y.z
echo "== pnpm store ($pm)"
# fetch fills the store from the lockfile without creating node_modules
corepack "$pm" fetch --store-dir "$CACHE_DIR/pnpm-store" --network-concurrency=8 --fetch-retries=5

export UV_CACHE_DIR="$CACHE_DIR/uv" UV_HTTP_TIMEOUT=600 UV_CONCURRENT_DOWNLOADS=4
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
for svc in stt text tts guardrail nlp harness; do
  echo "== uv cache: $svc"
  extras=(--extra test)
  [ "$svc" = harness ] && extras=(--extra test --extra eval --extra rag --extra guardrails)
  for try in 1 2 3; do
    UV_PROJECT_ENVIRONMENT="$tmp/$svc" uv sync -q --frozen --python 3.11 --package "$svc" "${extras[@]}" && break
    [ "$try" = 3 ] && exit 1
    echo "retrying in 20s"; sleep 20
  done
  rm -rf "${tmp:?}/$svc"
done

# packages/ui pins playwright exactly; its component tests use all three browsers
pw=$(jq -r '.devDependencies.playwright // .dependencies.playwright' packages/ui/package.json)
echo "== Playwright $pw browsers"
PLAYWRIGHT_BROWSERS_PATH="$CACHE_DIR/ms-playwright" \
  corepack "$pm" dlx "playwright@$pw" install chromium firefox webkit

du -sh "$CACHE_DIR"/*
