# LMS — LM Studio text-generation load (OD-W7-23 x2, OD-W7-24g x1)

## Summary
- Tests LM Studio as the text-generation tier: capacity knee and pod-restart failover with real-ASR load alongside (x1), and whether a second replica fits (x2).
- Verdict: x2 does not fit (node disk; starting LM Studio evicted the co-located vLLM ASR pod, ~11 min ASR outage) and was superseded by OD-W7-24g (separate ticket). x1: throughput saturates at 8-12 concurrent generations (~0.4 req/s shared with ASR, 0.83 req/s alone), cold start 99 s, text down until +118 s after a restart.
- Result docs: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/OD-W7-24g-lmstudio-x1.md`, `OD-W7-23-lmstudio-x2.md`.

## What it tests and the pass bars
- No numeric pass bar; the docs record measurements for the guide.
- **x1 capacity** (`OD-W7-24g` §4.1): steps C = 1, 2, 4, 8, 12, 16 concurrent generations, 90 s each, with 32 real-ASR streams sharing lab-gpu-1; per step latency, req/s, tokens/s, vLLM e2e p95 (gpu0 shared, gpu1 control), STT decode p95.
- **x1 failover** (§4.2): C = 8 for 420 s, `kubectl delete pod -l app=hope-lmstudio` at +60 s; time to first success and to full recovery.
- **x2** (OD-W7-23): fit on GPU sharing units, VRAM and node disk (60 GB GPU root); the attempt scaled LM Studio to 1 on lab-gpu-1 and was stopped at 15:28 UTC.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `lms-textload.sh` | Text-generation load driver: logs in as the lab bootstrap super admin, then C workers each send one `POST /api/v1/text-generations/generate` at a time for DUR s (ArcaAI tenant, 8 medical-topic prompts, temperature 0.7, non-streaming). One JSON line per request (start, latency, HTTP status, provider/model, tokens). A failed request backs off before the next. Prints a one-line summary (requests, ok, p50/p95, models, errors) | `usage: lms-textload.sh <out.jsonl> <concurrency> <duration-s> [max-tokens=160]`. Env: `BACKOFF_S` (default 5), `API_BASE` + `API_HOST` (go through Traefik, e.g. `http://10.10.1.65/api/v1` + `api.hope.invalid`, instead of a port-forward to one pod; E-18). Reads `/root/lab-secrets/values.env` (`BOOTSTRAP_SUPER_ADMIN_*`, never printed); otherwise port-forwards `svc/hope-api` to 18874 | lab-srv-1 (VM 610) |
| `lms-x1-run.sh` | Orchestrator for the x1 run: `LVM_ONLY=1 quiet.sh` gate; writes `steps.sh` and pushes it to VM 610 (`push.sh`); starts ASR load via `e1-run.sh <run>-asr <ASR_N> <total> 450` in the background; after ASR load-start +45 s starts the text steps as a systemd unit (`lmsx1-<run>`) on VM 610; failover phase kills the LM Studio pod at +FO_AT s; fetches `/root/lms-<run>` back as a tarball; per-step Prometheus windows (vLLM e2e p95 by instance, DCGM GPU util and FB used, STT decode p95) via `hope-prom.py` | `usage: lms-x1-run.sh <run> [ASR_N=32]`. Env: `STEPS="1 2 4 8 12 16"` `STEP_S=90` `FO_C=8` `FO_S=300` `FO_AT=60`. Calls `/root/quiet.sh`, `/root/gx.sh`, `/root/push.sh`, `/root/e1-run.sh` (`w7/e1/e1-run.sh`), `/root/lms-textload.sh`, `/root/hope-prom.py`. Output `/root/lms/<run>/` | pve-node1 (text driver on VM 610, ASR half via `e1-run.sh`) |

Shared helpers: `w7/e1/e1-run.sh`, `w7/hope-prom.py`, `w7/quiet.sh`, `bootstrap/pve/{gx,push}.sh`. The x2 manifest `lab-app/lmstudio-x2.yaml` (drafted, never applied) is outside this folder.

## How to run
1. Prerequisites (caveat #68): containerd `discard_unpacked_layers` on both GPU nodes; vLLM ephemeral-storage 1Gi request / 4Gi limit; no LM Studio limit (#69). Approval: GPU-node config changes were lab-session changes; per-step approval not recorded in the docs.
2. Push `lms-x1-run.sh` to pve-node1 and `lms-textload.sh` to VM 610 `/root/lms-textload.sh` (`push.sh`). Scale `hope-lmstudio` to 1 and wait Ready (99 s cold).
3. Gate: `pvesm status`, `local-lvm` < 86.5 % (the run script gates at 88 %).
4. Capacity + failover run: `/root/lms-x1-run.sh <run> [32]` on pve-node1 (`lmsx1`: default steps, then failover). Failover rerun used `FO_C=8 FO_S=420 FO_AT=60` with `BACKOFF_S=5` (`lmsfo2`). `base` (no ASR): text driver alone, C = 1 and 8 for 75 s each.
5. Wait for `text-end`, then ASR-DONE and `done` in `events.log`.
6. Pull `/root/lms/<run>/` and `/root/e1/<run>-asr/`, gitleaks, store in `LMS-raw/`.

## Outputs and where results land
- pve-node1: `/root/lms/<run>/` (`events.log`, `steps.txt`, `c<C>.jsonl`, `c<C>.txt`, `fo.jsonl`, `fo.txt`, `asr.log`, Prometheus step output); `/root/e1/<run>-asr/` (ASR half, `resources/`). VM 610: `/root/lms-<run>/`.
- hope-v2: `results/OD-W7-24g-lmstudio-x1.md`, `results/OD-W7-23-lmstudio-x2.md`; raw `results/LMS-raw/{base,lmsx1,lmsfo,lmsfo2}/` and `{lmsx1,lmsfo,lmsfo2}-asr/`. The x2 doc has no separate raw data (events quoted from `kubectl get events` and the k3s-agent journal).

## Cleanup and restore
- Failover phase deletes the LM Studio pod (the Deployment recreates it). The `steps.sh` unit and ASR half do their own clean (`e1-run.sh`: HPA pin, state, quiet gate, prom, resources).
- After x1: LM Studio x1 left running on lab-gpu-1 (ready for next experiments or scale to 0); vLLM x2 Ready; lab-gpu-1 disk 84 %; STT restarted once (#70).
- x2 attempt: LM Studio scaled to 0 at 15:28 UTC, failed pods deleted, `crictl rmi --prune` on lab-gpu-1 at 15:31 (90 % -> 72 %). Lab prune and `fstrim` after each run (lab-wide rule).

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| OD-W7-23 x2 attempt | 2026-11-21 15:16-15:31 | does not fit | lab-gpu-1 `DiskPressure` about 15:20; LM Studio and vLLM gpu0 evicted; ASR on that GPU down ~11 min |
| `lmsx1` | 2026-11-21 | capacity valid, failover phase discarded | capacity steps 1-16; failover phase hit the 150/min tenant throttle (97 k requests, no backoff); ASR side lost 25 sessions to an STT OOM at 4 Gi (#70) |
| `lmsfo` | 2026-11-21 | partly usable | failover rerun with 1 s backoff, still over the throttle; ASR 32/32, 0 lost |
| `lmsfo2` | 2026-11-21 | valid failover run | 5 s backoff, C = 8, 420 s, delete at +60 s; first success +118 s, full recovery +240 s |
| `base` | 2026-11-21 | valid | no ASR: C = 1 p50 4.1 s; C = 8 0.83 req/s, p50 9.7 s |
Exact clock times per run: not recorded (LAB-DRIFT starts 2026-11-24).

## Known script bugs and deviations
- D-1: `lms-textload.sh` retried failed requests with no backoff, so a failing upstream became a hot loop that hit the 150/min tenant throttle and hid the real failover (`lmsx1` failover phase, `lmsfo`). Fixed: `BACKOFF_S` (default 5; 8 workers x 1/5 s = 96/min). Run `lmsfo2` is the valid one.
- D-2: the port-forward mode pins one hope-api pod and dies with it; `API_BASE`/`API_HOST` added for E-18 (through Traefik).
- D-3: STT OOM at 4 Gi during the `lmsx1` ASR side (caveat #70) is an STT finding, not a script bug; later runs used shorter sessions.
- D-4: one run per condition; real clinical generations are longer than the 160-token invented prompts.
- Script identity at the time of the runs: `lms-x1-run.sh` sha f4edae4070ba, `lms-textload.sh` sha fd40b832 (per the x1 doc; the repo copies may differ).
