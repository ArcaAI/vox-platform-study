# E-7 — vLLM GPU failover (pod kill, GPU node loss) and CPU node loss under live sessions

## Summary
- Tests (a) a vLLM ASR pod kill and a GPU node power-off under 48 real-ASR streams, and (b) a CPU node (lab-cpu-4) power-off under 48 live sessions.
- Verdict: GPU pod kill PASS (0 failed inferences); GPU node loss drops finals through the stale-endpoint window: 64 (before D2), 53 (1756), 14 (1757), 12 (1760, accepted residual 2.5 %). CPU half PASS on synthetic ASR (§12) and on real ASR (§13), both 0 acked frames lost, 0 duplicate finals.
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-7-vllm-gpu-failover.md`.
- The GPU-half driver `e1-failover.sh` lives in `w7/e1/` (not in this folder).

## What it tests and the pass bars
- GPU half (driver `w7/e1/e1-failover.sh`, `e7r-chain.sh`): N = 48 streams x 300 s, STT x1, vLLM gpu0 (lab-gpu-1, VM 624) + gpu1 (lab-gpu-2) behind Service `hope-vllm-asr`; failure at load-start +90 s (pod delete, or `qm stop 624`, `qm start` 60 s later). Bar for the repeats (e7r-chain header): 0 dropped utterances on a GPU node loss; sessions survive (0 lost); failures limited to the stale-endpoint window; GPU node and vLLM back. Later orchestrator bars: ReadTimeout failures about 0; ConnectTimeout within 5-20 (1760).
- CPU half (`e7c-chain.sh node`): 48 x 180 s + 240 s hold, hope-api x2 and hope-stt x2 pinned to lab-cpu-2/4, `qm stop 623` (lab-cpu-4) at +90 s, `qm start` 60 s later; text load C = 2. Pass: 0 acked frames lost, 0 duplicate finals, all sessions resume, STT survivor claims the orphans; E-18 section 17 bar for resume p95 is 25 s.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e7c-chain.sh` | CPU half chain = `e18n4-chain.sh` (2bec0212) plus watcher `e7-watch.sh` and `LMS_END`; pins api/STT x2 to lab-cpu-2/4 (`/root/e18/pin.json`), trim 0 (gated, per-pod apply check polling up to 180 s), LM Studio, text load, gateway scraper, probe, `qm stop 623`, collects logs/Prometheus/Traefik log, then trim 30, unpin, LM Studio restored | args: runs (`gw stt node`; E-7 used `node`); env `N` (48) `DUR` (180) `HOLD` (240) `TEXT_C` (2) `PROBE` (`e4-probe-edc.mjs`; E-7 used `e4-probe-e9.mjs`) `TAG` `LMS` (1) `LMS_END` (1) `TEXT_BACKOFF` (5); calls `/root/e4-run.sh` (`NODE_VMID=623 DOWN_S=60`), `/root/quiet.sh`, `/root/lms-textload.sh`, `/root/gwscrape.sh`, `/root/hope-prom.py`, `/root/hope-prom-range.py`, `/root/gxfetch.sh`, `/root/w8-setup.sh`, `/root/w8-sampler.sh`, `/root/e7-watch.sh`, `gx.sh` | pve-node1 |
| `e7-watch.sh` | CPU watcher: every 5 s ready/desired per deployment (api, stt, text, nlp, tts, harness, mlflow, guardrail, lmstudio, vllm gpu0/1, stt-batch-temporal), qdrant sts, endpoints ready per service, NotReady nodes | `e7-watch.sh <out> <seconds>`; KUBECONFIG `/etc/rancher/k3s/k3s.yaml` | lab-srv-2 (VM 611; run off lab-srv-1 because of #58) |
| `e7r-chain.sh` | GPU repeat chain (builds 1756, 1757, 1760): hpa hope-stt 1/1, STT x1, waits Redis < 200 MB, `E1_CLEAN=0 MODE=vm VMID=624 DOWN_S=60 /root/e1-failover.sh <name> 48 300 90`, saves STT log and counts (drops, `read_timeout_retry`, retries), `nvidia-smi` on lab-gpu-1, vLLM gpu0 Ready check | arg 1: run name (default `e7r-gpu-vm`; E-7 used `e7d3-gpu-vm`, `e7d3b-gpu-vm`); calls `w7/e1/e1-failover.sh`, `gx.sh` | pve-node1 |
| `e7r-restore.sh` | restore after the aborted real-ASR attempt: copy of the `e7c-chain.sh` functions then `trim 30; unpin` | same env as `e7c-chain.sh`; needs `/root/e18/pin.json`, `unpin.json` | pve-node1 |
| `silo-e7-rm.sh` | SILO cleanup of the E-7 CPU run: removes session dirs with prefix `01a211e0-` under `hope-recordings-arcaai/2026/11/25/streams/` (by session id only), prints counts and bucket size | no args; uses `mc` inside `hope-silo-0` with the pod's own root env (no value copied); the prefix and date are hard-coded | lab-srv-1 (VM 610) |

Shared helpers: `w7/e1/e1-failover.sh`, `w7/e4/e4-run.sh`, `w7/quiet.sh`, `w7/lvmguard.sh`, `w7/silo-clean.sh`, `w7/w9/realasr-wrap.sh` (real ASR wrapper), `w7/e18/{pin.json,unpin.json,gwscrape.sh,gxfetch.sh,hope-prom-range.py,lms-textload2.sh}`, `w7/hope-prom.py`, `w7/deploy-build.sh`, `bootstrap/pve/gx.sh`.

## How to run
Host copies are under `/root/` on pve-node1 (names unchanged). Approvals: the lab session's own word; `qm stop/start` on VM 623/624 is inside the approved 610-630 range.
1. Push scripts: `/root/push.sh 611 /root/e7-watch.sh < e7-watch.sh` (watcher to lab-srv-2); the chains stay on pve-node1.
2. Disk gate: `pvesm status` local-lvm below 86.5 % (`lvmguard.sh` runs alongside on later runs); Redis below 200 MB (the chains wait for it).
3. GPU half, as the result doc records it: `w7/e1/e1-failover.sh <run> 48 300 90` with `MODE=pod TARGET=gpu0` (run `e1-fo-pod`) or `MODE=vm VMID=624 DOWN_S=60` (run `e7-gpu-vm`). Repeats on a new build: deploy it with `w7/deploy-build.sh sha-<tag>` (approval: the user's word), then `/root/e7r-chain.sh e7d3-gpu-vm` (build 1757) or `e7d3b-gpu-vm` (build 1760).
4. CPU half, synthetic ASR: `systemd-run --unit=e7cpu --setenv=TAG=-e7cpu --setenv=PROBE=e4-probe-e9.mjs --setenv=LMS=1 --setenv=LMS_END=1 /root/e7c-chain.sh node`.
5. CPU half, real ASR (repeat): `systemd-run --unit=e7r2 … realasr-wrap.sh e7r2 /root/e7c-chain.sh node` (wrapper removes `STT_SYNTHETIC_ASR`, restores it on EXIT, checks the vLLM request count; its own `TAG` overrides the env, so the run dir is `e18-nodee7r2`).
6. Wait for the chain log (`E7R-DONE` for e7r-chain; `/root/e18-changes.log` for e7c-chain); pull run dirs from `/root/e1/<run>` and `/root/e4/e18-node*` to a dev machine, gitleaks, then `E-7-raw`.
7. SILO cleanup of the run's session dirs needs the owner's word (`silo-e7-rm.sh` or `silo-clean.sh`).

## Outputs and where results land
- Host: GPU runs `/root/e1/<run>/` (`events.log`, `watch.txt`, `driver.txt`, `report.json`, `prom.txt`, `stt-<run>.log.gz`, `etcd.txt`, `local-lvm.txt`, `resources/`); STT log copies `/root/w8-logs/<run>/` on lab-srv-1; CPU runs `/root/e4/e18-node<TAG>/` plus `/root/e18-changes.log`.
- hope-v2 result doc: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-7-vllm-gpu-failover.md`.
- hope-v2 raw: `results/E-7-raw/{e1-fo-pod,e7-gpu-vm,e7r-gpu-vm-b1756,e7d3-gpu-vm-b1757,e7d3b-gpu-vm-b1760}/`, `results/E-7-raw/e7-cpu-b6dee185f.tgz`, `results/E-7-raw/e7-cpu-real-6dee185f.tgz`.

## Cleanup and restore
- `e7c-chain.sh` end: `trim 30`, `unpin` (api 1/1 hpa, STT 2/2), LM Studio to `LMS_END`; `e7r-chain.sh` leaves hpa hope-stt 1/1 (STT x1 for the run). The GPU node comes back by the script's own `qm start` after `DOWN_S`.
- `e7c-chain.sh` has no EXIT trap: an abort leaves trim 0 and the pin. Manual: `e7r-restore.sh` (used 13:11-13:18Z on 2026-11-25).
- Real-ASR runs: `realasr-wrap.sh` re-adds `STT_SYNTHETIC_ASR` on EXIT (14:37:15Z).
- SILO: E-7 CPU synthetic run removed 2026-11-25 09:09:44Z (48 dirs, 523 objects, 576 MiB, approval "Yes, delete them"); e7r2 removed 14:44:20Z (48 dirs, 524 objects, 599.0 MiB, standing rule); build-1760 run 48 sessions, 687 objects, 1.1 GiB at 18:05 UTC 2026-11-22 via `silo-clean.sh`.

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| e1-fo-pod | 2026-11-21 | PASS | pod kill: 0 failed inferences, replacement Ready 96 s, spread +7 % |
| e7-gpu-vm | 2026-11-21 (qm stop 15:04:21) | FAIL | 64 finals dropped (55 ConnectTimeout, 9 ReadTimeout), EOU p50/p95 26.4 / 55.4 s, dead endpoint ready 48 s |
| e7r-gpu-vm (build 1756, D2) | 2026-11-22 (qm stop 10:50:44) | FAIL | 53 finals lost (38 ConnectTimeout, 15 ReadTimeout), recovery 163 s |
| e7d3-gpu-vm (build 1757, D3) | 2026-11-22 (13:02:58) | FAIL (band exceeded) | 14 lost (11 ConnectTimeout, 3 WriteTimeout); ReadTimeout fixed; recovery 210 s |
| e7d3b-gpu-vm (build 1760, D3b) | 2026-11-22 (17:54:25) | PASS | 12 lost, all ConnectTimeout, 2.5 % of window; 9/9 ReadTimeout retries recovered; D3b WriteTimeout path not exercised |
| e7cpu (synthetic ASR) | 2026-11-25 (qm stop 623 at 08:45:34.7) | PASS | 24/24 resumed at first attempt; resume p50/p95/max 14.6 / 22.0 / 31.2 s; acked_missing 0 / 108 053; vLLM 0 requests |
| e7r (real ASR, first attempt) | 2026-11-25 12:55-13:08:49 | ABORTED | trim apply check failed on pod w92k6 (lab-cpu-4) before any load |
| e7r2 (real ASR) | 2026-11-25 (kill-1 14:22:16.3) | PASS | 48/48 finished; resume p50/p95/max 7.4 / 7.6 / 8.1 s from scripted stop; acked_missing 0 / 108 050; 0 duplicate finals; lab-cpu-4 had hung about 18 s before the stop |

## Known script bugs and deviations
- D-1: `e1-failover.sh` printed `recovery_s` 6 s for the VM case (wrong: counted two ready endpoints while the dead one stayed ready 48 s). Affected `e7-gpu-vm`. Fixed in deployment `w7/e1/e1-failover.sh`; replay gives 6 s / 96 s and 48 s / 165 s.
- D-2: watcher `pods=` column empty (awk quoting bug); endpoints column carries the timeline. Affected `e1-fo-pod`, `e7-gpu-vm`. Not recorded as fixed.
- D-3: `e7r-chain.sh` log save failed (`$P` trailing space, ambiguous redirect) on build 1756; STT log saved afterwards from the same pod. Fixed in deployment commit 4c44d78.
- D-4: SILO full during `e1-fo-pod` and `e7-gpu-vm` (caveat #65): STT recording uploads failed. Freed afterwards.
- D-5: VM 200 resources (GPU host, stopped while GPUs are lent) not captured on any GPU run.
- D-6: the CPU synthetic run `e7cpu` ran on `STT_SYNTHETIC_ASR` (vLLM 0 requests) because the E-9 STT chains restore it after each real-ASR run; found after the run at 09:04Z. The STT-to-vLLM path under node loss was not covered; closed by `e7r2`.
- D-7: `e7c-chain.sh` trim apply check was a fixed 20 s; pod w92k6 had no applied line, chain exited with no restore trap (`e7r` abort 13:08:49Z). Fixed by the 180 s per-pod poll (deployment 06e0656).
- D-8: `realasr-wrap.sh` sets its own `TAG`, which overrode `--setenv=TAG=-e7cpu-real`; run dir is `e18-nodee7r2`.
- D-9: `e7r2` was affected by a lab defect: lab-cpu-4 soft lockups (78 lines, 22-54 s); the node hung about 18 s before the scripted stop, so resume numbers are not comparable with the clean power-off. Cause unknown; not fixed.
- D-10: watcher cadence 5 s: endpoint-removal times are "<= +56 s"; node first-post-stop sample at +49 s.
- D-11: `silo-e7-rm.sh` hard-codes the date `2026/11/25` and session prefix `01a211e0-`; reuse needs both edited.
