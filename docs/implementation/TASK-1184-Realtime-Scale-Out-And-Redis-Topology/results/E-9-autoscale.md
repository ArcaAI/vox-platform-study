# E-9 — autoscale up/down, KEDA on (Profile S lab with Profile M's gateway ScaledObject; api+text sha-3ff006ea, rest sha-b8eb99e5), 2026-11-24

## Summary
- **r1: STOPPED BY THE DISK GUARD at +617 s, not a product verdict.** local-lvm reached 88.00 % on the scale-out's image pulls (api image on
  lab-cpu-2 and lab-cpu-4, KEDA image on the operator restart) plus data-volume churn. The scale-down half under live sessions was not run.
- **r1 did measure:**
  - **Scale-up on the session signal works:** 2→3 at 48 live sessions (24/pod against the threshold of 20) and 3→4 at 67. The HPA acted
    17–51 s (2→3) and 34–68 s (3→4) after the threshold was crossed (session samples are 34 s apart), and the new pods took about 2 min to be Ready.
  - **Scale-down at idle follows the shipped behaviour to the second:** 4→3 exactly 1 800 s after the load stopped, then 3→2 601 s later.
  - **Scale-out does not rebalance:** sessions stay on the pod they connected to. At +621 s the two original pods held 41 and 39 sessions,
    the new ones 14 and 2.
  - **Gateway memory under load:** the busiest pod went 554 → 662 Mi at 41 sessions (about 2.6 Mi per session); the rest stayed 476–505 Mi.
- **Defect reproduced (phase 0): the memory trigger pins the gateway at max.** With no load, the shipped ScaledObject took hope-api 2→4 within 47 s, reason "memory resource utilization (percentage of request) above target" (97–99 % of the 512 Mi request against 80 %).
  The orchestrator fixed this (1 Gi request in `components/realtime-autoscaling/gateway`); its 10-min idle validation is §9.
- **Also found and fixed in the lab:** keda-operator had restarted 582 times since install, because Profile S never bound its read role in
  hope-v2 (OD-W7-36b).
- **r2: FAULT run (§10).**
  - A Valkey OOM at the 100-session peak lost the audio of 35 of 100 sessions (175 867 frames, about 3.9 h), because real ASR sits above its
    knee and the fleet cap was unset.
  - Every one of the 18 closes with 1012 on scale-down (4→3, 3→2) resumed within 0.5 s.
  - The gateway also throttles its own `/metrics` (429), which blinded KEDA for 16 min.
- **r3 (§11, synthetic STT): AC-7 drains PASS.** 100/100 sessions intact. 4→3 drained 34 sessions with 1012, and all resumed in 0.04–0.54 s.
  One node stall on lab-cpu-4 (cause not determined) was absorbed by the client; its 37 closes with 4409 are the designed fence.
  **3→2 was blocked** by the memory trigger at 1 Gi: the idle heap sat at 52–56 % of request.
- **r3b (§11.7): the 1536Mi request fixes it.** At idle the HPA reads 29–32 %, and 3→2 happened at +329 s with a 300 s window.
- SILO filled during r3 (§11.6). Owner-approved cleanup of today's test audio.

## 1. Setup
- **Build:** api and text on sha-3ff006ea, every other image on sha-b8eb99e5. STT ×2 pinned to lab-cpu-2/3 (HPA 2/2); not autoscaled (§7).
  Valkey ×1. Production trim (30 s).
- **KEDA:** 2.21.0, `watchNamespace=hope-v2`. Profile M's gateway objects are rendered from `overlays/profile-m` (`kubectl kustomize`) and applied by
  hand: RoleBinding `keda-operator` (platform-rbac), NetworkPolicy `allow-keda-operator-to-prometheus` (platform-ingress), Role/RoleBinding
  `keda-scale-hope-api`, ScaledObject `hope-api` and PDB `hope-api` (minAvailable 1). Profile S's CPU HPA `hope-api` was deleted (saved and restored after).
  - `w7/e9-keda-shipped.yaml`: as Profile M ships it. One lab change: sessions threshold **20/pod**, a test parameter to exercise 2→4 at
    100 sessions, not a sizing. Triggers: sessions (AverageValue 20), worst-pod XADD p95 (Value 0.1 s), CPU 75 %, memory 80 %. Min 2, max 4.
    Up: 2 pods per 60 s, no window. Down: 1 800 s window, then 1 pod per 600 s. Polling 15 s, cooldown 300 s.
  - `w7/e9-keda-ramp.yaml`: the same, minus the memory trigger (see phase 0).
- **Gateway:** request 500m CPU / 512 Mi, limit 2 CPU / 2 Gi; drain grace 90 s.
- **Load:** `e4-probe-e9.mjs --log-all`, speech-0.wav, agent `lab-realtime-transcription-vllm` (real ASR on the two vLLM GPUs; E-1 knee about
  64 streams), stagger 6 s, three groups:
  - G1 30 × 6 420 s from +0;
  - G2 20 × 3 720 s from +180 s;
  - G3 50 × 1 200 s from +300 s.
  - The planned shape: 100 by +10 min; 50 from +30 min; 30 from +67 min; 0 at +110 min.
- **Samplers** (lab-srv-1):
  - `w7/e9-sampler.sh`, every 5 s: deploy spec/ready, KEDA HPA current/desired and its metrics, pods. Every 15 s: per-pod live sessions from
    the trigger's own series, plus follow-logs of every gateway pod.
  - `w7/e9-mem-sampler.sh`, every 15 s: per-pod working set from metrics-server.
- **Chain:** `w7/e9-chain.sh` (deployment 8d9a903, r2 changes d464b29).

## 2. Procedure (r1)
`/root/e9-chain.sh` on pve-node1 from 01:35:35Z:
1. KEDA objects applied, operator restarted (01:35–01:36).
2. **Phase 0,** shipped ScaledObject, no load, 180 s (01:36:42–01:39:47).
3. ScaledObject deleted, the gateway set to 2 by hand, the ramp variant applied (Ready 01:40:36).
4. **Ramp T0 01:41:37Z.**
5. Guard stop at 01:51:53Z (+617 s).
6. Settle to 2 at 02:32:20Z.
7. Restore at 02:34:56Z.

## 3. Process
- The keda-operator crash loop was diagnosed before the run. Every restart died with "failed to wait for triggerauthentication caches to sync",
  after "scaledobjects.keda.sh is forbidden: User system:serviceaccount:keda:keda-operator cannot list … in the namespace hope-v2".
  The lab is Profile S, which does not list `components/keda/platform-rbac`; Profile M does. Binding it fixed the operator at once.
- **PDB conflict:** server-side apply refused `.spec.minAvailable` and the `hope.arcaai/profile` label on PDB `hope-api`. Their owner is field
  manager `lab-w7` (the hand-applied Profile S install, 2026-11-21T01:36:45Z). It is a lab artifact (two apply managers), not a deployment
  defect. Profile M's value was force-applied at phase 0; the restore sets 0 again. Before-state: `E-9-raw/r1/run.tgz` (pdb-before.yaml).
- **Disk guard (r1 stop):** local-lvm went 87.74 → 88.00 % in 16 min (about 4.6 GB).
  - Phase 0's scale-out placed gateway pods on lab-cpu-2 (g9rsx, pull 01:36:35–01:37:15) and lab-cpu-4 (b6l7l, pull 01:37:31–01:46:09),
    neither of which had the api image (541 MB compressed).
  - The operator restart pulled the KEDA image.
  - Thin volumes keep what they once held until fstrim: fstrim afterwards returned 4.1 + 3.0 GB from lab-cpu-1/2's `/data` and 7.6 GB from
    lab-cpu-2's `/data-medisk`.
  - After fstrim: 87.63 %. All four CPU nodes now hold the api image, so r2 pulls nothing.

## 4. Results (r1)
**Phase 0** (no load, shipped ScaledObject with the memory trigger):

| Time | Spec / ready | HPA metrics | Event reason |
|---|---|---|---|
| 01:36:41 (Ready) | 1 → 2 | — | KEDA min 2 |
| 01:36:43 (first sample) | 3 / 2 | memory 99 %, CPU 2 %, sessions 0 | "New size: 3; reason: memory resource utilization (percentage of request) above target" |
| 01:37:28 | 4 / 3 | memory 97 %, CPU 3 % | "New size: 4; reason: memory …" |
| 01:39:47 | 4 / 4 | memory 97 % (average 525 MB) | — |

**Ramp** (T0 01:41:37Z; times from T0):

| Time | Live sessions (per pod) | Spec / ready | HPA sessions metric (per pod) | Note |
|---|---|---|---|---|
| +281 s | 43 (22 / 21) | 2 / 2 | — | threshold 40 crossed |
| +298 s | 48 | **3** / 2 | 24 | "New size: 3; reason: external metric s0-prometheus" |
| +309 s | 48 | 3 / 3 | 16 | |
| +383 s | 61 (30 / 28 / 3) | 3 / 3 | — | threshold 60 crossed |
| +417 s | 67 | **4** / 3 | 22.3 | "New size: 4" |
| +536 s | 81 | 4 / 4 | 21.75 | the 4th pod Ready about 2 min after creation (startup probe) |
| +617 s | 96 (41 / 39 / 14 / 2) | 4 / 4 | — | **guard stop: probes stopped** |
| +2 417 s | 0 | **3** | sessions 0, CPU 4 % | "All metrics below target": exactly 1 800 s after the load ended |
| +3 018 s | 0 | **2** | — | 601 s later (1 pod / 600 s) |

- **Sessions:** 100 of 100 started (G1 30, G2 20, G3 50). **0 closes, 0 resumes, 0 errors** during scale-up. Frames sent: 197 976 / 93 228 /
  101 798. The 15 / 15 / 42 frames unacked at the end were in flight when the probes were stopped.
- **Memory (working set):**
  - before load 554 / 484 Mi;
  - btt9f 554 → 585 (+312 s) → 627 (+494 s) → 662 Mi (+554 s, 39–41 sessions);
  - g9rsx 476–505 Mi;
  - the new pods 446–488 Mi.
- **Gateway logs during scale-down:** each removed pod logged "Shutdown signal received", "Service is shutting down" and "Waiting for load
  balancer drain" (3 pods over the run). No sessions were live then.
- **Raw:**
  - `E-9-raw/r1/run.tgz`: setup, sampler, phase0-hpa, ramp-hpa-scaledobject, events, keda-operator, gateway-logs.tgz, the three
    probe.json.gz, e9-changes.log, pdb-before.yaml.
  - `E-9-raw/r1/mem.txt.gz`: the whole memory sampler; it continues into §9 and r2.

## 5. Analysis (r1)
- **Measured:** the session trigger scales the gateway out as designed. The HPA asks for `ceil(sum / 20)`, and the event names the session metric.
  The reaction time (17–68 s from crossing to the new desired count, bounded by the 34 s sample spacing) is KEDA polling (15 s) plus the Prometheus scrape and rule interval.
  The new pod's start (about 2 min to Ready) dominates the time to capacity.
- **Measured:** scale-out does not move existing sessions. A WebSocket stays on the pod it opened on, so only NEW sessions reach a new pod
  (Traefik spreads them evenly over all pods). The trigger is an average (`sum / replicas`), so it is met while the oldest pods carry about
  twice the target (41 against 20). Per-pod capacity must be sized for that skew, or the trigger should read the busiest pod as well.
- **Measured:** the scale-down timing follows the shipped HPA behaviour exactly (1 800 s window, then 1 pod / 600 s).
- **Measured (phase 0):** with a 512 Mi request the memory trigger alone holds the gateway at `maxReplicaCount`, at idle. A gateway's idle working
  set (480–555 Mi) is already above 80 % of the request.
- **Inferred:** with the fix's 1 Gi request, 662 Mi at 41 sessions is 65 % of request. At about 2.6 Mi per session the 80 % trigger (819 Mi)
  would fire near 100 sessions on one pod, so memory stays a secondary signal, as intended.

## 6. Findings → guide
- Profile S → M: `keda/platform-rbac` must be applied before (or with) KEDA's first ScaledObject. Without it the operator crash-loops on a cache
  timeout, and `kubectl logs` shows the "forbidden" line only before the stack trace.
- A HPA memory trigger counts against the REQUEST. Set the request above the measured idle working set plus headroom, or the trigger
  pins the target at max (fixed: 1 Gi).
- Sessions do not rebalance on scale-out. Size `threshold` for the busiest pod, not the average: in this ramp the busiest pod held 2× the average.
- Pre-pull the gateway image on every node it can schedule to. A cold node adds a pull (here up to 9 min) to the scale-out and writes GBs to the
  node disk.
- Thin-provisioned lab disks: schedule fstrim during long load runs.

## 7. Caveats
- r1 is not a verdict on AC-7's scale-down half: no session was live when a pod was removed.
- **STT autoscaling NOT RUN.**
  - The STT ScaledObject is opt-in and needs the owner's GPU approval.
  - STT is pinned to lab-cpu-2/3.
  - A third STT pod would pull about 16 GB onto local-lvm.
- The ASR agent is real vLLM, so at 100 streams ASR runs above its E-1 knee (about 64). The gateway verdict is acks and session survival.
- The sessions threshold (20) is a test parameter, not a sizing.
- One repetition.
- Phase 0's pulls are an artifact of the lab's cold nodes.

## 9. Memory-trigger fix validation (1 Gi request, shipped ScaledObject, 10 min idle) — PASS
- **Ask (orchestrator, 2026-11-24):** the fix in `components/realtime-autoscaling/gateway` (deployment worktree task-1184-w8c) sets hope-api's
  memory request to 1 Gi (limit 2 Gi). Check that the shipped ScaledObject, memory trigger included, holds 2 idle gateways.
- **Procedure:** `w7/e9-validate.sh` (deployment cce4e36), 02:35:10–02:46:49Z.
  1. CPU HPA deleted.
  2. `kubectl set resources deploy/hope-api -c api --requests=memory=1Gi`, 2 replicas (rollout).
  3. `e9-keda-shipped.yaml` applied (Ready 02:36:43).
  4. Sampled every 17 s for 600 s.
- **Result: PASS.**
  - Spec replicas were 2 in all 35 samples (max 2).
  - HPA `[current, desired]` = `[2, 2]` throughout.
  - The memory Utilization the HPA reports: **46–47 %** of request. Working set 480–504 Mi per pod.
  - CPU 2–10 %; both session and latency metrics 0.
  - The HPA had no events.
- **Restore:** ScaledObject deleted, request back to 512 Mi, the saved CPU HPA `hope-api` (1/1) re-applied, PDB minAvailable 0 (`lab-w7`).
- **Headroom (from r1):** the busiest pod at 41 sessions (662 Mi) is 65 % of 1 Gi. The 80 % trigger is about 157 Mi (about 60 sessions at
  2.6 Mi each) above that.
- **Raw:** `E-9-raw/validate.txt`.

## 10. r2 — FAULT RUN (Valkey OOM at the 100-session peak), 2026-11-24 02:47–04:44Z
### 10.1 Summary
- **FAULT: not a valid AC-7 verdict, and it lost audio.**
  - At 100 sessions on real ASR (above this estate's knee, about 64), the audio backlog grew Valkey linearly to its 512 MB `maxmemory`
    (`noeviction`).
  - From +1 336 to +1 679 s (03:11:51–03:17:34Z) every write was refused ("OOM command not allowed").
  - **35 of 100 sessions ended with audio never acked: 175 867 frames, about 3.9 h of audio** (frame 80 ms).
  - All 35 lost their last ack in or just after the OOM window: last ack ≤ +1 785 s, and 27 of them before +1 700 s.
  - The fleet cap `stt.capacity.maxStreams` was 0 (unlimited), so nothing refused the excess.
- **Scale-down under live sessions: PASS on the drains that ran.** 4→3 at +3 502 s (31 live sessions) and 3→2 at +4 105 s (17 live).
  - **18 closes with 1012 (17 sessions; g1-18 twice). Every one resumed on a peer within 0.04–0.47 s.**
  - No further close or error followed any of them.
  - 0 frames lost in 16 of the 17; g1-29 ended with 1 frame unacked (its last frame at finalize, about 20 min after its drain).
- **Second defect: the gateway throttles its own `/metrics`.** From +5 440 to +6 400 s (04:20–04:36Z) every gateway scrape failed
  (`up` = 0, all pods and the service job). The gateway answered `GET /metrics` with **429** (`ThrottlerException`, tier `default`, limit 150 per
  60 s, retryAfter 16). KEDA logged FailedGetExternalMetric for both Prometheus triggers, and its fallback held the replica count. Meanwhile
  17 sessions were live.
- **Final transcripts:** 0 duplicated in 47 309. Coverage gaps (> 3 s of audio with no final) occur in sessions hit by the OOM; see §10.4.

### 10.2 Procedure
- `RUN=e9r2 SKIP_P0=1 /root/e9-chain-r2.sh` (deployment d464b29), started by unit `e9r2` after §9.
- Ramp variant ScaledObject (Ready 02:48:34). **T0 02:49:35Z**; same three groups as r1.
- fstrim of the lab VMs every 10 min: local-lvm held between 87.60 and 87.64 %.

### 10.3 Results — timeline (from T0)
| Time | Live sessions (probe side) | Valkey used | Spec | Event |
|---|---|---|---|---|
| +309 s | 49 | 63 MB | 2→3 | sessions 24.5/pod |
| +417 s | 67 | 82 MB | 3→4 | sessions 22.7/pod |
| +600 s | 98 | 104 MB | 4 | |
| +1 200 s | 100 | 472 MB | 4 | growth ~50 MB per 2 min since +600 s |
| **+1 336 – 1 679 s** | 100 → 6 | 524–537 MB | 4 | **OOM**: 1013 sheds; resumes loop and fail |
| +1 800 s | 31 | 345 MB | 4 | G3 ended (+1 500–1 800 s); backlog drains |
| +2 040 s | 31 | 64 MB | 4 | |
| +3 502 s | 31 | 57 MB | **4→3** | 1 800 s after the drop below 60. Drain: 9 × 1012, all resumed |
| +4 105 s | 17 | 47 MB | **3→2** | 1 pod / 600 s. Drain: 9 × 1012, all resumed |
| +5 440 – 6 400 s | 17 | 41 MB | 2 | **/metrics 429**: no session signal (KEDA fallback) |
| +6 721 s | 0 | 27 MB | 2 | probes done |

- Gateway logs over the run (all pods):
  - 38 587 "Error forwarding audio frame";
  - 5 267 "OOM command not allowed…";
  - 4 316 "Failed to setex key";
  - 2 319 "Shedding an STT socket — audio writes backed up";
  - 1 480 "Continuing a streaming session held before (resume on any pod)";
  - 1 084 "Session owned by another gateway pod now (fenced out)".

### 10.4 Data integrity (every session; `E-9-raw/r2/session-audit.txt`, script `audit.py`)
| Group | Sessions | Frames sent | Unacked at end (loss) | Sessions with loss | 1013 closes | 1012 closes | Resumes | Closes not followed by a resume | Finals | Duplicate finals |
|---|---|---|---|---|---|---|---|---|---|---|
| G1 (30 × 107 min) | 30 | 1 727 065 | **119 713** | 12 | 1 454 | 14 | 1 388 | 81 | 25 836 | 0 |
| G2 (20 × 62 min) | 20 | 805 540 | **54 438** | 6 | 941 | 4 | 907 | 38 | 11 555 | 0 |
| G3 (50 × 20 min) | 50 | 717 123 | **1 716** | 17 | 2 179 | 0 | 2 053 | 130 | 9 918 | 0 |

- "Unacked at end" = frames sent minus 1 minus the last ack, at session end: audio the server never acknowledged, i.e. loss. Frames
  unacked and then re-sent after a resume are not counted.
- The two worst sessions (g1-28, g1-11) lost 60 648 and 58 803 frames (about 81 and 78 min): their last ack came at +1 737 / +1 783 s and none
  came after. The SDK's resume window ran out during the OOM, and the probe kept counting queued frames to the end of the session.
- **The 249 closes not followed by a resume all came in the OOM window.** Every 1012 (drain) close resumed.
- Final transcripts: no duplicates (same start and end). The coverage gaps (audio time with no final, > 3 s) are 258 / 194 / 355 per group;
  they fall in the sessions hit by the OOM and match the unacked audio.

### 10.5 Analysis
- **Measured:** with ASR above its knee and no fleet cap, the audio backlog grows without bound until Valkey's noeviction OOM.
  Unconsumed entries are not trimmed, by design, so a slow consumer keeps them. The OOM then sheds every session (1013), and resumes cannot
  write either, so sessions run out of resume window. The loss is explicit to the client: the SDK raised errors, and unacked frames are known
  to the client. It is still loss.
- **Measured:** the drain on scale-down works: 18 of 18 closes with 1012 resumed within 0.5 s, losing nothing. That is AC-7's "scale-down
  never cuts a live session" for the drains that ran, but at 31 and 17 sessions, after the fault.
- **Measured:** the gateway's tiered throttler covers `/metrics`. Once the scrapes from one source exceed 150 per min, or share a bucket
  with other traffic, the scrapes fail, and the session trigger goes blind. The traffic that used the bucket was not identified here.
- **Inferred:** a fleet cap at about the knee (E-10 showed it refuses with 429 at create) would have kept Valkey bounded. The plan's synthetic STT
  removes the ASR knee for AC-7 (r3).

### 10.6 Findings → guide
- `stt.capacity.maxStreams` unset (0) is not safe above the ASR knee. The backlog fills Valkey to noeviction OOM and loses audio. Set the fleet
  cap from the measured knee (70–80 %), and alert on Valkey memory and stream backlog before `maxmemory`.
- `/metrics` (and the health routes) must be exempt from the gateway throttler. Otherwise autoscaling and alerting lose the gateway under load.
- The drain on scale-down holds (1012 → resume on a peer in < 0.5 s).

### 10.8 Alerts during r2 (orchestrator question, 2026-11-24; E-16 input)
- **Rules loaded:** the lab Prometheus has 97 alerting rules, including the realtime-observability groups (`realtime_audio`,
  `realtime_redis`, `inference_scaling`). Query: `ALERTS{alertstate="firing"}`, 02:47–04:44Z, step 60 s.
- **Fired** (times from T0; OOM window +1 336–1 679 s):

| Alert (severity, `for:`) | Firing | Lead over the OOM |
|---|---|---|
| InferenceAtCapacityCeiling, hope-stt / vllm-asr-gpu0 / gpu1 (ticket) | +845 → +1 865 / 1 925 / 2 045 | **+491 s early: the only early warning** |
| SttEouFinalLatencyHigh (ticket) | +845 → +1 985 | +491 s early |
| RedisWritesRejected (page, `for` 0, `increase(redis_errors_total{err="OOM"}[5m]) > 0`) | +1 385 → +1 985 | 49 s after the OOM began |
| SttAudioFramesDropped (ticket) | +1 385 → +1 925 | after |
| SttFleetAdmissionUnenforced (ticket, `for` 0, `increase(stt_admission_fleet_skipped_total[10m]) > 0`) | +1 385 → +2 225 | **correct by design**: it reports fleet admission SKIPPED because Redis could not answer (rule comment), not an unset cap. Redis refused writes in the OOM window, so it fired then |
| RedisMemoryExhausted (page, ≥ 98 %, `for` 2 min) | +1 505 → +1 625 | after |
| **RedisMemoryHigh** (ticket, ≥ 70 %, `for` 10 min) | +1 745 only (one sample) | **after**: 70 % was crossed at about +1 130 s, and `for: 10m` delayed it past the OOM |
| RedisMemoryNearMax (> 85 %, `for` 10 min) | never | memory was above 85 % for less than 10 min |
| InferenceScalerFallback, hope-api (ticket) | +6 125 → +6 365 | the `/metrics` 429 window |
| TargetDown, hope-api pods and service (ticket) | +5 705 → +6 425 | the `/metrics` 429 window |

- **Finding (E-16):** at this growth rate (about 25 MB/min), the memory warnings come too late. With `for: 10m`, RedisMemoryHigh (70 %)
  fires after the OOM, and NearMax (85 %) never fires. Only the capacity-ceiling and EOU-latency tickets gave warning (8 min ahead).
  A memory alert needs a rate term. **Fixed by the orchestrator:** `RedisMemoryFillingFast`
  (`predict_linear(redis_memory_used_bytes[5m], 900) >= (redis_memory_max_bytes > 0)` for 2m, page; deployment worktree task-1184-w8c f22b523).
  On r2's curve it would have paged about 8 min before the OOM; it was applied to the lab on 2026-11-24, before r3 (E-16): `realtime.rules.yml` in
  ConfigMap `prometheus-alert-rules-m778h8hc6k` was replaced with f22b523's file (the lab key was byte-identical to its parent) and
  Prometheus reloaded; the rule loads in group `realtime_redis`, `for` 120 s.
- SttFleetAdmissionUnenforced behaved correctly (see the table). The risk of an unset cap is now covered by memory-based admission
  (OD-W7-47, W8 F9: NEW sessions refused 429 `STT_CAPACITY_EXCEEDED` scope `store_memory` at ≥ 80 % of Valkey maxmemory; resumes never refused).

### 10.7 Caveats
- One run, faulted.
- The scale-down evidence comes from 31 and 17 sessions after the OOM, not from the planned 50 and 30.
- The `/metrics` 429 window came after both scale-downs, so it did not change any scaling decision here.
- **Raw:** `E-9-raw/r2/run.tgz` (sampler, three probe.json.gz, events, keda-operator, gateway logs, ramp-hpa-scaledobject, chain log),
  `E-9-raw/r2/mem.txt.gz`, `E-9-raw/r2/session-audit.txt`.

## 11. r3 — synthetic STT, 2026-11-24 07:14–09:58Z — drains PASS, 3→2 BLOCKED by the memory trigger (fixed: 1536Mi, §11.7 r3b)
### 11.1 Summary
- **Data integrity: PASS.** 100 of 100 sessions finished. 0 coverage gaps, 0 duplicated finals in 86 330. Unacked at the end:
  1–3 frames (≤ 0.2 s) in 6 sessions, which is the trailing frame at finalize, also seen in sessions with no close at all.
- **Scale-up on the session signal: PASS.** 2→3 at +298 s and 3→4 at +446 s. The new pods were Ready in 12 s and 62 s (images pre-pulled).
- **Scale-down under live sessions: PASS where it ran.** 4→3 at +3 564 s, which is 1 800 s after g3's load left the fleet, as configured.
  **34 closes with 1012** (20 in g1, 14 in g2). **Every one resumed on a peer within 0.04–0.54 s**, and none lost a frame.
- **3→2: NOT REACHED — the memory trigger held 3 pods.**
  - The fleet had 30 sessions on 3 pods. The session trigger wanted 2 (10 per pod against 20).
  - Memory was 55–56 % of the 1 Gi request, and the HPA computes ceil(3 × 56/80) = ceil(2.1) = 3.
  - After the load ended (+6 650 s) the idle pods stayed at 527–612 Mi (52–56 %). The heap is retained, so 3 pods could never go to 2.
  - The chain waited its 2 700 s and restored. **Fixed by the orchestrator:** request 1536Mi (deployment w8c f811949), validated in §11.7.
- **One gateway stall on lab-cpu-4, cause NOT DETERMINED; recovery PASS** (§11.4). Every session it held resumed elsewhere. All 37 closes
  with 4409 are the designed fence of the stale socket.
- **No repeat of r2's faults:**
  - Valkey peaked at 187 MiB (35 % of 512 MB) on the synthetic engine. 0 store_memory 429.
  - hope-api `up` was never 0, so the `/metrics` 429 of r2 did not recur.

### 11.2 Setup and procedure
- **Build:** api, checkpoint-worker and model-publisher on sha-54856e4a (dfa0de94); text on sha-3ff006ea; the rest on sha-b8eb99e5.
- **STT:** hope-stt ×2 on the synthetic engine (`STT_SYNTHETIC_ASR` set by hand), pinned to lab-cpu-2/3. Readiness probe 2 s × 1 (LAB-DRIFT).
- **Gateway:** memory request 1 Gi (the §9 fix). The ramp ScaledObject `e9-keda-ramp.yaml`: shipped, minus the memory trigger in phase 0; the
  run itself used the shipped triggers (sessions 20/pod, worst-pod XADD p95 0.1 s, CPU 75 %, memory 80 %), min 2, max 4.
  Behaviour as shipped: scale-down window 1 800 s, then 1 pod per 600 s.
- **Run:** `RUN=e9r3 MEM_REQ=1Gi TRIM_EVERY=600 /root/e9-chain-r3.sh` (deployment fb30382), unit `e9r3`. **T0 07:15:41Z** (1795504541).
  - Groups: g1 30 × 6 420 s, g2 20 × 3 720 s from +180 s, g3 50 × 1 200 s from +300 s. That gives 0→100 sessions by about +600 s,
    100 until about +1 500, 50 until about +3 900, 30 until +6 650, then 0.
- **Disk:** fstrim of the lab VMs every 10 min. local-lvm held 85.15–85.20 %.
- **Extra samplers:**
  - `e9-mem-sampler.sh` on lab-srv-1: metrics-server working set every 15 s.
  - From 08:19Z, `vmstat -t 2` on lab-cpu-1..4 (`/root/e9r3-steal.txt`), to catch a repeat of the stall.

### 11.3 Results — timeline (from T0; sampler every 5 s)

| +s | Replicas (spec/ready) | HPA metrics at the change | Event |
|---|---|---|---|
| −67 | 2/2 | — | ScaledObject Ready |
| +298 | 3/2 → 3/3 at +310 | sessions 23.5/pod, CPU 51 %, mem 48 % | 2→3 |
| +446 | 4/3 → 4/4 at +508 | sessions 23.7/pod, CPU 51 %, mem 51 % | 3→4 |
| +531–548 | 4/3 | — | vm6m5 (lab-cpu-4) not Ready: the stall (§11.4) |
| +628 | 4/4 | — | peak 100 sessions: ckczg 54, 84fbz 28, 7hnb9 16, vm6m5 2 |
| +3 564 | 3/3 | sessions 12.5/pod, CPU 23 %, mem 58 % | 4→3: ckczg removed, its 34 sessions drained with 1012 |
| +3 900–6 650 | 3/3 | sessions 10/pod, CPU 18–24 %, **mem 55–56 %** | the memory trigger holds 3 |
| +6 650–9 555 | 3/3 | sessions 0, CPU 2–7 %, **mem 52–56 %** | idle; the HPA computes 3; the chain gave up at +9 555 |

- **Per session** (`E-9-raw/r3/session-audit.txt`, script `audit.py`; frame 80 ms):

| Group | Sessions | Frames sent | Unacked at end | 1012 closes | 4409 closes | Resumes | Finals (dup) |
|---|---|---|---|---|---|---|---|
| g1 | 30 | 2 407 533 | 2 frames (1 session) | 20 | 15 | 35 | 50 832 (0) |
| g2 | 20 | 930 023 | 0 | 14 | 10 | 24 | 19 643 (0) |
| g3 | 50 | 750 045 | 7 frames (5 sessions) | 0 | 12 | 12 | 15 855 (0) |

  - The probe's own "unackedAtEnd" line (8 / 3 / 17) counts frames still queued when the client began finalize. The audit counts
    `framesSent − 1 − maxAck`, which is what the server never acknowledged.
- **Memory:**
  - Busiest pod: ckczg at **709 Mi = 69 % of 1 Gi** (+3 247 s, 34–54 sessions).
  - Idle after load: 527–612 Mi. r1 at 512 Mi measured 2.6 Mi per session.
- **Alerts** (ALERTS firing, T0 to T0 + 9 560 s, step 60 s):
  - SttEouFinalLatencyHigh +1 740 → +3 720.
  - **MinIOCapacityLow from +4 380** (SILO filling; see §11.6).
  - The lab-standing ones (PodEvicted, TargetDown node, nlp and gpu-process-exporter, ContainerWaitingOnError, ResidencyAdmissionRejections,
    LivePathModelNotLoaded, all present before T0 or due to the synthetic engine) are not E-9 findings. RedisMemoryFillingFast did not fire.

### 11.4 The lab-cpu-4 stall (+518 to +548 s, 07:24:15–07:24:45Z): node-wide, cause NOT DETERMINED, recovery PASS
- **What happened:** gateway vm6m5 on lab-cpu-4 stopped for about 25–29 s, at only 25–30 sessions.
  - No acks and no log lines; its readiness probe failed, so it was out of Ready from +531 to +548.
  - The SDK detected the missing acks (ACK_STALL, local close 4504) and resumed every session on the other gateways within about 1 s.
  - **All 37 closes with 4409** (15 g1, 10 g2, 12 g3) were sent at +543.8 s, when vm6m5 woke. Each came 4.2–5.1 s after that session had
    already resumed elsewhere. vm6m5 found each session owned by another pod ("fenced out") and closed its stale socket without finalizing.
    **That is the designed fence: 0 frames lost, no session ended.**
- **Node-wide, not the gateway alone:** a Longhorn exec probe on the same node timed out at 07:24:39Z, inside the window.
- **Ruled out:**
  - fstrim: the run's first trim was 07:26:12Z.
  - Disk I/O, and I/O or CPU pressure (PSI) on the node and the host.
  - containerd or kubelet log rotation.
  - CPU steal: lab-cpu-4 had about 6.6 s of steal in total over about 17 h. From 08:19 to 10:06Z (3 188 samples at 2 s) steal was **0 on all
    four CPU nodes**; that window does not cover the stall itself.
- **Not ruled out:**
  - CPU throttling of the container (throttled about a third of periods).
  - A garbage-collection pause.
  - A blocked stdout write.
  - Node-level metrics are missing: node-exporter was TargetDown all run, an E-16 finding.
- **No repeat:** none in the remaining 2.5 h of r3, nor in r3b (§11.7).

### 11.5 Analysis
- **Measured:** the session trigger and the shipped behaviour scale out and back in as specified. The drain on scale-down (1012, then
  resume on a peer) is lossless at 34 sessions: AC-7's "scale-down never cuts a live session" holds on this run.
- **Measured:** the memory trigger is a floor, not just a ceiling. A utilisation trigger keeps
  N = ceil(N_current × u / 80 %). With an idle baseline u of about 55 % of the request, 3 pods compute 3 and 4 pods compute 3, so the fleet
  can never return to min. In r1, 512 Mi pinned the max; 1 Gi pins the scale-down at 3. The request must keep idle usage under about 53 %
  (80 % × 2/3) for 3→2 to be possible.
- **Measured:** the gateway heap is retained after load. Idle usage after 2.5 h of load (527–612 Mi) is above the cold idle (480–504 Mi, §9)
  and does not fall back within 45 min.
- **Measured:** a node-level stall of about 25 s on one gateway is absorbed by the client: ACK_STALL, then resume and fence.
- **Inferred:** at 1536Mi the idle baseline is about 37 %, so the floor is ceil(3 × 37/80) = 2 (§11.7).

### 11.6 SILO filled during r3 (lab state, E-16 input)
- SILO `/data` (59 G, lab-cpu-2) went from 16.9 G free at T0 to 0.63 G free at about 09:40Z, roughly 180 MB per hour of session audio.
  MinIOCapacityLow fired from +4 380 s.
- At 10:02Z, during r3b, uploads began to fail with `XMinioStorageFull` ("Audio chunk upload failed (non-fatal)" in hope-stt, about 450
  failures). Transcription continued. r3's own recordings were all stored before the disk filled.
- **Cleanup (owner's word in this session, 2026-11-24):** deleted through the MinIO API (`mc rm --recursive`):
  - `hope-audio/2026/11/24/`: 22 GiB, 14 143 objects.
  - `hope-recordings-arcaai/2026/11/24/`: 8.9 GiB, 7 967 objects.
  - Not touched: hope-models, hope-backups, hope-loki-logs, and the 11/23 data. Database rows for those sessions still point at the deleted objects.
- **Finding → guide:** recordings grow at about 180 MB per session-hour on this build. Size SILO from the expected session-hours and
  retention, and page (not ticket) before MinIO's minimum-free threshold, because past it every recording write fails while sessions carry on.

### 11.7 r3b — the 1536Mi request lets 3 pods go to 2 at idle — PASS (2026-11-24 09:59–10:44Z)
- **Ask (orchestrator):** validate deployment w8c f811949, which sets the gateway memory request to 1536Mi (limit 2Gi). Expected idle ≈ 37 %, and
  the HPA should compute 2 for 3 idle pods. Shortening the scale-down window for the check was allowed.
- **Procedure:** `w7/e9-r3b.sh` (deployment 14ad569), unit `e9r3b` on pve-node1.
  1. **Capacity first (`capacity-*.txt`):** requests with 3 × 1536Mi; a 4th pod fits. Free request memory: lab-cpu-1 about 17.7 Gi, lab-cpu-2 16.6 Gi,
     lab-cpu-4 5.2 Gi, lab-cpu-3 exactly 1 536 Mi. Anti-affinity is only preferred, so the 4th pod lands on lab-cpu-3 or a GPU node.
  2. CPU HPA deleted; request 1536Mi; 3 replicas (lab-cpu-1, -2, -4).
  3. **Warm-up:** 60 sessions × 900 s on the synthetic engine (20 per pod), with no autoscaler. 60/60 finished, 0 resumes.
  4. 180 s idle, then the **shipped ScaledObject with one change: `scaleDown.stabilizationWindowSeconds` 1800 → 300**
     (`w7/e9-keda-r3b.yaml`; the policy of 1 pod per 600 s is unchanged). Ready 10:22:22Z. Observed for 1 200 s, sampled every 15–17 s.
- **Result: PASS.**

| From ScaledObject Ready | Replicas | HPA memory (of 1536Mi) | Working set per pod |
|---|---|---|---|
| +0 (idle, after warm-up) | 3 | — | 396, 518, 501 Mi |
| +18 to +260 | 3; HPA desired 3, held by the 300 s window | 30–32 % | 404–518 Mi |
| **+329** | **2** (`SuccessfulRescale`, "All metrics below target") | 31 % | 462, 518 Mi |
| +329 to +1 191 | 2 | 29–32 % | 420–518 Mi |

  - The HPA memory metric read **29–32 %**, below the expected 37 %. The 15-min warm-up left a smaller heap than r3's 2.5 h: the warm-up
    peak was 518 Mi, against r3's idle of 527–612 Mi.
  - **The r3 numbers computed at 1536Mi:** r3's idle mean of 573 Mi is 37 %, so ceil(3 × 37/80) = 2. Its busiest pod, 709 Mi, is 46 %.
    3→2 stays possible up to about 820 Mi per pod (53 %), and 4→3 up to about 922 Mi (60 %). The trigger adds a pod above
    about 1 229 Mi (80 %), under the 2 Gi limit.
  - No stall in r3b: every sample Ready (the only not-Ready line is the pod removed at +329), and 0 resumes in the warm-up.
- **Restore** (by hand at 10:43–10:44Z, same commands as the script): ScaledObject deleted, request 512Mi, saved CPU HPA `hope-api` 1/1, PDB minAvailable 0
  (`lab-w7`). The script had stopped at its collect step: it read the r3b memory file, but the memory sampler of r3 (`e9mem`) was still
  loaded, so r3b's never started. The data is in r3's file (`mem.txt` here). The SILO upload failures of §11.6 ran during this warm-up; they
  touch STT recordings, not the gateway heap.
- **Finding → guide:** size the gateway memory request so that the idle working set after hours of load stays under 80 % × (N−1)/N of it,
  that is 53 % for a 3→2 scale-down. With the measured idle of 530–610 Mi, 1536Mi leaves room. 1 Gi did not, and 512Mi pinned the maximum (r1).
- **Raw:** `E-9-raw/r3b/run.tgz` (run.log, obs.txt, hpa.txt, sampler.txt, capacity-*.txt, probe.log, probe.json.gz, gateway logs, mem.txt).

## Scripts and how to reproduce
- Deployment folder: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e9/README.md` (files, steps, runs, deviations).
- Main chain (pve-node1): `/root/e9-chain.sh` (r1); r2: `RUN=e9r2 SKIP_P0=1 /root/e9-chain-r2.sh`; r3: `RUN=e9r3 MEM_REQ=1Gi TRIM_EVERY=600 /root/e9-chain-r3.sh`.
- Validations: `/root/e9-validate.sh` (1 Gi), `/root/e9-r3b.sh` (1536Mi); ScaledObjects `e9-keda-shipped.yaml`, `e9-keda-ramp.yaml`, `e9-keda-r3b.yaml`.
- Raw data: `E-9-raw/` (`r1`, `r2`, `r3`, `r3b`, `validate.txt`).
