# E-9 STT — hope-stt autoscaling on real ASR (vLLM on 2 GPUs)

## Summary
- Tests AC-7's STT half on the lab (Profile S, CPU-only hope-stt pods, real ASR on lab-gpu-1/2): hope-stt scales 2 to 4 on the slots/latency signal and a scale-down drains a pod under live sessions (preStop hand-off at an utterance boundary).
- Verdict: e9stt scale-up PASS but the drain was NOT TESTED (the `Value`/max-p95 latency trigger pinned 4 pods); e9stt2 drain retest on the step-up latency trigger PASS for one drain (5 sessions, 0 gaps, 0 duplicates), stopped early by the disk guard before the second drain.
- Result docs: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-9-stt-autoscale.md` (sections 1-8) and `.../E-9-stt-plan.md` (the approved plan). The gated-trigger checks are in `../e9g/README.md`.

## What it tests and the pass bars
- Plan (E-9-stt-plan.md): hope-stt scales out on the session/latency signal, and scale-down never cuts a live session. Capacity is fixed by the 2 vLLM pools, so it tests the scaling mechanics and the drain, not added ASR capacity.
- Load: peak 48 live sessions, under the fleet cap `stt.capacity.maxStreams` 56 set for the run. `e9stt`: g1 16 x 3 600 s at T0, g2 16 x 2 400 s at +300, g3 16 x 1 200 s at +600. `e9stt2`: gA 32 x 1 800 s at T0, then (once 4/4 Ready, at most +600 s) gL 16 x 3 600 s.
- ScaledObject (lab test parameters): min 2 / max 4, fallback 2; `stt-slots` AverageValue 12 per pod; `stt-latency` 1.0 s (Value, `e9stt-keda.yaml`; step-up form with AverageValue "1", `e9stt2-keda.yaml`); scaleUp window 0, 1 pod per 60 s; scaleDown window 600 s (shipped 1 800 s), 1 pod per 900 s.
- Stop rules: local-lvm >= 88 % or Valkey >= 70 % of maxmemory; `e9stt2` also InferenceAtCapacityCeiling from step-down + 600 s.
- Pass for the drain (e9stt2 header): a pod drains with sessions on it, every session resumes or continues, 0 gaps, 0 duplicates.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e9stt-chain.sh` | first run: saves hope-stt deploy and CPU HPA, nvidia-smi on 624/625, sets `stt.capacity.maxStreams` 56 (`/root/e10-setting.py`), one JSON patch (drop `STT_SYNTHETIC_ASR`, widen affinity to lab-cpu-1..4), deletes CPU HPA, applies `e9stt-keda.yaml`, baseline 300 s, three probe groups, fstrim every 600 s, stop rules, waits for spec 2, collects, restores everything (synthetic engine, affinity, HPA 2/2, cap 0) | env `RUN` (`e9stt`) `WAIT_S` (3600); `TRIM_EVERY` fixed 600; probe `e4-probe-e9.mjs`, agent `lab-realtime-transcription-vllm`, audio `speech/speech-0.wav`; calls `/root/e9stt-sampler.sh`, `/root/e10-setting.py` (`w7/e10/e10-setting.py`), `/root/quiet.sh` (`LVM_ONLY=1`), `gx.sh` 610/630/624/625; log `/root/e9stt-changes.log`; evidence `/root/e4/$RUN` | pve-node1 |
| `e9stt2-chain.sh` | drain retest: as `e9stt-chain.sh` with `e9stt2-keda.yaml`, STT image pre-pulled on lab-cpu-1..4, load gA then gL, ICC stop rule from step-down + 600 s, fstrim of 620-623 at start and of 610-612, 620-623, 630 every 600 s | env `RUN` (`e9stt2`) `WAIT_S` (3600); same helpers; log `/root/e9stt2-changes.log`; sampler `e9stt2-sampler.sh` | pve-node1 |
| `e9stt-keda.yaml` | Role, RoleBinding and ScaledObject `hope-stt` from `components/realtime-autoscaling/stt` (deployment 4a0c985) filled in like `examples/stt-gpu`; `stt-latency` is a Value on max p95 | applied by the chain (`kubectl apply`); annotations `whole-free-gpus "2"`, `model-load-approval "2026-11-24 owner (OD-W7-48)"` | lab-srv-1 (VM 610) |
| `e9stt2-keda.yaml` | as above but `stt-latency` is the w8c 4794699 step-up form: `(spec replicas + 1) * (max p95 > bool 1.0)`, AverageValue "1", so slots alone decide scale-down | applied by `e9stt2-chain.sh` | lab-srv-1 (VM 610) |
| `e9stt-sampler.sh` | every 5 s spec/ready, KEDA HPA current/desired and metrics, pods; every 15 s per-pod sessions, inference p95, vLLM running/waiting per pool, Valkey %; follows each hope-stt pod's warn/error and drain/hand-off/preStop/SIGTERM lines | `e9stt-sampler.sh <out> <seconds> <logdir>` | lab-srv-1 (VM 610) |
| `e9stt2-sampler.sh` | same, but log followers start only once the stt container is Ready (the first sampler's followers for the added pods captured nothing) | same args | lab-srv-1 (VM 610) |

Shared helpers: `w7/e10/e10-setting.py` (fleet cap), `w7/quiet.sh`, `w7/w9/realasr-wrap.sh` (not used by these two runs; the chains do their own engine switch), `bootstrap/pve/gx.sh`; the per-session audit `audit.py` is only in hope-v2 `E-9-raw/stt*/`.

## How to run
Host copies under `/root/` on pve-node1. Approvals: plan approved by the orchestrator 2026-11-24 (decisions 1-4 as proposed: slots 12 and window 600 s; affinity widened to lab-cpu-1..4; fleet cap 56 via the E-10 route; synthetic engine restored afterwards); real ASR on the GPUs OD-W7-48 (owner "yes").
1. Push `e9stt-keda.yaml`/`e9stt2-keda.yaml` and the sampler to lab-srv-1 with `/root/push.sh 610 <dest> < file`.
2. Gate: `LVM_ONLY=1 /root/quiet.sh` (local-lvm below 88 %; start gate 86.5 %); for `e9stt2` the STT image must be on lab-cpu-1..4 (it was).
3. Start: `/root/e9stt-chain.sh` (T0 14:30:12Z 2026-11-24) or `/root/e9stt2-chain.sh` (T0 00:56:15Z 2026-11-25); long chains run as `systemd-run --unit <name>`.
4. Wait for `E9STT-DONE` in the changes log; the chain restores by itself.
5. Pull `/root/e4/e9stt*`, run the per-session audit, gitleaks, then `E-9-raw/stt`, `E-9-raw/stt2`.
6. SILO cleanup needs the owner's word.

## Outputs and where results land
- Host: `/root/e4/e9stt/` and `/root/e4/e9stt2/` (sampler, probe logs and json, events, HPA/ScaledObject, `gpu-before.txt`, `gpu-after.txt`, `run.log`, STT follow-logs), `/root/e9stt-changes.log`, `/root/e9stt2-changes.log`, saved objects `/root/e9stt-deploy.saved.json`, `/root/e9stt-hpa.saved.json`.
- hope-v2 result docs: `results/E-9-stt-autoscale.md`, `results/E-9-stt-plan.md`.
- hope-v2 raw: `results/E-9-raw/stt/` (`run.tgz`, `session-audit.txt`, `audit.py`), `results/E-9-raw/stt2/` (`run.tgz`, `session-audit.txt`, `audit.py`, `drained-4nx4x.txt`).

## Cleanup and restore
- The chain restores at its end: ScaledObject and `keda-hpa-hope-stt` gone, CPU HPA `hope-stt` 2/2 back, `STT_SYNTHETIC_ASR` re-added, affinity back to lab-cpu-2/3, `stt.capacity.maxStreams` 0, GPUs unchanged (`gpu-before.txt` equals `gpu-after.txt`). Verified 2026-11-24 16:01Z and 2026-11-25 02:10Z.
- No EXIT trap: an aborted chain needs the same steps by hand from the saved JSON.
- SILO: 2026-11-24 14:24Z cleanup (E-9 r3b + E-16, before the STT run); 2026-11-25 05:21-05:27Z removal of 2026/11/24 (4 026 objects, 9.1 GiB, E-9 STT) and 2026/11/25 (3 687 objects, 7.6 GiB, E-9 drain retest) with the owner's word "Yes, delete them" / "Delete both prefixes".

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| e9stt | 2026-11-24 (T0 14:30:12) | scale-up PASS, drain NOT TESTED | 2 to 3 at +385 s, 3 to 4 at +444 s; pods Ready at +557 and +942 s; 4 to 3 at +4337 s and 3 to 2 at +5240 s at 0 sessions; 48/48 sessions, 0 gaps, 0 duplicates; 76 resumes after kube-vip VIP moves |
| e9stt2 | 2026-11-25 (T0 00:56:15) | PASS (one drain) | 4 to 3 at +2684 s drained pod 4nx4x with 5 sessions (0.5-1.3 s to next final); stopped at +3336 s by local-lvm 88 %; spurious 3 to 4 at 0 sessions at +3439 s; 4 to 2 in one step at +4117 s |

## Known script bugs and deviations
- D-1: `e9stt` latency trigger (`Value`, max p95) cannot scale down while p95 > (N-1)/N x target; added CPU pods do not lower ASR latency. Fixed by the step-up form in `e9stt2-keda.yaml` (w8c 4794699).
- D-2: `e9stt` follow-logs for the 2 added pods are empty (followers started before the container was Ready). Fixed in `e9stt2-sampler.sh`.
- D-3: the plan's InferenceAtCapacityCeiling stop rule was not implemented in `e9stt-chain.sh` (only Valkey and local-lvm); in `e9stt2` it applies from step-down + 600 s because it fires at >= 32 live sessions on these pools (deviation stated in the result doc).
- D-4: `e9stt` pods 3 and 4 were Ready minutes late because the STT image was not on lab-cpu-1/4; `e9stt2` pre-pulls it.
- D-5: concurrent load on the host (pipelines 1780 and 1782 on VM 411) coincided with kube-vip lease losses and VIP moves (3 waves of 1006 in e9stt; 1 in e9stt2); the clients resumed. Not a script bug; recorded as a lab finding.
- D-6: `e9stt2` was stopped by the disk guard at +3336 s, so the gL sessions did not finish (no finalize audit) and the second drain (3 to 2) was not observed under load.
- D-7: the step-up trigger added one pod at 0 sessions after a mass stop (2 m `rate()` window); addressed by the gated trigger checked in `../e9g/`.
- D-8: slots 12 per pod and window 600 s are test parameters (shipped: sized from the knee, 1 800 s).
