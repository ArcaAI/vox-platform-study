# E-9 STT gated latency trigger (deployment 3329635 check) — e9g, e9g2, e9g3

## Summary
- Checks deployment 3329635, which gates the STT step-up latency trigger on live sessions so a stale `rate()` p95 cannot add a pod at 0 sessions after a mass stop. "g" means gated; this is the STT autoscaling check, not a gateway variant (the gateway runs are in `../e9/`).
- Verdict: e9g INVALID (ran on synthetic ASR), e9g2 INCONCLUSIVE (gate not exercised, no regression), e9g3 PASS at the metric level (gated query stayed 0 while the ungated one asked for 5 pods for 90 s; spec never rose after the kill).
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-9-stt-autoscale.md` sections 9 and 10.

## What it tests and the pass bars
- Setup common to all three: build sha-6dee185f, real ASR, `e9g-keda.yaml` (= `e9stt2-keda.yaml` plus the gate: `(N+1) * (max p95 > bool 1.0) * (sum(hope:inference_replica_active:sum) > bool 0)`, AverageValue "1"; slots 12 per pod, min 2 / max 4, scaleDown window 600 s), `stt.capacity.maxStreams` 56 for the run, one load group 48 x 900 s of `speech-0.wav` through `e4-probe-e9.mjs`, a 900 s post-stop watch.
- e9g / e9g2 pass: after live reaches 0, no sample where the gated value is above 0 and no spec increase, while the ungated value is above 0 (otherwise the gate was not exercised).
- e9g3 pass (orchestrator): after the kill spec never goes up and returns to the minimum 2; informative only if a sample shows live = 0 with the ungated value > 0. The load client is SIGKILLed from +600 s (`KILL_AT`) at the first 15 s sample with live >= 40 and p95 > 1.0 s (latest +840 s, `KILL_MAX`).

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e9g-chain.sh` | first attempt (e9stt2-chain with the gated ScaledObject and `e9g-qsamp.sh`); its env/affinity JSON patch was rejected (affinity null since the E-18 unpin), so it ran on synthetic ASR | env `RUN` (`e9g`) `WAIT_S` (3600); calls `/root/e10-setting.py`, `/root/e9g-qsamp.sh`, `/root/quiet.sh`, `gx.sh`; log `/root/e9g-changes.log`; evidence `/root/e4/$RUN` | pve-node1 |
| `e9g2-chain.sh` | e9g without its own env/affinity patch and restore half; run under `realasr-wrap.sh` (engine switch + vLLM request-count check) | env `RUN` (`e9g2`) `WAIT_S`; run as `/root/realasr-wrap.sh e9g2 /root/e9g2-chain.sh` | pve-node1 |
| `e9g3-chain.sh` | e9g2 plus the abrupt mass stop: `systemctl kill -s KILL e4probe-<RUN>-gA` on lab-load at the first eligible sample | env `RUN` (`e9g3`) `KILL_AT` (600) `KILL_MAX` (840) `WAIT_S` (3600); run as `/root/realasr-wrap.sh e9g3 /root/e9g3-chain.sh` | pve-node1 (kill on lab-load VM 630) |
| `e9g-keda.yaml` | Role, RoleBinding and ScaledObject `hope-stt` with the gated `stt-latency` query | applied by the chains | lab-srv-1 (VM 610) |
| `e9g-qsamp.sh` | every 15 s from Prometheus: spec replicas, live sessions, max p95, the UNGATED step-up value and the GATED value, into a tsv | `e9g-qsamp.sh <out.tsv> <seconds>`; started by the chains as unit `e9gq` (`/root/e9g-qsamp.tsv`, 5 400 s) | lab-srv-1 (VM 610) |

Shared helpers: `w7/w9/realasr-wrap.sh`, `w7/e10/e10-setting.py`, `w7/quiet.sh`, `w7/e9stt/e9stt2-sampler.sh`, `bootstrap/pve/gx.sh`.

## How to run
Host copies under `/root/` on pve-node1. Approvals: the orchestrator's fix-check queue (2026-11-25) and the standing real-ASR/GPU approval (OD-W7-48); abrupt-stop repeat asked by the orchestrator after e9g2.
1. Push `e9g-keda.yaml` and `e9g-qsamp.sh` to lab-srv-1 with `/root/push.sh 610 <dest> < file`.
2. Gate: local-lvm below 86.5 %; the chains stop at 88 % or Valkey >= 70 %.
3. e9g2: `/root/realasr-wrap.sh e9g2 /root/e9g2-chain.sh` (T0 12:00:50Z).
4. e9g3: `/root/realasr-wrap.sh e9g3 /root/e9g3-chain.sh` (T0 13:26:10Z, kill at 13:36:50Z).
5. The wrapper's engine check must pass (vLLM `request_success_total` increases); otherwise discard the run.
6. Pull `/root/e4/<RUN>` to a dev machine, gitleaks, then `E-9-raw/e9g2/run.tgz` or `e9g3/run.tgz`.
7. SILO cleanup needs the owner's word (done by session id).

## Outputs and where results land
- Host: `/root/e4/e9g*/` (`qsamp.tsv`, `run.log`, setup, sampler, probe json and logs, events, HPA/ScaledObject, GPU before/after, STT logs, `tkill`/`tstop` for e9g3), `/root/e9g-changes.log`, `/root/realasr-<RUN>.log` (wrapper and engine check).
- hope-v2 result doc: `results/E-9-stt-autoscale.md` (sections 9 and 10).
- hope-v2 raw: `results/E-9-raw/e9g2/run.tgz` (holds both the e9g and e9g2 directories, `realasr-e9g2.log`, `e9g2-chain.sh`), `results/E-9-raw/e9g3/run.tgz`.

## Cleanup and restore
- e9g restored by its own chain (11:50Z): ScaledObject deleted, CPU HPA back 2/2, cap 0. e9g2 and e9g3: the wrapper re-adds `STT_SYNTHETIC_ASR` on EXIT; the chain deletes the ScaledObject, restores HPA 2/2 and cap 0 (versions 11 and 13). Verified 12:51Z and 14:08:58Z.
- SILO: e9g + e9g2 (96 session dirs, 3 332 objects, about 6.9 GiB) removed 2026-11-25 12:57:14Z ("Yes, delete them"); e9g3 (48 session dirs, 1 012 objects, 1 727.2 MiB) removed 14:11:59Z (standing rule).

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| e9g | 2026-11-25 11:00-11:50 | INVALID | env/affinity JSON patch rejected, so synthetic ASR; vLLM +0; spec 2 to 4 on slots only |
| e9g2 | 2026-11-25 (T0 12:00:50) | INCONCLUSIVE | engine check +18 780; 48/48 finished, 0 resumes; p95 fell under the bar at +1190 s before live reached 0, so the gate was not exercised; spec 4 to 3 at +1790 s and to 2 at +2687 s |
| e9g3 | 2026-11-25 (T0 13:26:10, kill 13:36:50) | PASS (metric level) | engine check +10 165; 6 samples with live 0, ungated 5, gated 0; spec stayed 4 (already at max) then 3 at +698 s and 2 at +1598 s |

## Known script bugs and deviations
- D-1: `e9g-chain.sh` JSON patch (env index 27 removal plus affinity test-op) failed on the null affinity; chain continued on synthetic ASR. Fixed by `e9g2-chain.sh` (patch removed; run under the wrapper). Affected e9g.
- D-2: e9g3's spec was already at max 4 at the kill, so the ungated query could only hold 4 pods; the proof is the metric comparison, not a pod count.
- D-3: e9g3 side finding: pod blhzc on lab-cpu-4 lost leases on 6 sessions (13:32:10Z) and the active-session gauge dropped 48 to 42 although clients were served on; a possible STT defect, inferred from logs and gauges. lab-cpu-4 soft lockups are a separate lab defect (see `../e7/README.md`).
- D-4: e9g3 `probe.json` was last written 3.9 s before the kill, so the kill left no client summary line (expected).
- D-5: `e9g2` 'Pass' text in the chain header covers "no scale-up after live 0"; the run could not exercise it (see Runs).
- D-6: one run per variant; the comparison with the ungated value is from the same query evaluated in parallel, not from a second ScaledObject.
