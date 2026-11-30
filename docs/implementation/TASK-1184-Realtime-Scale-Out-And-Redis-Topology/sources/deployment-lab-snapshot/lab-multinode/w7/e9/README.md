# E-9 — gateway autoscale up/down with KEDA (ramp 0 to 100 to 0 sessions)

## Summary
- Tests AC-7 on the gateway: load past the per-pod session target scales hope-api out (Profile M's KEDA ScaledObject applied by hand on the Profile S lab), and scale-down never cuts a live session (a removed pod drains with 1012 and the client resumes on a peer).
- Verdict: r1 stopped by the disk guard (not a verdict; reproduced the memory-trigger defect), r2 FAULT (Valkey OOM at 100 real-ASR sessions), r3 on synthetic STT drains PASS but 3 to 2 blocked by the memory trigger (fixed by a 1536Mi request, validated in r3b PASS).
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-9-autoscale.md`. The STT autoscaling runs are in `../e9stt/README.md` and `../e9g/README.md`.

## What it tests and the pass bars
- AC-7 (e9-chain header): load past the per-pod session target scales the gateway out on the session/latency signal; scale-down never cuts a live session.
- Lab ScaledObject (`e9-keda-shipped.yaml`): sessions threshold 20 per pod (a test parameter, not a sizing), worst-pod XADD p95 (Value 0.1 s), CPU 75 %, memory 80 %; min 2, max 4; up 2 pods per 60 s, no window; down window 1 800 s then 1 pod per 600 s; polling 15 s, cooldown 300 s.
- Load groups (`e4-probe-e9.mjs --log-all`, `speech-0.wav`, stagger 6 s): G1 30 x 6 420 s from +0; G2 20 x 3 720 s from +180 s; G3 50 x 1 200 s from +300 s; planned 100 by +10 min, 50 from +30 min, 30 from +67 min, 0 at +110 min. Expected 2 to 4 on the way up, 4 to 3 and 3 to 2 about 30 min after each drop.
- Validation bars: `e9-validate.sh` pass = spec replicas stay 2 for the whole idle window with the shipped memory trigger; `e9-r3b.sh` pass = HPA memory metric about 37 % and spec 3 to 2 by the end of the window.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e9-chain.sh` | main chain: optional phase 0 (shipped ScaledObject, no load, `P0_S` s), then ramp ScaledObject, three probe groups, samplers, fstrim every `TRIM_EVERY` s, wait for spec 2, collect, restore Profile S (ScaledObject deleted, saved CPU HPA hope-api re-applied; RBAC + NetworkPolicy stay) | env `P0_S` (180) `WAIT_S` (2700) `RUN` (`e9`) `SKIP_P0` (0) `TRIM_EVERY` (600) `AGENT` (`lab-realtime-transcription-vllm`) `AUDIO` (`speech/speech-0.wav`) `KEDA_FILE` (`e9-keda-ramp.yaml`) `MEM_REQ` (unset; r3 used `1Gi`); probe `e4-probe-e9.mjs`; calls `/root/e9-sampler.sh`, `/root/e9-mem-sampler.sh`, `/root/quiet.sh`, `/root/gx.sh`; evidence dir `/root/e4/$RUN`; log `/root/e9-changes.log` | pve-node1 |
| `e9-validate.sh` | validates the memory-trigger fix: CPU HPA deleted, request 1Gi, 2 replicas, shipped ScaledObject, sampled every 15 s for `OBS_S`, then restore (ScaledObject deleted, request 512Mi, saved HPA, PDB minAvailable 0 under field manager `lab-w7`) | env `OBS_S` (600); needs `/root/e9-keda-shipped.yaml` and `/root/e9-hpa-hope-api.saved.json`; output `/root/e4/e9/validate.txt` | pve-node1 |
| `e9-r3b.sh` | r3b: capacity check for 4 x 1536Mi, request 1536Mi x3, warm-up probe on the synthetic engine, idle, then ScaledObject `e9-keda-r3b.yaml`, observe, restore | env `WARM_N` (60) `WARM_S` (900) `IDLE_S` (180) `OBS_S` (1200); run dir `/root/e4/e9r3b`; starts `e9-sampler.sh` and `e9-mem-sampler.sh` as units `e9samp`, `e9mem` | pve-node1 |
| `e9-sampler.sh` | every 5 s deploy spec/ready, KEDA HPA current/desired and metrics, pods; every 15 s per-pod live sessions from the trigger's series; follows each gateway pod's warn/error and drain/close/resume lines into `<logdir>/<pod>.log` | `e9-sampler.sh <out> <seconds> <logdir>` | lab-srv-1 (VM 610) |
| `e9-mem-sampler.sh` | every 15 s per-pod gateway working set (metrics-server) and cpu | `e9-mem-sampler.sh <out> <seconds>` | lab-srv-1 (VM 610) |
| `e9-keda-shipped.yaml` | Profile M gateway KEDA objects (Role, RoleBinding, ScaledObject, PDB) rendered from `overlays/profile-m`, one lab change: sessions 20 per pod | applied by hand (`kubectl apply --server-side`) | lab-srv-1 (VM 610) |
| `e9-keda-ramp.yaml` | ScaledObject only, the shipped one minus the memory trigger (idle memory above 80 % of the 512Mi request pinned max) | used by r1, r2 | lab-srv-1 (VM 610) |
| `e9-keda-r3b.yaml` | shipped with `scaleDown.stabilizationWindowSeconds` 1800 to 300 (shortened for the r3b check only) | used by `e9-r3b.sh` | lab-srv-1 (VM 610) |

Shared helpers: `w7/e4-probe/` (probe build), `w7/quiet.sh`, `bootstrap/pve/gx.sh`, `/root/push.sh`. Host-only copies used by r2/r3: `/root/e9-chain-r2.sh`, `/root/e9-chain-r3.sh` (the chain at those deployment commits d464b29, fb30382; the folder holds the final `e9-chain.sh`).

## How to run
Host copies under `/root/` on pve-node1. Approvals: lab session; KEDA objects applied by hand (RBAC fix OD-W7-36b).
1. Push: `/root/push.sh 610 /root/e9-keda-ramp.yaml < e9-keda-ramp.yaml` (and `e9-keda-shipped.yaml`, the samplers) to lab-srv-1.
2. Gate: local-lvm below 86.5 %; the chain guard stops at 88 %.
3. r1: `/root/e9-chain.sh` (phase 0 then ramp; T0 01:41:37Z).
4. Memory validation: `/root/e9-validate.sh` (02:35:10-02:46:49Z).
5. r2 (fault): `RUN=e9r2 SKIP_P0=1 /root/e9-chain-r2.sh` (unit `e9r2`).
6. r3: `RUN=e9r3 MEM_REQ=1Gi TRIM_EVERY=600 /root/e9-chain-r3.sh` (unit `e9r3`, synthetic STT, agent `realtime-transcription-en`, audio `audio/synthetic-0.wav`, `KEDA_FILE=e9-keda-shipped.yaml`).
7. r3b: `/root/e9-r3b.sh` (unit `e9r3b`).
8. Wait for the chain log (`/root/e9-changes.log`, `E9-VALIDATE-DONE`), pull `/root/e4/<RUN>`, gitleaks, then `E-9-raw`.
9. SILO cleanup needs the owner's word.

## Outputs and where results land
- Host: `/root/e4/<RUN>/`, `/root/e9-sampler.txt`, `/root/e9-logs/`, `/root/e9-changes.log`, `/root/e9-hpa-hope-api.saved.json` (saved CPU HPA).
- hope-v2 result doc: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-9-autoscale.md`.
- hope-v2 raw: `results/E-9-raw/{r1,r2,r3,r3b}/` (`run.tgz`, `mem.txt.gz`, `audit.py`, `session-audit.txt`, `closes.txt`), `results/E-9-raw/validate.txt`.

## Cleanup and restore
- Chain end: ScaledObject `hope-api` deleted, saved CPU HPA `hope-api` (1/1) re-applied; r3 also restores request 512Mi. RBAC and the NetworkPolicy stay (they only let the operator run).
- `e9-validate.sh` and `e9-r3b.sh` restore the same way (request 512Mi, PDB minAvailable 0 under `lab-w7`). r3b's restore was done by hand at 10:43-10:44Z (the script stopped at its collect step).
- Manual: KEDA operator RoleBinding `keda-operator` in hope-v2 (OD-W7-36b) stays; PDB `hope-api` has two apply managers (`lab-w7` and the hand apply).
- Test data: SILO cleanup of 2026-11-24 14:24Z (E-9 r3b + E-16 recordings, 1 482 objects, 4.7 GiB, owner's word); the r1/r2 recordings are in the day's 2026-11-24 prefix removed 2026-11-25 05:21-05:27Z with the STT runs.

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| r1 phase 0 | 2026-11-24 01:36:42-01:39:47 | defect reproduced | shipped ScaledObject, no load: 2 to 4 within 47 s on the memory trigger (97-99 % of 512Mi vs 80 %) |
| r1 ramp | 2026-11-24 (T0 01:41:37) | STOPPED (disk guard) | local-lvm 88.00 % at +617 s; scale-up 2 to 3 at 48 sessions and 3 to 4 at 67 worked; scale-down half not run |
| validate (1Gi) | 2026-11-24 02:35:10-02:46:49 | PASS | spec 2 in all 35 samples, HPA memory 46-47 % |
| r2 | 2026-11-24 (T0 02:49:35) | FAULT | Valkey OOM +1 336-1 679 s lost audio of 35 of 100 sessions (175 867 frames); 18 drains with 1012 all resumed in 0.04-0.47 s; gateway `/metrics` 429 blinded KEDA 16 min |
| r3 | 2026-11-24 (T0 07:15:41) | drains PASS, 3 to 2 BLOCKED | 100/100 sessions intact; 34 closes 1012 all resumed; 3 to 2 blocked by memory trigger at 1 Gi; lab-cpu-4 stall at +518-548 s |
| r3b | 2026-11-24 09:59-10:44 | PASS | 1536Mi request: HPA memory 29-32 %, 3 to 2 at +329 s with 300 s window |

## Known script bugs and deviations
- D-1: r1 hit the 88 % disk guard (image pulls of api on lab-cpu-2/4 plus thin-volume churn); fixed for r2 by `TRIM_EVERY` fstrim every 600 s and pulling the image onto all CPU nodes.
- D-2: PDB `hope-api` server-side apply conflict with field manager `lab-w7`; Profile M value force-applied at phase 0, restore sets minAvailable 0. A lab artifact, not a deployment defect.
- D-3: keda-operator restarted 582 times since install because Profile S never bound its read role in hope-v2; fixed by binding `keda-operator` RoleBinding (OD-W7-36b).
- D-4: the ramp variant drops the memory trigger for r1 and r2 (phase 0 showed it pins max at a 512Mi request); r3 ran the shipped triggers with 1 Gi.
- D-5: r2 ran real ASR at 100 streams (above the knee of about 64) with the fleet cap `stt.capacity.maxStreams` 0: Valkey OOM. r3 switched to the synthetic engine.
- D-6: gateway throttled its own `/metrics` (429, limit 150 per 60 s): KEDA FailedGetExternalMetric for 16 min in r2. Not a script bug; recorded as a finding.
- D-7: r3 3 to 2 blocked by memory trigger at 1 Gi (idle heap 52-56 %); fixed by 1536Mi (deployment w8c f811949), validated in r3b.
- D-8: `e9-r3b.sh` collect step read r3b's memory file but r3's `e9mem` sampler was still loaded, so r3b's never started; data is in r3's `mem.txt`. Restore done by hand.
- D-9: STT autoscaling not run in these runs (pinned to lab-cpu-2/3, needs the owner's GPU approval); done later in e9stt/e9g.
- D-10: cause of the r3 lab-cpu-4 stall (+518-548 s) not determined.
