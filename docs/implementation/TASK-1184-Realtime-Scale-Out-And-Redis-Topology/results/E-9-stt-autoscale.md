# E-9 STT — hope-stt autoscaling on real ASR (vLLM on 2 GPUs), Profile S lab, 2026-11-24

## Summary
- **Scale-up: PASS.** Scaled 2→3 at +385 s and 3→4 at +444 s. Pods 3 and 4 were Ready only at +557 s and +942 s, because the image pulls on the newly allowed nodes were slow.
- **Scale-down under live sessions (the drain under test): NOT TESTED.** The latency trigger kept the fleet at 4 until the load ended. Both 4→3 (+4337 s) and 3→2 (+5240 s) happened with 0 sessions live.
  Finding: a `Value`-type trigger on `max` p95 cannot scale down while p95 > (N−1)/N × target. Added CPU STT pods cannot lower ASR latency, which the GPU sets.
- **Sessions: 48/48 finished, 0 coverage gaps > 3 s, 0 duplicate finals.** There were 76 resumes after three waves of 1006 closes; 4 closes had no matching resume, all during g2's finalize. The waves came from kube-vip losing its lease, so the Traefik VIP 10.10.1.65 moved; STT and the gateway were not involved.
- **Restore verified:** synthetic engine on, affinity lab-cpu-2/3, CPU HPA 2/2, `stt.capacity.maxStreams` 0, GPUs unchanged.
- **Open:** re-test the drain with a trigger that can scale down under load. SILO recordings from this run (about 1.8 GB) need the owner's word to delete.

- **Drain retest (2026-11-25, §8): PASS for one drain under live sessions.**
  - Run on the step-up latency trigger (deployment w8c 4794699).
  - At 01:40:57Z (+2684 s), 4→3 drained pod 4nx4x while it held 5 long sessions. Each one carried on with its next final 0.5–1.3 s after the hand-off.
  - Across all 48 sessions: 0 coverage gaps, 0 duplicates.
  - The run stopped early, at +3336 s, on local-lvm ≥ 88 % (pipeline 1782 on VM 411), before the second drain (3→2).

## 1. Setup
- Plan: [E-9-stt-plan.md](E-9-stt-plan.md), approved by the orchestrator on 2026-11-24 (decisions 1–4 as proposed).
- **Images:** api, checkpoint-worker and model-publisher on sha-fa0419f1; hope-stt on stt-ml-runtime sha-fa0419f1. Valkey ×1 (512 MiB, noeviction); gateway hope-api ×1.
- **Real ASR:** `STT_SYNTHETIC_ASR` (env index 27) was removed, so hope-stt calls vLLM `lab-whisper-large-v3-turbo-vllm`: pool gpu0 on lab-gpu-1 and pool gpu1 on lab-gpu-2.
  - lab-gpu-1's GPU is **shared**: vLLM 5052 MiB plus LM Studio llama-server processes 10.0 GiB, 15.1 of 16.4 GB in use.
  - lab-gpu-2 runs vLLM only (5.06 GB).
  - `gpu-before.txt` and `gpu-after.txt` are identical.
- **ScaledObject `hope-stt`** (`w7/e9stt-keda.yaml`): min 2 / max 4, fallback 2.
  - Triggers: `stt-slots` AverageValue 12 over `sum(hope:inference_replica_active:sum{service="hope-stt"})`, and `stt-latency` Value 1.0 over `max(hope:inference_replica_latency_p95:seconds{…})`.
  - scaleUp: window 0, 1 pod / 60 s. scaleDown: window **600 s**, 1 pod / 900 s.
  - Annotations: `whole-free-gpus "2"`, `model-load-approval "2026-11-24 owner (OD-W7-48)"`.
- **Test parameters, not shipped values:**
  - slots 12/pod (the shipped value is sized from the measured knee);
  - scale-down window 600 s (shipped: 1800 s);
  - affinity widened from lab-cpu-2/3 to lab-cpu-1..4;
  - CPU HPA `hope-stt` (2/2) saved and deleted;
  - fleet cap `stt.capacity.maxStreams=56` (global-kv, SYSTEM, versions 4→5) through `/root/e10-setting.py`.

  All of this is logged in `w7/LAB-DRIFT.log` and was restored.
- **Scripts:** `w7/e9stt-chain.sh`, `w7/e9stt-sampler.sh` (5 s spec/HPA; 15 s per-pod sessions, p95, vLLM running/waiting, Valkey %).
- **Probe:** `e4-probe-e9.mjs` on lab-load, agent `lab-realtime-transcription-vllm`, audio `speech/speech-0.wav`, 80 ms frames.

## 2. Procedure
| Step | UTC | T0-relative |
|---|---|---|
| Setup: real ASR rollout, affinity, HPA deleted, ScaledObject Ready, spec 2 | 14:22:38–14:25:08 | −304 s |
| Baseline (idle, 2 pods, both trigger series present at 0) | 14:25–14:30 | −300…0 |
| T0 = 1795530612 | 14:30:12 | 0 |
| g1 16 × 3600 s | 14:30:15 | +3 |
| g2 16 × 2400 s | 14:35:16 | +304 |
| g3 16 × 1200 s | 14:40:19 | +607 |
| Probes done (stop rules not tripped) | 15:32:48 | +3754 |
| Settle at spec 2 | 15:57:39 | +5247 |
| Restore, E9STT-DONE | 16:00:11–16:01:36 | |

- Stop rules: Valkey ≥ 70 % or local-lvm ≥ 88 %. Lab VMs were fstrimmed every 600 s during the probes.

## 3. Process (what the system did)
| T0+ | Spec/ready | Trigger values (slots avg, latency) | Live sessions per pod | Note |
|---|---|---|---|---|
| +307 | 2/2 | — | 8/8 | p95 0.86–0.90 s |
| +385 | 3/2 | 13.5, 1.67 s | — | 2→3: both triggers over target |
| +444 | 4/2 | 10.7, 3.16 s | — | 3→4: latency only |
| +557 | 4/3 | 8, 4.64 s | — | pod 3 (clgrq, lab-cpu-3) Ready |
| +600 | 4/3 | | 16/16/0 | p95 4.3–4.5 s; vLLM gpu1 13 running + 4 waiting, gpu0 1 |
| +942 | 4/4 | 12, 7.5 s | | pod 4 (l22tn, lab-cpu-4) Ready ~8 min after scheduling (image pull) |
| +1205 | 4/4 | | 18/18/12/0 | p95 2.35–2.51 s; vLLM gpu0 14 + 3 waiting, gpu1 1 |
| +1800 | 4/4 | | 18/18/12/0 | gpu0 9 running + 9 waiting, gpu1 0 |
| +2105 | 4/4 | | 16/16/0/0 | g3 ended; p95 2.2 s |
| +2582, +2723, +2965 | 4/4 | | | 1006 close waves (§5.3) |
| +3002 | 4/4 | 4, 0.91 s | 8/8/0/0 | p95 0.91–0.92 s, under target, but desired = ceil(4 × 0.92) = 4 |
| +3754 | 4/4 | 0, 0 | 0 | probes done |
| +4337 | 3/3 | 0, 0 | 0 | 4→3 about 590 s after load ended |
| +5240 | 2/2 | 0, 0 | 0 | 3→2 one 900 s period later |

- **Placement:**
  - g1 and g2 started before pod 3 was Ready, so each stayed on the two original pods (sessions are sticky).
  - Of g3's 16, 12 went to clgrq and 4 to the original pods.
  - l22tn never held a session.
  - Added STT pods therefore help only sessions that start after they are Ready; nothing rebalances.

## 4. Results
- **Session audit** (`E-9-raw/stt/session-audit.txt`, `audit.py`):

| Group | Sessions finished | Frames sent | Unacked at end (frames) | Resumes | Closes without resume | Finals | Duplicate finals | Coverage gaps > 3 s |
|---|---|---|---|---|---|---|---|---|
| g1 | 16/16 | 720 018 | 1 | 48 | 0 | 13 757 | 0 | 0 |
| g2 | 16/16 | 480 016 | 6 | 28 | 4 | 9 136 | 0 | 0 |
| g3 | 16/16 | 240 019 | 1 | 0 | 0 | 4 571 | 0 | 0 |

  - Unacked frames are ≤ 2 per session (≤ 0.16 s), the last frames at probe end.
  - The 4 closes without a resume are g2 sessions at +2770–2780 s, after g2's 2400 s audio had ended (finalize); every final was received.
- **All closes were 1006** in three waves, each hitting every live session within 0.1 s:

| Wave | Closes |
|---|---|
| +2580 | 32 |
| +2720 | 28 + 4 |
| +2960 | 16 |

  - Inbound traffic ran until 0.2–1.7 s before each close, so nothing stalled.
  - The probe refreshed its token (35–180 ms) and resumed 0.56–0.92 s later.
  - The gateway logged "taken over by its owner on a new socket" / "reconnected within grace window (C3-01)" for each.
- **ASR latency:**

| Sessions | Per-pod inference p95 |
|---|---|
| 16 | 0.86–0.92 s |
| 32 | 2.1–2.2 s |
| 48 (peak) | 2.35–4.5 s |

  - Sampler max 7.5 s (fleet max, at +942).
- **vLLM:**
  - One pool took almost all requests at any time, and the busy pool flipped: gpu1 at +600, then gpu0 from +1205.
  - Up to 9 requests waited on one pool while the other was idle.
- **Valkey:** max 12 %. **local-lvm:** 85.73 % → 87.07 %, mostly VM 411 (pipeline 1780 cold build, not this run); fstrim of the lab VMs freed nothing at the end.
- **ALERTS fired during the run** (lab-standing ones excluded: LivePathModelNotLoaded, ResidencyAdmissionRejections, PodEvicted, ContainerWaitingOnError gpu-process-exporter, ScrapeJobNoTargets node-exporter, NodeFilesystemFillingUp lab-gpu-1):

| Alert | Severity | When |
|---|---|---|
| InferenceAtCapacityCeiling | ticket | +1038 to +2928 s |
| SttEouFinalLatencyHigh | ticket | +1068 to +2148 s |
| TargetDown 10.42.7.151:8861 (pod l22tn while not Ready) | ticket | +738 to +948 s |

  - RedisMemory* and SttRecording* did not fire.

## 5. Analysis
1. **The latency trigger pins max.**
   - With a `Value` metric, the HPA's desired count is ceil(N × value / target).
   - The value is `max` per-pod p95, and adding a CPU STT pod does not lower it: ASR latency is set by the GPU pools.
   - So once at N = 4, desired stays at 4 whenever p95 > 0.75 s (3/4 of the 1.0 s target). That held from about 16 live sessions upward (p95 0.86–0.92 s), for the whole 3754 s of load.
   - The slots trigger alone would have allowed 3 from +2105 s (32 sessions, ceil(32/12) = 3) and 2 from +2710 s (16 sessions, ceil(16/12) = 2), each after the 600 s window. So both drains would have happened with 16–32 sessions live.
2. **Latency-driven scale-up adds no ASR capacity here.** p95 rose from 0.9 s to 4.5 s as sessions went from 16 to 32, before pods 3 and 4 were Ready, and pod 4 never took a session.
   - In the lab the ASR knee is about 16–20 live sessions fleet-wide, not about 64 as in E-9 r2. The pools are uneven and one GPU is shared with LM Studio.
3. **Pool imbalance.** The ASR client sends almost everything to one vLLM pool and flips between them. With 2 pools this halves usable capacity, and it is the likely reason the knee is lower than r2's.
4. **The 1006 waves are infrastructure, not STT.**
   - kube-vip-ds on lab-srv-1/2/3 restarted after "lost services leadership" at 15:13 (lab-srv-2), 15:15:33 (lab-srv-2), 15:19:32 (lab-srv-3), and again at idle at 15:55:56 (lab-srv-1).
   - Each restart deletes VIP 10.10.1.65 (the Traefik LoadBalancer that `api.hope.invalid` resolves to) and re-ARPs it elsewhere, resetting every TCP connection through it.
   - Restart counts are 27/30/32 over 3.5 days, so this is chronic. The waves coincide with host iowait on every node (lab-srv-* 0.12–0.17), from VM 411's cold build plus fstrim.
   - The resume path recovered all 76 live closes with no loss. That is a positive, unplanned test of client resume across a VIP failover.
5. **Scale-up readiness lag.** Pods 3 and 4 needed 3–8 minutes to become Ready because the STT image was not on lab-cpu-1 and lab-cpu-4. Adding nodes to an STT scaling pool without pre-pulling makes the scale-up lag the load by minutes.

## 6. Findings → guide (deployment best practices)
- **Do not drive STT scale-down from a `Value` `max` p95 trigger when STT pods are not the ASR bottleneck.**
  - Options: make latency scale-up only (a separate ScaledObject or a `scalingModifiers` formula that lets slots decide scale-down); or use `AverageValue` on a per-pod quantity; or scale the ASR pools, not hope-stt, on latency.
  - Proposed for `components/realtime-autoscaling/stt` (orchestrator's decision).
- **Size the slots threshold from the ASR knee, not from STT CPU.** In this lab that knee is about 16–20 sessions fleet-wide with the pools as they are.
- **Balance the ASR pools** (least-outstanding requests across vLLM pools) before measuring the knee again. Keep the GPU free of co-tenants (LM Studio on lab-gpu-1) for capacity runs.
- **Pre-pull the STT image on every node in the scaling pool**, or the added pods arrive minutes late.
- **New pods only serve new sessions.** Scale-up relieves overloaded pods only as old sessions end; plan the threshold with that in mind.
- **Treat kube-vip lease loss as a front-door outage.** Alert on kube-vip restarts or lease loss, and keep control-plane disks away from heavy I/O neighbours (CI runners). The client resume path is what saves sessions when the VIP moves.

## 7. Caveats
- **The drain under live sessions was not exercised.** No pod terminated with sessions on it, so the preStop hand-off is still unproven on real ASR; r3 proved it on the synthetic engine.
- **STT follow-logs for the 2 added pods are empty.** The followers started before the containers were Ready. Both terminated with 0 sessions, so no hand-off lines were lost.
- **Deviation:** the plan listed InferenceAtCapacityCeiling as a reason to stop the probes. The chain implemented only the Valkey and local-lvm rules, so the probes ran on through the ticket-severity alert (+1038 to +2928 s). No session was lost.
- **Test values:** slots 12/pod and window 600 s are test parameters. The shipped values are 1800 s and a slots value sized from the knee.
- **Concurrent load on the host:** pipeline 1780 (a cold build on VM 411) ran throughout, raising host I/O. That is the likely trigger of the kube-vip restarts.
- **Recordings:** about 1.8 GB of recordings in `hope-recordings-arcaai` is left for the owner's cleanup decision.

Raw data: `E-9-raw/stt/run.tgz` (sampler, probes, events, HPA, GPU before/after, run.log), `E-9-raw/stt/session-audit.txt`, `audit.py`.

## 8. Drain retest on the step-up latency trigger (2026-11-25, orchestrator after 13a57b65d)

### 8.1 Setup
- **Same as §1, except:**
  - `w7/e9stt2-keda.yaml`: `stt-latency` is the w8c 4794699 form, `(max(kube_deployment_spec_replicas{deployment="hope-stt"}) + 1) * on () (max(p95) > bool 1.0)`, AverageValue "1". It reads N+1 above the bar and 0 otherwise, so slots alone decide scale-down. In the lab it evaluated to 0 at idle.
  - The STT image was pre-pulled on lab-cpu-1..4; it was already present on all four.
  - The sampler starts log followers only once the stt container is Ready (`w7/e9stt2-sampler.sh`).
  - Chain `w7/e9stt2-chain.sh` (deployment f1ac445).
- **Load:**
  - gA: 32 sessions × 1800 s at T0 (1795568175, 00:56:15Z).
  - gL: 16 sessions × 3600 s, started once 4/4 were Ready (+359 s). gL lands on all 4 pods, so the pods removed first (the newest) hold live sessions.
- **Stop rules:** Valkey ≥ 70 %; local-lvm ≥ 88 %; InferenceAtCapacityCeiling (ICC) from step-down + 600 s.
  - Before that point ICC was recorded only, since it fires at ≥ 32 live sessions on these pools (§4). **This deviates from the plan's stop rule.**
- **Start gate:** pipeline 1780 had ended, and local-lvm was 85.88 % after the owner-approved VM 411 fstrim at 00:48Z (34.3 GiB).

### 8.2 Procedure and process
| T0+ | Spec/ready | Slots avg, latency (KEDA) | Note |
|---|---|---|---|
| +178 | 3/2 | 13.5, 0 | 2→3 on slots; Ready at +189 (11 s, image present) |
| +231 | 4/3 | 10.7, 1.33 (= 4/3) | 3→4 on the step-up latency trigger; 4/4 at +337 |
| +359 | | | gL started; at full load 18/17/6/7 sessions per pod, p95 2.37–2.50 s, vLLM 9/9 running (balanced this time) |
| +832 | | | ICC firing (recorded, not a stop) |
| +2039 | 4/4 | 4 (16 sessions), 1.25 | gA ended; slots want ceil(16/12) = 2 |
| +2098 | 4/4 | 4, **0** | p95 under the bar, latency trigger 0: slots decide |
| **+2684** | **3/3** | 4, 0 | **4→3 at 01:40:57Z, 586 s after the latency trigger went to 0.** Pod 4nx4x (lab-cpu-4): `POST /internal/streaming/drain` 200, "SessionManager draining started", 5 × "IngestionConsumer stopped at an utterance boundary (hand-off)" in 01:40:57.449–.496Z |
| +2982 | | | kube-vip VIP move (lab-srv-1 lost services leadership at 01:45:52Z): 1006 on all 16 gL, all resumed within 0.4 s |
| +3336 | 3/3 | 3.7, 0 | **STOP: local-lvm 88 %**, all probes stopped at once (gA had already finished) |
| +3439 | 4/3 | 0, 1.33 | **Spurious 3→4 at 0 sessions:** the 2 m `rate()` p95 window still held the slow last finals of the 16 sessions stopped at once |
| +3528 | 4/4 | 0, 0 | |
| +4117 | 2/2 | 0, 0 | 4→2 in one step (02:04:46Z): the HPA policy counts from the replica count at the start of the 900 s period (3), so 2 pods could go |
| +4128 | | | settle, then restore |

### 8.3 Results
- **Session audit** (`E-9-raw/stt2/session-audit.txt`):

| Group | Sessions | Frames sent | Unacked at end | Resumes | Closes without resume | Finals | Duplicates | Gaps > 3 s |
|---|---|---|---|---|---|---|---|---|
| gA | 32/32 finished | 720 037 | 13 frames (≤ 0.9 s, 3 sessions) | 0 | 0 | 13 694 | 0 | 0 |
| gL | 16, stopped at +3336 by the stop rule | 585 999 | 2 frames | 16 (VIP wave) | 0 | 11 168 | 0 | 0 |

- **The 5 sessions on the drained pod 4nx4x** (gL 4, 6, 7, 8, 9; ids in `E-9-raw/stt2/drained-4nx4x.txt`):
  - The client saw no close at the drain. The hand-off is behind the gateway.
  - Last final before the drain: 2.0–4.8 s earlier. First final after: 0.5–1.3 s later.
  - The audio between them is 0–1.1 s, a pause at an utterance boundary, with no overlap.
  - Each got 61–82 more finals before the VIP wave and continued to the stop. No gaps, no duplicates.
- A sixth id in the 4nx4x log (gA 31) had already finished normally.
- The follow-logs of the second drain (02:04:46Z, fj74l and 7tc2m) show "SessionManager draining started" at 0 sessions.
- **Valkey:** max 12 %. **GPU:** nvidia-smi before and after identical. **local-lvm:** 85.74 % → 88.35 %, from VM 411 70.70 % → 85.69 % (pipeline 1782, dev-2.3 ddb319a76, from 01:23Z); the lab VMs were flat.
- **Restore verified (02:10Z):**
  - ScaledObject gone, HPA hope-stt 2/2.
  - `STT_SYNTHETIC_ASR` back, affinity lab-cpu-2/3, 2 pods on lab-cpu-2/3.
  - `stt.capacity.maxStreams` 0 (version 7).

### 8.4 Analysis
1. **The step-up trigger fixes the pin.** Once p95 fell under the bar (+2098), slots alone drove 4→3 after the 600 s window, with 16 sessions live. In §3 the old form held 4 for the whole load.
2. **The drain hand-off works on real ASR.** The pod stopped each session's ingest at an utterance boundary and a peer took over within about 1 s. The client stayed on its socket, with no loss and no duplicate. Combined with r3 (synthetic ASR), the preStop drain is now proven on both engines.
3. **Side effect of the step-up form:** a latency reading left over from a burst can add one pod at 0 sessions. Here that was the last slow finals of 16 sessions stopped at once, in a 2 m window. It costs one pod for a window plus a period, and the HPA's period accounting then removed 2 at once. That is harmless at 0 sessions. At load it would mean 2 drains in the same instant: still one pod per drain, but twice the hand-offs at once.
4. **kube-vip again:** a lease loss on lab-srv-1 moved the VIP at 01:45:52Z, again during heavy VM 411 build I/O (pipeline 1782). That is 5 times in 2 days, each under CI I/O. Resume covered it again.

### 8.5 Findings → guide
- **Ship the step-up latency trigger** (w8c 4794699): slots must be the only scale-down signal for STT.
- **Expect one extra pod after a mass stop:** a `rate()` p95 keeps the burst for its window (2 m). If that matters, gate the latency trigger on live sessions (`and on () sum(active) > 0`); that is the orchestrator's call.
- **A scale-down can remove 2 pods in one period after a recent scale-up.** If hand-off bursts must be single, use `periodSeconds` with `selectPolicy: Min` plus a Percent policy, or accept it.
- **Keep CI runners off the control-plane disks:** kube-vip lease loss under CI I/O is a recurring front-door outage.

### 8.6 Caveats
- **Only one drain under live sessions:** the stop rule ended the load at +3336 s, before 3→2 (due at about +3584 s). The second scale-down happened at 0 sessions.
- **gL sessions did not finish** (they were stopped by the stop rule). So the audit covers continuity up to +3336 s, not finalize.
- **ICC as a stop rule** was deferred to step-down + 600 s (§8.1). It never fired after that point.
- **Recordings:** this run's recordings (about 1.5 GB) are added to §7's, and their cleanup is the owner's word.

Raw data: `E-9-raw/stt2/run.tgz` (sampler, probes gA/gL, events, HPA/ScaledObject, GPU before/after, run.log, STT follow-logs), `session-audit.txt`, `audit.py`, `drained-4nx4x.txt`.

## 9. Gated latency trigger check, deployment 3329635 (2026-11-25, orchestrator fix-check queue)

### 9.1 Setup
- **Fix under test:** deployment 3329635 gates the step-up latency trigger on live sessions, so a stale `rate()` p95 can no longer add a pod at 0 sessions (§8.4 item 3). Query: `(N+1) * on () (max p95 > bool 1.0) * on () (sum(hope:inference_replica_active:sum) > bool 0)`, AverageValue "1".
- **Manifest:** `w7/e9g/e9g-keda.yaml` = §8's `e9stt2-keda.yaml` plus the gate; everything else unchanged (slots 12/pod, min 2 / max 4, scaleDown window 600 s, `stt.capacity.maxStreams` 56 for the run).
- **Build:** sha-6dee185f. **Engine: real ASR**, run under `/root/realasr-wrap.sh e9g2` (removes `STT_SYNTHETIC_ASR`, re-adds it on EXIT, checks the vLLM request count).
- **Chain:** `/root/e9g2-chain.sh` (copy in `w7/e9g/`): e9g-chain without its own env/affinity patch. Since the E-18 unpin, hope-stt affinity is null, so the old JSON patch path no longer applies.
- **Load:** probe e9g2-gA, 48 sessions × 900 s (`e4-probe-e9.mjs`, speech-0.wav), started at T0 = 1795608050 (12:00:50Z), session starts ramped over about 3 min.
- **Query sampler** (`e9g-qsamp.sh`, lab-srv-1, every 15 s): spec replicas, live sessions, max p95, the ungated step-up value and the gated value.
- **Pass:** after live reaches 0, no sample where the gated value is above 0, and no spec increase, **while the ungated value is above 0** (otherwise the gate was not exercised).

### 9.2 First attempt e9g (11:00–11:50Z): invalid
- e9g-chain's JSON patch removed env index 27, but the test-op on the null affinity path rejected the patch, so `STT_SYNTHETIC_ASR` stayed (`e9g/run.log`: env still present after the "rollout").
- Detected by the engine check: vLLM request count +0, p95 never above 0.73 s, the latency trigger never fired, spec 2→4 on slots only. **Result discarded.** e9g2 was built to run under the wrapper.

### 9.3 Procedure and process (e9g2)
| T0+ (s) | UTC | Spec | Live | p95 | Ungated / gated | Note |
|---|---|---|---|---|---|---|
| −300 | 11:55:47 | 2 | 0 | – | 0 / 0 | ScaledObject Ready; baseline |
| +64 | 12:01:54 | 3 | 6 | 1.22 | 4 / 4 | latency step-up |
| +184 | 12:03:54 | 4 | 26 | 1.13 | 5 / 5 | at max; p95 2.4–3.7 s through the load |
| +833 | 12:14:43 | 4 | 48 | | | InferenceAtCapacityCeiling firing (recorded, not a stop) |
| +1055…+1190 | | 4 | 42 → 7 | 2.49 → 1.57 | 5 / 5 | sessions finishing in the order they started |
| +1190 | 12:20:40 | 4 | 2 | **0.88** | **0 / 0** | p95 under the bar before live reaches 0 |
| +1220 | 12:21:10 | 4 | 0 | 0.85 → 0 | 0 / 0 | all 48 finished (probe done +1230) |
| +1790 | 12:30:40 | 3 | 0 | 0 | 0 / 0 | 4→3, 560 s after the last session |
| +2687 | 12:45:37 | 2 | 0 | 0 | 0 / 0 | 3→2; settle, then restore |

### 9.4 Results
- **Engine check PASS:** vLLM `request_success_total` 260 007 → 278 787 (+18 780).
- **Clients:** 48/48 finished, 540 053 frames sent, 0 resumes, 7 frames unacked at the end.
- **Scaling after the stop:** spec never rose (4 → 3 → 2). Max spec over the run was 4.
- **Gate:** 188 samples; **0 samples with live = 0 and ungated > 0.** The ungated trigger went to 0 at +1190 s, while 2 sessions were still live.
- **Side metrics:** GPU memory on vm624/625 the same before and after; local-lvm 83.28 % at the end.
- **Restore verified (12:51Z):** ScaledObject gone, HPA hope-stt 2/2, `STT_SYNTHETIC_ASR` back, 2 pods (lab-cpu-1/3), `stt.capacity.maxStreams` 0 (version 11).

### 9.5 Analysis
- **The fix is not refuted, but this run did not exercise it.** The condition 3329635 guards against (live = 0 while the 2 m p95 is still above 1.0 s) never occurred. Sessions that end normally end staggered, in start order, and the last few low-load finals pulled p95 under the bar before the last session closed. The old ungated query would also have stayed at 0 here.
- §8's spurious pod came from a **stop-rule kill**: 16 sessions cut at once, mid-utterance, whose slow last finals stayed in the 2 m window after live reached 0. A normal mass end at the 48-session level does not produce it.
- So in practice the spurious pod needs an abrupt mass stop under load (a stop rule, a gateway restart, a client fleet crash), not normal session ends.

### 9.6 Findings → guide
- **3329635: verdict INCONCLUSIVE** (no regression: no extra pod, normal scale-in 4→3→2 at window + period).
- To exercise the gate, repeat with an **abrupt stop while p95 is above the bar**: kill the load client (SIGKILL) at full load, then require live = 0 with ungated > 0 and gated = 0 for at least the 2 m window, with no spec increase. Offered to the orchestrator as a short repeat (about 45 min).
- The engine check is what caught the first attempt; keep it on every run.

### 9.7 Caveats
- One run; the comparison with the ungated value is from the same query evaluated in parallel, not from a second ScaledObject.
- The ICC alert fired at 48 sessions on these pools, as in §8; recorded, not a stop.
- **Recordings:** e9g and e9g2 recordings (96 sessions, 3 332 objects, about 6.9 GiB) were deleted at 12:57Z on the owner's word.

Raw data: `E-9-raw/e9g2/run.tgz` (e9g and e9g2 directories: qsamp.tsv, run.log, setup, sampler, probe logs and json, events, HPA/ScaledObject, GPU before/after, STT logs), plus `root/realasr-e9g2.log` (wrapper and engine check) and `root/e9g2-chain.sh`.

## 10. Gated latency trigger, abrupt-stop repeat e9g3 (2026-11-25 13:20–14:09Z, orchestrator after §9)

### 10.1 Setup
- **Same as §9**, chain `w7/e9g/e9g3-chain.sh` (sha256 0d68844a…), run under `realasr-wrap.sh e9g3`.
- **The only change: an abrupt mass stop.** From +600 s, at the first 15 s query sample with live ≥ 40 and p95 > 1.0 s, the load client is SIGKILLed (`systemctl kill -s KILL e4probe-e9g3-gA` on lab-load); the latest kill point is +840 s.
- **Pass (orchestrator):** after the kill, spec never goes up and returns to the minimum (2). It is informative only if a sample shows live = 0 with the ungated step-up value > 0.

### 10.2 Procedure and process
| Kill+ (s) | UTC | Spec | Live | p95 | Ungated / gated | Note |
|---|---|---|---|---|---|---|
| −638 | 13:26:10 | 2 | 0 | 0 | 0 / 0 | T0 = 1795613168; 48 × 900 s, starts ramped over 282 s |
| −443 / −383 | 13:29:27 / 13:30:27 | 3 / 4 | 28 / 37 | 1.45 / 2.20 | 4 / 5 | step-up latency trigger |
| −248 | 13:32:10 | 4 | 48 → 42 | 2.4 → 3.4 on blhzc | 5 / 5 | **side finding §10.4**: pod blhzc (lab-cpu-4) loses the lease on 6 sessions |
| 0 | 13:36:50 | 4 | 42 | 2.48 | 5 / 5 | **SIGKILL** at +635 s (first eligible sample) |
| +60 | 13:37:50 | 4 | 42 | | | STT finalizes the dead sessions (no client, idle timeout); 45 finalizes 13:37:50–13:46:52 |
| +112 | 13:38:42 | 4 | **0** | **2.50 → 20.0** | **5 / 0** | **gate exercised: 6 samples (90 s) with live 0 and ungated 5, gated 0** |
| +202 | 13:40:12 | 4 | 0 | 0.24 → 0 | 0 / 0 | the slow finals leave the 2 m window |
| +698 | 13:48:28 | 3 | 0 | | 0 / 0 | 4→3 (600 s window after the metric reached 0) |
| +1598 | 14:03:28 | 2 | 0 | | 0 / 0 | 3→2 (one period later); settle, restore |

### 10.3 Results
- **Engine check PASS:** vLLM `request_success_total` 278 787 → 288 952 (+10 165).
- **Gate: PASS at the metric level.** All 6 post-kill samples with live = 0 had ungated = 5 (the old query wanted 5 pods) and gated = 0. Spec never rose after the kill and returned to 2 at +1598 s.
- **Clients** (probe.json, last written 3.9 s before the kill, so the kill left no summary line): 48 sessions, 296 313 frames, every session acked to within 3.9 s of the kill, 0 resumes, 0 closes, 0 errors.
- **Other:** local-lvm 83.47 %; GPUs the same before and after.
- **Restore verified:** ScaledObject gone, HPA hope-stt 2/2, `STT_SYNTHETIC_ASR` back (14:08:58Z), `stt.capacity.maxStreams` 0 (version 13).

### 10.4 Side finding: lease loss under load drops sessions from the active-session gauge
- At 13:32:10Z (+362 s, 48 live), pod blhzc on **lab-cpu-4** (the node with W9's liveness restarts) logged `stt.stream.session_fenced` (reason lease_lost) for 6 sessions, then `Failed to publish result` × 7 ("XADD … refused: lease lost"). At 13:36:58Z a `heartbeat_step_timeout` (lease_renew, 2.5 s) followed; after the kill, 3 more fenced / lease-lost lines (13:38:11Z).
- **Clients saw nothing.** The 6 sessions (idx 1, 2, 4, 7, 8, 10) kept getting finals at the normal rate after 13:32: on average 73.5 finals up to the kill, against 69.0 for the others; the largest gap between finals was 8.0 s, against 8.4 s for the others. So they were served on.
- **But the live gauge lost them:** `hope:inference_replica_active` went 48 → 42 (blhzc 19 → 13) and no other pod's count rose. It stayed at 42 until the kill.
- **Impact:** the slots trigger under-counts by every session that changes owner after a lease loss, so a pod can scale in, or fail to scale out, while sessions are live. **Possible STT defect, inferred from logs and gauges (no code read):** the gauge is decremented when a session is fenced, and not incremented by whatever continues to serve it.

### 10.5 Analysis and findings → guide
1. **3329635 works:** on an abrupt mass stop, the gated query stayed 0 while the ungated one asked for 5 pods for 90 s. Ship it.
2. **Caveat on the pod effect:** spec was already at max (4), so here the ungated query could only have held 4 pods, not added one. The scale-down window hid that too. The proof is the metric comparison, not a pod count. §8's spurious pod happened at spec 3 < max.
3. **The stale latency lasts longer than the 2 m window:** STT finalizes clientless sessions about 60 s after the kill (idle timeout), and those finals report p95 ≈ 20 s. So the window of risk is about 60 s + 2 m after an abrupt stop. That is the case the gate covers.
4. **New: the active-session gauge after a lease loss (§10.4).** It needs a fix-lane look: lease-loss hand-over should keep the session counted on its new owner. Lab-cpu-4 is again the node where it happens (noisy neighbours, §W9).
5. Minor: the mass finalize logged "Connection pool is full, discarding connection: hope-minio" 305 times in 2 min. That is a warning, not a failure.

### 10.6 Caveats
- One run, with the kill at 42 gauge-live / 48 actual sessions.
- The client's view ends at the kill (probe.json snapshot 3.9 s before it), so there is no client-side finalize data. That is expected: there is no client.
- **Recordings:** this run's recordings are deleted under the owner's standing rule; count and size are in LAB-DRIFT.

Raw data: `E-9-raw/e9g3/run.tgz` (qsamp.tsv, run.log, tkill/tstop, sampler, probe.json and log, events, HPA/ScaledObject, GPU before/after, STT logs of the 4 pods, the wrapper log and the chain).

## Scripts and how to reproduce
- Deployment folders: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e9stt/README.md` (sections 1-8) and `.../w7/e9g/README.md` (gated trigger, sections 9-10).
- First run: `/root/e9stt-chain.sh`; drain retest: `/root/e9stt2-chain.sh` (both pve-node1, scaled objects `e9stt-keda.yaml`, `e9stt2-keda.yaml`).
- Gated trigger checks: `/root/realasr-wrap.sh e9g2 /root/e9g2-chain.sh` and `/root/realasr-wrap.sh e9g3 /root/e9g3-chain.sh` with `e9g-keda.yaml` and `e9g-qsamp.sh`.
- Raw data: `E-9-raw/stt/`, `E-9-raw/stt2/`, `E-9-raw/e9g2/` (also holds e9g), `E-9-raw/e9g3/`.
