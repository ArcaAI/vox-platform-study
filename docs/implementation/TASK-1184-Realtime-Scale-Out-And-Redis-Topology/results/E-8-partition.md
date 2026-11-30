# E-8 — network partition gateway ↔ Valkey (Profile S, api+text sha-3ff006ea, rest sha-b8eb99e5), 2026-11-23 (UTC)

## Summary
- **FAIL (AC-6, recovery), caused by the readiness gap.** One of two gateway pods was partitioned from Valkey for 30 s, 2 min and 5 min,
  under 20 live sessions.
  - **Shed: PASS.** The partitioned gateway shed every one of its sessions explicitly (1013, "audio writes backed up; the client replays from
    its last ack") within about 7 s.
  - **Memory: PASS.** Bounded: flat at 488–501 MB through all three windows.
  - **Readiness: gap confirmed.** The partitioned gateway stayed **Ready in every sample** (11/45/111 samples, 2 s apart). Traefik kept
    sending it resumes, refresh-ticket calls and new creates, which **hang** instead of failing.
  - **Recovery: FAIL in the 2- and 5-minute windows.** In each, 5 of the 10 shed sessions failed: their resumes kept landing on the partitioned
    gateway, hit the SDK's 10 s connect timeout (close 4408) and a 30 s refresh timeout, and used up the 60 s resume window. The SDK raised
    "could not be resumed" (explicit, not silent), and the audio after the shed was lost (1 995 and 1 686 frames unacked).
  - In the 30 s window every shed session resumed (the partition ended inside the resume window).
  - In every window, 3 of 6 new session creates timed out (`APITimeoutError`).
- **Root cause (measured):** `/api/v1/health/ready` checks only the shutdown flag (`apps/api/src/modules/health/health.controller.ts:101`),
  not Valkey reachability. Traefik's passive health check on the WS route (OD-W7-43) ejects only on a 5xx or a connection failure; a hanging
  upgrade is neither.
- **Next (fix lane):**
  - Readiness that reflects the gateway's Redis connection, or fail fast: answer 503 at once when Redis is unreachable, so the passive check
    and the retry move traffic away.
  - Then rerun E-8.
- **r3 (2026-11-24, api sha-54856e4a = r2's build + e5ae92cfa; probe 2 s × 1): PASS on every OD-W7-45 check (§10).**
  - 0 frames lost at 2 min and at 5 min: 20 + 6 sessions each, 0 unacked.
  - All 10 shed sessions resumed in each run.
  - The victim left the EndpointSlice by +6.6 s (d120) and +5.5 s (d300), and was Ready again 7.5 s and 3.7 s after the heal.
  - At grace expiry it logged "not finalizing, re-checking" (210 and 370 times) and never finalized. At 2 min it handed the 10 sessions
    over ("fenced out … handed over (not finalized)") at +221 s.
  - No 4401, no 429 `store_memory`.
  - **Caveat:** the hand-over came 96 s after Redis was reachable again.
- **r4 (2026-11-25, sha-6dee185f with 9732873c8, REAL ASR): PASS, the 96 s hand-over is fixed (§11).** At d120 the victim handed its 10 sessions over **6.8 s after the heal** (1.1 s after readiness was restored; r3: 101 s / 96 s). Its command clients logged "Redis command timed out — treating the link as dead and reconnecting" (×4), and the grace-expiry re-checks stopped at +121.9 s (r3: until +221 s). 20/20 + 6/6 sessions, 0 unacked, 10/10 shed sessions resumed.
- **r2 (2026-11-24, api sha-36b3fd0f = W8 F7 fail-fast + Redis readiness, F8, F9, /metrics exemption): FAIL, a new defect (§9).**
  - Readiness is now **PASS on probe 2 s × 1**: the victim left the EndpointSlice 4.6–7.4 s after the cut stamp, about 3.2–6 s after
    the actual injection. It **FAILED on 5 s × 2** (10.2–13.0 s).
  - All shed sessions resumed, in 8–17 s, and every mid-window create completed (6/6 and 6/6, no timeouts).
  - **But the partitioned victim finalized its shed sessions at grace expiry (+69.6–70 s), because its Redis state check failed fast.** That
    deleted sessions already live on the healthy gateway: 5 of 10 (10 416 frames) at 2 min, 6 of 10 (26 011 frames) at 5 min.
  - F7 turned the old hang (which ended in "fenced out", harmless) into a destructive default. Fix on dev-2.3 e5ae92cfa (orchestrator);
    a clean d120 + d300 pair follows on that build.

## 1. Setup
- **Build:** api and text on sha-3ff006ea, every other image on sha-b8eb99e5.
- **Gateway:** hope-api ×2 (hpa 2/2 for the chain); the victim is `hope-api-f796fdfc6-9fbnx` (10.42.5.241, lab-cpu-1) in all three runs. The other
  gateway is `hope-api-f796fdfc6-btt9f`. STT ×2 pinned to lab-cpu-2/3; Valkey ×1 (`hope-redis-0`).
- **Readiness probe:** `GET /api/v1/health/ready` every 5 s, failureThreshold 2, timeout 1 s. Its handler checks only `shutdownService.isReady`.
- **Routing:** OD-W7-43 IngressRoute (passive health check {10 s, 1} on `/ws/stt/stream` only; retry middleware 3 attempts).
- **Fault:** Chaos Mesh `NetworkChaos`, action `partition`, mode all, selector = the victim pod by name, target `app=hope-redis`, direction both,
  `duration` D (Chaos Mesh recovers it on its own; the object is deleted after). A 5 s smoke test with no load confirmed injection (the
  victim's TCP connect to hope-redis-0:6379 timed out) and recovery.
- **Probes** (`e4-probe-e9.mjs --log-all`, speech-0.wav, agent `lab-realtime-transcription-vllm`):
  - main: N=20 × (60 + D + 120) s, hold 60 s, partition at +60 s;
  - mid-window: N=6 × 20 s, hold 10 s, started D/2 into the partition.
- **Sampler** (`w7/e8-sampler.sh`, lab-srv-1): every 2 s, each gateway pod's Ready condition and cgroup `memory.current` (through kubectl exec,
  which does not use the pod network), plus Valkey used_memory and clients.
- **Chain:** `w7/e8-chain.sh` (deployment 3c95ce6). Production trim (30 s), so the verdict is client-side.

## 2. Procedure
`/root/e8-chain.sh 30 120 300` on pve-node1, 17:40–18:07Z. Partitions: d30 at 17:41:28.7Z, d120 at 17:47:50.3Z, d300 at 17:56:28.5Z.

## 3. Process
- One gateway was partitioned, not both: with both partitioned every session sheds and nothing can resume. With one, the test shows whether
  traffic moves to the healthy gateway (it does not, because of readiness).
- Every session holds a socket on one of the two gateways, so about half (10/20) sat on the victim. Each shed session's resume is routed
  again by Traefik, about 50/50 between the two pods.

## 4. Results
| Partition | Shed 1013 (victim's sessions) | Resumed and complete | Failed: SDK "could not be resumed" (idx: unacked frames) | 4408 connect timeouts | Finals holes | Victim Ready during window | Victim memory | Healthy gateway memory | Mid-window creates timed out |
|---|---|---|---|---|---|---|---|---|---|
| 30 s | 10 | 10 | 0 | 4 | 0 | True ×11 / 11 | 488–489 MB | 588 MB | 3 of 6 |
| 2 min | 10 | 5 | 5 (4: 67, 6: 67, 8: 598, 10: 910, 14: 353) = 1 995 | 7 | 0 | True ×45 / 45 | 493–495 MB | 594–595 MB | 3 of 6 |
| 5 min | 10 | 5 | 5 (0: 599, 4: 206, 8: 749, 12: 66, 16: 66) = 1 686 | 6 | 0 | True ×111 / 111 | 497–501 MB | 604–611 MB | 3 of 6 |

- **How a session failed (d120 session 10):**
  - 1013 at +6.8 s.
  - Resume socket closed 4408 at +17.9 s (SDK connect timeout 10 s).
  - Refresh-ticket attempt timed out after 30 s (status 0).
  - 4408 again at +61.6 s and +74.3 s.
  - Then the SDK error: "could not be resumed: the next attempt would start after the resume window", and finalize: "not connected". Last ack at +1.5 s.
- **Victim gateway log (d120):** 433 "Redis error" / "connect ETIMEDOUT", 130 "Redis subscriber reconnecting", 10 "Shedding an STT socket",
  10 "Session owned by another gateway pod now (fenced out)", 10 "Audio ack lag is high". The healthy gateway logged no Redis errors.
- **Mid-window probe:** each run created 3 of 6 sessions; the other 3 got `APITimeoutError: Request timed out` (the create was routed to the
  victim). The 3 created sessions finished with 0 unacked.
- **Raw:**
  - `E-8-raw/d{30,120,300}/run.tgz`: setup, chaos.yaml, chaos-start, sampler.txt, both probes' probe.json.gz and logs, gateway warn summary
    and log-line counts, pods before and after, e4-run events and verify.
  - `E-8-raw/e8-changes.log`.

## 5. Analysis
- **Measured:** AC-6's bounded-memory and explicit-shed halves hold. The partitioned gateway's memory does not grow over 5 minutes of
  undeliverable audio: it sheds (1013) instead of buffering.
- **Measured:** the readiness gap is the reason recovery fails.
  - The partitioned pod stays Ready.
  - A shed client's resume (refresh-ticket POST + WS upgrade) has about a 50 % chance per attempt of landing on the same pod, and there it hangs
    (no 5xx), so neither Traefik's retry nor its passive health check moves it.
  - Each such attempt costs 10 s (socket) or 30 s (refresh). A few unlucky attempts use up the 60 s resume window.
  - When the partition outlasts the window (2 and 5 min), about half the shed sessions are lost. When it ends inside the window (30 s),
    none are.
- **Inferred:** with readiness wired to Redis reachability, the victim would leave the endpoints within about 10 s (2 × 5 s) and every resume
  would land on the healthy gateway. A fail-fast 503 would let the retry and the passive check do the same.
- The losses are explicit to the client (an SDK error, unacked frames known to the client), so AC-6's "never silently" holds. Its intent
  (the client replays and the session survives) does not.

## 6. Findings → guide
- Gateway readiness must reflect the dependencies it needs to serve a session (Valkey). Otherwise one partitioned pod takes a share of
  creates and resumes and turns them into timeouts. This is a fix-lane item, not configuration.
- A gateway that cannot reach Redis should refuse fast (503) rather than hang. Fast refusals feed Traefik's retry and passive health check.
- The SDK resume window (60 s) and connect timeout (10 s) bound recovery: they are the budget that the readiness gap uses up.

## 7. Caveats
- One victim pod, one repetition per duration.
- Which shed sessions failed depends on Traefik's 50/50 routing of each resume.
- Valkey itself was healthy; only the victim's path to it was cut. A partition of all gateways, or a Valkey pause, would shed every session.

## 8. Cleanup (owner: "Yes, delete both", 2026-11-24)
- **SILO:** every session under `hope-recordings-arcaai/2026/11/23/streams/`, the 145 left after the E-5 v2 cleanup (1 smoke, 50 E-5 v3 n50,
  10 E-10 base, 10 E-10 cap, 6 E-10 tenant, 68 E-8), removed with `silo-clean.sh` at 01:24Z: 2 480 objects (4.2 GiB), 0 left. SILO `/data` went from
  29 GiB to 25 GiB used once MinIO reclaimed the space. `2026/11/24/streams/` was empty. Evidence: `E-8-raw/e8-silo-clean.out`.
- **Rows:** the 476 `e5d_*` ConsultationContextSchema rows (E-5 v3 duplicate-POST runs) soft-deleted through
  `DELETE admin/consultation-context-schemas/:id` (`w7/e5-rows-delete.py` with `ALLOW=e5d_`): 476 of 476 answered 200, and the database shows
  all 476 as DELETED. Evidence: `E-8-raw/e5d-rows-delete.out`.
- Note: the dates were corrected in this commit. The E-8 runs and the E-10 tenant run were on 2026-11-23 UTC; they had been labelled 2026-11-24 (local time, +07).

## 9. r2 — rerun on sha-36b3fd0f (OD-W7-45), 2026-11-24 — FAIL (finalize at grace expiry)
### 9.1 Setup and procedure
- **Build:** api image `sha-36b3fd0f` (`f263d722`, lab-image-sync job 35318), pinned on hope-api, hope-checkpoint-worker and hope-model-publisher
  (deployment 4eea04f). It carries W8 F7 (Redis command timeout 2.5 s; Redis-aware readiness: PING 1 s, 3 failures → `/health/ready` 503;
  first success → ready), F8, F9 (memory admission) and the `/metrics` exemption. Pre-pulled on lab-cpu-1..4. Text stays on sha-3ff006ea,
  everything else on sha-b8eb99e5.
- **Chain:** `w7/e8-chain.sh` with `SFX`, as r1. Additions (deployment 474c480):
  - the sampler records the hope-api EndpointSlice (ready / serving per pod) every ~2.9 s;
  - the chain keeps the victim's readiness log lines and probe events.
- **Runs:**
  1. **d120:** `SFX=r2 e8-chain.sh 120`, cut at 05:45:23.6Z. Readiness probe as shipped: period 5 s, failureThreshold 2.
  2. The chain was stopped after d120 (orchestrator). Then hope-api's readinessProbe was patched to **period 2 s, failureThreshold 1**
     (the deployment fix, worktree task-1184-w8c 4f53c76), and the pods rolled.
  3. **d300:** `SFX=r2p e8-chain.sh 300`, cut at 05:58:49.2Z.
- **The cut stamp:** `date +%s.%N` on pve-node1, just before `kubectl apply` of the NetworkChaos (through qm guest exec on lab-srv-1).
  Chaos Mesh's own record for d300: created, and both records Applied/Injected, at 05:58:50Z (1-s resolution). That is
  **0.85–1.85 s after the stamp.**

### 9.2 Results
| Check (OD-W7-45 acceptance) | d120 (probe 5×2) | d300 (probe 2×1) |
|---|---|---|
| Victim "Redis unreachable — reporting not ready" (RedisReadinessMonitor, consecutiveFailures 3) | +5.25 s | +5.56 s |
| First "Redis command timed out — treating the link as dead" | — | +5.06 s |
| kubelet's first readiness 503 (event, 1-s resolution) | 05:45:31Z = +7.4 s | 05:58:54Z = +4.85 to +5.85 s |
| **Victim leaves the EndpointSlice** (between samples) | +10.2 → **+13.0 s: FAIL** | +4.6 → **+7.4 s: PASS** (about 3.2–6 s from injection) |
| Victim Ready again after the heal | +131.2 s (heal +120) | +305.3 s (heal +300) |
| Shed (1013) of the victim's sessions | 10 at +6.8–6.9 s | 10 at +6.9–7.0 s |
| Shed sessions resumed | **10/10** at +8.0–16.7 s | **10/10** at +8.1–8.5 s |
| Mid-window creates (N=6 × 20 s, started D/2 into the cut) | 6/6 created, 0 unacked, no timeouts | 6/6 created, 0 unacked, no timeouts |
| 4401 at handshake / 429 `store_memory` | 0 / 0 | 0 / 0 |
| **Resumed sessions later lost** ("No active session for this connection", then 4504 at session end) | **5 of 10** (idx 0, 6, 8, 11, 12). Last ack +70.3–71.7 s; **10 416 frames never acked** | **6 of 10** (idx 3, 6, 13, 15, 17, 19). Last ack +70.7–72.0 s; **26 011 frames never acked** |
| Valkey memory | 18–42 MB | flat |

- **Victim log (Loki, `service_name="hope-api"`), d300:**
  - "Heartbeat storage failed" every 30 s (+13.5, +43.5, …);
  - **+69.6 s: "Session-state check failed at grace expiry — finalizing" ×10, then "Streaming session finalized" ×10;**
  - +70.9–72.4 s: "Streaming session removed" ×10.
  - d120 is the same: +69.9–70.0 s finalizing, +71.0 s removed, plus "Failed to clear stream-session-tenant binding (TTL will reclaim)".
- **Raw:** `E-8-raw/r2/run.tgz` (both runs: setup, chaos.yaml, chaos-start, sampler with EndpointSlice, the probe json and logs, victim
  readiness lines and events, gateway warn summary, e8-changes.log). The pods' kubectl logs went with the probe roll; Loki holds them.

### 9.3 Analysis
- **Measured, readiness (OD-W7-45): PASS on 2×1, FAIL on 5×2.**
  - Measured from the actual injection (~+1.35 ± 0.5 s after the stamp), the monitor reports not ready in about 4.2 s: three failed 1 s
    PINGs plus the first PING's 1 s deadline, the design to within about 1 s. The rest of the gap to the stamp is the offset between the
    stamp and Chaos Mesh's apply.
  - With probe 2 s × 1 the pod leaves the EndpointSlice within about 5 s of injection. With 5 s × 2 the probe adds up to 10 s more.
  - The fix (4f53c76) renders 2/1 in every profile.
- **Measured, fail-fast:** every shed session resumed (10/10, 10/10) and every mid-window create completed. r1 lost 5/10 to hanging
  resumes, and 3/6 creates timed out. F7 removes the hang.
- **Measured, new defect: destructive finalize by a pod that cannot verify ownership.**
  - The victim keeps each shed session in a 60 s grace period. At expiry it reads the session state from Redis to decide.
  - With F7 that read fails fast (2.5 s command timeout), and the code treats the failure as "session ended": it finalizes and removes the
    session, and STT, which the victim can still reach, drops it.
  - The clients had already resumed on the healthy gateway, so those sessions die there: "No active session", acks stop, and the rest of
    the audio is lost.
  - In r1 (before F7) the same read hung until the heal, then found the new owner ("Session owned by another gateway pod now (fenced out)"
    ×10) and let go without finalizing.
  - The loss is explicit to the client (SDK errors, 4504), but it is loss: 10 416 and 26 011 frames.
- **Inferred:** all 10 sessions were finalized in each run, but only 5 and 6 were lost. The others survived the removal, depending on whether the
  healthy gateway's session had already re-registered at STT. Not investigated further; the fix (never finalize on an unanswerable check)
  removes the race.

### 9.4 Findings → guide
- A state or ownership check that ERRORS must never finalize. Release locally (the fenced-out path) or defer, and finalize only on a positive
  "no owner / ended" read. Fixed on dev-2.3 e5ae92cfa (orchestrator): an unanswerable check at grace expiry re-checks every 5 s and never
  finalizes.
- Readiness probe for the gateway: period 2 s, failureThreshold 1. The app already debounces (3 × 1 s PINGs), and the route is unthrottled.
- Fail-fast with Redis readiness works: shed sessions resume on the healthy gateway, and creates are not routed to the cut-off one.

### 9.5 Observations and caveats
- **Startup "Command timed out" ×3** (05:53:04Z, pod 87686, Redis healthy), during the startup cache load. The orchestrator's explanation:
  commands issued while the first Redis connect is still in progress are queued, and ioredis starts the deadline at enqueue, so a slow
  first connect times them out; settings fall back to the DB. A boot-time cache miss, not a fault; no fix.
- The two runs used different probe settings by design (d120 is the "before probe fix" data). A clean d120 + d300 pair on the e5ae92cfa
  build follows.
- One victim pod per run, one repetition per duration. The cut stamp is taken before the apply (offset measured for d300 only).

## 10. r3 — clean pair on sha-54856e4a (e5ae92cfa), 2026-11-24 — PASS
### 10.1 Setup and procedure
- **Build:** api `sha-54856e4a` (`dfa0de94`, lab-image-sync job 35373) = sha-36b3fd0f plus e5ae92cfa only. An unanswerable ownership or
  state check at grace expiry never finalizes; it re-checks every 5 s. Pinned on the three api-image deployments (deployment d88312d)
  and pre-pulled on lab-cpu-1..4. hope-api readinessProbe 2 s × 1 (hand patch, deployment fix 4f53c76).
- **Disk:** before the run, VM 411 got the owner-approved cleanup (builder prune older than 24 h: 0 B; dangling images: 3.684 GB;
  fstrim: 49.6 GiB) plus a lab fstrim, bringing local-lvm from 87.27 % to 84.72 %.
- **Runs:** `SFX=r3 e8-chain.sh 120 300`, 06:39–06:59Z. The victim was `hope-api-666866df68-dt5g6` (lab-cpu-1) in both runs.
  - d120 cut 06:40:57.7Z;
  - d300 cut 06:48:57.4Z.

### 10.2 Results
| Check (OD-W7-45) | d120 | d300 |
|---|---|---|
| Victim "Redis unreachable — reporting not ready" | +5.1 s | +5.6 s |
| **Victim out of the EndpointSlice** (first sample showing it) | **+6.6 s** | **+5.5 s** |
| Victim "readiness restored" / back in the EndpointSlice | +125.1 s / +127.5 s (heal +120) | +303.7 s / +303.7 s (heal +300) |
| Shed (1013) of the victim's sessions | 10 at +7.0 s | 10 |
| **Shed sessions resumed** | **10/10** | **10/10** |
| **Frames unacked at session end, main N=20** | **0** (75 021 sent) | **0** (120 020 sent) |
| **Mid-window creates N=6** | 6/6, 0 unacked, no timeouts | 6/6, 0 unacked, no timeouts |
| 4401 at handshake / 429 `store_memory` | 0 / 0 | 0 / 0 |
| Grace expiry on the victim | "Session-state check failed at grace expiry — not finalizing, re-checking" from +69.5 s, every ~7.5 s per session (210 lines); **no finalize** | the same message 370 times (warn summary); **no finalize** line |
| Hand-over | +221.0 s: "Session owned by another gateway pod now (fenced out) — letting go without finalizing" ×10 and "Streaming session handed over (not finalized)" ×10 | not captured (see caveats); no loss |

### 10.3 Analysis
- **Measured: AC-6 recovery now holds on both durations.**
  - Fail-fast (F7) plus Redis readiness move every resume and new create to the healthy gateway, within about 5 s of the injection.
  - The grace-expiry fix stops the partitioned pod from finalizing sessions it can no longer see. Nothing was lost (0 / 0 unacked).
- **Measured, slow hand-over:** at 2 min the victim's re-checks kept failing for 96 s after Redis was reachable again (readiness restored
  +125.1 s; hand-over +221.0 s). The re-check is harmless (the sessions already live elsewhere), but its Redis path recovers more slowly
  than the readiness PING. Inferred: it uses a connection that reconnects on its own backoff. Not a loss; a follow-up for the fix lane.
- Readiness timing matches r2's d300 (probe 2×1): out within about 5 s of injection, back within about 4–8 s of the heal.

### 10.4 Caveats
- **Logs:** the victim's logs did not reach Loki in r3: no line from the victim pod on lab-cpu-1 for either run, although its alloy-logs
  pod was Running with no warnings. That is E-16 input.
  - d120: the full victim log was saved with kubectl (`E-8-raw/r3/e8r3-d120-victim-full.log.gz`).
  - d300: the victim was removed by the chain's HPA 1/1 restore before a full log was taken. The warn summary (370 re-check lines, no
    finalize) and the readiness lines are kept in `run.tgz`, but the info-level hand-over lines are not.
- One victim pod, one repetition per duration.
- **Raw:** `E-8-raw/r3/run.tgz` (both runs, incl. EndpointSlice sampler, probe json and logs, warn summaries, victim readiness lines, events,
  e8-changes.log) and `E-8-raw/r3/e8r3-d120-victim-full.log.gz`.

## 11. r4 — check of 9732873c8 (the 96 s hand-over) on sha-6dee185f, real ASR, 2026-11-25 10:45–10:56Z — PASS
### 11.1 Setup and procedure
- **Build:** sha-6dee185f (api `4628b4f8`). It carries 9732873c8: every command-role Redis client drops a dead socket on a command timeout. hope-api readinessProbe 2 s × 1 (as r3).
- **Engine: real ASR.** Run under `/root/realasr-wrap.sh e8r4` (sha256 acbc0e95…):
  - `STT_SYNTHETIC_ASR` removed (one rollout) and re-added on exit;
  - vLLM `request_success_total` went 255 863 → 260 007 (**+4 144, ENGINE-CHECK PASS**).
  - This is the engine check the orchestrator asked for on every run from 2026-11-25.
- **Chain:** `/root/e8r4-chain.sh` (sha256 e04fb932…) = `e8-chain.sh` (d91259ef, r3) plus the victim's full log saved before the HPA restore. It fixes r3's caveat that the d300 victim log was lost. Command: `SFX=r4 e8r4-chain.sh 120` (d120 only).
- **Run:**
  - Victim `hope-api-c4996bf9c-c5j8z` (lab-cpu-2); the healthy peer is r9lth (lab-cpu-1).
  - NetworkChaos partition victim ↔ app=hope-redis, both directions, 120 s, from 10:46:43.7Z (t0).
  - Main probe: N = 20 × 300 s. Mid-window probe: N = 6 × 20 s at +60 s.
- **Raw:** `E-8-raw/r4/run.tgz`: events, chaos, sampler, verify, probe logs and gz JSON, victim readiness lines and events, `victim-full.log.gz`, the warn summary, the wrapper log and the script hashes.

### 11.2 Results (t = 0 at the partition; heal at +120 s)
| Check | r3 d120 (sha-54856e4a) | **r4 d120 (sha-6dee185f)** |
|---|---|---|
| "Redis unreachable — reporting not ready" | +5.1 s | +5.6 s |
| Victim Ready=False (sampler, 2 s) | out of the EndpointSlice +6.6 s | **+6.1 s** |
| Command clients drop the dead socket | (not present) | **"Redis command timed out — treating the link as dead and reconnecting" ×4, +5.1..+18.9 s** |
| Grace-expiry re-checks ("not finalizing, re-checking") | from +69.5 s, until the hand-over at +221 s (210 lines) | from +69.3 s to **+121.9 s** (80 lines) |
| Readiness restored | +125.1 s | +125.7 s ("Redis reachable again"); Ready=True +128.4 s |
| **Hand-over of the 10 sessions** ("Streaming session handed over (not finalized)") | +221.0 s = **101 s after the heal** | **+126.8..126.9 s = 6.8 s after the heal, 1.1 s after readiness** |
| Shed (1013) / resumed | 10 / 10 | 10 shed ("audio writes backed up"), **10 resumes** |
| Main N = 20 | 0 unacked (75 021 sent) | **20/20 finished, 0 unacked** (75 022 sent) |
| Mid-window N = 6 | 6/6, 0 unacked | **6/6, 0 unacked** (1 506 sent), 0 resumes (all on the healthy gateway) |
| Finalize at grace expiry | none | **none** |
| Victim memory | 488–501 MB | 482–492 MB (bounded) |

- The healthy gateway logged 1 × "Request failed" in the window. The victim logged 62 × "Request failed" while partitioned (its 503 fail-fast).
- The verifier's `acked_missing` (66 264) is trimming at the default 30 s, not loss. The client's `unackedAtEnd` is 0.

### 11.3 Analysis
- **9732873c8 works as intended.** In r3 the session-state store's command connection kept its dead socket after the heal and recovered only on TCP backoff (96 s). In r4 the clients treat a command timeout as a dead link and reconnect during the partition.
  - So the first post-heal re-check succeeds (re-checks end at +121.9 s, 1.9 s after the heal).
  - The fenced-out victim hands over at once (+126.8 s).
- Everything else matches r3. Fail-fast plus Redis-aware readiness move resumes and new creates to the healthy gateway within about 6 s, and the grace-expiry fix (e5ae92cfa) still never finalizes a session it cannot see.
- On real ASR the result is unchanged from r3 (synthetic). The partition sits between gateway and Valkey, upstream of the engine.

### 11.4 Caveats
- One run, d120 only. The d300 case was PASS in r3 and nothing in 9732873c8 makes it worse; it was not repeated.
- One victim pod (lab-cpu-2). The hand-over time is from the victim's own log (`victim-full.log.gz`); the r3 comparison is from §10.
- **Restore verified:** `STT_SYNTHETIC_ASR` re-added 10:56:21Z, HPA hope-api 1/1, the NetworkChaos deleted. The run's SILO recordings (331 objects, 492.6 MiB) were deleted at 11:02:44Z on the owner's word.

## Scripts and how to reproduce
- Deployment folder: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e8/README.md` (files, steps, runs, deviations).
- Chain (pve-node1): `SFX=r3 /root/e8-chain.sh 120 300` (r1: `/root/e8-chain.sh 30 120 300`); r4 on real ASR: `/root/realasr-wrap.sh e8r4 /root/e8r4-chain.sh 120` with `SFX=r4`.
- Sampler: `e8-sampler.sh <out> <s>` on lab-srv-1, started by the chain.
- Raw data: `E-8-raw/` (`d30`, `d120`, `d300`, `r2`, `r3`, `r4`, `e8-silo-clean.out`, `e5d-rows-delete.out`).
