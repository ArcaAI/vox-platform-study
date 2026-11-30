# E-16 — monitoring under scale: PLAN (Profile S lab), 2026-11-24 — for orchestrator review, nothing run yet

## Summary
- Plan only. It runs after `lab-image-sync` of sha-fa0419f1 (api + stt), and only once the orchestrator has approved it.
- Three parts:
  - **P0 coverage** checks that every replica is scraped and every node's logs reach Loki (the r3 inputs).
  - **F1–F4** are four induced failures. Each must FIRE within its `for:` and RESOLVE after the fault is removed.
  - **N/S** lists what Profile S cannot induce (Valkey replication, CNPG); it moves to E-14 / Profile M.
- **Expected verdict before running:** P0 FAILS on known gaps (node-exporter wiring, service-scraped replicas). Each one is listed with the fix to propose.
- **About 3 h of wall time.** Disk impact < 0.5 % of local-lvm; SILO writes stay ≤ 40 MiB (bucket quota, never a full disk).

## Facts read on the lab (read-only, 10:50Z)
- **Rules loaded:** groups realtime_audio, realtime_redis (RedisMemoryFillingFast is in), redis, node, coverage, postgres,
  vault_storage, workers and others. ConfigMap `prometheus-alert-rules-m778h8hc6k`, keys inference/platform/realtime.rules.yml.
  **SttRecordingsLost and SttRecordingChunkUploadsFailing (cff39bd) are not loaded yet.**
- **`up` by job:** `kubernetes-pods` has only 6 targets: api ×1, stt ×2, vllm ×2, mlflow. guardrail, harness, harness-worker,
  text, redis and postgres are scraped only through a Service job (one target, e.g. `api-gateway` = `hope-api:8868`).
  So with N ≥ 2 a second replica is invisible, and the scrape alternates between pods behind the VIP, which makes counters look like
  resets.
- **node-exporter TargetDown:** the platform job scrapes Service `hope-v2/node-exporter` (selector `app=node-exporter`), which has **no
  endpoints**. The node-exporter DaemonSet the lab actually runs is `monitoring/monitoring-prometheus-node-exporter` (9 pods, kube-prometheus-stack),
  under different labels. This is a wiring gap, not a dead exporter.
- **Loki:** `alloy-logs` runs on all 9 nodes, including lab-cpu-1 (`alloy-logs-xnk4s`, no warn/error in 30 min).
  Loki's labels are only `service_name`, `k8s_namespace_name`, `k8s_container_name` and `deployment_environment_name`, with no node or pod
  label. So "logs missing from lab-cpu-1" cannot be queried by node; it has to be tested with a marker line.
- **STT metric double-scrape:** stt is scraped by job `stt` (Service) and by `kubernetes-pods`. cff39bd's SttRecordingsLost and
  SttRecordingChunkUploadsFailing have **no `job` filter**. They sum both jobs, and the Service job's alternation between pods reads as
  counter resets, so `increase()` over-counts and can fire falsely. The realtime rules already pin `job="kubernetes-pods"`.
  **Proposed fix:** add `job="kubernetes-pods"` to both, and apply it to the lab that way.
- **SILO:** bucket quotas are supported (`mc quota`). `hope-recordings-arcaai` has no quota. STT writes `processed/chunk_*.pcm` and
  the finalize artifacts there.
- **Valkey ×1:** 32.5 MiB used of 512 MiB, `noeviction`. Postgres ×1 (StatefulSet, not CNPG).

## P0 — coverage (about 45 min; no load until the last step)
1. **Apply the cff39bd rules** to the lab: add both rules to `platform.rules.yml` in the lab ConfigMap (with the job filter above, recorded as a
   lab delta), reload Prometheus, then confirm they load and are `inactive`. Record this in LAB-DRIFT.
2. **Scale for N ≥ 2:** api 2 (CPU HPA min/max 2 for the run), stt 2, harness-worker 2, guardrail, harness and text 2 (already).
   Data tier N = 1 in Profile S, recorded as NOT APPLICABLE.
3. **Per-replica scrape:** for every Deployment with N ≥ 2, `count by (pod)(up{job="kubernetes-pods"})` against its Ready pods.
   - **Expected:** PASS for api and stt; FAIL for guardrail, harness, harness-worker and text, which are Service-scraped only.
   - Record each, with the fix to propose: `prometheus.io/scrape` pod annotations, or PodMonitors.
4. **Node metrics:** list targets for node-exporter, expecting 0 of 9.
   - **Lab-only probe:** run an ad-hoc `kubernetes_sd` endpoints query against `monitoring-prometheus-node-exporter` (`wget` from the prometheus pod to each pod IP :9100) to prove the exporters are alive.
   - No lab config change unless you approve one. The deployment fix is yours: Service selector or job.
5. **Logs per node:** on each of the 9 nodes, a one-shot pod (busybox, pinned with `nodeName`, ns hope-v2, deleted after) prints a
   unique marker; then query Loki `{k8s_namespace_name="hope-v2"} |= "<marker>"`. Expected: 9 of 9. If lab-cpu-1 is missing,
   read that node's alloy config and logs and the positions file, and record why. Read-only apart from the marker pods.
6. **Dashboards:** for the realtime dashboards, check that the per-pod panels show both api and both stt pods during a 5-min load of 10 sessions
   (synthetic engine). Screenshots via the Grafana render API, if it is installed; otherwise a query dump.

## Induced failures (each one: baseline inactive → inject → FIRE time vs `for:` → remove → RESOLVE time; Alertmanager receipt)
| # | Fault, at small scale | How it is injected | Alerts expected (`for:`) | How it is restored |
|---|---|---|---|---|
| F1 | Store refuses recordings | `mc quota set lab/hope-recordings-arcaai --size <current+30MiB>`, then 2 synthetic sessions × 16 min | SttRecordingChunkUploadsFailing (10m, ticket) once chunks fail, then SttRecordingsLost (0m, **page**) at finalize; MinIOCapacityLow must NOT fire | `mc quota clear`; check that a new 2-min session stores everything; both alerts resolve within about 10 min (the `[10m]` window) |
| F2 | Valkey memory filling fast | No sessions. A filler writes `e16:filler:<n>` (1 MiB values) at about 1 MiB/s up to 390 MiB (≈ 76 %) and holds 12 min | RedisMemoryFillingFast (2m, page) within about 3 min; RedisMemoryHigh (10m) after it crosses 70 %; NearMax and Exhausted must NOT fire (stop < 80 %) | `UNLINK` every `e16:filler:*` (keys listed first, the prefix only); memory back to baseline; both resolve |
| F3 | One replica's scrape lost | NetworkPolicy `e16-deny-scrape` blocking the Prometheus → one hope-stt pod (pod-name label), 8 min | TargetDown (5m) for that pod only; the per-pod `up` shows the gap | Delete the NetworkPolicy; TargetDown resolves at the next scrapes |
| F4 | STT ingest lag | Chaos Mesh NetworkChaos `delay 1500ms` between hope-stt and hope-redis, under 10 synthetic sessions, 14 min | SttIngestLagHigh (10m), and SttRelayLagHigh if the relay is affected; SttAudioXaddSlow must NOT fire (the gateway path is untouched) | Delete the chaos object; lag back < 1 s; resolve. Chaos Mesh's controller shows PodEvicted (lab-standing): check that it is Running first, or skip F4 and record why |

- **F1 data safety:** the quota caps writes. The 2 test sessions' recordings are expected to be lost; that is the test, and they are lab test data.
  The quota is on the recordings bucket only (not hope-models, hope-backups or hope-loki-logs). Delete only what F1 itself writes, with your word.
- **F2 safety:** runs with no live sessions; the cap stays under the 85 % NearMax. Store-memory admission (80 %) is not reached. If anything goes past 80 %, stop and
  UNLINK.

## Not inducible in Profile S → E-14 / Profile M
- SttAudioAckDurabilityUnmet: needs a Valkey replica for WAIT. ValkeyFailoverOccurred, ValkeyReplicaLagHigh, Sentinel*.
- CNPG writes blocked: the lab has a Postgres StatefulSet, not CNPG.
- RedisDown and PostgresDown with N ≥ 2: the data tier is ×1, and killing it at idle only proves `for:` timing. Offered as optional, at idle,
  if you want it.

## Logistics
- **Images:** api and stt sha-fa0419f1 (the recording counter is only in this stt build), after lab-image-sync. Pre-pull on the 4 CPU nodes,
  then fstrim. Other services unchanged.
- **Duration:** P0 about 45 min, F1 about 35, F2 about 25, F3 about 15, F4 about 30, plus write-up. About 3 h of wall time, one fault at a time,
  with a 10-min quiet gap between them.
- **Disk:**
  - Image pulls take about 3–4 GB on the nodes (+0.2 % local-lvm before fstrim).
  - Prometheus TSDB and Loki add a few hundred MB.
  - SILO ≤ 40 MiB; Valkey is transient.
  - Expect local-lvm ≤ +0.5 %. The 88 % guard applies, and the disk watch stays on.
- **Evidence:**
  - ALERTS `query_range` at a 15 s step around each fault, plus the Alertmanager `/api/v2/alerts` receipt.
  - Per-pod `up`, the injection and removal commands with UTC stamps, and the session audit for F1 and F4.
  - Written to `results/E-16-monitoring.md` under OD-W7-32.

## Decisions needed from the orchestrator before running
1. Apply cff39bd **with** `job="kubernetes-pods"` (proposed) or verbatim?
2. node-exporter: record it as a gap only, or approve a lab-only fix (Service selector to the monitoring DaemonSet) so node alerts can be exercised?
3. F4 (Chaos Mesh) in, or skip it?
4. The optional idle RedisDown and PostgresDown timing checks: in or out?

## Scripts and how to reproduce
- Scripts and runbook: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e16/README.md` (all E-16 scripts, steps, runs, deviations).
- Entry scripts: P0 `bash e16-p0.sh` then `bash e16-p0b.sh` on lab-srv-1 (VM 610); faults on pve-node1: `bash e16-f1.sh`, `bash e16-f2.sh`, `bash e16-f34.sh`, `bash e16-f4b.sh` (F4b replaces the F4 half of `e16-f34.sh`, which used `direction: to`).
- Gate: `pvesm status` local-lvm < 86.5 % before each script; the evidence sampler `e16-alerts-sampler.sh` is started by `e16-f1.sh`.
- Raw data: `E-16-raw/run.tgz` (this directory).
