# E-4: Redis kill and restart with live sessions (Profile S, lab, 2026-11-21)

> **Final, 2026-11-22 (§10), build 1756:** AC-3 PASSES in all 4 runs (0 acked lost; old and W2d SDK; kill9 ×1 and force ×5), and 30/30 sessions resume after every kill. Open: reconnect churn (3.5–7.7 close-1013s per session per kill, the per-session in-flight cap tripping on resume replay) and same-seq duplicate finals re-sent at resume (1–6 per run).

> **Update 2026-11-21 (§9): re-run on W2d** (`sha-de1e7bf9`, `dev-2.3` @ `bdc8e55d7`).
> - **AC-3 now PASSES:** 0 acked frames lost in every measured W2d run (4 of 5: kill9, force, and two of the three resume-separation runs; one verifier read failed). The original runs lost 2 640 and 7 833.
> - **The cache-client and throttle fixes hold:** 0 give-ups and 0 refresh-ticket 429s.
> - **Still open:** resume liveness. The same old-SDK client lost all 50 sessions in one single-kill run (92 × 4401) and resumed all 50 in another (8 × 4401). That is a race between tickets issued before the cache reconnected and the 15 s grace window. Two follow-ups are in §9.4.
> - **Correction (2026-11-21 13:10 UTC):** the "W2d SDK" runs used the OLD SDK. The deployed `e4-run.sh` predated its `PROBE` variable (caveat #62), so the W2d SDK has not been tested.

## 1. Summary (original run, pre-W2d)
- **AC-3 FAILS with today's SDK and gateway.** On the first Redis kill, every session of a normal ("naive") client lost one contiguous run of frames **that had been acked**.
  - kill -9: 2 640 of 37 765 acked frames lost, in all 50 sessions.
  - Forced pod delete: 7 833 of 69 518 lost, in all 50 sessions.
  - Redis and its AOF lost nothing. The cause is an SDK/gateway race on resume (§6.1).
- **A/B confirms the cause.** A client that sends nothing between reconnect and `resumed` lost **0** acked frames in 4 runs (3–50 sessions, both kill modes).
- **Three more production defects, all reproduced:**
  - **§6.2:** the gateway's Redis cache client gives up for good after 4 failed connects, which took one 3.4 s Redis restart. Every new STT/TTS session is then refused 4401 until `hope-api` is restarted, and its probes stay green.
  - **§6.3:** resume (`refresh-ticket`) is throttled with the tenant's ordinary traffic (150/min), so a mass resume gets 429s and sessions die.
  - **§6.4:** STT ignores the platform's values for its SessionManager knobs at boot.
- **Liveness under kills is poor even without loss.** Replay storms re-shed sessions (§6.5), and most sessions in every run eventually died, mostly through §6.2/§6.3.
- **Validity (OD-W7-6):** every run window is valid. etcd WAL fsync p99 was 11.0–13.9 ms (flagged, under 50 ms), with 0 leader changes.
- **Next:** OD-W7-14, the W2 fixes, then re-run E-4 unchanged. E-11 (S→M) does not depend on it.

## 2. Setup
- **Cluster and images:** Profile S as in E-3 (`E-3-durability-appendfsync-vs-waitaof.md` §2). Images `sha-2f9ab377` (`dev-2.3` @ `5138a9af8`); code references are at that commit.
- **Redis:** `hope-redis-0` (valkey 8.1-alpine) on lab-cpu-2, AOF `appendfsync everysec`, `maxmemory 512mb noeviction`.
- **Durability:** `sttStreaming.audioDurabilityLevel=local` (E-3's choice). An ack is sent only after a met `WAITAOF 1 0`.
- **Gateway:** `hope-api` ×1, HPA pinned 1/1. Restarted before every run from force-naive on (§6.2). STT: `hope-stt` ×1, synthetic engine.
- **Lab-only overrides during E-4**, all reverted (§8.1):
  - **STT trimming off:** `STREAMING_AUDIO_TRIM_INTERVAL_S__MOVED_TO_CONTROL_PLANE=0` on `hope-stt`. STT otherwise trims the consumed part every 30 s, and the verifier cannot tell trimmed from lost. The SYSTEM key alone is ignored (§6.4).
  - **SYSTEM `rateLimit.maxRequests` 3 000:** set, but it had **no effect**. The tenant's plan entitlement caps the tier, and every 429 shows `limit 150` (§6.3).
  - `stt.streaming.maxConcurrent=300` (from E-3).
- **Client:** `w7/e4-probe` on lab-load, running vox-node `RealtimeSttSocket` with `autoResume`, the 30 s replay ring and cumulative `audio_ack`s. It taps the socket for the highest ack, closes and resumes, and holds each session open before `finalize` so the streams can be read. Audio is synthetic 16 kHz PCM in 80 ms frames.
  - **`naive`:** sends as soon as `sendPcm16` accepts a frame, as an app pumping a microphone does.
  - **`gated`:** after a socket closes, sends nothing until `resumed`.

## 3. Method
1. **Run:** `overlays/lab-multinode/w7/e4-run.sh <run> <mode> <n> <dur> <kills> <first> <every>` on pve-node1, with `HOLD=240`. Each kill waits for `PING` → `PONG`.
2. **Modes:**
   - `kill9`: `pkill -9 -x valkey-server` from the node; PID 1 ignores SIGKILL from inside its own namespace. The container restarts in place.
   - `force`: `kubectl delete pod --grace-period=0 --force`, giving a new pod and a new IP.
   - `graceful`: `kubectl delete pod`.
3. **Verify** (`w7/e4-probe/verify.py`), after the last frame and while the sessions hold: per session, `XRANGE` the stream and compare its `seq`s with what the client was told.
   - **AC-3 number:** `acked_missing`, the frames in `1..maxAck` with no entry in Redis.
   - `gaps` also counts unacked frames above `maxAck`.
4. **Between runs:** UNLINK the closed sessions' audio streams (TTL > 0, synthetic data), or Redis reaches `maxmemory`. Then restart `hope-api` and run a 2-session preflight.
5. **Collect:** etcd control metric and `pvesm status`.

## 4. Results

### 4.1 Runs
| Run | Mode, client | n × s, kills | Redis down per kill, s | **AC-3 `acked_missing` / acked** | Dups | Resumes | Valid? |
|---|---|---|---|---|---|---|---|
| force-trim-on | force, naive | 50 × 200, 5 | 4.6 / 4.5 / 4.7 / 4.4 / 4.4 | 86 379 / 89 664 | 117 | 280 | **No**: trimming still on (§6.4) |
| **kill9** | kill9, naive | 50 × 200, 5 | 6.6 / 16.8 / 35.5 / 51.4 / 97.3 | **2 640 / 37 765** (50 of 50 sessions) | 1 809 | 96 | Yes |
| graceful | graceful, naive | 50 × 200, 5 | 8.0 / 4.4 / 7.8 / 4.7 / 7.7 | 0 / 0 | 0 | 0 | **No**: all refused 4401 at start (§6.2) |
| kill9-gated | kill9, gated | 50 × 200, 2 | 3.4 / 13.8 | **0 / 19 026** | 0 | 0 | Partly: the cache client died at kill 1 (§6.2) and every session ended there |
| graceful-naive | graceful, naive | 50 × 200, 5 | — | — | — | — | **No**: all refused 4401 (§6.2, the cache client was dead from kill9-gated) |
| **force-naive** | force, naive | 50 × 200, 5 | 4.4 / 4.6 / 4.6 / 4.4 / 4.5 | **7 833 / 69 518** (50 of 50; p50 166, max 291 per session) | 2 602 | 250 | Yes; the probe was killed 22 s after kill 5 (§6.7), after the last resume |
| **force-gated** | force, gated | 50 × 200, 5 | 4.7 / 4.5 / 4.6 / 4.5 / 4.6 | **0 / 17 869** | 1 | 0 | Partly: every resume was refused (§6.3) and sessions ended at kill 1 |
| **g50** | force, gated | 50 × 60, 1 | 4.6 | **0 / 20 510** | 525 | 133 | Yes |
| **gdbg** | force, gated | 3 × 60, 1 | 4.5 | **0 / 2 253** | 150 | 12 | Yes (all 751 frames per session sent and stored) |

**Reading.** The first kill is the condition every valid run shares:
- **Naive client:** a hole in acked audio in **every** session (100 of 100 sessions across kill9 and force-naive).
- **Gated client:** none in any session, including g50's 133 resumes through the replay storm.

### 4.2 The hole, one naive session (kill9, `01a1fc8e-584f-…`)
| Time from kill 1 | Gateway (log) | Stream `stt:{sid}:audio` |
|---|---|---|
| +6.2 s | shed `AUDIO_BACKPRESSURE`, `ackedSeq 397` | |
| +13.6 s | "Audio writer reconnected with unconfirmed audio": `forgetUnconfirmed`, shed | |
| +13.7 s | offline queue flushed | seq ..463 (last at `…594522`, the same ms in every session) |
| +14.7 s | resume 1 replays from 398; shed again after 461 | seq 398–461 written again (the duplicates) |
| +16.0 s | resume 2 | next entry is seq **573**. Seq 462–572 never written; the later cumulative acks passed 572 |

In both naive runs every session's first hole starts 6–15 s after kill 1. For 35 of 50 (kill9) and 43 of 50 (force-naive) it starts at +6 s, the moment of the first shed.

### 4.3 Other measurements
- **Outage seen by a session:** p50 16–17 s per kill in the forced runs, against Redis back in 4.5 s.
  - About 11 s is the first reconnect hanging on the old pod IP (`connect ETIMEDOUT`).
  - Then the writer reconnect sheds every session once more.
- **In-place restarts back off:** kill9 outages grew 6.6 → 97.3 s (kubelet CrashLoopBackOff, 10/20/40/80 s). A pod delete resets it.
- **Close codes:** 1013 only, except 4401 (§6.2) and one 4409. Shed reasons were `AUDIO_BACKPRESSURE` and `AUDIO_WRITE_FAILED`.
- **Control metric:**

| Run | etcd WAL fsync p99, ms (.61 / .63 / .62) | Leader changes | `local-lvm` |
|---|---|---|---|
| force-trim-on | 13.2 / 13.6 / 13.9 | 0 | 86.42 % |
| kill9 | 11.0 / 12.4 / 12.8 | 0 | 86.44 % |
| kill9-gated | 12.8 / 13.1 / 12.5 | 0 | 86.45 % |
| force-naive | 13.6 / 13.3 / 11.8 | 0 | 86.48 % |
| force-gated | 13.3 / 12.8 / 13.4 | 0 | 86.49 % |

## 5. Raw data
`results/E-4-raw/<run>/`, one folder per run in §4.1:
- `events.log` (epoch s);
- `probe.json` (per session: frames sent and queued, max ack, resumes, closes, errors);
- `probe-pre.json` (what the verifier read);
- `verify.json` (per session `acked_missing`, duplicates, gaps, samples; TOTAL);
- `etcd-lvm.txt`;
- `cache-giveups.txt` where measured.

Extra files:
- `kill9-gated/api-cache-and-refresh.txt` and `g50/api-resume-trail.txt`: gateway log excerpts.
- `repro-cache-giveup/`: the 60 s outage reproduction.

## 6. Observations and root causes

### 6.1 Acked audio lost on resume (AC-3)
Two defects combine; the second turns the first into silent loss.
1. **The SDK sends audio before its resume handshake.** In vox-node `RealtimeSttSocket.resume()` (`packages/vox-node/src/core/realtime-stt-socket.ts:619-631`):
   - `open()` sets `this.socket` on `open` (`:704`), so `sendPcm16` works from that moment.
   - `resume()` then awaits `waitForReady()`, and only after that sends `{type:'resume', audioFromSeq}` and the ring.
   - The `ready` handler (`:848-860`) resolves the waiters, which continue in a later microtask, and calls `emit('ready')` synchronously.
   - So any frame sent between `open` and the handshake goes out first: a `ready` listener, or an app's ordinary capture loop.
2. **The gateway numbers those frames from its own counter, and the ack tracker jumps the hole.**
   - Binary frames carry no seq (`stt-ws.gateway.ts:2618`). The counter had followed the client's seq while the shed socket's frames were discarded (`:2768` runs before the shed check), so the early frames are written as 573+. This is inferred from the stream: the first entry after the hole is 573, written 2 ms after resume 2.
   - `AudioAckTracker.settle` (`audio-ack-tracker.ts`, settle loop) sets `writtenSeq = head.seq` without checking that the seqs are contiguous, so `writtenSeq` goes 461 → 573. WAITAOF then acks 573.
   - When the replay of 462–572 arrives, `forwardAudioFrame` skips it as already written (`isWritten`, `stt-ws.gateway.ts:2774`).
- **Fix direction (W2 owners):**
  - **SDK:** queue frames into the ring without sending them until the handshake is out.
  - **Gateway:** `settle` must advance `writtenSeq` only over contiguous seqs, and `isWritten` must not skip a seq that was never written. The gateway half is enough to stop silent loss whatever a client does.

### 6.2 Gateway cache client stops reconnecting after a short Redis outage
- **Cause:** `RedisCacheService` (`packages/applications/src/services/baseServices/redis/redis-cache.service.ts:285-293`) has a `retryStrategy` that returns `null` after 3 retries, which ends the ioredis client for good.
- **Effect:** `get` returns `null` and writes become no-ops. Every stream ticket (`StreamTicketService`, minted and read through that client) is then "invalid": each new socket closes 4401 and each resume fails. Kubernetes does not restart the pod; only a `hope-api` restart clears it.
- **How short the outage can be:**
  - kill9-gated: Redis was back 3.4 s after the kill. All 27 client instances still gave up 8 s **after** that, because a connect attempt made during the restart hung until `ETIMEDOUT` and counted as failure 4.
  - Reproduced: `hope-redis` scaled to 0 for 60 s, the first give-up came 20 s in, and afterwards 2 of 2 new sessions were refused (`repro-cache-giveup/`).
- **Production impact:** any Redis restart can block all new realtime sessions until someone restarts the gateway.

### 6.3 Resume is throttled with the tenant's ordinary traffic
- **What happens:** `POST …/stream/session/:sessionId/refresh-ticket` falls under the always-on `default` tier, at 150 requests/min per tenant.
  - g50 logged 352 × 429 (`limit 150`, `tier default`), then 244 × 404 once the grace windows had passed.
  - force-gated: every resume was refused. The gated client makes all its resumes in one burst, at the same moment.
- **The tier cannot be raised from SYSTEM above the tenant's plan entitlement**, so the lab override did nothing.
- **Production impact:** one tenant with N live sessions needs about 2N refresh-tickets within seconds of any blip. Resume needs its own allowance, or an exemption.

### 6.4 STT ignores SessionManager knobs set by the platform
- `initialize_streaming()` (`apps/stt/src/stt/main.py:242`) builds the SessionManager, which copies its knobs from `get_settings()` (`streaming/session_manager.py:885-946`). The control-plane pull only runs at `main.py:252`, and nothing refreshes those fields afterwards.
- The STT log says "applied" for `stt.streaming.audioTrimIntervalS`, but the manager keeps 30 s.
- The same holds for the reaper, session timeout, heartbeat, inference queue, tail wait, snapshot and pause knobs (caveat #42).

### 6.5 Replay storm
- After a kill, all sessions replay their rings at once. The writer backlog then saturates, and the gateway sheds the replaying sockets again within 17–40 ms (`AUDIO_BACKPRESSURE`).
- g50 averaged 2.7 resumes per session for one kill. With §6.3 on top, sessions run out of time inside the grace window.
- This is not data loss: the gated runs show 0. It is the liveness side of AC-3, and E-2's writer modes are the place to measure it.

### 6.6 Dead ends
- **The first forced run's 86 379 "missing" frames** were trimmed, not lost. One stream showed `entries-added 2085`, `length 71`, `max-deleted-entry-id 0-0`.
- **AOF reload worked every time**, for example "DB loaded from append only file: 1.010 seconds", with 3 386 keys.
- **The graceful runs** never produced an AC-3 number: both started with a dead gateway cache (§6.2). Graceful delete differs from force only in shutdown order, and force gives the same new-pod path, so they were not repeated.

### 6.7 Lab traps met
- **`unattended-upgrade` ran on lab-load during force-naive** and restarted `qemu-guest-agent.service`, killing the probe in its cgroup (06:10:42, 22 s after kill 5).
  - Fix: apt timers disabled on all ten lab VMs, and the probe now runs as its own `systemd-run` unit.
  - The GPU nodes' driver is untouched (595.91.07).
  - lab-load now has `/var/run/reboot-required`, deferred.
- **Streams of closed sessions live for their TTL (about 1 h):** about 290 MB per run with trimming off.

## 7. Caveats (what is lab-specific)
- **Synthetic STT engine:** transcripts are not measured.
- **One gateway pod and one Redis.** Profile M (E-6) changes the Redis side; §6.1–§6.3 sit in the SDK and gateway and apply to M unchanged.
- **Load generator:** all 50 sessions use one API key from one IP, in one tenant. That matches a single hospital tenant for §6.3.
- **The gated client is a test device, not a fix.** It shows the loss comes from the pre-handshake window; apps should not have to know about it.

## 8. Recommendation and decisions
- **OD-W7-14 (owner, recommendation first):** treat §6.1–§6.3 as W2 defects that block AC-3. Fix them in hope-v2 with tests at the lowest layer, then re-run E-4 unchanged (kill9 and force, naive client). The tests needed:
  - an `AudioAckTracker` unit test for a non-contiguous settle;
  - an SDK test that no frame precedes `resume`;
  - a `RedisCacheService` reconnect test, with the cache client's health in readiness;
  - a throttle rule or allowance for `refresh-ticket`.

  §6.4 is a separate, small STT fix. The alternative, accepting AC-3 for gated clients only, is not recommended.
- **E-11 (S→M) can proceed.**

### 8.1 Lab state after E-4 (restored 2026-11-21 ~06:45 UTC)
- STT trim env removed. `rateLimit.maxRequests` back to 150 (version 3).
- `hope-api` HPA back to 1–3, and the gateway restarted.
- A 2-session smoke test passed: 189 frames sent, 188 acked.
- **Kept:** `audioDurabilityLevel=local` (E-3), `stt.streaming.maxConcurrent=300`, `appendfsync everysec`.
- Apt timers are disabled on lab VMs 610–630 (lab hygiene, runbook §10.1).

## Resources (OD-W7-17, back-filled 2026-11-21)
Captured by deployment `w7/resources-export.sh` (runbook §10.3) over each run's exact window:
- **In-guest:** cluster Prometheus, 15 s steps (node-exporter, cAdvisor, DCGM).
- **Hypervisor:** Proxmox rrd at the resolution its retention still held when back-filled.

Full per-run tables, CSV series and NOT CAPTURED lists are linked in the last column. Nothing is estimated.

- **No resource was near a limit in any E-4 run.** The busiest node stayed at or below 16 % CPU p95, the top pod at or below 0.6 cores (Redis or STT), and the host at or below 7.4 % CPU p95. VM 411 was at or below 1.6 %.
- **Reading:** the losses and session deaths in §4 come from the defects in §6, not from saturation.

| run | busiest node CPU % p95 (max) | top pod CPU cores p95 | Redis node (lab-cpu-2) busiest disk util % max | GPU util % max | host CPU % p95 / iowait % p95 | VM 411 CI CPU % p95 | hypervisor res. | NOT CAPTURED | detail |
|---|---|---|---|---|---|---|---|---|---|
| force-gated | lab-srv-1 10.9 (14.5) | hope-stt-6dcf88688b-pqgz8 0.313 | 7.17 | 0 | 5.05 / 0.241 | 0.336 | day | vm200 | [table](E-4-raw/resources/force-gated/table.md) |
| force-naive | lab-srv-1 14.1 (17.7) | hope-redis-0 0.532 | 4.92 | 0 | 7.35 / 0.403 | 1.59 | day | vm200 | [table](E-4-raw/resources/force-naive/table.md) |
| force-trim-on | lab-srv-1 10.3 (11.8) | hope-stt-589d788d97-ntwgb 0.415 | 5.95 | 0 | 6.2 / 0.274 | 0.349 | day | vm200 | [table](E-4-raw/resources/force-trim-on/table.md) |
| g50 | lab-srv-1 15.5 (15.5) | hope-stt-6dcf88688b-pqgz8 0.42 | 6.42 | 0 | 5.49 / 0.243 | 0.334 | day | vm200 | [table](E-4-raw/resources/g50/table.md) |
| gdbg | lab-srv-3 7.1 (7.1) | hope-lmstudio-545dbdbbf9-hnks6 0.161 | 1.06 | 0 | 4.66 / 0.203 | 0.323 | day | vm200 | [table](E-4-raw/resources/gdbg/table.md) |
| graceful | lab-srv-2 9.45 (9.86) | hope-api-699cd684b5-psw4f 0.159 | 1.17 | 0 | 4.98 / 0.233 | 0.342 | day | vm200 | [table](E-4-raw/resources/graceful/table.md) |
| graceful-naive | lab-srv-3 7.99 (8.45) | hope-api-76c8b4f88b-sz9lr 0.161 | 1.3 | 0 | 5.16 / 0.231 | 0.347 | day | vm200 | [table](E-4-raw/resources/graceful-naive/table.md) |
| kill9 | lab-cpu-4 9.36 (9.67) | hope-stt-6dcf88688b-pqgz8 0.463 | 6.19 | 0 | 5.75 / 0.248 | 0.367 | day | vm200 | [table](E-4-raw/resources/kill9/table.md) |
| kill9-gated | lab-srv-1 11.4 (13.5) | hope-stt-6dcf88688b-pqgz8 0.315 | 5.62 | 0 | 6.49 / 0.272 | 0.327 | day | vm200 | [table](E-4-raw/resources/kill9-gated/table.md) |

## 9. Re-run on W2d (2026-11-21, 09:15–10:30 UTC)

### 9.1 Setup changes
- **Images (pipeline 1745, `sha-de1e7bf9`):** `hope-api` `e3bc3289…`, `hope-stt` `cd48b06d…`, `hope-stt-worker` `df0373b8…`.
- **Trimming:** off through the SYSTEM key `stt.streaming.audioTrimIntervalS=0` alone. W2d's STT reads it at boot, so the env alias was not needed: a 50 s session kept 626/626 entries, which verifies §6.4.
- **Two clients were INTENDED:**
  - the unchanged probe (vox-node as of `5138a9af8`, "old SDK");
  - `e4-probe-w2d.mjs`, built from vox-node source at `bdc8e55d7` ("W2d SDK").

  **Only the old SDK ran.** The `e4-run.sh` on pve-node1 was deployed before its `PROBE` variable existed and always launched `e4-probe.mjs`. lab-load's journal shows `exec node e4-probe.mjs` for all 8 launches (caveat #62). Every "W2d SDK" row below is an old-SDK run.
- **Lab incidents (both discarded, `e4-invalid/` on pve):**
  - The first kill9 attempt ran on the OLD gateway, because server-side apply conflicted with the HPA on `spec.replicas` (caveat #54). Caught by `imageID`.
  - The retry started with Redis in CrashLoopBackOff from that attempt. Every kill9 run now starts on a fresh pod (`restartCount 0`).
- **Resources** (OD-W7-17) were exported for every run (§9.5).

### 9.2 AC-3
| Run | Client | Kills (Redis down, s) | acked_missing / acked | Duplicates | Gaps (unacked) |
|---|---|---|---|---|---|
| w2d-kill9 | old SDK | 5 (6.8 / 19.6 / 26.5 / 45.7 / 87.2) | **0** / 38 023 | 1 194 | 18 503 |
| w2d-force | old SDK, `--max-resume 600` | 5 (8.0 / 7.8 / 8.1 / 7.7 / 7.8) | **0** / 73 441 | 3 990 | 518 |
| w2d-oldsdk-kill9x1 | old SDK | 1 (7.3) | **0** / 19 750 | 0 | 1 909 |
| w2d-sdk-kill9x1 | old SDK (meant W2d, #62) | 1 (6.6) | **NOT MEASURED**: the verifier's guest-agent call on lab-srv-1 failed ("QEMU guest agent is not running") while I ran a resource export through the same agent (my interference, caveat #58) | | |
| w2d-sdk-kill9 | old SDK (meant W2d, #62) | 5 (7.1 / 26.4 / 26.7 / 48.9 / 91.5) | **0** / 21 080 | 852 | 3 534 |

**AC-3 holds.** No acked frame is missing in any measured W2d run (4 of 5). The gaps are frames above each session's last ack: unacked, so outside AC-3.

### 9.3 Resume liveness (`w7/e4-resume-report.py`)
| Run | Sessions resumed after kill 1 / 2 / 3 / 4 / 5 | First `resumed` after Redis back, p50 / p95 | Closes |
|---|---|---|---|
| w2d-force (old SDK) | 50 / 49 / 49 / 0 / 0 | 8.3 / 8.7 s (kill 1) | 1013 ×689, 4401 ×125 |
| w2d-kill9 (old SDK) | 50 / 0 / 0 / 0 / 0 | 9.8 / 10.1 s | 1013 ×354 |
| **w2d-oldsdk-kill9x1** (old SDK) | **0** | none | 1013 ×50, **4401 ×92** |
| **w2d-sdk-kill9x1** (old SDK, #62) | **50** | **9.8 / 10.2 s** | 1013 ×417, 4401 ×8 |
| w2d-sdk-kill9 (old SDK, #62) | 50 / 0 / 0 / 0 / 12 | 10.4 / 10.7 s (kill 1) | 1013 ×414, 4401 ×19 |
| pre-W2d kill9 (§4) | 50 / 0 / 0 / 0 / 0 | 8.4 / 9.7 s | 1013 ×168 |
| pre-W2d force-naive | 50 / 50 / 32 / 18 / 6 | 10.7 / 12.4 s | 1013 ×415 |

**Old SDK, one kill.**
- At the kill there was ONE 1013 per session: `AUDIO_WRITE_FAILED` 29, `AUDIO_BACKPRESSURE` 21. Then **92 × 4401 "invalid stream ticket" at kill+10–20 s, after Redis was back at +7.3 s**.
- Every session was finalized "grace window expired" at kill+16–21 s, and later refresh-tickets got 404.
- So there is no shed loop and the pre-resume hold cap (160 KiB) is not involved.

**The same old SDK in a second single-kill run (w2d-sdk-kill9x1):** all 50 sessions resumed at kill+~16 s, the edge of the 15 s window counted from each disconnect, with only 8 × 4401. Same client, same conditions, opposite outcomes: the ticket race decides. That supports §9.4 items 1–2. The W2d SDK is untested and goes into the final E-4 on W2e+W2f.

**Multi-kill at 30 s spacing.** With kill9 the crash-loop back-off makes later outages 26–92 s long. That leaves 3–5 s between Redis returning and the next kill, less than the ~10 s a resume takes. The zeros after kill 2 in the kill9 rows are a schedule artifact, in the pre-W2d run as well.

**w2d-force: none resumed after kills 4 and 5,** although each outage was 7–8 s. This comes with 125 × 4401, the same ticket race compounding.

### 9.4 Findings and follow-ups (production)
1. **refresh-ticket returns a ticket it could not store** (caveat #55). While the gateway's cache client is reconnecting, `StreamTicketService.issueTicket`'s `setex` is a fail-soft no-op, so the ticket fails the handshake with 4401. It should answer 503 so the client retries.
2. **The 15 s resume grace window (`sttStreaming.resumeGraceMs`) is shorter than one Redis restart** (about 7 s) plus the cache reconnect (a connect attempt can hang until ETIMEDOUT, about 10 s) plus client backoff (caveat #56). Raise it (about 60 s), or do not expire grace while Redis is unavailable. Also lower the cache client's connect timeout.
3. **The pre-resume hold cap:** no evidence that it needs to change. Keep 160 KiB, and revisit only if a run with valid tickets and adequate grace still shows repeated sheds.
4. **Test design:** kill spacing must leave more than the resume time (about 10 s plus outage) after Redis is back. With kill9, reset the back-off between kills or space them at 60 s or more (caveat #57).

### 9.5 Resources (OD-W7-17)
No resource was near a limit: the busiest node was at or below 15 % CPU p95, the top pod at or below 0.72 cores, and the host at or below 7.8 % CPU. The one exception is lab-srv-1 during w2d-sdk-kill9x1 (41 % p95, 54 % max), which was my own resource export running through lab-srv-1's guest agent at the same time. It also made that run's verifier and gateway-log capture fail (shed reasons and AC-3 NOT CAPTURED for that run, caveat #58).

| run | busiest node CPU % p95 (max) | top pod CPU cores p95 | Redis node (lab-cpu-2) busiest disk util % max | GPU util % max | host CPU % p95 / iowait % p95 | VM 411 CI CPU % p95 | hypervisor res. | NOT CAPTURED | detail |
| w2d-force | lab-srv-1 14.8 (18.4) | hope-redis-0 0.537 | 3.1 | 0 | 7.11 / 0.247 | 0.349 | hour | vm200 | [table](E-4-raw/resources/w2d-force/table.md) |
| w2d-kill9 | lab-srv-1 12.4 (16.6) | hope-stt-fdd5694-tmt9j 0.499 | 2.22 | 0 | 5.92 / 0.22 | 0.33 | hour | vm200 | [table](E-4-raw/resources/w2d-kill9/table.md) |
| w2d-oldsdk-kill9x1 | lab-srv-1 10.4 (13.6) | hope-stt-7fb9df7f5f-f2k5f 0.49 | 2.25 | 0 | 6.41 / 0.214 | 0.382 | hour | vm200 | [table](E-4-raw/resources/w2d-oldsdk-kill9x1/table.md) |
| w2d-sdk-kill9 | lab-srv-1 10.9 (14.5) | hope-redis-0 0.339 | 2.89 | 0 | 7.07 / 0.222 | 0.3 | hour | vm200 | [table](E-4-raw/resources/w2d-sdk-kill9/table.md) |
| w2d-sdk-kill9x1 | lab-srv-1 41.2 (53.6) | hope-stt-7fb9df7f5f-f2k5f 0.722 | 2.43 | 0 | 7.82 / 0.212 | 0.35 | hour | vm200 | [table](E-4-raw/resources/w2d-sdk-kill9x1/table.md) |

## 10. Final E-4 on build 1756 (A7 + A8b + A9), 2026-11-22 09:22–10:16 UTC

### 10.1 Summary
- **AC-3 passes in all four runs: 0 of ~112 530 acked frames lost**, for both the old SDK and the W2d SDK, with 1 kill9 and with 5 forced pod deletes 60 s apart.
- **Resume liveness passes:** **30 of 30 sessions resumed after every kill**, 14 kills in all. The earlier W2d runs had 0/50 after one kill (§9.3, ticket race, 15 s grace).
  - First `resumed` after Redis answered PING: p50 7.1–10.2 s for kill 1, up to 23.7 s for kill 3 of the old-SDK force run.
  - The resume grace is now 60 s by default.
- **Churn per kill is high, though no session is lost:** 1013 closes per session per kill are 3.5 (old, kill9), 7.7 (W2d, kill9), 5.5 (old, force ×5) and 5.0 (W2d, force ×5). Resume succeeds on about half the attempts. The W2d SDK is not better than the old one on this measure.
- **Duplicate finals after Redis kills:** 1 in 1 session (W2d ×1) and 6 in 5 sessions (W2d ×5). All 7 are the SAME result (same seq) re-sent by the resume replay, not re-decodes (F-E4-F4). The old SDK's probe does not log finals.
- **The first final chain (08:21–09:07) is invalid for AC-3** (caveat #83): STT got the stale trim value 30 at boot. Its resume and close data matches this rerun's in kind. It is kept in `E-4-raw/final-b1756/invalid-trim-on/`.

### 10.2 Setup
| Item | Value |
|---|---|
| Build | pipeline 1756 `sha-19ddcb0e` (api `e28986a7…`, stt `8ddc4268…`, vllm `5a782ee6…`; stt-worker at 1755, 0 replicas); hope-stt also has `HF_MODULES_CACHE=/tmp/hf-modules` (Cadence-Fast loads, #82) |
| Topology | Profile S, STT ×1 (HPA 1/1), hope-api ×1, Valkey `hope-redis-0` on lab-cpu-2 (512 MB noeviction, AOF everysec), vLLM ×2, LM Studio 0 |
| Settings | `stt.streaming.audioTrimIntervalS` **0**, gated: the gateway served 0 after 0 s and the new STT pod logged `stt.control_plane.applied … audioTrimIntervalS` (1). `sttStreaming.resumeGraceMs` default **60 000** (descriptor `stt-gateway.descriptors.ts:206`, was 15 s in §9). `latency-monitor-threshold` was **0** (lost at an earlier Redis restart: NOT CAPTURED) |
| Load | N=30, 300 s each, agent `lab-realtime-transcription-vllm`, `speech/speech-0.wav`, hold 300 s. Old SDK = `e4-probe.mjs` (vox-node @ 5138a9af8, no finals log); W2d SDK = `e4-probe-w2d.mjs --log-finals` (vox-node @ bdc8e55d7). Default resume budget (30 × 500 ms) in both |
| Kills | ×1: kill9 (SIGKILL of valkey-server from the node; the container restarts in place) at +62 s. ×5: force (pod delete, grace 0, new pod) at +30 s, then every 60 s. kill9 ×5 runs into the crash-loop back-off (caveat #57) |
| Scripts | `w7/e4-final.sh` `c964d232…` → `10a74f8` (trim gate on non-terminating pods), `e4-run.sh` `711f475e…`, `e4-resume-report.py` `81219055…`, `w8-setup.sh`, `quiet.sh`; deployment `10a74f8` |
| Host | local-lvm 86.2 % at the start (an fstrim guard trims at ≥ 87 %; it never fired); etcd WAL fsync p99 10–13.6 ms in every window |

### 10.3 Method
Each run: quiet gate → Redis < 200 MB (42 / 120 / 74 / 152 MB at the start) → `setup.txt` → idle baseline → Redis error snapshot → sampler → `e4-run.sh` → verify inside the hold → resume report → audio PTTL and Redis snapshot after. UTC:

| Run | Start | Kills (Redis back after, s) |
|---|---|---|
| old-x1 | 09:22:14 | +62 (6.7) |
| w2d-x1 | 09:35:15 | +62 (7.5) |
| old-x5 | 09:46:19 | +30, 90, 151, 210, 270 (7.9, 4.9, 4.5, 4.6, 4.4) |
| w2d-x5 | 10:03:27 | +31, 91, 151, 211, 271 (7.8, 7.9, 4.4, 4.8, 4.6) |

### 10.4 Raw data
`E-4-raw/final-b1756/<run>/`: `events.log`, `verify.*`, `probe.json`, `resume-report.md`, `sampler.log`, `setup.txt`, `idle-baseline.txt`, `redis-before/after.txt`, `latency-latest.txt` (empty, threshold 0), `etcd.txt`, `local-lvm.txt`, `resources/`. Also `e4-final.log`, and `invalid-trim-on/` for the first chain. Gateway and STT logs are in `lab-srv-1:/root/w8-logs/e4f-<run>/`.

### 10.5 Results
| Run | acked / missing / dup entries | Resumed after each kill | First `resumed` after Redis back, p50 / p95 (s) | Resumes OK / attempts (1013 closes) | Finals / dup finals (sessions) / late (> 10 s) | EOU → final p50 / p95 (ms) |
|---|---|---|---|---|---|---|
| old-x1 | 112 530 / **0** / 143 | 30 | 9.0 / 9.9 | 88 / 194 (106) | not logged | — |
| w2d-x1 | 112 532 / **0** / 200 | 30 | 8.2 / 8.4 | 230 / 461 (231) | 2192 / **1 (1)** / 114 | 940 / 10 618 |
| old-x5 | 112 533 / **0** / 1 150 | 30 / 30 / 30 / 30 / 30 | 10.2, 13.7, 23.7, 13.7, 12.6 / ≤ 24.0 | 685 / 1504 (819) | not logged | — |
| w2d-x5 | 112 534 / **0** / 3 389 | 30 / 30 / 30 / 30 / 30 | 8.3, 7.1, 12.7, 10.8, 11.5 / ≤ 13.0 | 749 / 1498 (749) | 2127 / **6 (5)** / 407 | 1548 / 17 063 |

- "dup entries" are audio frames written twice to the stream by a replay after resume. They are not acked loss. The gateway writes a replayed frame again and relies on STT to dedup by seq (OD-14, its own comment at `stt-ws.gateway.ts` `forwardAudioFrame`); not measured here.
- Every session sent all its audio (30/30, 0 unacked at the end).
- Resources: no limit near. The top pod is vLLM at ≤ 1.01 cores p95, the busiest node lab-srv-1 at ≤ 15 % CPU p95.

### 10.6 Findings (F-table ready)
| ID | Finding | Cause | Production lesson |
|---|---|---|---|
| F-E4-F1 | AC-3 holds through 1 kill9 and 5 force kills: 0 acked lost in 450 000 acked frames | W2 resume fixes plus durable acks (WAITAOF) | A Redis restart loses no acked audio on Profile S |
| F-E4-F2 | Every session resumes after every kill (30/30 × 14) | 60 s resume grace (was 15 s) and the A9 reconnect fix | Grace must exceed restart + reconnect + client backoff (§9.4 item 2, now done) |
| F-E4-F3 | 3.5–7.7 close-1013s per session per kill; about half of resume attempts fail before one sticks | **Gateway logs, bucketed by time from "Redis back":** during the outage each session is shed about once (`AUDIO_WRITE_FAILED`, plus one "Audio writer reconnected with unconfirmed audio" for all 30). Most sheds are `AUDIO_BACKPRESSURE` at **back +5–20 s**, in lockstep with "WebSocket client reconnected within grace window". In the W2d runs, 199/199 and 684/684 of them had `inFlightBytes` ≥ 160 KiB, so it is the **per-session in-flight cap** (`sttStreaming.audioInFlightMaxBytes`, 160 KiB ≈ 5 s of audio), not global writer saturation. A resumed client replays its ring (up to 30 s) at once. Frames land faster than durable acks (WAITAOF) return while Redis and the gateway's client are still reconnecting ("Reconnecting to Redis" continues to back +10 s). The cap trips and the client reconnects and replays again, each cycle moving its ack point forward until it fits. Not `-LOADING`: `errorstat_LOADING` is 1 in each kill9 run and 0 in force runs, with no LOADING line in the gateway logs | Pace the resume replay (send the ring at ~real-time, or in ack-gated windows), or let the in-flight cap admit one replay window after a resume. A 503 + Retry-After while the writer is not ready also helps |
| F-E4-F4 | 7 duplicate finals after kills (W2d ×1: 1 in 1 session; W2d ×5: 6 in 5 sessions) | **Each pair is the same result delivered twice: same `seq`, same start/end, same length** (probe `--log-finals`; text is not recorded). They arrive 11–19 s after Redis is back, at the resume. In 4 of 7 a resume lies between the copies (1.2–1.4 s apart). In 3 both copies arrive in the same millisecond with no resume recorded between them. One gateway pod, so every resume is on the same pod. A re-decode (STT re-posting an unsettled final) or a result redelivered after an AOF-window XACK loss would carry a **new** seq, so this is (c): the gateway's resume replay re-sends results the client already has, and the probe does not dedup by seq | The client must dedup results by `seq` on resume (cheap and exact), or the gateway should replay only results above the client's last-seen seq. Not a #53 re-decode |
| F-E4-F5 | `latency-monitor-threshold` reverts to 0 when Redis restarts | set by `CONFIG SET`, not in the server config | Put platform Valkey settings in the config file / StatefulSet args, not runtime CONFIG SET |

### 10.7 Caveats
- STT ×1 and N=30 (inside the E-1 knee). Multi-STT Redis kills are not tested here.
- The old SDK probe has no finals log, so duplicate finals are measured on the W2d SDK only.
- 1013 close reason strings are empty in the probe's record. Gateway shed reasons come from the saved gateway logs (`lab-srv-1:/root/w8-logs/e4f-*/`), F-E4-F3.
- Redis `errorstat` counters reset at each restart, so per-run error deltas are not meaningful here.
- LATENCY NOT CAPTURED (threshold 0). Restored to 10 ms at 10:20 UTC; scripts that restart Redis must re-apply it.
- w2d-x1 started with Redis `restartCount` 1 (old-x1's kill9). One restart does not trigger a long back-off; outage 7.5 s.

### 10.8 Implication for the guide
- Profile S survives a Redis restart with no acked audio loss and no lost sessions, once the resume grace is ≥ 60 s.
- Expect a short storm of reconnects: ~4–8 per session per restart, resumes in 7–24 s. Size gateway connection limits for N × 8 in that window, and prefer a readiness-aware backoff.
- After a Redis restart a client may receive the same final twice (same seq). Clients must dedup results by seq.

## Scripts and how to reproduce

- Deployment folders: hope-v2-deployment: deployment/k8s/overlays/lab-multinode/w7/e4/README.md (runs, final chain) and hope-v2-deployment: deployment/k8s/overlays/lab-multinode/w7/e4-probe/README.md (the probe, `verify.py`, `build.sh`).
- Entry scripts (pve-node1, root): one run `/root/e4-run.sh <run> <kill9|force|graceful> [n] [dur] [kills] [first] [every]` (env `PROBE`, `PROBE_ARGS`, `HOLD`); final chain `/root/e4-final.sh [old-x1 w2d-x1 old-x5 w2d-x5]`; W2d re-run chain `/root/e4chain8.sh`.
- Probe bundles are built on a dev machine: `build.sh <checkout> e4-probe-w2d.mjs bdc8e55d7`.
- Raw data: `E-4-raw/` (this directory; `final-b1756/`, `repro-cache-giveup/`).
