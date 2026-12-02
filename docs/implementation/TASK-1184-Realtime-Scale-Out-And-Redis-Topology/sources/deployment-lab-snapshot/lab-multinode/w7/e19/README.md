# E-19 — client-side transcript integrity across connection drop and restore (Profile S)

## Summary
- Tests whether a realtime STT client keeps every final transcript segment (no utteranceIndex hole, no duplicate final) when the connection drops or a component fails, while audio stays intact.
- Verdict: first run on build 1767 FAILED (finals lost on node loss 17 in 14 sessions, Redis kill 24 in 9 sessions, drop2 6 at session start; audio intact everywhere); rerun r2 on fix build sha-b8eb99e5 PASSED (base, node, redis, drop2, drop10: 0 holes).
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-19-transcript-integrity.md`.

## What it tests and the pass bars
OD-W7-42 (owner): no content or WER comparison; fail on any gap, duplicate, silent truncation or duplicated side effect. Per session, from the probe's wire view (`[seq, ms, final, utteranceIndex, resultType, start, end]`):
- W1 seq contiguous from 1 with no gap; W2 no duplicate FINAL per utteranceIndex; W3 every utteranceIndex that had a partial has a final (a "lost final" is a hole below the session's highest final index); W4 final count equal to the baseline (later retired as invalid: segmentation varies run to run); W5 nothing inbound after `finalize()` ended.
- Audio: `acked_missing` 0 and `sent_missing` 0 from the verifier (all from seq 1).
- Rerun r2 criterion: 0 utteranceIndex holes (so no `utterance_failed` status needed) and no inbound message after `finalize()` resolved.
- F-17.3: record refresh-ticket responses during the Redis kill.

## Files
Shared helpers called, not in this folder: `w7/e4/e4-resume-report.py`, `/root/e4-verify.py` (verify), `w7/e18/pin.json` and `unpin.json` (read from `/root/e18/`), `w7/e18/gwscrape.sh` (base-gw rerun), `w7/quiet.sh`, `bootstrap/pve/gx.sh`, `push.sh`, `w7/silo-clean.sh`. The chain also runs `/root/e19_an.py` (= `e19_an.py` below) on pve-node1.

| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e19-chain.sh` | chain: pin gateway x2 + STT x2 (lab-cpu-2/4), trim 0 gated on STT's `applied` line, per run wait for Redis < 150 MB, call `e4-run-e19.sh`, analyse against the baseline, count STT recoveries; at the end trim 30 and unpin | usage `e19-chain.sh [runs...]` (default `base drop2 drop10 drop30 dropfin sockkill gw stt node redis`); env `N` 16, `DUR` 120, `HOLD` 90, `PR` (probe bundle, default `e4-probe-e7.mjs`; r2 `e4-probe-e9.mjs`), `TAG` (name suffix, e.g. `r2`, `-gw`); log `/root/e19-changes.log`; output `/root/e4/e19-<run><TAG>/` | pve-node1 (drives 610, 630, `qm`) |
| `e4-run-e19.sh` | copy of `e4-run.sh` with `KILL_TARGET=netdrop`: on lab-load a self-removing iptables DROP of all TCP to and from the Traefik VIP 10.10.1.65 for `DROP_S` seconds at each kill time; also redis (kill9), gateway, stt, node (`qm stop`/`qm start`) and rollout targets; starts probe, kills, verify inside the hold | `<run> <kill9\|force\|graceful> [n] [duration-s] [kills] [first-at] [every]`; env `KILL_TARGET`, `AGENT`, `AUDIO`, `PROBE`, `PROBE_ARGS`, `HOLD`, `DROP_S` (10), `DOWN_S` (60), `NODE_VMID` (623), `NODE_FALLBACK`, `ROLLOUT_DEPLOY`; header still says "usage: e4-run.sh" | pve-node1 |
| `probe-e7.ts` | probe source: N realtime STT sessions with SDK resume ON, `--log-all` wire log, `--kill-at-s a,b,c` (closes its own raw socket, code 4000), `--log-finals`, refresh-ticket responses | env `HOPE_API_URL`, `HOPE_API_KEY`, `HOPE_STT_AGENT_SLUG`; args `--n --duration-s --out --audio --stagger-ms --hold-s --log-all --kill-at-s --client gated\|naive --max-resume --resume-delay-ms` | built on a dev machine, run on lab-load (630) from `/opt/loadgen` |
| `build.sh` | bundle the probe with esbuild against vox-node (built dist, or source at a git ref with the SDK `__VOX_NODE_VERSION__` define) | `build.sh <hope-v2 checkout> <out.mjs> [git-ref]` (E-19: `fe8ecaebc`) | dev machine |
| `e19_an.py` | per-session analysis W1-W5 against the baseline probe.json | `<fault probe.json> <baseline probe.json> [fault epoch s]` | pve-node1 (called by the chain) or dev machine |
| `apilogs.sh` | keeps hope-api logs across pod replacements: every 60 s append each api pod's last 70 s to `/root/e19-apilogs/<pod>.log` | `<duration s>` (default 5400) | lab-srv-1 |

## How to run
Disk gate before each chain: `pvesm status` local-lvm < 86.5 %; the chain's `e4-run-e19.sh` runs `quiet.sh` (exits 3 at >= 88 %).
1. Build the probe (approval: none beyond the orchestrator's OD-W7-42 plan): `build.sh <hope-v2> e4-probe-e7.mjs fe8ecaebc`, then `push.sh 630 /opt/loadgen/e4-probe-e7.mjs` (r2: `e4-probe-e9.mjs` from vox-node 99abcb13c).
2. Smoke test: 2 sessions x 20 s, once without a kill and once with `--kill-at-s 8`, then `e19_an.py` (0 failures expected).
3. On lab-srv-1: `systemd-run --unit=e19api /root/apilogs.sh 5400`.
4. On pve-node1: `systemd-run --unit=e19 /root/e19-chain.sh`. r2 (approval: orchestrator after fix build sha-b8eb99e5 and the TASK-1188 3g engine backfill): `systemd-run --unit=e19r2 bash -c "PR=e4-probe-e9.mjs TAG=r2 /root/e19-chain.sh base node redis drop2 drop10"`. Base rerun with gateway metrics: `TAG=-gw e19-chain.sh base` with `gwscrape.sh` every 2 s on both gateways.
5. Pull `/root/e4/e19-*`, `/root/e19-apilogs/`, analyse locally: `python3 E-19-raw/e19_an2.py E-19-raw` (r2: `E-19-raw/e19_an2.py E-19-raw/r2 base node redis drop2 drop10`).
6. SILO cleanup only with the owner's word, then `fstrim`.

## Outputs and where results land
- Host: pve-node1 `/root/e4/e19-<run><TAG>/` (`probe.json`, `events.log`, `verify.err`, `e19-an.txt`, `stt-counts.txt`, resources), `/root/e19-changes.log`, `/root/e19r2.out`; lab-srv-1 `/root/e19-apilogs/`.
- hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-19-transcript-integrity.md`; raw `E-19-raw/` (`<run>/probe.json.gz` etc., `base-gw`, `r2/`, `r2-upgrade-b8eb99e5/`, `loki/`, `e19-an2.txt`, `e19-lost-finals.txt`, `e19-closes.txt`, `e19-holes.tsv`, `e19_an2.py`, `gateway-logs-collector.tgz`).

## Cleanup and restore
- The chain's last steps: `trim 30` (gated) and `unpin` (hope-api HPA 1/1, placement back to the base). There is no EXIT trap: an aborted chain needs this by hand. The iptables DROP rules are self-removing (the script checks `rules-left`).
- Unpin lets the scheduler place STT on a node without the image (about 16 GB pull): check which nodes hold the image before a run near the stop line (r2: lab-cpu-1 pull took local-lvm to 88.53 %; fixed by cordon, delete pod, `crictl rmi --prune`, fstrim: 87.71 %).
- SILO test data deleted with the owner's word: 2026-11-23 10:28:18-10:28:27Z (`2026/11/23/streams/`, 2.1 GiB, 2 017 objects, 229 sessions), and 2026-11-23 13:36Z (725 objects, 755 MiB, r2); `hope-audio/2026/11/23/streams/` (8 sessions, 51 MiB) kept.

## Runs
| run id | date (UTC) | verdict | note |
|---|---|---|---|
| base | 2026-11-23 (08:09Z probe build in place, before any run) | PASS (0 lost finals) | one gateway's 8 sessions all closed 4504 at +33 s, cause NOT CAPTURED |
| drop2 | 2026-11-23 ~08:16 | FAIL | 6 first utterances lost in 6 sessions (STT inference failure at start); 2 sessions never created (gateway pod lost network, stayed Ready) |
| drop10 | 2026-11-23 | PASS | 0 lost; 3 missing partial seqs |
| drop30 | 2026-11-23 | PASS | 0 lost; 6 missing partial seqs |
| dropfin | 2026-11-23 | PASS | 0 lost; `finalize()` returned at 10.0 s with results still arriving |
| sockkill | 2026-11-23 | PASS | 0 lost; 32 resumes |
| gw | 2026-11-23 | PASS | 0 lost; 1012 x 8, 8 resumes |
| stt | 2026-11-23 | PASS | 0 lost |
| node | 2026-11-23 ~08:51 | FAIL | 17 finals lost in 14 sessions (7 never reconnected); 12 coincide with an STT inference failure |
| redis | 2026-11-23 | FAIL | 24 finals lost in 9 sessions; refresh-ticket 500/503/504 |
| base-gw | 2026-11-23 09:19-09:24 | PASS | ack stall did not reproduce; 0 closes, 0 resumes |
| r2 base / node / redis / drop2 / drop10 | 2026-11-23 12:58-13:29 | PASS | 0 holes in all 5; finalize 5.0-5.8 s; redis refresh non-200: 41 (500 x16, 503 x25) |

Exact per-run start times of the first-run set: not recorded (the doc gives the SILO window 07:37-09:23Z). E-19 has no LAB-DRIFT entries.

## Known script bugs and deviations
- D-1: W4 (final count and index set equal to the baseline) is not a usable check; replaced by the utteranceIndex-hole check (retired for every run).
- D-2: the probe build changed once before the first run (78e961f5 "nofetchtap", kept as `e4-probe-e7-nofetchtap.mjs`, replaced at 08:09:56Z).
- D-3: `e4-run-e19.sh` is a copy of `e4-run.sh` and its header still documents `e4-run.sh`; `e19-chain.sh` hardcodes `/root/e18/pin.json` and the `e18-changes.log` for placement logging.
- D-4: drop2 probe log not kept; why 2 sessions were not created was found afterwards from the lane logs (5.3). Gateway per-pod metrics and STT per-session logs were not captured on the first runs; causes are inferred (Loki addendum 5.1).
- D-5: r2 attempt 1: 0 of 16 sessions created because the TASK-1188 3g engine backfill was missing (ENGINE_NOT_REGISTERED); the upgrade step is in `E-19-raw/r2-upgrade-b8eb99e5/README.md`.
- D-6: r2 ended at local-lvm 88.53 %, above the 88 % stop rule (STT pod pulled a new image on lab-cpu-1); reclaimed with the owner's "Yes, both".
- D-7: drop30, dropfin, sockkill, gw and stt were not rerun on the fix build.
