#!/usr/bin/env bash
# Nightly cleanup for the runners installed by setup.sh (run by
# github-runner-maintenance.timer). Does nothing while any job is running.
set -euo pipefail
RUNNER_BASE="${RUNNER_BASE:-$HOME/actions-runners}"
CACHE_DIR="${CACHE_DIR:-$RUNNER_BASE/cache}"

if pgrep -f 'Runner.Worker spawnclient' >/dev/null; then echo "a job is running, skipping"; exit 0; fi

# uv: drop cache entries nothing references any more
uv=$(command -v uv || ls -1 "$RUNNER_BASE"/runner-*/_work/_tool/uv/*/x86_64/uv 2>/dev/null | sort -V | tail -1 || true)
if [ -n "$uv" ]; then UV_CACHE_DIR="$CACHE_DIR/uv" "$uv" cache prune || true; fi

# Playwright browser builds unused for 21 days (an upgrade leaves the old one behind)
find "$CACHE_DIR/ms-playwright" -mindepth 1 -maxdepth 1 -type d -atime +21 -exec rm -rf {} + 2>/dev/null || true

# Docker: untagged images and build cache older than a week. Tagged images
# are left alone, because they may not belong to CI.
docker image prune -f >/dev/null || true
docker builder prune -f --filter until=168h >/dev/null || true

# Checkouts of runners idle for 14 days (re-cloned on next use)
for w in "$RUNNER_BASE"/runner-*/_work/[!_]*; do
  [ -d "$w" ] || continue
  if [ -z "$(find "$w" -maxdepth 1 -newermt '-14 days' -print -quit)" ]; then rm -rf "$w"; fi
done

df -h "$RUNNER_BASE" | tail -1
