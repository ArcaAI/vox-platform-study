# E-16 — monitoring under scale (Profile S lab; api and stt sha-fa0419f1), 2026-11-24 11:36–14:05Z

## Summary
- **Induced failures: PASS, 4 of 4.** Every alert fired within its `for:`, reached Alertmanager with its severity, and resolved after the fault was removed.
  - **F1 store refuses recordings:** chunk-upload ticket, then 5 recordings-lost pages.
  - **F2 Valkey filling fast:** fast-fill page, then the 70 % ticket.
  - **F3 one replica's scrape lost:** per-pod TargetDown.
  - **F4 STT ingest lag:** ingest-lag ticket.
  - The alerts that must stay quiet did: MinIOCapacityLow, RedisMemoryNearMax, RedisMemoryExhausted, SttAudioXaddSlow.
- **P0 coverage: FAIL, three gaps.** They are the findings below.
  1. **Five multi-replica services are scraped only through their Service, and harness-worker not at all:** guardrail, harness, text, tts and nlp (2 replicas each).
     - The scrape alternates replicas, so counters read as resets (process_start_time changes 118–130 times an hour with 0 restarts).
     - It also hides a single-replica outage: in F3 the Service target's TargetDown only flapped and never fired.
  2. **node-exporter is not wired to anything:** base's job scrapes a Service with no endpoints. Base has the same gap by design, because its static Service target lands on one random node per scrape.
  3. **Logs from 2 of 9 nodes (lab-cpu-1, lab-cpu-3) never reached Loki.** Their alloy pod-discovery was stuck on pods deleted a day earlier, with no error and no alert.
- **Not covered in Profile S, moved to E-14 / Profile M:** SttAudioAckDurabilityUnmet, Valkey failover/replica/Sentinel, CNPG writes blocked. The data tier is ×1.
- **Lab changes:** d7cbc6c rules; lab-only `node-exporter-nodes` job; alloy restarted on lab-cpu-1/3. All three are in LAB-DRIFT (deployment 2051c38).

## 1. Setup
- **Build:** api, checkpoint-worker and model-publisher on api sha-fa0419f1 (1ad5981c); hope-stt on stt-ml-runtime sha-fa0419f1 (f34f7dac), with the
  synthetic engine (`STT_SYNTHETIC_ASR` kept). Every other image unchanged (deployment 2051c38).
- **Rules:** deployment d7cbc6c's `platform.rules.yml` replaced the lab key. The lab key differed only by SttRecordingsLost and
  SttRecordingChunkUploadsFailing. promtool reported 80 rules, then Prometheus was reloaded.
- **Scrape:** lab-only job `node-exporter-nodes` (kubernetes_sd role node → InternalIP:9100, the kube-prometheus-stack exporter): 9 of 9 up.
  Base job `node-exporter` left as-is.
- **N ≥ 2:** api 2 (CPU HPA pinned 2/2 for the run), stt 2, guardrail, harness, harness-worker, text, tts and nlp 2. Valkey, Postgres and SILO ×1.
- **Evidence sampler:** `e16-alerts-sampler.sh` reads Prometheus ALERTS and Alertmanager `/api/v2/alerts` (active) every 15 s. Plus an ALERTS
  `query_range` at step 15 s.
- **Disk:** local-lvm 85.16 → 85.46 % over the run, after the owner-approved fstrim of VM 411 (46 GiB).

## 2. Procedure and results
### P0 coverage (11:44–11:51Z)
| Deployment | Ready | Scraped per pod (`kubernetes-pods`) | Service job |
|---|---|---|---|
| hope-api | 2 | 2 | api-gateway (1 target) |
| hope-stt | 2 | 2 | stt (1 target) |
| hope-guardrail | 2 | **0** | guardrail (1) |
| hope-harness | 2 | **0** | harness (1) |
| hope-text | 2 | **0** | text (1) |
| hope-tts | 2 | **0** | tts (1) |
| hope-nlp | 2 | **0** | nlp (1, **down**: HTTP 404 on /metrics) |
| hope-harness-worker | 2 | **0** | **none** |
| checkpoint-worker, model-publisher, admin-console | 1 | 0 | none |

- **Alternation proof:** `changes(process_start_time_seconds[1h])` by job was guardrail 118, harness 128, stt 120, text 130 and tts 122, with
  0 restarts in those pods. Every scrape lands on whichever replica the ClusterIP picks.
- **node-exporter:** base job target `node-exporter:9100` down; Service `hope-v2/node-exporter` has no endpoints.
  - Base's own DaemonSet (cluster-monitoring.yaml, hostNetwork :9100) is not installed in the lab. It would collide with the kube-prometheus-stack exporter on :9100.
  - With the lab-only job, 9 of 9 node targets were up and `node_boot_time_seconds` had 9 series.
  - Node alerts then evaluated for the first time: **NodeFilesystemFillingUp fired for lab-gpu-1** (> 85 %), invisible before.
- **Logs per node:** a busybox pod pinned to each node printed 3 marker lines, then Loki was queried.
  - 7 of 9 nodes delivered 3 of 3. **lab-cpu-1 and lab-cpu-3 delivered 0 of 3.**
  - Both alloy pods were Running, with 0 warn or error lines. Their tailers kept retrying files of pods deleted on 11-23 (lab-cpu-3 since 15:13Z):
    "skipping update of position for a file which does not currently exist", 1 800 and 720 times in 30 min. They never picked up new pods.
  - After `kubectl delete pod` of those two alloy pods (11:49:44Z), both nodes delivered 3 of 3.
  - This is the r3 "lab-cpu-1 logs missing" cause, and lab-cpu-3 had it too.

### F1 — store refuses recordings (11:53–12:30Z)
- **Inject:** `mc quota set lab/hope-recordings-arcaai --size 1MiB` at 11:53:29Z, **below** the bucket's 3.6 GiB. Every PUT is refused at once
  (`XMinioAdminBucketQuotaExceeded`), and nothing lands in SILO. Then 2 synthetic sessions × 960 s.
- **Restore:** `mc quota clear` at 12:12:21Z. Then a 120 s check session stored normally: the per-pod counters were unchanged, and the bucket went
  947 → 956 objects.

| Alert (`for`, severity) | Pending | Firing | Alertmanager | Resolved |
|---|---|---|---|---|
| SttRecordingChunkUploadsFailing (10m, ticket) | 11:54:40 (first refused chunk ≈ 11:54:10) | 12:04:39 | ticket 12:04:54 | Prom 12:15:00, Alertmanager by 12:16:45 |
| SttRecordingsLost {final_chunk, raw_wav, processed_wav, transcript, metadata} (0m, page) | — | 12:10:45 (sessions finalized ≈ 12:10:15) | 5 × page | 12:20:00 (the `[10m]` window) |
| MinIOCapacityLow | — | **not fired** (correct: quota, not a full disk) | — | — |

- **Counters at finalize (`kubernetes-pods`, summed over both stt pods):** chunk 63, and each finalize artifact 2 (one per session).
  - The Service job `stt` read chunk 31 and each artifact 1, which is only one pod's values.
  - After the check session it read chunk **32** with no new failure: the scrape had moved to the other pod.
  - So the Service series overcounts on alternation, which is the defect d7cbc6c's per-pod preference avoids.

### F2 — Valkey memory filling fast (12:30–13:04Z, no sessions)
- **Inject:** `e16:filler:1..300` (1 MiB random values, about 1.2 MiB each in Valkey) at about 1 key per second, 18 → 393 MiB (77 % of 512 MiB) by 12:35:42Z.
  Then held for 780 s. Hard stop was 80 %.
- **Restore:** `UNLINK e16:filler:1..300` at 12:49:13Z (300 removed, 0 left), back to 18 MiB.

| Alert | Pending | Firing | Alertmanager | Resolved |
|---|---|---|---|---|
| RedisMemoryFillingFast (2m, page) | 12:33:00 (+2.6 min into the fill) | 12:35:00 | page 12:35:03 | 12:39:45, about 4 min after the fill stopped |
| RedisMemoryHigh (≥ 70 %, 10m, ticket) | 12:35:30 | 12:45:30 | ticket 12:45:54 | 12:49:45, about 30 s after UNLINK |
| RedisMemoryNearMax (85 %), RedisMemoryExhausted (98 %) | — | **not fired** (correct: peak 77 %) | — | — |

- The predictive page came 10.5 min before the 70 % ticket, and at about 45 % of maxmemory. That is the early warning r2 lacked (E-9 §10.8).

### F3 — one replica's scrape lost (13:04–13:23Z, no sessions)
- **Inject:** Chaos Mesh NetworkChaos `partition` between prometheus and `hope-stt-5b6d678655-c9wcg`, direction both, 480 s, from 13:04:28Z.

| Alert | Pending | Firing | Resolved |
|---|---|---|---|
| TargetDown {pod hope-stt-…c9wcg} (5m, ticket) | 13:05:00 | 13:10:00 (Alertmanager 13:10:02) | 13:12:45 to 13:13:25, as the chaos expired (deleted 13:12:52) |
| TargetDown {Service hope-stt:8861} | flapped pending ↔ inactive 5 times, 13:05–13:12 | **never fired** | — |

- Only the per-pod target turns one replica's loss into an alert. The Service target sees it on about half the scrapes, and `for` resets each time
  a scrape lands on the healthy pod.

### F4 — STT ingest lag (13:23–14:05Z)
- **F4a (aborted, 13:24–13:27):** `delay 1500ms`, direction `to` (stt → redis pods). **No effect:** ingest p95 stayed 0.0475 s.
  STT dials the Valkey **Service ClusterIP**. The ClusterIP is translated on the node, after the pod's tc egress filter, and that filter matches only
  target pod IPs. The chaos object was deleted and the probe stopped.
- **F4b:** the same delay with `direction: both`, so Valkey's replies to the STT pod IPs are delayed. 960 s from 13:28:56Z, under 10 synthetic sessions × 1 260 s.

| Alert | Pending | Firing | Resolved |
|---|---|---|---|
| SttIngestLagHigh (p95 > 1 s, 10m, ticket) | 13:30:45 | 13:40:45 (Alertmanager 13:40:49) | 13:50:30 to 13:51:02 (chaos deleted 13:45:36) |
| SttAudioXaddSlow (gateway → Valkey) | — | **not fired** (correct: the gateway path was untouched) | — |
| SttRelayLagHigh | — | not fired | — |

- **Ingest p95:** 0.05 s before; **10 s (the top histogram bucket) every minute from 13:31 to 13:45**; 0.0475 s at 13:51.
- **Sessions:** 10 of 10 finished, 0 resumes, 3 frames unacked at the end, the same trailing-frame pattern as the earlier runs.
  The delay slowed transcription but cut no session.

## 3. Analysis
- **Measured:** every rule exercised here fires and resolves on its designed timing. The recording-loss pair (d7cbc6c) gives a ticket
  while snapshots fail and a page per lost artifact at finalize, with no full disk needed and no false MinIOCapacityLow.
  RedisMemoryFillingFast pages about 10 min ahead of the 70 % rule.
- **Measured:** scraping through a Service is wrong for N ≥ 2 in two ways:
  - its counters jump between replicas (F1: 31 → 32 with no failure);
  - its `up` cannot hold a 5-min `for` when one replica is down (F3).
  Only api and stt are scraped per pod today.
- **Measured:** the base node-exporter design has the same single-target flaw. Per-node scraping found a real filesystem alert on lab-gpu-1.
- **Measured:** alloy's Kubernetes pod discovery can go stale silently. Its tailers keep retrying deleted files, it ships nothing new, and no rule
  watches for it. Log loss on a node is therefore invisible until someone searches for a line.
- **Inferred:** F4a shows a lab-method limit, not a product fault. Chaos Mesh's pod-IP filters need `direction: both` (or the target's
  egress) when the client uses a ClusterIP.

## 4. Findings → guide
1. **Scrape every replica:** add `prometheus.io/scrape` annotations, or PodMonitors, to guardrail, harness, harness-worker, text, tts and nlp.
   Keep the Service jobs only for single-replica health, or drop them. Rules on counters must select `job="kubernetes-pods"` (as d7cbc6c does).
2. **node-exporter:** scrape per node (`kubernetes_sd` role node or endpoints), never a static Service target. Don't install base's DaemonSet next to
   another exporter on hostNetwork :9100.
3. **Log shipping coverage needs an alert:** for example, a rule on no log lines from a node in Loki for N minutes (a Loki ruler or a canary
   line per node), or alloy's own `loki_source_file_*` / discovery metrics per node. Restart alloy when discovery goes stale.
4. **nlp `/metrics` returns 404** in this build: its target is down all the time, and nlp is unmonitored.
5. **lab-gpu-1 filesystem above 85 %:** NodeFilesystemFillingUp is firing; it needs an owner look (lab-standing, not caused by E-16).
6. **Chaos method:** for ClusterIP clients use `direction: both`, and verify the effect on a metric within 2 min before relying on a run.

## 5. Caveats
- One run per fault; Profile S. The data tier is ×1, so the failover, replica, Sentinel, CNPG and ack-durability alerts are untested (E-14 / Profile M).
- F1 used a bucket quota, not a full disk. The STT code path counts every upload failure the same way (verified: `XMinioAdminBucketQuotaExceeded`
  counted). The XMinioStorageFull path itself was seen in E-9 r3b.
- **Alertmanager receipt** is the active-alerts API, not a notification channel. Whether pages reach a pager is outside the lab
  (no receiver is configured to an external service).
- The F4b ingest p95 is capped at the 10 s top bucket, so the true lag during the delay is ≥ 10 s and was not resolved further.
- The alloy restart on lab-cpu-1/3 changed lab state, which E-16 needed to get logs. The stale discovery is recorded from before the restart.
- **Raw:** `E-16-raw/run.tgz` (P0 files, f1/f2/f34 logs, f2 fill log, f4b lag series, alert sampler, ALERTS range, probe logs and json).

## 6. Fix verification in the lab (orchestrator ask, 2026-11-24 14:15–14:30Z)
- **89d44ac, scrape every replica:** applied as the lab takes base config.
  - What changed: `metrics-services.yaml` (8 headless `<svc>-metrics` Services) applied to hope-v2; the lab `prometheus.yml` replaced with base 8ccf657's
    file plus the lab-only `node-exporter-nodes` job (no other difference outside comments); promtool OK; reload successful.
  - **PASS:** `count by (job)(up)` = Ready pods: stt 2, text 2, guardrail 2, harness 2, tts 2, nlp 2 (all `up`=0, see below), api-gateway 1 (api at 1/1).
    Each target is `<pod IP>:<port>`.
  - **Base node-exporter job now has 0 targets.** The headless Service has no endpoints in the lab, so there is no `up` series and **no TargetDown**.
    Only ExpectedTargetCountMismatch (job count < 26) would notice. Without the lab job the count is 25, so it fires after 15 min.
    Before the fix the gap was a firing TargetDown; now it is silent except for that count.
- **8ccf657, LogShipperSilent:** loaded (platform rules = d7cbc6c + this rule only).
  - **Not quiet: pending on lab-srv-1, -2 and -3.** Their 30-min `rate(otelcol_exporter_sent_log_records_total)` is 0.
    The other 6 nodes range 0.02–1.23 records/s.
  - Those 3 alloy agents are healthy: the E-16 markers from lab-srv-1/2/3 reached Loki 3 of 3.
  - They have nothing to ship. Alloy discovers only `metadata.namespace=hope-v2` pods on its node, and the control-plane nodes run none besides
    alloy itself. So "a node always has something logging" does not hold there.
  - **Will false-fire after 30 min** on every node with no hope-v2 workload.
- **NLP `/metrics` 404 = lab config, not an old image:**
  - The pod env has no `NLP_METRICS_ENABLED`. `OTEL_METRICS_ENABLED=false` comes from envFrom ConfigMap `hope-platform-config-*`, which is
    `base/config/platform.env:34`.
  - The dev, staging and prod overlays override it to `true`; the lab-multinode overlay does not.
  - `GET /metrics` from inside the pod returns 404. Image nlp@5f6b6288.

### 6.1 Re-check of 4a0c985 (orchestrator ask, 2026-11-25 17:38–17:45Z; lab state since the 14:15Z apply, LAB-DRIFT)
- **ScrapeJobNoTargets: PASS (fires as designed).** The rule is loaded (health ok). It fires for `job="node-exporter"`: the base DaemonSet is not
  installed in the lab, so that job has no targets. This is the known lab gap. Node metrics come from the lab-only `node-exporter-nodes` job.
  The silent 0-target case from §6 now raises an alert.
- **LogShipperSilent (gated on nodes with hope-v2 workload pods): PASS.** The rule is loaded and `inactive`. Nothing is pending on lab-srv-1/2/3,
  so the false pending of §6 is gone.
- **NLP `/metrics`: PASS.** The pod env has both `OTEL_METRICS_ENABLED=false` (base platform.env) and `NLP_METRICS_ENABLED=true` (the
  4a0c985 nlp.yaml value, set in the lab by `kubectl set env`). `GET :8864/metrics` returns Prometheus text (python_gc_*), so the app reads
  `NLP_METRICS_ENABLED` first. Job `nlp` has 2 per-replica targets (10.42.6.114, 10.42.2.23), both `up`, with 6 `nlp_*` series.

## Scripts and how to reproduce
- Scripts and runbook: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e16/README.md` (all E-16 scripts, steps, runs, deviations).
- Entry scripts: P0 `bash e16-p0.sh` then `bash e16-p0b.sh` on lab-srv-1 (VM 610); faults on pve-node1: `bash e16-f1.sh`, `bash e16-f2.sh`, `bash e16-f34.sh`, `bash e16-f4b.sh` (F4b replaces the F4 half of `e16-f34.sh`, which used `direction: to`).
- Gate: `pvesm status` local-lvm < 86.5 % before each script; the evidence sampler `e16-alerts-sampler.sh` is started by `e16-f1.sh`.
- Raw data: `E-16-raw/run.tgz` (this directory).
