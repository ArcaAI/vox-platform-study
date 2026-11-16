#!/usr/bin/env bash
# Install (or update) N GitHub Actions runners on one Linux x64 host, as
# systemd *user* services that share one download cache.
#
#   RUNNER_TOKEN=<registration token> .github/runners/setup.sh <count>
#
# Everything lives under $RUNNER_BASE (default: ~/actions-runners), so no
# extra disk is required. Point RUNNER_BASE at a bigger disk if you have one.
# Re-running is safe: configured runners are kept; the cache settings,
# resource limits and cleanup timer are rewritten from the current values.
# See .github/RUNNERS.md for the full guide.
set -euo pipefail

COUNT="${1:?usage: RUNNER_TOKEN=... $0 <count>}"
REPO_URL="${REPO_URL:-https://github.com/ArcaAI/project-hope}"
RUNNER_BASE="${RUNNER_BASE:-$HOME/actions-runners}"
CACHE_DIR="${CACHE_DIR:-$RUNNER_BASE/cache}"
NAME_PREFIX="${NAME_PREFIX:-$(hostname -s)}"
EXTRA_LABELS="${EXTRA_LABELS:-}"          # e.g. "gpu-host"; self-hosted,Linux,X64 are added by GitHub
VERSION="${RUNNER_VERSION:-2.338.2}"
SHA256="${RUNNER_SHA256:-baebf204307bac6193480852732f0aba2ae97b6c5597c244f4d5558390147c40}"

say()  { printf '%s\n' "$*"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
die()  { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

# ── Preflight ───────────────────────────────────────────────────────────────
[ "$(uname -s)" = Linux ] || die "Linux only (the runners run as systemd user services)."
[ "$(uname -m)" = x86_64 ] || die "x86_64 only: CI jobs ask for the X64 label."
[ "$(id -u)" != 0 ] || die "run as a normal user, not root."
missing=()
for c in docker git curl jq openssl python3 tar sha256sum systemctl; do
  command -v "$c" >/dev/null || missing+=("$c")
done
[ ${#missing[@]} -eq 0 ] || die "missing commands: ${missing[*]} (see RUNNERS.md, Prerequisites)."
docker info >/dev/null 2>&1 || die "this user cannot talk to Docker. Add it to the docker group and log in again."
systemctl --user show-environment >/dev/null 2>&1 \
  || die "no systemd user session. Log in over ssh (not su/sudo -u), or set XDG_RUNTIME_DIR."
if [ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null)" != yes ]; then
  warn "linger is off: runners stop when you log out. Fix once with: sudo loginctl enable-linger $USER"
fi
[ -n "${RUNNER_TOKEN:-}" ] || warn "RUNNER_TOKEN not set: only already-configured runners will be (re)started."

# ── Sizing ──────────────────────────────────────────────────────────────────
cores=$(nproc)
mem_gb=$(( $(awk '/MemTotal/{print $2}' /proc/meminfo) / 1048576 ))
# Defaults leave ~25% of the host for everything else (and for the test
# Postgres/Redis containers, which Docker runs outside these limits).
CPU_QUOTA="${CPU_QUOTA:-$(( cores * 75 ))%}"
MEMORY_HIGH="${MEMORY_HIGH:-$(( mem_gb * 70 / 100 ))G}"
MEMORY_MAX="${MEMORY_MAX:-$(( mem_gb * 78 / 100 ))G}"
fit=$(( mem_gb * 70 / 100 * 10 / 25 ))   # ~2.5 GB per concurrent job
[ "$COUNT" -le "$fit" ] || warn "$COUNT runners on ${mem_gb} GB RAM: about $fit fit at once. Expect memory stalls when all are busy."
[ "$COUNT" -le "$(( cores / 3 ))" ] || warn "$COUNT runners on $cores cores: jobs use about 3 cores each."

mkdir -p "$RUNNER_BASE" "$CACHE_DIR"/{pnpm-store,ms-playwright,uv}
free_gb=$(( $(df -Pk "$RUNNER_BASE" | awk 'NR==2{print $4}') / 1048576 ))
need_gb=$(( 20 + 3 * COUNT ))
[ "$free_gb" -ge "$need_gb" ] || warn "${free_gb} GB free under $RUNNER_BASE; plan for about ${need_gb} GB (+ Docker images wherever Docker keeps them)."
[ "$(stat -c %d "$RUNNER_BASE")" = "$(stat -c %d "$CACHE_DIR")" ] \
  || warn "CACHE_DIR is on another filesystem than RUNNER_BASE: installs copy instead of hardlinking."

# ── Runner package ──────────────────────────────────────────────────────────
TARBALL="$RUNNER_BASE/actions-runner-linux-x64-${VERSION}.tar.gz"
if [ ! -f "$TARBALL" ]; then
  curl -fsSLo "$TARBALL.part" \
    "https://github.com/actions/runner/releases/download/v${VERSION}/actions-runner-linux-x64-${VERSION}.tar.gz"
  mv "$TARBALL.part" "$TARBALL"
fi
echo "${SHA256}  ${TARBALL}" | sha256sum -c --quiet - || die "checksum mismatch for $TARBALL (set RUNNER_SHA256 when you change RUNNER_VERSION)."

# ── systemd units ───────────────────────────────────────────────────────────
units="$HOME/.config/systemd/user"
mkdir -p "$units"
cat > "$units/github-runners.slice" <<EOF
[Unit]
Description=GitHub Actions runners (resource-capped)

[Slice]
CPUQuota=${CPU_QUOTA}
MemoryHigh=${MEMORY_HIGH}
MemoryMax=${MEMORY_MAX}
EOF
cat > "$units/github-runner@.service" <<EOF
[Unit]
Description=GitHub Actions runner %i
After=network-online.target docker.service
Wants=network-online.target

[Service]
Slice=github-runners.slice
WorkingDirectory=${RUNNER_BASE}/%i
# runsvc.sh (GitHub's service wrapper) turns SIGTERM into SIGINT for the
# listener, so a stop lets the running job finish. run.sh does not forward
# signals: a restart would leave the old listener running, holding the session.
ExecStart=${RUNNER_BASE}/%i/bin/runsvc.sh
KillMode=process
KillSignal=SIGTERM
TimeoutStopSec=5min
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
EOF
here="$(cd "$(dirname "$0")" && pwd)"
install -m 755 "$here/maintenance.sh" "$RUNNER_BASE/maintenance.sh"
cat > "$units/github-runner-maintenance.service" <<EOF
[Unit]
Description=Clean GitHub runner caches

[Service]
Type=oneshot
Environment=RUNNER_BASE=${RUNNER_BASE} CACHE_DIR=${CACHE_DIR}
ExecStart=${RUNNER_BASE}/maintenance.sh
EOF
cat > "$units/github-runner-maintenance.timer" <<EOF
[Unit]
Description=Nightly GitHub runner cache cleanup

[Timer]
OnCalendar=*-*-* 03:30
Persistent=true

[Install]
WantedBy=timers.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now github-runner-maintenance.timer >/dev/null

# ── Shared caches ───────────────────────────────────────────────────────────
# setup-uv always exports UV_CACHE_DIR=~/.cache/uv, so that path must lead to
# the shared cache too.
mkdir -p "$HOME/.cache"
if [ -L "$HOME/.cache/uv" ] || [ ! -e "$HOME/.cache/uv" ]; then
  ln -sfn "$CACHE_DIR/uv" "$HOME/.cache/uv"
elif [ "$(readlink -f "$HOME/.cache/uv")" != "$(readlink -f "$CACHE_DIR/uv")" ]; then
  warn "$HOME/.cache/uv is a real directory. Move it into $CACHE_DIR/uv and replace it with a symlink: mv ~/.cache/uv/* $CACHE_DIR/uv/ && rmdir ~/.cache/uv && ln -s $CACHE_DIR/uv ~/.cache/uv"
fi

# ── Runners ─────────────────────────────────────────────────────────────────
labels="${EXTRA_LABELS}"
for i in $(seq 1 "$COUNT"); do
  id="$(printf 'runner-%02d' "$i")"
  dir="$RUNNER_BASE/$id"
  name="$(printf '%s-%02d' "$NAME_PREFIX" "$i")"
  if [ ! -f "$dir/.runner" ]; then
    [ -n "${RUNNER_TOKEN:-}" ] || { warn "skipping $name: not configured and no RUNNER_TOKEN"; continue; }
    mkdir -p "$dir"
    tar -xzf "$TARBALL" -C "$dir"
    (cd "$dir" && ./config.sh --unattended --replace --url "$REPO_URL" --token "$RUNNER_TOKEN" \
      --name "$name" ${labels:+--labels "$labels"} --work _work >/dev/null)
    say "configured $name"
  fi
  # Read by the runner at start and passed to every job.
  cat > "$dir/.env" <<EOF
LANG=en_US.UTF-8
npm_config_store_dir=$CACHE_DIR/pnpm-store
PLAYWRIGHT_BROWSERS_PATH=$CACHE_DIR/ms-playwright
UV_CACHE_DIR=$CACHE_DIR/uv
UV_LOCK_TIMEOUT=1800
UV_HTTP_TIMEOUT=300
EOF
  systemctl --user enable "github-runner@${id}.service" >/dev/null 2>&1
  # restart only idle runners; a busy one picks up .env on its next restart
  if ! pgrep -f "$dir/bin/Runner.Worker" >/dev/null; then
    systemctl --user restart "github-runner@${id}.service"
  fi
done

sleep 5
say ""
say "limits: CPUQuota=$CPU_QUOTA MemoryHigh=$MEMORY_HIGH MemoryMax=$MEMORY_MAX"
say "cache:  $CACHE_DIR"
systemctl --user list-units 'github-runner@*' --no-legend --plain | awk '{print "  " $1, $3, $4}'
