# E-16 — monitoring under scale (Profile S lab)

## Summary
- Tests that the alert rules fire within their `for:` and resolve after the fault, and that every replica and node is monitored (P0 coverage), with 9 nodes and N >= 2 replicas.
- Verdict: induced failures F1-F4 PASS 4 of 4; P0 coverage FAIL with three gaps (Service-only scrape of 5 multi-replica services, node-exporter wiring, log loss on lab-cpu-1/3). Fixes were re-checked in the lab on 2026-11-24 and 2026-11-25 (PASS).
- Result doc: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-16-monitoring.md` (plan: `E-16-plan.md`).

## What it tests and the pass bars
Plan = `E-16-plan.md`; results = `E-16-monitoring.md`.
- **P0 coverage:** for every Deployment with N >= 2, `count by (pod)(up{job="kubernetes-pods"})` equals its Ready pods; node-exporter gives metrics for 9 of 9 nodes; a marker line from a pod on each of the 9 nodes reaches Loki (3 of 3 lines, "expect 3").
- **F1 store refuses recordings:** SttRecordingChunkUploadsFailing (`for` 10m, ticket) fires, then SttRecordingsLost (0m, page) at finalize; MinIOCapacityLow must NOT fire; both resolve within about 10 min after `mc quota clear` (the `[10m]` window).
- **F2 Valkey filling fast:** RedisMemoryFillingFast (2m, page) within about 3 min; RedisMemoryHigh (>= 70 %, 10m) after it crosses 70 %; RedisMemoryNearMax (85 %) and RedisMemoryExhausted (98 %) must NOT fire (stop below 80 %).
- **F3 one replica's scrape lost:** TargetDown (5m) for that pod only.
- **F4 STT ingest lag:** SttIngestLagHigh (p95 > 1 s, 10m) fires; SttAudioXaddSlow must NOT fire; SttRelayLagHigh if the relay is affected.
- Each fault: baseline inactive, inject, FIRE time vs `for:`, remove, RESOLVE time, Alertmanager receipt.

## Files
All run on the paths shown; "pve-node1" scripts drive the guests through `/root/gx.sh <VMID> <timeout>` and `/root/push.sh`. Host helper `/root/quiet.sh` (disk gate, `LVM_ONLY=1`) is called by F1, F2, F34 and F4b and is not in this folder. Load comes from `e4-probe-e9.mjs` on lab-load (`/opt/loadgen`, secrets `/root/lab-secrets/loadgen.env`; folder `w7/e4`).

| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `e16-p0.sh` | P0 coverage part 1: saves the hope-api HPA to `/root/e16-hpa-hope-api.saved.json`, pins HPA 2/2 and scales api to 2, lists Ready vs per-pod-scraped targets per Deployment, node-exporter targets, `node_boot_time_seconds` series | none; writes `/root/e16/p0.txt`, `/root/e16/up-all.tsv`; `KUBECONFIG=/etc/rancher/k3s/k3s.yaml` | lab-srv-1 (VM 610) |
| `e16-p0b.sh` | P0 part 2: alternation proof (`changes(process_start_time_seconds[1h])` per Service job), restart counts, Loki marker pods (`e16-mark-<node>`, busybox:1.36, pinned per node) on 9 nodes, queries Loki per marker, deletes the marker pods | none; appends to `/root/e16/p0.txt` | lab-srv-1 (VM 610) |
| `e16-alerts-sampler.sh` | evidence sampler: every 15 s the firing/pending ALERTS from Prometheus and the active Alertmanager alerts (names matching SttRecording, Redis, MinIO, TargetDown, SttIngest, SttRelay, SttAudio, Node) | `<out> <seconds>` | lab-srv-1 (VM 610), as `systemd-run --unit=e16alerts` started by `e16-f1.sh` (14400 s, out `/root/e16-alerts.txt`) |
| `e16-f1.sh` | F1: sets a 1 MiB quota on `hope-recordings-arcaai` (below usage), 2 synthetic sessions x 960 s, clears quota, 120 s verify session, +15 min watch | none; uses `/root/gx.sh`, `/root/push.sh`, `/root/quiet.sh`, `mc` inside `hope-silo-0`; log `/root/e4/e16/f1.log`, `/root/e16-changes.log` | pve-node1 (drives 610 and 630) |
| `e16-f2.sh` | F2: writes `e16:filler:<n>` (1 MiB random values) at about 1 MiB/s into `hope-redis-0` until used_memory >= TARGET, holds, UNLINKs only those keys; hard stop at 80 % of maxmemory | env `TARGET_MIB` (default 390 = 76 % of 512), `HOLD_S` (default 780); logs `/root/e4/e16/f2.log`, `f2-fill.txt` | pve-node1 |
| `e16-f34.sh` | F3 (Chaos Mesh partition prometheus <-> one hope-stt pod, 480 s) then F4 (delay 1500 ms jitter 100 ms, `direction: to`, stt -> redis, 840 s, 10 sessions x 900 s); writes `/root/e16-f3.yaml`, `/root/e16-f4.yaml`; pulls probe json/logs of e16f1, e16f1v, e16f4 | none; logs `/root/e4/e16/f34.log` | pve-node1 |
| `e16-f4b.sh` | F4b: retry of F4 with `direction: both`, 960 s delay, 10 sessions x 1260 s, per-minute ingest p95 series to `f4b-lag.txt`, +15 min resolve watch; pulls probe json/logs of e16f1, e16f1v, e16f4, e16f4b | none; reads `/root/e16-f4.yaml` written by `e16-f34.sh` | pve-node1 |

## How to run
Approvals: the disk gate of the lab-wide rules applies to every step; "approval" lines record what the result doc and LAB-DRIFT record.
1. Image/rules build (approval: orchestrator, `lab-image-sync` of sha-fa0419f1): `kubectl set image` api, checkpoint-worker, model-publisher -> api sha-fa0419f1; hope-stt -> stt-ml-runtime sha-fa0419f1 (STT_SYNTHETIC_ASR kept). Prometheus rules ConfigMap `platform.rules.yml` replaced with deployment d7cbc6c's file; lab-only job `node-exporter-nodes` added (approval: orchestrator option (a)). fstrim of VM 411 (46 GiB) was owner-approved.
2. Push the scripts: `/root/push.sh 610 <dest> < e16-p0.sh` (same for p0b, sampler); run on 610: `bash e16-p0.sh`, `bash e16-p0b.sh` (lab-srv-1). The alloy-logs pods on lab-cpu-1/3 were deleted at 11:49:44Z (approval: orchestrator, in LAB-DRIFT).
3. Check `pvesm status` local-lvm < 86.5 %.
4. On pve-node1 run in order, one fault at a time with a 10-min quiet gap: `bash e16-f1.sh`, `bash e16-f2.sh`, `bash e16-f34.sh` (F4a aborted by hand, see D-1), then `bash e16-f4b.sh`. Each script starts its own probes on lab-load (`systemd-run --unit=e4probe-<name>`) and waits with `waitp`.
5. Pull: `e16-f1.sh`/`e16-f34.sh`/`e16-f4b.sh` copy probe json/logs to `/root/e4/e16/`; pull the rest from `/root/e16/`, `/root/e4/e16/`, `/root/e16-alerts.txt` and the ALERTS `query_range` to a dev machine, gitleaks, tgz.

## Outputs and where results land
- Host: `/root/e16/` on lab-srv-1 (`p0.txt`, `up-all.tsv`); `/root/e4/e16/` on pve-node1 (`f1.log`, `f2.log`, `f2-fill.txt`, `f34.log`, `f4b-lag.txt`, `e4-e16f*-probe.json.gz`, `.log`); `/root/e16-alerts.txt` on lab-srv-1; change log `/root/e16-changes.log` on pve-node1; lab-load `/opt/loadgen/results/e4-e16f*`.
- hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-16-monitoring.md`, `E-16-plan.md`; raw `E-16-raw/run.tgz`.

## Cleanup and restore
- F1: `mc quota clear` (script step); F2: `UNLINK e16:filler:1..n` and `rm /tmp/e16v` (script step); F3/F4/F4b: `kubectl delete networkchaos` (script step; each object also has its own `duration` as a safety net). The scripts have no EXIT trap.
- Manual: hope-api HPA restored from `/root/e16-hpa-hope-api.saved.json` (1/1) at 14:06Z; alloy restart on lab-cpu-1/3 and lab-only `node-exporter-nodes` job stay until teardown (LAB-DRIFT); test recordings of 2026/11/24 removed 14:24Z (owner's word, 1 482 objects, 4.7 GiB, together with E-9 r3b recordings).

## Runs
| run | date (UTC) | verdict | note |
|---|---|---|---|
| P0 coverage | 2026-11-24 11:44-11:51 | FAIL | 3 gaps: Service-only scrape (guardrail, harness, text, tts, nlp; harness-worker not at all), node-exporter unwired, logs of lab-cpu-1/3 missing |
| F1 store refuses recordings | 2026-11-24 11:53-12:30 | PASS | chunk-upload ticket 12:04:39, 5 recordings-lost pages 12:10:45, MinIOCapacityLow quiet |
| F2 Valkey filling fast | 2026-11-24 12:30-13:04 | PASS | FillingFast page 12:35:00, High ticket 12:45:30, NearMax/Exhausted quiet (peak 77 %) |
| F3 one replica scrape lost | 2026-11-24 13:04-13:23 | PASS | per-pod TargetDown 13:10:00; Service target never fired |
| F4a ingest lag, direction `to` | 2026-11-24 13:24-13:27 | aborted | no effect (ClusterIP), ingest p95 stayed 0.0475 s |
| F4b ingest lag, direction `both` | 2026-11-24 13:28-14:05 | PASS | SttIngestLagHigh 13:40:45; XaddSlow quiet; 10 of 10 sessions finished |
| fix verification 89d44ac / 8ccf657 | 2026-11-24 14:15-14:30 | per-replica scrape PASS; LogShipperSilent not quiet | pending on lab-srv-1/2/3; base node-exporter job 0 targets |
| re-check 4a0c985 | 2026-11-25 17:38-17:45 | PASS | ScrapeJobNoTargets fires as designed; LogShipperSilent inactive; NLP /metrics up |

## Known script bugs and deviations
- D-1: `e16-f34.sh` F4 used `direction: to`; the delay had no effect because STT dials the Valkey ClusterIP (translated after the pod's tc egress filter). Aborted by hand at 13:27Z (chaos object deleted, probe stopped); fixed by `e16-f4b.sh` (`direction: both`). `e16-f34.sh` itself unchanged.
- D-2: plan F3 used a NetworkPolicy `e16-deny-scrape`; the run used Chaos Mesh `partition` instead. Plan F1 quota "current+30MiB"; the run set 1 MiB (below usage) so no write lands.
- D-3: the F4b ingest p95 is capped at the 10 s top histogram bucket (true lag >= 10 s).
- D-4: F1 used a bucket quota, not a full disk; the XMinioStorageFull path was seen in E-9 r3b.
- D-5: Alertmanager receipt is the active-alerts API; no external receiver is configured.
- D-6: the scripts reference `/root/quiet.sh`, which is not in the repo folder (not recorded where it is versioned).
