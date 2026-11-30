# W9 — STT retained memory after load, long post-load watch (Profile S lab, build sha-6dee185f, 2026-11-25 09:06–10:41Z)

## Summary
- **Memory is retained, not leaked.**
  - The STT pod that stayed up (mpg58, lab-cpu-2) went from **345 MB** at baseline to **2.47 GB** at the first load: memory.current, anon 2.01 GB.
  - It plateaued at about 2.2–2.47 GB through loads 2 and 3, with no growth per load.
  - It then held **2 229 MB (anon 1 765 MB) unchanged for the whole 60 min idle tail.** STT never returns its high-water mark to the OS.
- This closes W8 F-W8-6's open question ("measure a 10 min tail"). The ~half release seen at +120 s in W8 does not continue: after the loads, the working set is flat at about 6.5 × baseline.
- **New defect, found in passing: the other STT pod (lab-cpu-4) was restarted 3 times by the kubelet,** each 1–4 min into a load.
  - Each restart ran preStop drain → graceful shutdown (exit 0) → start, so it was a liveness restart, not an OOM.
  - Meanwhile lab-cpu-4 was 58–85 % busy with load1 up to 48.8 on 4 vCPU. That node had been power-cycled by E-7 at 08:45Z, and the neighbours busy on it were longhorn-manager (1.45 cores), gpu-operator (1.37) and the pod's s3fs (0.88).
  - Clients saw nothing: 3 × 48 sessions, all audio sent, 0 unacked, 0 reconnects.
- **Next:** size STT memory for the retained plateau, not the idle baseline; ask the fix lane whether a periodic `malloc_trim` / a per-process recycle is wanted; and keep the noisy-node finding for the deployment lane (§6).

## 1. Setup
- **Build:** sha-6dee185f (stt-ml-runtime `0839e265`). hope-stt ×2: CPU HPA pinned 2/2, no ScaledObject, limits 4 CPU / 4 Gi, image env `MALLOC_ARENA_MAX=2`, `OMP_NUM_THREADS=2`.
- **Engine: REAL ASR** (vLLM pools as loaded, OD-W7-49).
  - The chain removed `STT_SYNTHETIC_ASR` before the baseline (one rollout) and its EXIT trap re-added it at 10:40:41Z (verified: env present, 2 new pods on lab-cpu-1/3).
  - A first start at 09:02:45Z on the synthetic engine was stopped after 90 s, before any load: E-7 CPU had just shown the lab default is synthetic.
- **Load:** `e4-run.sh w9-L{1,2,3} force 48 300 0` (kills = 0), probe `e4-probe-e9.mjs`, speech-0.wav, agent `lab-realtime-transcription-vllm`, hold 30 s, 60 s apart. Trim stayed at the default 30, so the verifier's `acked_missing` figures are trimmed audio, not loss.
- **Sampler:** `w9-memsamp.sh` (lab-srv-1), every 30 s per hope-stt pod. It records cgroup v2 `memory.current` and `memory.stat` (anon, file, active/inactive anon/file, kernel, slab), PID 1 (uvicorn) `VmRSS` / `RssAnon` / `RssFile` / `VmHWM` / `Threads`, the stt container's `restartCount` and the pod uid.
- **Chain:** `/root/w9-chain.sh` (sha256 305b58fe…): 600 s baseline → 3 loads → 3600 s idle tail. STT is never restarted by the chain.
- **Raw:** `W9-raw/`:
  - `w9-mem.tsv` (356 rows), `chain.log` and `w9an.txt` (per-phase table);
  - `lab-cpu-4-timeline.txt` (node CPU, load1, pod CPU and sessions per minute; top containers);
  - `stt-6ldbp-restart-lines.tsv.gz` (the restarting pod's log lines around each restart, from Loki);
  - `loads-client.txt`, and the scripts.

## 2. Procedure (UTC)
| Time | Step |
|---|---|
| 09:06:04 | `STT_SYNTHETIC_ASR` removed (env[27]); pods 6ldbp (lab-cpu-4) and mpg58 (lab-cpu-2) |
| 09:06:05–09:16:05 | baseline, idle |
| 09:16:06 – 09:22:47 | load 1 (48 × 300 s) |
| 09:23:47 – 09:30:32 | load 2 |
| 09:31:34 – 09:38:17 | load 3 |
| 09:38:17 – 10:38:17 | idle tail, no restart by the chain |
| 10:38:21 / 10:40:41 | sampler stopped / synthetic engine restored |

## 3. Results
**mpg58 (lab-cpu-2), restartCount 0 throughout, same uid** (MB; current / anon):

| Phase | memory.current | anon | file | VmHWM |
|---|---|---|---|---|
| baseline | 345 | 337 | 0 | 600 |
| load 1 peak | 2 469 | 2 010 | 439 | 2 758 |
| load 2 peak | 2 470 | 2 010 | 443 | 2 758 |
| load 3 peak | 2 429 | 1 964 | 444 | 2 758 |
| +60 s after load 3 | 2 229 | 1 765 | 444 | 2 758 |
| tail +2 / +10 / +30 / +58 min | **2 229 / 2 229 / 2 229 / 2 229** | **1 765** each | 444 | 2 758 |

- The 30 s samples through the tail are identical to the MB, from 09:37 to 10:38.
- About 1.43 GB of anon above baseline is held by the process. About 0.44 GB of file cache (models read through the s3fs mount) is also kept, but that part is reclaimable.

**6ldbp (lab-cpu-4), restartCount 0 → 3, same uid:**
- Restarts: container start 09:20:42, 09:28:29 and 09:37:05.
- The third shows the sequence in the log: 09:36:30 "Streaming drain requested via API" / "SessionManager draining started" (the preStop hook), 09:37:00 "Shutting down" … "Finished server process [1]". `lastState.terminated`: exit 0, reason Completed.
- So the kubelet restarted the container. The liveness probe (`/api/v1/health/live`, 30 s × 3, 5 s timeout) is the only probe that restarts a container. The probe events had aged out (1 h event TTL) before the check, and `prober_probe_total` is not scraped. This is **inferred** from the drain → shutdown sequence, not read from an event.
- Its memory peaked at 1 044 / 935 / 1 302 MB, and each restart reset it to about 345 MB. It held 0–24 sessions, mostly 0.

**lab-cpu-4 during the loads** (per minute, `lab-cpu-4-timeline.txt`):
- Busy 58–85 %, load1 up to 48.8 (09:17), 24.1, 21–22. Idle before and after (1–2 %).
- Scrape gaps at 09:26, 09:28 and 09:34 (no sample).
- Top containers by 1 m CPU (max): stt 1.77, longhorn-manager 1.45, gpu-operator 1.37, stt's s3fs sidecar 0.88, node-exporter 0.69, longhorn engine-image 0.67.

**Clients** (`loads-client.txt`): each load had 48/48 sessions sending all audio, 0 unacked at the end, 0 reconnects or resumes. The restarts were absorbed behind the gateway (the STT claim/hand-off path).

## 4. Analysis
- **Retention is a plateau.** The first real-ASR load sets a high-water mark of about 2.0 GB anon in the process; later loads reuse it and do not grow it.
  - With `MALLOC_ARENA_MAX=2`, glibc keeps freed arena memory mapped unless `malloc_trim` runs. The STT process never calls it, so the idle level stays at the peak working set.
  - Inferred, not proven: Python object pools / numpy buffers in the vLLM client and the audio pipeline. Proof would need a heap profile.
- **Sizing consequence:** an STT pod must budget its *post-load plateau* (here about 2.2–2.5 GB at ≤ 24 sessions on real ASR), not its idle 345 MB.
  - That fits the 4 Gi limit with about 1.5 GB headroom at this load.
  - Caveat #70 (an OOM at 4 Gi after 2.5 h of 32 × 1008 s sessions) shows that longer and denser sessions raise the plateau. It is the plateau, not slow growth, that meets the limit.
- **The restarts are a node problem exposed by a strict probe.**
  - After its power-cycle, lab-cpu-4 ran longhorn and gpu-operator reconciliation next to STT on 4 vCPU.
  - Under a session burst, STT's event loop (or its s3fs model reads) stalled long enough to miss 3 liveness probes.
  - A liveness restart of a streaming pod is harmless here, because the hand-off works, but it costs a model reload and a drain each time.

## 5. Findings → guide
1. **Size STT memory for the plateau:** about 2.2–2.5 GB per pod at 24 real-ASR sessions (Profile S, sha-6dee185f), plus headroom for longer sessions (caveat #70). Do not use the idle baseline for HPA memory targets or requests.
2. **Fix-lane question:** a periodic `malloc_trim(0)` after sessions drain (or on idle), or a planned recycle of idle STT pods, would return about 1.4 GB per pod. It is not needed for correctness; it is a density choice.
3. **Deployment lane:**
   - Keep realtime STT off nodes that run longhorn-manager or gpu-operator reconciliation, or give it a CPU request large enough to protect it (request 500 m today against a 4-core limit).
   - Consider a more tolerant liveness probe (timeout > 5 s, or a liveness check that does not need the event loop).
4. **Every lab run now checks the engine** (orchestrator, 2026-11-25): `/root/realasr-wrap.sh` removes the synthetic env, runs the chain, requires vLLM `request_success_total` to rise, then restores.

## 6. Caveats
- One pod's tail is the measurement. The other pod's restarts reset its memory, so it gives no retention data, only the restart finding.
- mpg58 carried the sessions that left 6ldbp during its restarts, so its load per run was above an even 24. The plateau is for "about 24–48 sessions on one pod", reported conservatively as ≤ 24 from `stt_streaming_sessions_active` max.
- Liveness as the restart trigger is inferred (§3); the events had expired.
- The verifier's `acked_missing` (148–161 k per load) is trimming at the default 30 s, not loss.
- Not covered: synthetic-engine memory (not wanted) and a multi-hour tail (60 min was flat to the MB, so more is unlikely to change it).
- **Restore:** `STT_SYNTHETIC_ASR` re-added 10:40:41Z (verified), HPA hope-stt 2/2, pods on lab-cpu-1/3. SILO recordings of the three loads stay until the owner decides.

## Scripts and how to reproduce
- Deployment folder: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/w9/README.md`.
- Entry script (pve-node1, systemd unit): `systemd-run --unit w9 /root/w9-chain.sh`; sampler `w9-memsamp.sh <out.tsv> <seconds>` on lab-srv-1; engine-proof wrapper `realasr-wrap.sh <tag> <command...>`.
- SILO cleanup of the run (owner's word needed): `silo-w9-rm.sh`.
- Raw data: `W9-raw/`.
