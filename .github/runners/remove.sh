#!/usr/bin/env bash
# Deregister and delete the runners installed by setup.sh. Busy runners are
# skipped (re-run later). Pass --all-files to also delete the shared cache.
#
#   RUNNER_TOKEN=<removal token> .github/runners/remove.sh [--all-files]
set -euo pipefail
RUNNER_BASE="${RUNNER_BASE:-$HOME/actions-runners}"
CACHE_DIR="${CACHE_DIR:-$RUNNER_BASE/cache}"
: "${RUNNER_TOKEN:?RUNNER_TOKEN (a removal token) required}"

left=0
for dir in "$RUNNER_BASE"/runner-*; do
  [ -d "$dir" ] || continue
  id="$(basename "$dir")"
  if pgrep -f "$dir/bin/Runner.Worker" >/dev/null; then echo "$id is running a job, skipped"; left=1; continue; fi
  systemctl --user disable --now "github-runner@${id}.service" >/dev/null 2>&1 || true
  if [ -f "$dir/.runner" ]; then (cd "$dir" && ./config.sh remove --token "$RUNNER_TOKEN"); fi
  rm -rf "$dir"
  echo "removed $id"
done

if [ "$left" = 0 ]; then
  systemctl --user disable --now github-runner-maintenance.timer >/dev/null 2>&1 || true
  rm -f "$HOME/.config/systemd/user/"github-runner{@.service,s.slice,-maintenance.service,-maintenance.timer}
  systemctl --user daemon-reload
  if [ "${1:-}" = --all-files ]; then
    [ -L "$HOME/.cache/uv" ] && rm "$HOME/.cache/uv"
    rm -rf "$CACHE_DIR" "$RUNNER_BASE"/actions-runner-linux-*.tar.gz "$RUNNER_BASE/maintenance.sh"
    rmdir "$RUNNER_BASE" 2>/dev/null || true
  fi
fi
