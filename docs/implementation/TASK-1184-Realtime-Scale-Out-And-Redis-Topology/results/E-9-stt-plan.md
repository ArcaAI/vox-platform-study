# E-9 STT — autoscaling the speech tier on real ASR (GPU), PLAN, 2026-11-24 — for orchestrator review, nothing run yet

## Summary
- AC-7's STT half: hope-stt scales out on the session/latency signal, and scale-down never cuts a live session.
  The real ASR (vLLM) runs on the 2 lab GPUs (OD-W7-48, owner "yes").
- **What it can and cannot prove in this lab:**
  - In the lab, hope-stt pods are CPU-only. ASR capacity is fixed at the 2 vLLM pools (lab-gpu-1/2), whose knee is about 64 streams fleet-wide (E-9 r2).
  - So this tests the **scaling mechanics and the drain** (preStop hand-off at an utterance boundary). It does not test added ASR capacity.
- **Safety:**
  - Load stays under the knee (peak 48 sessions).
  - The fleet cap `stt.capacity.maxStreams` is set to 56 for the run (≈ 87 % of the knee) and cleared after.
  - Stop rule: Valkey ≥ 70 % or local-lvm ≥ 88 %, plus memory admission (F9).
- **About 2.5 h; no new images; disk < +0.3 %.** Needs the orchestrator's yes on the 4 decisions at the end.

## Setup
- **Build:** sha-fa0419f1 api and stt. **Synthetic engine OFF:** remove `STT_SYNTHETIC_ASR` from hope-stt (a rollout), so hope-stt calls vLLM ASR
  `lab-whisper-large-v3-turbo-vllm` on gpu0/gpu1. Restored after the run, back to synthetic, unless you say otherwise.
- **ScaledObject `hope-stt`:** `components/realtime-autoscaling/stt` filled in like `examples/stt-gpu`, rendered to `w7/e9stt-keda.yaml`. Lab values:

| Field | Value | Why |
|---|---|---|
| min / max replicas | 2 / 4 | CPU nodes lab-cpu-2/3 (current affinity, widened to lab-cpu-1..4 for max 4); fallback 2 |
| `stt-slots` (AverageValue) | **12 sessions/pod** | test parameter, so 2→3 at about 25 and 3→4 at about 37 live sessions, below the ASR knee. Not a capacity number (STT pods are not the bottleneck here) |
| `stt-latency` (Value) | 1.0 s per-utterance inference p95 | the measured dev knee (inference-autoscaling README); the latency backstop |
| scaleUp | as shipped: 1 pod / 60 s, window 0 | — |
| scaleDown | **window 600 s** (shipped 1 800), 1 pod / 900 s as shipped | shortened for lab time and recorded, as in r3b |
| annotations | `whole-free-gpus: "2"`, `model-load-approval: "2026-11-24 owner (OD-W7-48)"` | rule 4 of `check-autoscaling.py`; no model is loaded or moved by this run |

- The CPU HPA `hope-stt` (2/2) is saved and deleted, and restored after. Valkey ×1; the gateway is at the 1/1 CPU HPA (not under test).
- **Fleet cap:** set `stt.capacity.maxStreams=56` by the same db-config route E-10 used (the platform tier), and clear it to 0 after.

## Procedure
1. **Baseline, 5 min idle:** 2 STT pods. Check that both trigger series exist per pod (`hope:inference_replica_active:sum`, `..._latency_p95:seconds`;
   today both read 0 for both pods) and that the ScaledObject is Ready.
2. **Ramp:** probes g1 16 × 3 600 s at T0, g2 16 × 2 400 s from +300 s, g3 16 × 1 200 s from +600 s. That gives 0 → 48 sessions by about +700 s,
   48 until +1 800, 32 until +2 700, 16 until +3 900, then 0. Real speech audio (`speech/speech-0.wav`).
3. **Expected:**
   - 2→3 at about 25 sessions, 3→4 at about 37 (slots).
   - Latency stays under 1 s, below the knee; if it does not, the latency trigger adds the same pods.
   - Scale-down: 4→3 600 s after the load drops below 3 × 12 = 36, then 1 pod / 900 s down to 2, all while 16–32 sessions are live.
     This is the drain under test.
4. **Wait for 2 again** (at most 3 600 s after the probes end), then restore: ScaledObject deleted, HPA 2/2, synthetic engine back, fleet cap 0.

## Evidence (as in E-9 r3)
- **Sampler (5 s):** spec/ready, HPA current/desired and both trigger values, pods and nodes. Per-pod sessions and inference p95 every 15 s.
  Follow-logs of every hope-stt pod (drain and hand-off lines).
- **Per-session audit:** frames sent vs acked, finals coverage gaps > 3 s, duplicated finals, closes/resumes. Each STT pod's terminate is matched to the
  sessions it held: every one must continue on a peer STT pod with no coverage gap and no duplicate final.
- **ASR side:** vLLM running/waiting and request p95 per pool. Valkey memory and stream backlog. ALERTS (InferenceAtCapacityCeiling, SttEouFinalLatencyHigh,
  RedisMemory*, SttRecording*).
- **GPU:** `nvidia-smi` on lab-gpu-1/2 before and after (memory and the processes); nothing is loaded or unloaded by this run.

## Risks / stop rules
- **ASR above the knee:** peak 48 is under about 64; the fleet cap of 56 refuses new sessions above it (429); memory admission at 80 %.
  If InferenceAtCapacityCeiling or the Valkey memory > 70 % stop rule trips, stop the probes and record it.
- **A preStop hand-off that cuts sessions is the finding the run is for:** recorded as FAIL, not retried in the same run.
- **Disk:** no pulls; recordings about 48 sessions × 1 h ≈ 1.8 GB to SILO (it has 27 G free). Cleanup is the owner's call.

## Decisions needed
1. The slots threshold of 12/pod (a test parameter) and the scale-down window of 600 s: OK?
2. Widen hope-stt's lab affinity from lab-cpu-2/3 to lab-cpu-1..4 for max 4 (or keep 2 nodes, 2 pods each)?
3. Fleet cap 56 for the run: OK, and is the E-10 db-config route still right?
4. After the run: return hope-stt to the synthetic engine (default), or leave it on real ASR?

## Scripts and how to reproduce
- The plan was run as `/root/e9stt-chain.sh` (2026-11-24) and `/root/e9stt2-chain.sh` (drain retest, 2026-11-25); scripts, ScaledObjects and runs: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e9stt/README.md`.
- Results: `E-9-stt-autoscale.md`; raw data `E-9-raw/stt/` and `E-9-raw/stt2/`.
