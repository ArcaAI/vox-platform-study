# Self-hosted runners

How to add self-hosted GitHub Actions runners for this repository to any Linux
machine: a workstation, a spare server or a GPU box. One machine can hold many
runners. Each runner runs one job at a time, and the runners on a machine share
one download cache.

The scripts are in [`.github/runners/`](runners/). How CI picks between
self-hosted and GitHub-hosted runners is in [CI.md](CI.md).

## Quick start

On the machine, as the user the runners should run as (not root), from a
checkout of this repo:

```bash
# 1. One-time host setup (needs sudo), see Prerequisites
sudo loginctl enable-linger "$USER"

# 2. A registration token (valid 1 hour; needs admin on the repo)
export RUNNER_TOKEN=$(gh api -X POST repos/ArcaAI/project-hope/actions/runners/registration-token --jq .token)

# 3. Install 4 runners under ~/actions-runners
.github/runners/setup.sh 4

# 4. Optional: fill the shared cache before the first CI run
.github/runners/warm-caches.sh
```

The runners appear under **Settings → Actions → Runners** as `<hostname>-01`,
`<hostname>-02`, and so on, and pick up jobs straight away.

## Prerequisites

| Need | Why | Ubuntu / Debian |
|---|---|---|
| Linux, x86_64 | Jobs ask for the `X64` label; the runners are systemd user services | — |
| Docker, with this user in the `docker` group | Test Postgres/Redis containers, image builds | `sudo apt install docker.io && sudo usermod -aG docker $USER` (log in again) |
| git, curl, jq, openssl, python3, tar | Used by the workflows and the scripts | `sudo apt install git curl jq openssl python3 tar` |
| Linger | Keeps the runners running after you log out and across reboots | `sudo loginctl enable-linger $USER` |

Self-hosted jobs never use `sudo`. The UI component tests, which need
Chromium, Firefox and WebKit and their OS libraries, run inside Microsoft's
Playwright image (`mcr.microsoft.com/playwright:v<version>-noble`, the version
pinned in `packages/ui/package.json`), so the host needs no browser packages.

Run `setup.sh` from an ssh login as that user. `su` and `sudo -u` don't start a
systemd user session, and the script stops if there isn't one.

## Sizing

A typical CI job uses about **3 CPU cores and 2.5 GB of RAM**. The heaviest
ones (typecheck, the vitest shards, the Python ML suites) use more for part of
their run. When all runners are busy, the machine needs:

| Resource | Per runner | Shared |
|---|---|---|
| CPU | ~3 cores | headroom for everything else on the host |
| RAM | ~2.5 GB | ~25% of the host left free (`setup.sh` default) |
| Disk | ~3 GB (checkout and `node_modules`) | ~15 GB of cache, and Docker images (~20 GB, wherever Docker keeps them) |

For example, 4 runners on a 16-core, 32 GB laptop or 12 on a 48-core, 64 GB
server. `setup.sh` warns when the count doesn't fit the machine. Too many
runners don't fail outright: jobs wait for CPU or memory, then timing-sensitive
tests hit their timeouts, a different few each run. So it's better to run
fewer. Component-test containers run under Docker, outside the runners' CPU
and memory limits, so leave cores free for them too.

## Where things go

Nothing needs an extra disk. Everything goes under one base directory,
`~/actions-runners` by default:

```
~/actions-runners/
├── actions-runner-linux-x64-<version>.tar.gz
├── maintenance.sh            nightly cleanup (installed by setup.sh)
├── cache/                    shared by every runner on this host
│   ├── pnpm-store/           npm packages
│   ├── uv/                   Python wheels and builds
│   └── ms-playwright/        test browsers
├── runner-01/                one runner
│   ├── .env                  points the runner at cache/
│   └── _work/                checkout, node_modules, tool cache, temp
└── runner-02/ ...
```

If the machine has a larger disk, put it all there: `RUNNER_BASE=/data/actions-runners`.
Keep `cache/` on the **same filesystem** as the runner directories. pnpm and uv
then hardlink packages into each job's `node_modules` and venv instead of copying
them, so 20 runners cost little more disk than one. `setup.sh` warns if they differ.

## What setup.sh does

`setup.sh` can be re-run at any time. Already-configured runners are kept; the
limits, cache settings and cleanup timer are rewritten from the current values.

1. Checks the prerequisites, and warns about sizing and free disk.
2. Downloads the runner package and verifies its SHA-256.
3. Writes systemd user units to `~/.config/systemd/user/`:
   - `github-runner@.service`: one instance per runner, started through the
     runner's own service wrapper (`bin/runsvc.sh`). It restarts on failure, and
     a stop lets the running job finish.
   - `github-runners.slice`: shared CPU and memory caps for all the runners.
   - `github-runner-maintenance.timer`: nightly cleanup at 03:30.
4. Configures each new runner (needs `RUNNER_TOKEN`) and writes its `.env`.
5. Links `~/.cache/uv` to the shared uv cache.
6. Starts the runners. A runner busy with a job keeps running and picks up the
   new settings on its next restart.

Settings, all optional and passed as environment variables:

| Variable | Default | |
|---|---|---|
| `RUNNER_BASE` | `~/actions-runners` | Base directory |
| `CACHE_DIR` | `$RUNNER_BASE/cache` | Shared cache; keep it on the same filesystem |
| `NAME_PREFIX` | short hostname | Runner names are `<prefix>-01`, … |
| `EXTRA_LABELS` | none | Comma-separated labels added to `self-hosted,Linux,X64`, e.g. `gpu-host` |
| `REPO_URL` | this repo | |
| `CPU_QUOTA` | 75% of cores (e.g. `1200%`) | Cap for all runners together |
| `MEMORY_HIGH` / `MEMORY_MAX` | 70% / 78% of RAM | Above HIGH the runners slow down; at MAX the kernel kills job processes |
| `RUNNER_VERSION` / `RUNNER_SHA256` | pinned in the script | Set both together; checksums are in the [release notes](https://github.com/actions/runner/releases) |

Runners update themselves when GitHub requires it, so the pinned version only
matters for new installs.

## The shared cache

Without it, every runner downloads every dependency on its first job. With many
runners on one connection, those parallel downloads time out (`ECONNRESET`,
`Failed to download torch`, `Timeout waiting for lock`). Each runner's `.env`
sets:

| Variable | Used by |
|---|---|
| `npm_config_store_dir` | pnpm. The store is safe for concurrent installs. |
| `PLAYWRIGHT_BROWSERS_PATH` | Playwright. Installs take a lock. |
| `UV_CACHE_DIR` | uv. It also takes locks; `UV_LOCK_TIMEOUT=1800` waits for a slow first download instead of failing. |
| `UV_HTTP_TIMEOUT=300` | uv: large wheels (torch, CUDA) survive a slow link |

`astral-sh/setup-uv` always sets `UV_CACHE_DIR=~/.cache/uv` in the job,
overriding `.env`. That is why `~/.cache/uv` must be a symlink to the shared
directory. `setup.sh` creates it, and warns if a real directory is in the way.

The workflows keep these paths (`.github/actions/setup-node-pnpm`) and skip the
GitHub Actions cache on self-hosted runners. That cache is for throwaway hosted
VMs; here it would only upload and download gigabytes on every job.

`warm-caches.sh` fills the cache from this checkout's lockfiles, one download at
a time, so the first CI run doesn't start 20 identical downloads. It needs `node`
(with corepack) and `uv` on `PATH`, or falls back to the copies the runners
downloaded after their first job. Run it again after a large lockfile change if
the first CI run after it is slow.

## Cleanup

`github-runner-maintenance.timer` runs `maintenance.sh` nightly. It does nothing
while a job is running. Otherwise it removes:

- uv cache entries that nothing references any more
- Playwright browser builds unused for 21 days
- Docker images without a tag, and Docker build cache older than 7 days (tagged
  images are never touched; they may not be CI's)
- checkouts of runners idle for 14 days

Run it now with `systemctl --user start github-runner-maintenance.service`, and
see what it did with `journalctl --user -u github-runner-maintenance`.

## Checking on the runners

```bash
systemctl --user list-units 'github-runner@*'          # all running?
journalctl --user -u github-runner@runner-01 -f        # one runner's log
systemctl --user show github-runners.slice -p MemoryCurrent -p MemoryHigh
cat /sys/fs/cgroup$(systemctl --user show github-runners.slice -p ControlGroup --value)/memory.pressure
gh api repos/ArcaAI/project-hope/actions/runners --jq '.runners[]|"\(.name) \(.status) busy=\(.busy)"'
```

In `memory.pressure`, a `full avg60` above about 10 means jobs regularly wait
for memory. Lower the runner count, or raise `MEMORY_HIGH` if the host has
room.

## Removing runners

```bash
export RUNNER_TOKEN=$(gh api -X POST repos/ArcaAI/project-hope/actions/runners/remove-token --jq .token)
.github/runners/remove.sh               # deregister and delete the runners
.github/runners/remove.sh --all-files   # also delete the cache and units
```

Busy runners are skipped; run it again when they are done. To make the pool
smaller, remove from the highest number down with `config.sh remove` in that
runner's directory.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Jobs hit the 30–45 min timeout (shown as *cancelled*), vitest `Timeout waiting for worker to respond` | Host out of memory or CPU | Check `memory.pressure`; fewer runners, or a higher `MEMORY_HIGH` |
| `ECONNRESET`, `Failed to download`, uv lock timeouts | Many cold runners downloading at once | Shared cache set up? Run `warm-caches.sh` |
| `ENOTEMPTY ... setup-pnpm` | An old workflow installed pnpm into a fixed `$HOME` path | Fixed in the workflows: pnpm installs per job |
| `docker login` to ghcr.io times out | One stalled connection | `build.yml` retries the login; check the host's DNS and network if it keeps happening |
| Port or container-name conflicts between jobs | — | Test containers are named per runner and use random `127.0.0.1` ports; make sure every runner name is unique |
| Playwright: `Host system is missing dependencies` | A Playwright job running on the host instead of in the image (only the optional admin-console a11y E2E does) | `sudo npx -y playwright@<version> install-deps chromium` |
| Runners gone after logout or reboot | Linger off | `sudo loginctl enable-linger $USER` |
| `setup.sh`: "no systemd user session" | Started via `su` or `sudo -u` | Log in over ssh as that user |
| Runner log: `A session for this runner already exists`; settings in `.env` not applied | An old listener survived a restart (units that start `run.sh` instead of `bin/runsvc.sh`) | Re-run `setup.sh`, stop the units, end leftover `Runner.Listener` processes with `kill -INT`, start again |
| Disk filling up | — | `maintenance.sh` runs nightly; `docker system df` for images; `du -sh ~/actions-runners/*` |

## Security

- A runner executes whatever a workflow tells it to, as its user, and that user
  can run Docker, which is root-equivalent on the host. Use a dedicated user or
  machine where you can, and keep secrets you care about off it.
- This repository is private, so only people who can push to it, or open pull
  requests from forks if the repository allows that, can run code on these
  runners. Keep fork pull-request workflows off, or approval-gated, under
  Settings → Actions. Never attach self-hosted runners to a public repository.
- Jobs get per-run credentials for their test databases and a short-lived
  `GITHUB_TOKEN`. Registration tokens expire after an hour; don't store them.

## Example: the shared GPU host

One working setup, for reference only. Your machine doesn't need to look like it.

- 48 cores and 62 GB of RAM, shared with k3s and the GPU workloads. 20 runners
  registered as `gpu-01` … `gpu-20`, extra label `gpu-host`; 12 of them
  (`gpu-01` … `gpu-12`) are enabled.
- `RUNNER_BASE=/mnt/data/github-runners`, on a separate data disk, because the
  root disk is small. The cache is at `/mnt/data/github-runners/cache`.
- Limits: `CPU_QUOTA=4000%`, `MEMORY_HIGH=44G`, `MEMORY_MAX=48G`. At 36/42 GB,
  20 busy runners stalled on memory about a third of the time; at 32 cores, timing
  tests timed out under load. With vitest capped at 2 workers per job, memory
  stayed under 25 GB, but 20 busy runners still pushed the load average to
  100–120 on 48 cores and tests timed out, so 12 run.
