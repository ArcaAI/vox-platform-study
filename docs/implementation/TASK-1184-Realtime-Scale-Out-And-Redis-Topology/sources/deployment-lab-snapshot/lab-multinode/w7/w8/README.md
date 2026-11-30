# W8 — STT multi-replica acceptance on Profile S (A1, A3, K3, R3, #79 capture)

## Summary
- Tests W8 (fenced creator lease, owner routing, power-of-two-choices placement) on the lab with the real ASR engine, N=100 sessions, STT x1 and x3, with and without killing the busiest STT pod.
- Verdict on build 1754 `sha-3e4ed6f2`: A1 PASS, A3 PASS, R3 PASS; K3 passes on data (0 acked lost) but fails the spread criterion after the kill (50 / 34 / 16).
- Result docs: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/W8-acceptance.md` (results) and `W8-plan.md` (design and acceptance criteria).

## What it tests and the pass bars
From `W8-acceptance.md` §5 and `W8-plan.md` §4:
- **A1** STT x1, no failure (control). One consumer per session; no churn (0 resumes, 0 errors, 0 close-1013s, 0 duplicate finals). Latency is not a bar (x1 is over the E-1 knee).
- **A3** STT x3, no failure. Never two consumers per session; spread within +-20 % per pod; no duplicate finals (#53); no 1013 churn; W2g audio PTTL <= ~170 s; W9 working set back near baseline; A6 no "Failed to recover" churn.
- **K3** STT x3, busiest STT pod force-killed at +45 s (trimming off, 100 s audio). 0 acked frames lost; sessions resume, not abandoned (#71); no duplicate finals; never two active consumers; spread within +-20 % after the kill.
- **R3** the same with a graceful pod delete at +45 s.
- **#79 capture** (`err79.sh`, not in this folder): why Valkey `errorstat_ERR` rises under load.
- Plan-level lab acceptance (`W8-plan.md` §4): E-2 at N=100, x3 p50 <= 1.5x the x1 p50; 0 lost; never more than 1 active consumer; per-pod sessions within +-20 %; 0 `session_claimed` without a kill.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `w8-acc.sh` | The chain. Per run: set `stt.streaming.audioTrimIntervalS`, scale STT to R with a rollout restart and wait for R ready pods and R live addrs, `quiet.sh` gate, wait for Redis < 200 MB, record start line, `w8-setup.sh`, STT working set, `w8-idle.sh`, start `w8-sampler.sh`, run `e4-run.sh`, stop sampler, collect Redis errorstats, STT/gateway log counts, Prometheus quantiles (`hope-prom.py`) and max audio PTTL. Ends with trim 30 and STT x1 (`W8-ACC-DONE`) | `usage: w8-acc.sh [runs...]` (default `A1 A3 K3 R3`). Fixed in script: N=100, HOLD=240, A1/A3 trim 30 s + 200 s audio, K3/R3 trim 0 + 100 s audio + 1 kill at +45 s. Calls `/root/gx.sh`, `/root/quiet.sh`, `/root/e4-run.sh` (`w7/e4/e4-run.sh`, with `KILL_TARGET AGENT=lab-realtime-transcription-vllm AUDIO=speech/speech-0.wav PROBE=e4-probe-w2d.mjs PROBE_ARGS=--log-finals HOLD`), `/root/w8-setup.sh`, `/root/w8-idle.sh`, `/root/w8-sampler.sh`, `/root/hope-prom.py`; psql into `hope-postgres-0` for the trim setting | pve-node1 (as a systemd unit); sub-commands run in lab-srv-1 (VM 610) and lab-srv-2 (VM 611) through `gx.sh` |
| `w8-setup.sh` | Read-only record of one run's setup: images, placement, HPA, STT env/resources, Valkey config and resources, global settings `stt%` | none; writes stdout (`setup.txt`). `KUBECONFIG=/etc/rancher/k3s/k3s.yaml`, namespace `hope-v2` | lab-srv-1 (VM 610) |
| `w8-idle.sh` | 10 s idle Valkey baseline before the window (commandstats rates, ops/s, net, clients, retained per-session keys; caveat #77). Read-only | none; stdout (`idle-baseline.txt`) | lab-srv-1 (VM 610) |
| `w8-sampler.sh` | Redis sampler, one kubectl exec into `hope-redis-0`: every 10 s `W` worker heartbeat/active sessions, `C` XINFO CONSUMERS per audio stream, `M` memory/ops/clients/errors; every 60 s `L` latency, `S` slowlog length, `K` key counts, `P` stream xlen/pttl | `usage: w8-sampler.sh <out-file> <seconds>`; started by `w8-acc.sh` as `systemd-run --unit=w8samp` | lab-srv-2 (VM 611) |
| `w8-analyse.py` | One table row per run directory: spread per pod, consumers (>= 2 active / registered), duplicate and late finals, acked missing/duplicates | `usage: w8-analyse.py <dir> <run> [...]`, e.g. `python3 w8-analyse.py /root/e4 w8-a1 w8-a3 w8-k3 w8-r3`; reads `probe.json`, `verify.json`, `sampler.log`, `stt-logcounts.txt`, `events.log` | lab-srv-1 or a dev machine (after the pull) |

Shared helpers outside this folder: `w7/e4/e4-run.sh`, `w7/hope-prom.py`, `w7/quiet.sh`, `w7/err79.sh` (the #79 capture, deployment `af773b1`), `bootstrap/pve/gx.sh`, `bootstrap/pve/push.sh`. The probe `e4-probe-w2d.mjs` is built from `w7/e4-probe/`.

## How to run
1. Push the scripts to pve-node1 `/root` and VM 610/611 as the doc records (`push.sh <vmid> <dest> < file`, never two at once): `w8-acc.sh`, `e4-run.sh`, `w8-setup.sh`, `quiet.sh`, `w8-idle.sh` on pve-node1; `w8-sampler.sh` on lab-srv-2 (611). Approval: none recorded for the push.
2. Gate: `pvesm status`, `local-lvm` < 86.5 % (the run started at 84.9 %); `w8-acc.sh` runs `quiet.sh` per run (stop >= 88 %).
3. Start as a systemd unit on pve-node1: `systemd-run --unit <name> /root/w8-acc.sh [A1 A3 K3 R3]` (the doc records `/root/w8-acc.sh` as a unit; A1/A3 and K3/R3 were two chains, logs `w8-acc-A1A3.log`, `w8-acc-K3R3.log`). Approval: lab session; the doc records no separate approval.
4. Wait: about 6 min per run (A1 03:55:39 to 04:02:00 UTC). Do not start a second run while the sampler unit `w8samp` is active.
5. #79 capture afterwards: `err79.sh` (N=20, 120 s, STT x1).
6. Analyse: `python3 w8-analyse.py /root/e4 w8-a1 w8-a3 w8-k3 w8-r3`.
7. Pull `/root/e4/w8-*` to a dev machine, run gitleaks, store as `W8-raw/b1754-sha-3e4ed6f2/<run>/`.

## Outputs and where results land
- Host (pve-node1): `/root/e4/w8-<run>/` with `setup.txt`, `events.log`, `idle-baseline.txt`, `sampler.log`, `probe.json`, `verify.json`, `verify.err`, `prom.txt`, `stt-logcounts.txt`, `stt-memory.txt`, `etcd.txt`, `local-lvm.txt`, `resources/` (K3/R3 add `redis-errors.txt`).
- lab-srv-1: `/root/w8-logs/<run>/` (full STT and gateway logs, not in git); lab-srv-2: `/root/w8-sampler-<run>.log`.
- hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/W8-acceptance.md`, `W8-plan.md`; raw in `results/W8-raw/b1754-sha-3e4ed6f2/` (valid) and `W8-raw/sha-c2f6c579/` (first passes, invalid).

## Cleanup and restore
- End of `w8-acc.sh`: trim set back to 30 (`trim 30`), STT scaled to 1 (`scale 1`; the HPA patched min=max=R each run, so it is pinned 1/1). `W8-ACC-DONE` marks it.
- The sampler stops itself (`systemctl stop w8samp`).
- Manual: lab prune and `fstrim /` and `/data` on 620-623 after each run(lab-wide rule). Restoring the HPA to its pre-W8 min/max: not recorded.

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| first passes, `sha-c2f6c579` | 2026-11-22 | invalid | orphan re-claims (#74), Redis full (#75/#76); 1395 close-1013s, 48 duplicate finals in A3 |
| A1 | 2026-11-22 03:55:39-04:02:00 | PASS | STT x1 control; Redis peak 300 MB, 0 errors |
| A3 | 2026-11-22 04:23:42-04:29:47 | PASS | spread 34/34/32; 0 duplicate finals; W9 only partial |
| K3 | 2026-11-22 04:52:32-04:57:38 | data PASS, spread FAIL | force kill at 04:53:20; 0 of 125 011 acked lost; spread 50/34/16 (F-W8-8) |
| R3 | 2026-11-22 05:04:26-05:09:35 | PASS | graceful delete at 05:05:14; 0 of 125 022 acked lost; spread 33/33/34 |
| #79 capture | 2026-11-22 05:13:38-05:19:27 | informational | `errorstat_ERR` not from scripts (F-W8-4) |

## Known script bugs and deviations
- D-1: the first A1 ran with trimming off and filled Valkey (512 MB `noeviction`); fixed in the script: A1/A3 use trim 30 and 200 s, K3/R3 trim 0 and 100 s.
- D-2: the sampler had no per-pod active-session spread in the A1/A3 first pass; fixed 2026-11-22 (`W` lines).
- D-3: the settled check counted a dead pod's `addrs` entry (#78) and waited 10 min; fixed from K3: an entry counts only if its `stt:worker:<id>` key is live.
- D-4: A1/A3 verifier "missing" counts (173 713 / 205 452) are meaningless with trimming on; by design (K3/R3 do the 0-acked-lost check).
- D-5: stored `probe.json` was fetched during the probe's hold, so `w8-analyse.py` shows `unfinished` 100 (caveat #84); `probe-final.json` shows 0. Not fixed.
- D-6: K3/R3 killed at +47 s, not +45 s (scheduling). LATENCY not captured in the runs (`latency-monitor-threshold` 0); set to 10 ms afterwards.
- D-7: `LOG_LEVEL=debug` on hope-api did not take effect in the #79 capture (level comes from the `logLevel` GlobalSetting); override removed.
- D-8: the OrbStack tunnel restarted about 04:00 UTC during A1; the run lives on pve-node1 and lab-srv-2, no sampler gaps.
