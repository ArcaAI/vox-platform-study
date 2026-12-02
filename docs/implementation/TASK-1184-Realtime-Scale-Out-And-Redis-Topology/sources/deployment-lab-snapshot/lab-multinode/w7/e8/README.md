# E-8 — network partition gateway to Valkey

## Summary
- Tests one of two gateway pods partitioned from Valkey (Chaos Mesh `NetworkChaos`, 30 s / 2 min / 5 min) under 20 live sessions: explicit shed, bounded memory, readiness, recovery without audio loss.
- Verdict: r1 FAIL (readiness gap: partitioned gateway stayed Ready), r2 FAIL (victim finalized shed sessions at grace expiry), r3 PASS (0 frames lost), r4 PASS on real ASR (hand-over 6.8 s after heal; r3 had 96 s).
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-8-partition.md`.

## What it tests and the pass bars
- AC-6 (e8-chain header): while Redis stalls the gateway keeps receiving audio, its memory stays bounded, and a session sheds explicitly (close code plus client replay), never silently. Plus the E-19 section 5.3 readiness gap.
- Per run D in (30, 120, 300) s: hope-api x2 (hpa 2/2), VICTIM = one gateway pod by name. Main probe N = 20 sessions x (60 + D + 120) s of `speech-0.wav`, hold 60 s; partition at +60 s; mid-window probe N = 6 x 20 s (hold 10) started D/2 into the partition. Production trim (30 s), so the verdict is client-side (sent = acked, finals holes).
- Checks (result doc sections 1-11): shed 1013 within about 7 s; victim memory flat; victim leaves the EndpointSlice quickly (OD-W7-45 checks); all shed sessions resume; 0 unacked frames; no finalize by the victim at grace expiry; mid-window creates complete.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e8-chain.sh` | chain used for r1, r2, r3: hpa 2/2, per D starts the sampler, the main probe via `/root/e4-run.sh` (`KILL_TARGET=none`), applies the NetworkChaos at +60 s, starts the mid probe at +D/2, deletes the chaos, collects probe json, gateway warn summaries, log line counts, victim readiness lines and events, then hpa 1/1 | args: D list (default `30 120 300`); env `N` (20) `SFX` (run-name suffix, e.g. `r2`, `r3`); probe `e4-probe-e9.mjs --log-all`; calls `/root/e4-run.sh`, `/root/quiet.sh` (`LVM_ONLY=1`), `/root/push.sh`, `/root/e8-sampler.sh`, `gx.sh` 610 and 630; log `/root/e8-changes.log`; run dir `/root/e4/e8<SFX>-d<D>` | pve-node1 |
| `e8r4-chain.sh` | r4 chain = `e8-chain.sh` (d91259ef) plus the victim's full log saved (`/root/<NAME>-victim-full.log.gz`, fetched by `/root/gxfetch.sh`) before the hpa restore | same args/env as `e8-chain.sh`; r4 used `SFX=r4 e8r4-chain.sh 120` under `realasr-wrap.sh e8r4` | pve-node1 |
| `e8-sampler.sh` | every 2 s: each hope-api pod's Ready condition and cgroup `memory.current` (kubectl exec, works for a partitioned pod), Valkey used_memory and connected_clients, and the hope-api EndpointSlice (ready/serving per pod; added for r2) | `e8-sampler.sh <out> <seconds>`; KUBECONFIG `/etc/rancher/k3s/k3s.yaml`; started by the chain as unit `e8samp` | lab-srv-1 (VM 610) |

Shared helpers: `w7/e4/e4-run.sh`, `w7/quiet.sh`, `w7/w9/realasr-wrap.sh`, `w7/e18/gxfetch.sh`, `w7/silo-clean.sh`, `w7/e5/e5-rows-delete.py`, `bootstrap/pve/gx.sh`.

## How to run
Host copies under `/root/` on pve-node1 (names unchanged).
1. Push `e8-sampler.sh` to lab-srv-1: `/root/push.sh 610 /root/e8-sampler.sh < e8-sampler.sh`. Approval: lab session only.
2. Disk gate: local-lvm below 86.5 % (`quiet.sh` with `LVM_ONLY=1` runs inside the chain). Chaos Mesh must be installed (the chain applies a `NetworkChaos` in `hope-v2`).
3. r1: `/root/e8-chain.sh 30 120 300` (17:40-18:07Z).
4. r2: `SFX=r2 /root/e8-chain.sh 120`; then hope-api readinessProbe was patched by hand to period 2 s, failureThreshold 1, and `SFX=r2p /root/e8-chain.sh 300` (approval: orchestrator; LAB-DRIFT 2026-11-24 06:10:02Z).
5. r3: `SFX=r3 /root/e8-chain.sh 120 300` (new api build sha-54856e4a deployed by `deploy-build.sh`).
6. r4: `/root/realasr-wrap.sh e8r4 /root/e8r4-chain.sh 120` with `SFX=r4`.
7. Wait for `E8-DONE` in `/root/e8-changes.log`; pull `/root/e4/e8*-d*` to a dev machine, gitleaks, then `E-8-raw`.
8. SILO and test-row cleanup need the owner's word (see Cleanup).

## Outputs and where results land
- Host: `/root/e4/e8<SFX>-d<D>/` (`setup.txt`, `chaos.yaml`, `chaos-start.txt`, `sampler.txt`, both probes' `probe.json.gz` and logs, `gateway-warn-summary.txt`, `gateway-log-lines.txt`, `victim-readiness-lines.txt`, `victim-events.txt`, `pods-before/after.txt`, r4: `victim-full.log.gz`), `/root/e8-changes.log`.
- hope-v2 result doc: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-8-partition.md`.
- hope-v2 raw: `results/E-8-raw/{d30,d120,d300,r2,r3,r4}/run.tgz` (r3 also `e8r3-d120-victim-full.log.gz`), `results/E-8-raw/e8-silo-clean.out`, `results/E-8-raw/e5d-rows-delete.out`.

## Cleanup and restore
- Chain end: NetworkChaos deleted per run (Chaos Mesh also recovers it by `duration`); hpa hope-api back to 1/1. No EXIT trap.
- Manual: the r2 hand patch of the readiness probe (2 s x 1) stays until the deployment fix (w8c 4f53c76) is merged into the lab overlay; a full hope-s apply reverts it.
- r4: `STT_SYNTHETIC_ASR` re-added by the wrapper (10:56:21Z, verified).
- SILO / rows (owner "Yes, delete both", 2026-11-24): all 145 sessions under `2026/11/23/streams/` (68 were E-8) removed with `silo-clean.sh` at 01:24Z, 2 480 objects (4.2 GiB); the 476 `e5d_*` rows soft-deleted by `e5-rows-delete.py` with `ALLOW=e5d_` (476 of 476 answered 200). r4 recordings (331 objects, 492.6 MiB) deleted 2026-11-25 11:02:44Z (owner "Yes, delete them", `w9/silo-e8r4-rm.sh`).

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| r1 d30 | 2026-11-23 (cut 17:41:28.7) | partial | 10/10 shed sessions resumed; 3 of 6 mid-window creates timed out; victim Ready 11/11 samples |
| r1 d120 | 2026-11-23 (cut 17:47:50.3) | FAIL | 5 of 10 shed sessions could not resume (1 995 frames unacked); victim Ready 45/45 |
| r1 d300 | 2026-11-23 (cut 17:56:28.5) | FAIL | 5 of 10 failed (1 686 frames unacked); victim Ready 111/111; memory 497-501 MB flat |
| r2 d120 | 2026-11-24 (cut 05:45:23.6) | FAIL | sha-36b3fd0f; readiness 2 s x1 passes, 5 s x2 not; victim finalized at grace expiry, deleting 5 live sessions (10 416 frames) |
| r2p d300 | 2026-11-24 (cut 05:58:49.2) | FAIL | probe 2 s x 1; victim finalized 6 of 10 sessions (26 011 frames) |
| r3 d120 | 2026-11-24 (cut 06:40:57.7) | PASS | sha-54856e4a (e5ae92cfa); 0 unacked, 10/10 resumed; hand-over at +221 s (96 s after heal) |
| r3 d300 | 2026-11-24 (cut 06:48:57.4) | PASS | 0 unacked, 10/10 resumed; d300 victim full log lost (HPA restore removed the pod) |
| r4 d120 | 2026-11-25 (cut 10:46:43.7) | PASS | sha-6dee185f real ASR (vLLM +4 144); hand-over 6.8 s after heal; 20/20 + 6/6, 0 unacked |

## Known script bugs and deviations
- D-1: the `e8-chain.sh` header says 2026-11-24 but r1 ran on 2026-11-23 UTC (the doc corrected the dates; local time +07 had mislabelled them).
- D-2: r1 and r2 ran with the shipped readiness probe (5 s, failureThreshold 2) which only checks the shutdown flag (r1) or a PING with 3 failures (r2); r2 d300 used the hand-patched 2 s x 1 probe, so d120 and d300 of r2 differ by design.
- D-3: r2 destructive finalize by a pod that cannot verify ownership (api defect, not a script bug); fixed in e5ae92cfa, shown fixed in r3.
- D-4: r3 d300 victim log lost: the chain's HPA 1/1 restore removed the pod before a full log was taken. Fixed in `e8r4-chain.sh`.
- D-5: cut stamp is taken before `kubectl apply` of the NetworkChaos; measured offset 0.85-1.85 s for r2 d300 only.
- D-6: one victim pod and one repetition per duration in every run; r4 covered d120 only.
- D-7: r2 startup "Command timed out" x3 at 05:53:04Z (pod 87686) during the startup cache load: a boot-time cache miss, not a fault; no fix.
- D-8: `e8-sampler.sh` EndpointSlice column exists only from r2 (deployment 474c480).
