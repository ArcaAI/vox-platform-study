# E-6: Valkey Sentinel failover with live sessions (Profile M, lab, 2026-11-26)

## 1. Summary
- **AC-4 FAILS.** There are three defects. None is a Sentinel defect.
  1. **Acked audio is lost across a switch.** A partitioned primary lost 2 658 acked frames. They were in 35 sessions, 69–70 frames each: the 5.6 s between the partition taking effect and the switch. The VM stop lost 356 acked frames in 3 sessions, just before its switch. The gateway counted none of these waits as unmet: in the partition window, durability `short` = 0 and `error` = 0. The old primary took **0 XADDs after the switch**. So the frames it accepted *before* the switch were acked as durable, and then lost (§6.1).
  2. **Killing the primary pod costs 122–125 s, in 3 of 3 runs.** The pod's preStop asks Sentinel for a failover. The replica it selects is never promoted. The failover aborts after the 60 s `failover-timeout`, and the `2 × failover-timeout` back-off then delays the real failover. A VM stop and a partition switch in **7.5–7.9 s** (§6.2).
  3. **A gateway's ticket-store client can stay dead after a failover.** Pod `hope-api-…-7lcp5` refused every stream-ticket mint for minutes after each failover, while it stayed Ready. In each r3 case that cost **92–98 of 300 session creates** and every resume routed to it (§6.3).
- **Other ack gaps, not caused by failover:**
  - **Pre-`ready` head drop.** Every case has some: 553 frames in 55 sessions (pod kill), 343 in 51 (VM stop), 797 in 49 (partition). The gateway's cumulative ack covers frames that never reached the stream (§6.4).
  - **Audio streams expired by the gateway's TTL.** After the VM stop, 14 held sessions lost their whole audio stream: 12 967 acked frames, already consumed by STT. Their result streams are intact (§6.5).
- **Sentinel itself behaves as configured** (down-after 5 s, quorum 2).
  - VM stop: `+sdown` at +6.0 s, `+switch-master` at +7.5 s. The new primary was taking XADDs again at +10.4 s.
  - Partition: switch at +7.9 s, XADDs again at +8.6 s. There was no split-brain *after* the switch: the old primary stayed `role:master` for 62 s and took 0 XADDs.
- **Proposed T_fo** (§7.4):
  - Sentinel switch ≤ 10 s, and client writes back on the new primary ≤ 15 s after a switch.
  - Resume p95 ≤ 60 s (the resume grace).
  - Today the VM stop and the partition meet the first two. The resume p95 is met by the partition (15.4 s) and the VM stop (49.6 s). The pod kill meets none.
- **Lab state:** everything restored and verified at 12:03Z. Test keys and recordings were deleted after each case, plus a final sweep. local-lvm is at 85.64 %.

- **r4 (2026-11-26/27, fix build `sha-603010dd`, Sentinel `failover-timeout` 20 s), §9.** Verdict: **pod kill PASSES; VM stop FAILS; partition and rolling restart are CONFOUNDED and must be re-run.**
  - Pod kill: switch +42.3 s (bar ~45 s), **0 acked frames lost** (0 head, 0 interior) over 262 sessions / 360 540 acked frames, 0 ticket refusals after the switch. F-E6-2 and F-E6-4 are fixed for this case.
  - VM stop: Sentinel switch +7.6 s (≤ 10 s ✓), but **10 973 interior acked frames lost in 120 sessions** (r3: 356). 0 head frames lost, 0 ticket refusals after the switch.
  - **New finding F-E6-7:** the hard VM stop left replica `hope-valkey-1` with a zero-filled AOF tail. Valkey refused to start (`Bad file format reading appendonly.aof.403.incr.aof`) and crash-looped for ~9.6 h (27 restarts) with no alert. The chain's cluster check saw it (`notready=1`, `online_replicas=1`) but did not gate the next case.
  - Partition: switch +8.1 s ✓; 55 302 head frames lost in 79 sessions, 0 resumes, 127 ticket 500s (NOREPLICAS) +52…+62 s after the switch. The new primary had **no** healthy replica (one partitioned, one crash-looping), so `min-replicas-to-write 1` refused writes until the partition healed; it took 0 XADDs from +9 s to +82 s. Not a valid test of the fix.
  - Rolling restart: **no failover happened.** The StatefulSet rollout could not start while `hope-valkey-1` was not Ready. Audio piled up (trim 0) until the 80 % memory stop rule killed the probe; its "393 533 acked missing" is an artifact of sessions finalising before the verifier ran.
  - Restore: the first restore was incomplete (F-E6-7 blocked the rollout). With the user's word, the bad AOF directory was moved aside (not deleted) and the replica resynced; then **F-E6-8:** lowering the limit to 1Gi OOM-killed `hope-valkey-2`, whose AOF base was still the 1.1 GB snapshot from the rolling case. Fixed by going back to 3Gi, `BGREWRITEAOF` on all three (base 4.2 MB), then 1Gi. Restored and verified at 00:28:56Z on 2026-11-27.

- **r5 (2026-11-27 00:38–01:10Z), §10: re-run of partition and rolling restart with all three Valkey pods healthy, 240 sessions. Both PASS.**
  - Partition: switch +8.0 s, writes on the new primary from +8.4 s, **0 acked frames lost** (240 sessions, 330 261 acked), resume p50 / p95 2.5 / 3.8 s, 0 `/health/ready` 503s, 44 ticket 503s only +1.2…+1.7 s after the switch.
  - Rolling restart: the preStop `SENTINEL FAILOVER` on the primary's turn switched in 1.2 s (+62.6 → +63.8 s after the rollout began); **0 acked frames lost** (330 272 acked), 0 readiness 503s, 6 ticket 503s at +1.9 s.
  - **AC-4 on the fix build:** pod kill, partition and graceful restart pass; **VM stop still fails** (r4: 10 973 interior frames; F-E6-9, untested hypothesis §9.4.2).
- **r6 (2026-11-27 01:30–02:32Z), §11: VM stop re-run, 240 sessions. PASSES:** switch +7.3 s, **0 acked frames lost** (330 295 acked), 0 ticket refusals, readiness 503 for ≤ 4 s on the two surviving gateways.
  - The F-E6-9 hypothesis was **not tested**: both replicas were at the same replication offset when the primary died (hope-valkey-1's partial resync to the new primary asked for exactly the offset hope-valkey-0's old history ended at), so there was no "wrong replica" to promote. r4's 10 973-frame loss did not recur and remains unexplained.
  - **New finding F-E6-10:** after the hard stop, lab-cpu-4 booted without mounting its medisk disk (`/data-medisk`): boot fsck replayed the journal, reported clean, and was killed by SIGTERM, so the `nofail` mount was skipped. SILO pod hope-silo-ha-2 stayed down ~51 min (3 of 4 drives) until the mount was done by hand with the user's word.
- **r7 (2026-11-28 02:32–03:47Z), §12–§13: VM stop ×3 at r4's load (300 sessions) on lab-cpu-1, with a 100 ms offset watcher. FAILS AC-4.**
  - F-E6-9 is **not tested again**: all 3 stops were `level` (both replicas ended the old stream at the same byte; the psync was accepted at exactly X).
  - **New F-E6-11:** in every run, the 6 idle (fully acked, still connected) sessions lost their whole audio stream ~166 s after the stop (8 256–8 257 acked frames); 0 interior loss. Switch +7.2–7.3 s.
  - F-E6-7 recurred once (run b, zero AOF tail, moved aside with the user's word).
- **r8 (2026-11-28 04:52–05:54Z), §14–§15: r7 on the F-E6-11 fix (api sha-b636e7fc, probe with idle ping).** **Corrected in §15.9:** the fix WAS exercised — 6 / 6 / 7 idle sessions were on the dead api pod, each detected by its unanswered ping (client 4504 exactly 10.0 s after it) at T+19.0–25.8 s, resumed at T+20.0–31.3 s, 0 frames lost. F-E6-12 is withdrawn (an analyser error: it read raw closes only). **Pass line fails in 2 of 3 runs** from a new interior loss (F-E6-13: 5 991 / 2 893 acked frames, none in idle sessions; level replicas; cause per OD-W7-61: store-claim timeouts then a resume that skipped the hole). r9 plan: §16.
- **r9 (2026-11-28 07:04–09:45Z), §16–§17: r8 on the F-E6-13 fix (api sha-30e575fc, OD-W7-61). Pass line holds 3/3: 0 acked frames lost, 0 `AUDIO_REPLAY_LOST`**; level stops, switch +7.5–8.7 s; 1013 `SESSION_STORE_UNAVAILABLE` 0 / 0 / 21 (claim failures 0 / 0 / 22, "Resume skips" 0 / 0 / 1, harmless). F-E6-11 holds (19 idle sessions on the dead pod, detected ≤ 25.5 s after their last inbound frame, 0 lost); 2 of 19 resumed after 35 s (38.0 / 42.7 s, client-side delay, new F-E6-14).
- **r10 (2026-11-28 09:53–11:05Z), §18–§19: F-E6-9 slowed replica (NetworkChaos 300 ms primary → hope-valkey-2). The §9.4.2 hypothesis is SUPPORTED 3/3:** promoting the trailing replica (`promoted-behind`, Y − X 33 / 203 / 84 MB) lost 6 621 / 53 893 / 21 601 acked frames, 69–91 % of the gap by XADD count, all sent inside the gap window; the up-to-date replica that satisfied `WAITAOF 1 1` was full-resynced. Control (lag the loser, `promoted-ahead`): 0 lost. A durability-contract decision follows.
- **r11 (2026-11-28 12:10–13:45Z), §20–§21: r10 on the F-E6-9 fix (api sha-01d393aa, `WAITAOF 1 N`). Durability fixed: 0 acked frames lost in all 4 runs** (3 promoted-behind, Y − X 116–153 MB). **Pass line still FAILS 4/4 on `AUDIO_REPLAY_LOST`** (137–165 sessions per run, first at 53.5–61.8 s after the delay start). New F-E6-16: after the stop every durability wait fails (`error`) until the old primary rejoins (+100–149 s), so tick acks are 0 for ~85–150 s and the 60 s client ring overflows; 115 000–132 000 frames per run never stored; gauge reads 2 throughout.
- **r12 (2026-11-28 15:16–16:40Z), §22–§23: r11 on the F-E6-16 fix (api sha-6b534db1 = dev-2.3 a377a1748). F-E6-16 fixed: acks resume within [+15, +30] s of the stop** (r11: +105–165 s); waits meet once the first surviving replica is online (+15.8–16.9 s). **0 acked frames lost 4/4. Pass line FAILS 3/4 on `AUDIO_REPLAY_LOST` in 1 / 2 / 0 / 1 sessions** (r11: 137–165), b2 passes; new F-E6-18: the no-ack span is ~50–55 s against a 60 s ring. Durability `error` ends by +30 s on the Prometheus windows, and by +17–18 s in the logs, 2–3 s past the +15 s bar. F-E6-19: lab-cpu-2 api logs never reach Loki.
- **r13 (2026-11-29 00:23–02:40Z), §24–§25: r12 on the 120 s client replay ring (OD-W7-63, vox-node ae9ddd5fd; api unchanged). PASS 4/4: 0 acked frames lost and 0 `AUDIO_REPLAY_LOST` in every run.** Peak unacked per session p50 529–549 / max 668–788 frames (≤ 53 % of the 1 500-frame ring; 2 sessions above the old 750). F-E6-18 closed. Durability timeouts only T+3.3 to +11.2 s. F-E6-7 (zero-filled AOF tail) recurred in a1 and b1, moved aside.
## 2. Setup
| Item | Value |
|---|---|
| Build | `sha-e8ca4e26` (dev-2.3 `b053c00bf` tree, E-11 build); code references below are at `e8ca4e26` |
| Topology | Profile M. Valkey 9.1.3 `hope-valkey` ×3 (StatefulSet, OrderedReady) + Sentinel ×3 (quorum 2, `down-after-milliseconds 5000`, `failover-timeout 60000`, `parallel-syncs 1`). `min-replicas-to-write 1`, `min-replicas-max-lag 5`, AOF everysec, noeviction, replica-read-only yes |
| Valkey, for E-6 only | `limits.cpu 2`, io-threads 1 (the E-2d recommendation); `limits.memory 3Gi` and ConfigMap `hope-valkey-config` `maxmemory 1536mb` (user: "Yes, all of it"). One rollout, 76 s |
| Durability | `sttStreaming.audioDurabilityLevel=replica` (WAITAOF 1 1), as deployed |
| STT | ×3 (HPA pinned 3/3), synthetic engine, `limits.memory 6Gi`. `stt.streaming.audioTrimIntervalS` **0**: the verifier needs every entry. Applied from db on all 3 pods before the runs |
| Gateway | `hope-api` ×3 (HPA 3/3), REQUIRED anti-affinity (one per node); entitlement maxConcurrentSessions 600 |
| Placement at the r3 start | valkey-0 lab-cpu-2, valkey-1 lab-cpu-1, valkey-2 lab-cpu-4; sentinel-0/1/2 on lab-cpu-1/2/4; api 6tg5s lab-cpu-2, 7lcp5 lab-cpu-3, mwnnl lab-cpu-4; STT xq9sq lab-cpu-1, 54dgk lab-cpu-3, jjg7z lab-cpu-4 |
| Load | `e4-probe-e9.mjs --log-all` on lab-load: 300 sessions × 110 s of `audio/synthetic-0.wav` (16 kHz PCM, 80 ms frames), 450 ms create stagger (ramp 135 s), agent `realtime-transcription-en`, autoResume, hold 300 s after the last frame. The failure is at +115 s, when about 255 sessions are live |
| Scripts | deployment repo `overlays/lab-multinode/w7/e6/`: `e6chain.sh` (r1), `e6chain-r2.sh`, `e6chain-r3.sh`, `e6-case.sh`, `e6-watch.sh`, `e6-verify.py`, `e6-prim.sh` (commits 202e2e8, 555dfa8, 2abbf7e) |

## 3. Procedure (reproducible)
1. **Prep** (`e6chain.sh`, run once):
   - Trim `/` and `/data` on 620–623, then gate local-lvm < 86.5 %.
   - Save the HPAs and the api affinity to `/root/e6-*.saved.json`.
   - Flush the closed synthetic test sessions.
   - Set ConfigMap maxmemory and roll out with limits cpu 2 / memory 3Gi.
   - Entitlement 600, trim 0, STT ×3 at 6Gi, api 3/3 with required anti-affinity.
   - Check the prep: synthetic=1, trim applied on 3 STT pods, ent=600, api=3.
2. **Per case** (`e6-case.sh <run> <podkill|vmstop|partition> 300 110 115 300`, STAGGER=450):
   - Record placement and resolve the primary.
   - Start a watcher on lab-srv-1. Every 1 s it records each Sentinel's view, and each Valkey pod's role, replica count, link and XADD counters, all through `kubectl exec`. Every 5 s it records `/api/v1/health`.
   - Start the probe. At +115 s, fail the primary:
     - **podkill:** `kubectl delete pod <primary> --grace-period=0 --force`.
     - **vmstop:** `qm stop` of the VM that hosts the primary (620/622/623 only), then `qm start` 60 s later.
     - **partition:** a Chaos Mesh NetworkChaos `partition` between the primary and the other two Valkey pods plus the three Sentinels, both directions, 60 s. The gateways can still reach it.
   - At +275 s, while sessions hold: read the probe file (gzip + base64), then run `e6-verify.py` on the Sentinel primary. It runs one EVAL per session that returns only the seqs of `stt:{id}:audio`, and compares them with each session's cumulative `maxAck`.
   - When the probe ends: delete the chaos object, wait for the node to be Ready (vmstop), and run the cluster check (all pods Ready, 2 online replicas, all Sentinels agree). Save the logs of the 3 Sentinels, all hope-api pods and all hope-stt pods.
3. **After each case:** delete that run's closed synthetic sessions (`e2d-keyclean.sh <window> --delete`) and its recordings (`e2d-silo-clean.sh`). A watchdog kills the probe if the primary's used_memory reaches 80 % of maxmemory; it never fired.
4. **Restore** (EXIT trap):
   - Wait for primary used_memory < 400 MB, set the ConfigMap back to 512mb, and roll out with limits cpu 1 / memory 1Gi.
   - Clear the entitlement, set trim back to 30, STT 4Gi with HPA 2/2, api HPA 1/1 and its saved affinity.
   - Trim the disks.
5. **Analysis:** `E-6-raw/e6-analyse.py <run-dir>` produces the Sentinel timeline, watcher readings, probe resumes and closes, and the verify totals.

### 3.1 UTC timeline
| Time (Z) | Event |
|---|---|
| 10:57:51 | `e6chain.sh` start, local-lvm 84.79 % |
| 10:58:02 | flush: 1 691 closed synthetic sessions, 6 764 keys, 17.6 MB (11 kept) |
| 10:58:10–10:59:46 | Valkey rollout to cpu 2 / 3Gi / 1536mb; primary 2 → 1 → 2; api health 0/11 non-200 |
| 11:02:29 | prep check OK |
| 11:02:41–11:09:00 | **r1** podkill (stagger 100 ms): 149 of 300 creates got 429 (the tenant throttle is 150/min). The run is invalid as a load run. The chain was SIGKILLed with no restore |
| 11:09:41–11:20 | **r2** podkill (stagger 450): verify NOT CAPTURED. The 3.5 MB probe file timed out the guest agent, and a late retry came after the sessions closed. The chain was SIGKILLed |
| 11:19:36 | **r3** chain `e6chain-r3.sh` start (hold 300, gzip probe read, verify head/interior split for vmstop on) |
| 11:21:33 / 11:23:38.6 | r3 **podkill** run / kill hope-valkey-0 (lab-cpu-2) |
| 11:25:40.9 | +switch-master → hope-valkey-2 (+122.3 s) |
| 11:33:13 / 11:35:38.5 | **vmstop** run / `qm stop 623` (lab-cpu-4, primary hope-valkey-2) |
| 11:35:46.0 | +switch-master → hope-valkey-0 (+7.5 s); 11:36:40 `qm start 623`; node Ready +494 s |
| 11:44:34 / 11:46:44.2 | **partition** run / NetworkChaos on hope-valkey-0 (lab-cpu-2) |
| 11:46:52.2 | +switch-master → hope-valkey-2 (+7.9 s); chaos expired at +60 s, object deleted at +495 s |
| 11:55:35–12:01:35 | restore; primary now hope-valkey-1 |
| ~12:03 | restore verified; final cleanup: 129 sessions closed late, 902 keys, 4.1 MB; recordings already empty |

## 4. Results

### 4.1 Per case (r3)
| Measure | podkill | vmstop | partition |
|---|---|---|---|
| Victim | hope-valkey-0 @ lab-cpu-2 | hope-valkey-2 @ lab-cpu-4 (VM 623) | hope-valkey-0 @ lab-cpu-2 |
| First Sentinel `+sdown master` | +7.1 s (preceded by `Executing user requested FAILOVER` +1.23 s) | +6.0 s | +6.8 s |
| `+odown` | +7.1 s (quorum 3/2) | +6.4 s (3/2) | +6.8 s (2/2) |
| `+selected-slave` | +1.34 s hope-valkey-1 (user-requested failover) → never promoted | +6.6 s hope-valkey-0 | +7.0 s hope-valkey-2 |
| `-failover-abort-slave-timeout` | +61.4 s | — | — |
| `+promoted-slave` | +122.3 s hope-valkey-2 | +7.4 s | +7.8 s |
| **`+switch-master` (Sentinel failover time)** | **+122.3 s** | **+7.5 s** | **+7.9 s** |
| All 3 Sentinels agree (watcher) | +122.2 s | +7.4 s (S2 down with its node until +91.5 s) | +7.6 s |
| New primary's XADD counter rising (writes back) | +127.2 s | +10.4 s | +8.6 s |
| Old primary after the switch | killed; back as replica at +154.9 s | VM down; back as replica at +97 s | **stayed `role:master` for 62 samples (to +70.9 s); XADD calls 428 309 → 428 309 (+0), rejected +0** |
| API `/health` non-200 | 25 of 134 (+2 to +123 s; 24 × timeout, 1 × 503) | 2 of 119 (timeouts) | 1 of 128 (500 at +8 s) |
| Sessions created / of 300 | 172 | 169 | 191 |
| Live at the failure | 170 | 167 | 180 |
| Sessions resumed after the switch | 1 / 170 | 150 / 167 | 163 / 180 |
| First resume after `+switch-master`, p50 / p95 / max | — (only 1) | 17.1 / 49.6 / 59.2 s | 3.2 / 15.4 / 31.8 s |
| Resumes OK (total) | 58 | 294 | 267 |
| Closes by code | 1013 × 245 | 1013 × 404, 4504 × 91, 1006 × 5 | 1013 × 406, 4504 × 35 |
| Frames unacked at the end | 5 463 | 1 534 | 273 |
| Durability waits unmet in the window (Prometheus `increase`) | error 4.1, reconnected 4.1 | error 14.4, reconnected 2.1 | **error 0, reconnected 4.1, short 0** |

Close 4504 is not defined in the api, vox-node or types source at `e8ca4e26`; where it comes from is not established.

### 4.2 Acked frames compared with persisted frames (verify on the new primary, sessions holding)
| Case | Sessions verified | Acked (Σ maxAck) | Present | Duplicates (replays) | **Interior acked missing** | Head acked missing (pre-ready) | Whole stream missing |
|---|---|---|---|---|---|---|---|
| r1 podkill (151 sessions, invalid load) | 151 | 75 990 | 81 320 | 0 | 0 | 0 | 0 |
| r2 podkill | NOT CAPTURED (§3.1) | | | | | | |
| r3 podkill | 172 | 126 211 | 131 063 | 6 | not split (all at the head, by inspection) | 553 in 55 sessions (max 130) | 2 streams, 0 acked |
| r3 vmstop | 169 | 225 129 | 211 463 | 1 463 | **356 in 3 sessions** (14 / 160 / 182) | 343 in 51 (max 137) | **14 streams, 12 967 acked frames** (§6.5) |
| r3 partition | 191 | 250 455 | 247 000 | 1 178 | **2 658 in 35 sessions** (34 × 69–70, 1 × 286) | 797 in 49 (max 221) | 9 streams, 0 acked |

Where the interior losses fall: the nominal send time of the first missing seq, from `firstFrameAt + seq × 80 ms`, relative to the failure:
- **Partition:** +1.8 to +1.9 s in 34 sessions, and −0.1 s in 1. Each run is 69–70 frames (5.6 s), so the loss runs from about +1.8 s to about +7.4 s, which ends just before `+switch-master` at +7.9 s.
- **VM stop:** +7.7 to +7.8 s, in 3 sessions.
  - All three were shed at 11:35:44 (`AUDIO_BACKPRESSURE`, acked seq 351 / 342 / 141) on gateway 6tg5s, and reconnected to it within the grace window.
  - Their missing runs lie above those acked seqs. So these frames were acked after the resume.

### 4.3 Session create errors (probe log, all 300 attempts)
| Case | Ticket store unavailable | 503 | "Transcription is temporarily unavailable" | Other |
|---|---|---|---|---|
| r1 podkill | — | — | — | 149 × 429 ThrottlerException |
| r2 podkill | — | 39 (during the outage) | — | — |
| r3 podkill | 92 | 23 | 12 | 1 invalid response |
| r3 vmstop | 98 | — | 20 | 8 APITimeout, 5 GatewayTimeout |
| r3 partition | 96 | — | — | 12 invalid response, 1 internal error |

### 4.4 Per-pod reconnects and errors
**Gateway (hope-api), log lines in the case window.**

r3 podkill: the per-pod api trail is NOT CAPTURED (the trail read timed out). The counts below are from a live per-minute grep of RedisCacheService at 11:23–11:25. Each pod holds 28 cache clients, which reconnected 25 / 23 / 21 within the minute.

| Pod (node) | podkill: Redis error / reconnecting / connected | vmstop: ioredis unhandled errors / ticket refusals / grace reconnects / sheds / "Continuing a session" | partition: setex failed / ticket refusals / sheds / reconnects (Redis) / NOREPLICAS |
|---|---|---|---|
| 6tg5s (lab-cpu-2) | 886 / 803 / 25 | 965 / 0 / 163 / 78 / 76 | 162 / 0 / 94 / 50 / 16 |
| 7lcp5 (lab-cpu-3) | 889 / 803 / 23 | 472 / **604** / 0 / 0 / 0 | 0 / **221** / 0 / 46 / 16 |
| mwnnl (lab-cpu-4) | 907 / 802 / 21 | 0 (node down; restarted, earlier logs lost) | 164 / 0 / 95 / 56 / 0 |

**STT, log lines.**

| Pod (node) | vmstop: recovered / claimed / audio_replayed / frame_redelivered / XAUTOCLAIM | partition: lease_claim_failed / XREADGROUP retry / lost_finals_resent / frame_redelivered |
|---|---|---|
| 54dgk (lab-cpu-3) | 26 / 26 / 23 / 11 / 9; **SIGKILLed (exit 137, not OOM) ~11:38–11:39** | 698 / 329 / 47 / 42 |
| jjg7z (lab-cpu-4) | 128 / 128 / 69 / 32 / 20; restarted twice with its node (exit 255) | 640 / 379 / 52 / 51 |
| xq9sq (lab-cpu-1) | 0 / 0 / 0 / 4 / 0; 70 control XREAD retries | 0 / 501 / 60 / 54 |

STT got NOREPLICAS from the isolated primary during the partition, on its result/XACK writes: 1 119 lines (54dgk), 1 066 (jjg7z) and 541 (xq9sq).

### 4.5 Resources and memory
- **Valkey primary used_memory:**
  - Before each case: 28 / 30 / 83 MB.
  - After each case, before cleanup: 36 / 556 / 400 MB, of 1 610 MB (max 34 %).
  - The 80 % watchdog never fired.
- **local-lvm:** 84.79 % at the start; 85.14–85.17 % after each trim; 85.64 % after the restore. Never at the 86.5 % gate.
- **Captured per case:** Sentinel, watcher, probe, verify and log data.
- **Not captured:**
  - Prometheus resource panels.
  - Per-replica replication offsets at the failure (the watcher records roles and XADD counters, not offsets).
  - The XADD and WAITAOF latency histograms.

## 5. Cleanup and deviations
**Cleanup.** Every run's closed synthetic sessions were deleted from Valkey, and its recordings from silo-ha (user: "Yes, all of it").

| Run | Valkey test keys UNLINKed | Recordings deleted |
|---|---|---|
| prep flush | 1 691 sessions, 6 764 keys, 17.6 MB | — |
| r1 podkill | 151 sessions, 906 keys, 4.5 MB | 1 051 objects, 575 MiB |
| r2 podkill | 199 sessions, 1 568 keys, 16.9 MB (64 not yet closed, kept) | 1 628 objects, 1.3 GiB |
| r3 podkill | 212 sessions, 1 497 keys, 6.4 MB (52 kept) | 1 332 objects, 905 MiB |
| r3 vmstop | 260 sessions, 1 839 keys, 465.0 MB (13 kept) | 555 objects, 487 MiB + hope-audio 465 objects, 451 MiB |
| r3 partition | 274 sessions, 1 898 keys, 317.9 MB | 1 507 objects, 1.8 GiB |
| final sweep (12:03Z) | the 129 kept sessions, now closed: 902 keys, 4.1 MB | none left |

Primary after the final sweep: 14.4 MB, dbsize 2 322.

**Deviations.**
1. **r1** used a 100 ms stagger, and half its creates hit the tenant throttle. It is kept only as Sentinel and failover-time data. **r2** has no verify (§3.1). Both chains were stopped with SIGKILL so that their prep stayed in place. The first stop of r2 failed (the remote zsh split the pid list) and was redone by pid; for about 1 minute r2 and r3 ran side by side, and r2 never reached a case step.
2. **Hold:** 220 s in r2, 300 s in r3. The verify was moved behind the ramp.
3. **Verifier:** the head/interior split was added before vmstop, so the r3 podkill numbers are not split. Its 553 missing frames are all at the head, by inspection of every affected session.
4. **The kill time is +117 to +121 s, not +115 s.** The primary lookup and chaos apply take 2–6 s.
5. **The final sweep** deleted the late-closed sessions of r2 and r3 outside the per-case step. It is within the same approval.

## 6. Analysis
### 6.1 Acked audio lost across a switch (AC-4)
**Partition.** The loss is the same in every affected session: 69–70 consecutive frames, starting when the partition took effect (+1.8 s) and ending just before the switch (+7.9 s).

In that window the isolated primary still accepted writes:
- `min-replicas-max-lag 5` lets a primary take writes for up to 5 s after its replicas stop acking.
- Its XADD counter did not move after the switch, so nothing was written to it later.

These frames lived only on the old primary. When Sentinel promoted hope-valkey-2 they were gone.

Yet the clients were told they were durable. Durability `short` and `error` stayed at 0 in the window, so no WAITAOF reported fewer replicas than asked. `reconnected` was about 4 (one per gateway connection).

The bridge's own contract (`streamingAudioBridge.service.ts`, `waitForAudioDurability`) is:
- an unmet `reconnected` wait means "writes it resolved on the old connection can no longer be vouched for, the caller must have them replayed";
- every check returns unmet, "never a false durable".

The observed loss contradicts that contract. **Mechanism: not established.** The leading candidate is that the caller treats a later met wait, on the new primary, as covering frames resolved on the old one, and does not force their replay. A second candidate is the WAITAOF reply on a just-partitioned primary. A replica's last ACK offset could still cover the probe, if the probe offset was taken before the replica stopped acking. This needs a unit or integration reproduction in the fix lane.

**VM stop.** 3 sessions lost 14, 160 and 182 frames at the same point (+7.7 s). Each was shed, resumed on 6tg5s, then had frames acked above its pre-shed ack and missing on the new primary. This is consistent with the same "acked after a reconnect, never replayed" path. It is smaller because the old primary died at once and accepted nothing more.

### 6.2 Pod kill: the preStop failover request stalls Sentinel (122–125 s)
The sequence in all 3 runs:
1. At +1.2 s, `sentinel-prestop.sh` sends `SENTINEL FAILOVER`. Sentinel-0 starts a user-requested failover, selects a replica, and sends it the promotion.
2. That replica never switches to primary mode. Its log shows only failed reconnects to the dead pod.
3. Sentinel aborts at +61.4 s (`failover-timeout` 60 s).
4. Sentinel then waits `2 × failover-timeout` before a new attempt ("Next failover delay").
5. The real failover runs at +122 s.

The preStop is meant for a graceful rollout. Against a force-delete it races a dead primary.

Effect: about 2 minutes without a primary. Sessions outlive their 60 s resume grace (1 / 170 resumed), and 23 creates got 503.

The VM stop has no preStop and switches in 7.5 s.

Why the selected replica was not promoted is **not established**: the CONFIG REWRITE on a read-only filesystem, an ACL, and the replica being mid-reconnect are all possible. The production lesson does not depend on it.

### 6.3 Ticket-store client dead after a failover
On pod 7lcp5, StreamTicketService logged `storeConnected:false` in three periods:
- from the r2 failover (~11:14) to the r3 podkill failover (11:25:45), about 11 minutes;
- after the vmstop failover (from 11:35:49), 604 refusals;
- during the partition, 221 refusals.

The other gateways' ticket stores recovered. The pod stayed Ready, so Traefik kept sending it a third of creates and resumes (the E-8 readiness gap again).

This is the same class as E-4 §6.2 (a cache client that stops reconnecting), now on Sentinel. It caused most create errors in every r3 case (92–98 of about 130).

### 6.4 Pre-`ready` head drop covered by the cumulative ack
- **Where:** in 49–55 sessions per case, the stream starts at seq 2 or later.
- **Not trimming:** `XINFO`: `entries-added = length`, `max-deleted-entry-id 0-0`.
- **It is the frames sent before `ready`**, which E-4 W8 recorded as `sent_missing`. The audio ack is cumulative, so the client is told those frames are durable.
- **Not failover-related:** these sessions started 1–30 s after the probe started, long before the failure.

It is still acked audio that was never stored. It breaks AC-4's "0 acked frames lost" on its own, and E-4's verifier did not count it as acked loss.

### 6.5 Audio streams expired mid-hold (VM stop)
After the VM stop, 14 held sessions had no audio key on any node, while their result streams were intact:
- 146 results for one of them, with 0 deleted.
- 5 had already closed. At close, the key was re-created with 1 entry (`entries-added=1`).
- 9 were still active.

At `e8ca4e26` the gateway arms a short PEXPIRE on each audio stream, and refreshes it on its keepalive tick for every session it holds (`stt-ws.gateway.ts` `renewSessionState` / `refreshAudioStreamTtl`; TTL = stored-state TTL + `resumeMaxReplayAgeMs`). STT never raises it (`session_manager.py` `expire(..., nx=True)`). So a stream that nobody refreshes expires. The most likely trigger is sessions whose holding gateway lost its writer or ticket client after the node loss.

STT had already consumed and transcribed this audio, so the loss is of consumed frames. It is still a gap for resume replay, and a verifier blind spot.

The 1 725 XTRIM calls on the vmstop primary, with trim 0, are unexplained.

### 6.6 What held
- No split-brain writes after the switch: 0 XADDs on the old primary while it was still `role:master`.
- Writes resumed within 1–3 s of the switch.
- The cluster check passed after every case: all pods Ready, 2 replicas online, 1 Sentinel view.

## 7. Findings → guide
| ID | Finding | Production lesson |
|---|---|---|
| F-E6-1 | Frames accepted by a partitioned primary before the switch are acked and then lost (2 658 / 35 sessions); 356 / 3 sessions after a VM stop. Durability `short` = 0 | **AC-4 blocker.** The durability wait must not ack frames resolved on a connection that has since reconnected or failed over; force their replay. Fix lane + unit/integration test reproducing a partition between WAITAOF and failover |
| F-E6-2 | Pod kill → preStop `SENTINEL FAILOVER` → selected replica not promoted → 60 s abort + 120 s back-off → 122–125 s failover (3/3) | Make the preStop failover conditional (only when the master is healthy and terminating gracefully), or lower `failover-timeout`. Then re-run the pod kill: it should match the VM stop (~7.5 s) |
| F-E6-3 | One gateway's ticket-store client stays disconnected after a failover while the pod stays Ready; 92–98 of 300 creates refused per case | Reconnect-forever for every Redis client, and readiness that reflects the ticket store (with E-8's readiness fix) |
| F-E6-4 | Pre-`ready` frames are covered by the cumulative ack but never stored (343–797 frames per case) | Ack only seqs that were written, or refuse frames before `ready` explicitly so the client keeps them |
| F-E6-5 | Audio-stream TTL lapses for held sessions after a node loss (14 streams, 12 967 consumed frames) | Refresh the TTL from whichever pod holds the session after a takeover; alert on refresh failures |
| F-E6-6 | Sentinel itself: down-after 5 s → switch 7.5–7.9 s; writes back +8.6–10.4 s; no post-switch split-brain writes | The Sentinel configuration is fit for M |

### 7.4 Proposed T_fo (AC-4 target)
| Measure | Target | VM stop | Partition | Pod kill |
|---|---|---|---|---|
| Sentinel `+switch-master` after the failure | ≤ 10 s | 7.5 s ✓ | 7.9 s ✓ | 122.3 s ✗ |
| Writes back on the new primary after the switch | ≤ 15 s | 2.9 s ✓ | 0.7 s ✓ | 4.9 s ✓ |
| Resume p95 after the switch | ≤ 60 s (grace) | 49.6 s ✓ | 15.4 s ✓ | no resumes ✗ |
| Acked frames lost | 0 | 356 + 343 head + 12 967 expired ✗ | 2 658 + 797 head ✗ | 553 head ✗ |

## 8. Caveats
- One run per case, with synthetic STT and ~170–190 sessions created (not 300), because the ticket-store defect refused the rest.
- The nominal send time assumes real-time pacing. Sessions in backpressure send later, so the exact ack time of the lost frames is not measured. The probe records acks cumulatively, not per frame.
- r3 podkill's per-pod gateway trail is not captured. The live per-minute counts in §4.4 stand in for it.
- Trimming was off. Production (trim 30 s) would hide head and interior gaps from a stream-based verifier: they show up only client-side.
- The 1 725 XTRIM calls with trim 0, the origin of close code 4504, and why the preStop-selected replica was not promoted are not established.
- Raw data:
  - `E-6-raw/e6.tgz`: per run, events, watcher, Sentinel log, probe JSON, verify, api/STT trails; plus the 3 chain logs.
  - `E-6-raw/e6-analyse.py`.
  - `E-6-raw/probe-errors.txt`.
  - `E-6-raw/vmstop-empty-stream-sessions.probe.json` (the 14 empty-stream sessions, re-verified).

## 9. r4: re-run on the W10 fix build (2026-11-26 14:18Z – 2026-11-27 00:29Z)

### 9.1 Setup (differences from §2)
| Item | Value |
|---|---|
| Build | `hope-api` image `sha-603010dd`, digest `sha256:e9976c6a62cf15b26b8a05d9203951247f30ae4820abed3d84a41e9ddbe106f5` (api, checkpoint-worker and model-publisher). Every other image kept its pin (`deploy-build.sh` with `KEEP=`) |
| Sentinel | `failover-timeout 20000` (from 7cbe9a8, applied live; all 3 Sentinels reported it before the runs). Everything else as §2 |
| Probe | `e4-probe-r4.mjs` (probe.ts at 73a8471 + vox-node 5.2.0 @ 603010dd9, sha256 `f8cd5ba3664c7cf1…`, contains the F-E6-4 SDK fix `joinHeldToRing`). Run **without** `--log-all` |
| Cases | `podkill vmstop partition rolling`. **rolling** = `kubectl rollout restart sts/hope-valkey` at +115 s (graceful; preStop `SENTINEL FAILOVER`) |
| Valkey, STT, gateway, load | As §2: Valkey cpu 2 / 3Gi / maxmemory 1536mb / io-threads 1; STT ×3 synthetic 6Gi trim 0; api ×3 required anti-affinity; entitlement 600; 300 × 110 s, stagger 450 ms, kill +115 s, hold 300 s |
| Placement at the start | valkey-0 lab-cpu-2, valkey-1 lab-cpu-1 (primary), valkey-2 lab-cpu-4; sentinel-0/1/2 lab-cpu-1/2/4; api 2fr5b lab-cpu-2, mnzjr lab-cpu-3, pxpzt lab-cpu-4; STT 4q92h lab-cpu-2, hx4z4 lab-cpu-1, lw25z lab-cpu-3 |
| New metrics | `stt_gateway_audio_resume_unwritten_seqs_total`, `stt_gateway_audio_stream_ttl_refresh_failures_total` (per pod), `stt_gateway_audio_ack_durability_unmet_total` (by reason), `/health/ready` per api pod IP every 1 s (watcher `R` lines) |
| Scripts | deployment repo `w7/e6/e6chain-r4.sh`, `e6-case.sh` (rolling case, `STAGGER`/`PROBE`/`PROBE_ARGS`), `e6-watch.sh` (R lines) |

### 9.2 UTC timeline
| Time (Z) | Event |
|---|---|
| 11-26 14:18:33 | `e6chain-r4.sh` start; saved HPAs and api affinity; api required anti-affinity, HPA 3/3 |
| 14:18:43 | Flush of closed synthetic sessions: 14 keys unlinked |
| 14:18:50–14:20:28 | Valkey to maxmemory 1536mb, cpu 2 / 3Gi; one rollout, 79 s; primary hope-valkey-1 → 0 → 1; api health non-200 0 of 11 |
| 14:20:33–14:23:55 | Prep: entitlement 600, trim 0, STT ×3 6Gi, api 3; check passed after 151 s |
| 14:24:04 | local-lvm 82.28 % after trim |
| 14:24:14 | **podkill** probe start; 14:26:11.943 kill hope-valkey-1 (`--grace-period=0 --force`); +switch-master +42.3 s |
| 14:28:50–14:29:05 | podkill verify (sessions holding) |
| 14:35:30 | **vmstop** probe start (a SENTINEL FAILOVER first moved the primary off lab-cpu-2, which hosts Traefik, to hope-valkey-1 on lab-cpu-1) |
| 14:37:27.788 | `qm stop 620` (lab-cpu-1); +switch-master +7.6 s; `qm start 620` at +62.8 s; node Ready at +493 s (14:45:41) |
| 14:39 | hope-valkey-1 starts crash-looping (F-E6-7); continues until 11-27 00:15 |
| 15:05:49 | vmstop cluster check: `notready=1 online_replicas=1`; **the chain did not stop** |
| 15:06:37 | **partition** probe start; 15:08:39.017 NetworkChaos isolates hope-valkey-0 for 60 s; +switch-master +8.1 s |
| 15:16:42 | chaos deleted; cluster check 15:36:48 still `notready=1 online_replicas=1` |
| 15:37:51 | **rolling** probe start; 15:39:49 `rollout restart sts/hope-valkey`; rollout never progresses (valkey-1 not Ready) |
| 15:41:23–15:42:18 | Memory stop rule (primary ≥ 80 % of maxmemory): probe killed (5 firings) |
| 15:54:53 | rollout-restart `timed out waiting for the condition` (+904.6 s) |
| 16:10:42 | E6-CASES-DONE; restore start |
| 16:10:51–16:26:13 | Restore rollout to cpu 1 / 1Gi: only valkey-1 changed revision (it was crash-looping); valkey-0/2 stayed on cpu 2 / 3Gi; Valkey maxmemory restore **incomplete** |
| 16:26–16:29:05 | Entitlement cleared, trim 30 (system version 20), STT 4Gi HPA 2/2, api HPA 1/1 + affinity restored, trim; "restore done" |
| 16:30:03 | Found: hope-valkey-1 CrashLoopBackOff, 27 restarts; asked the user |
| 11-27 00:14 | With the user's word ("Yes, move aside"): AOF tail inspected, `appendonlydir` renamed to `appendonlydir.bad-20261127T0014Z` on the PVC (nothing deleted) |
| 00:14:48–00:15:01 | Pod deleted; valkey-1 full-synced from hope-valkey-2, Ready |
| 00:15:37–00:24:37 | StatefulSet rollout resumed; hope-valkey-2 OOMKilled ×6 at 1Gi (F-E6-8) |
| 00:25:11–00:26:42 | Limits back to cpu 2 / 3Gi; all 3 pods rolled and Ready |
| ~00:26:50 | `BGREWRITEAOF` on all 3: AOF base 4.17 MB each, dbsize 1955 on all 3 |
| 00:27:41–00:28:56 | Limits cpu 1 / 1Gi; rollout complete; maxmemory 536870912 on all 3; primary hope-valkey-1 with 2 replicas; dbsize 1970 (pre-r4: 1970); restarts 0 |

### 9.3 Results per case
| Measure | Pod kill | VM stop | Partition | Rolling |
|---|---|---|---|---|
| Sentinel `+switch-master` after the failure | **+42.3 s** (bar ~45 s ✓) | **+7.6 s** ✓ | **+8.1 s** ✓ | none (no failover) |
| Watcher "switch observed" | 42 s | 12 s | 9 s | — |
| New primary first XADD rise | +43.4 s | +10.3 s | **+85.7 s** | — |
| Sessions created (before the kill) | 262 (260) | 268 (260) | 282 (266) | 300 (257) |
| Acked frames | 360 540 | 366 008 | 203 022 | 393 533 |
| **Acked frames missing, head** | **0** | **0** | **55 302 in 79 sessions** | (artifact, §9.4.4) |
| **Acked frames missing, interior** | **0** | **10 973 in 120 sessions** | **0** | (artifact) |
| Resumes / sessions resumed after kill | 250 / 241 of 260 | 300 / 228 of 260 | **0 / 0 of 266** | 0 / 0 |
| First resume after switch p50 / p95 / max | 7.7 / 12.8 / 14.4 s | 20.1 / 28.0 / 31.3 s | — | — |
| Probe closes | 1013 ×250 | 1013 ×242, 4504 ×135, 4409 ×68 | 1013 ×255 | none (probe killed) |
| Probe unacked at end / errors | 0 / 0 | not captured / 0 | 19 724 / 753 | 1 045 / 0 |
| `resume_unwritten_seqs` (2fr5b / mnzjr / pxpzt) | 165 / 140 / 0 | 11 172 / 33 423 / 10 996 | 0 / 0 / 0 | 0 / 0 / 0 |
| `ttl_refresh_failures` (2fr5b / mnzjr / pxpzt) | 355 / 353 / 353 | 180 / 0 / 0 | 738 / 551 / 551 | 0 / 0 / 0 |
| Durability unmet `reconnected` / `short` / `error` | 10.3 / 0 / 0 | 12.1 / 0 / 20.1 | 6.0 / 18.1 / 8.1 | 0 / 0 / 0 |
| `/health/ready` 503s per api pod | 40 each, all 3 pods, +7…+46 s | 1 each, all 3 pods, +7 s | 0 | 0 |
| `/api/v1/health` non-200 | 9 (8 × 000, 1 × 503) +4…+46 s | 1 × 503 at +1 s | 15 × 500, +8…+79 s | 0 |
| Ticket-route errors (relative to the switch) | 230 × 503, −39…−34 s (during the outage); **0 after** | 6 × 503, +6.4…+8.0 s; **0 after +15 s** | **127 × 500 NOREPLICAS, +51.8…+62.4 s** | 0 |
| Old primary after the switch | slave (427 samples); 0 writes | NA (VM down) / slave | master for 66 samples to +73.6 s; **0 XADDs**, 6 rejected | stayed master (no switch) |
| Cluster check after the case | pass (notready 0, 2 replicas) | **fail**: notready 1, 1 replica | **fail**: notready 1, 1 replica | **fail**: notready 1, 1 replica |
| Counters are Prometheus `increase()` over the case window (650 s / 1 896 s / 1 901 s / 2 018 s), so fractional. `stt_gateway_audio_ack_durability_seconds_count` came back empty: not captured |

Pass bar from the brief: 0 interior and 0 head acked frames lost; 0 ticket-store refusals once the switch settles; pod-kill switch ≤ ~45 s; VM stop and partition ≤ 10 s.

| Case | Verdict |
|---|---|
| Pod kill | **PASS** on every measure |
| VM stop | **FAIL**: 10 973 interior frames lost. Switch, head loss and ticket refusals pass |
| Partition | **CONFOUNDED** (one replica already down, §9.4.3): switch passes; head loss and ticket refusals fail |
| Rolling | **INVALID**: no failover took place (§9.4.4) |

### 9.4 Analysis
#### 9.4.1 Pod kill: F-E6-2 and F-E6-4 fixed for this case
- The preStop `SENTINEL FAILOVER` still selects hope-valkey-2, which is not promoted: `-failover-abort-slave-timeout` at +21.5 s (failover-timeout 20 s, was 60 s). The real failover then promotes hope-valkey-0 at +42.3 s. So the 20 s timeout cuts 122–125 s down to 42 s; the unpromoted-replica behaviour itself is unchanged.
- 0 head frames lost (r3: 553 in 55 sessions): the SDK's `joinHeldToRing` and the gateway's unwritten-seq accounting close the pre-`ready` gap. `resume_unwritten_seqs` 305 in all: the gateway now detects and replays them.
- All three gateways report `/health/ready` 503 for the whole outage (+7…+46 s) and 200 after: readiness follows the store, which is the F-E6-3 fix. 0 ticket refusals after the switch.
- `ttl_refresh_failures` ~353 per pod: the keepalive tick failing during the 42 s with no primary. 0 streams expired (no head or interior loss).

#### 9.4.2 VM stop: interior loss of 10 973 acked frames
- The switch is fast (+7.6 s) and writes resume at +10.3 s, but resumes are slower than in the pod kill (p50 20.1 s), and 120 sessions lost frames from the middle of their streams, none from the head.
- At the same time the gateways counted 55 564 `resume_unwritten_seqs` (mnzjr 33 423) and 20 durability `error`s, and the api trail has ~400 `NOREPLICAS` replies per pod. hope-valkey-1 never came back as a replica (F-E6-7), so the new primary hope-valkey-0 had only hope-valkey-2 to satisfy `min-replicas-to-write 1`.
- **Hypothesis (not established):** `WAITAOF 1 1` is satisfied by *any* one replica. A frame the old primary acked after hope-valkey-2 (not hope-valkey-0) fsynced it is durable on the wrong replica, and is lost when hope-valkey-0 is promoted. r3 lost 356 frames in this case; why r4 lost about 30 times more is not established. To test it: record each replica's `master_repl_offset` at the switch, and the seqs present on hope-valkey-2 but missing on hope-valkey-0.
- Close codes 4504 (135) and 4409 (68) appear only in this case. Their meaning in the gateway is not established here.

#### 9.4.3 Partition: confounded by the missing replica
- Sentinel switched at +8.1 s to hope-valkey-2. But hope-valkey-1 was still crash-looping (F-E6-7) and hope-valkey-0 was partitioned, so the new primary had **zero** replicas. With `min-replicas-to-write 1` it could not accept writes until hope-valkey-0 rejoined after the partition ended (+60 s): its XADD counter stayed flat from +9 s to +82 s and rose from +85.7 s.
- This explains the 127 ticket 500s (`NOREPLICAS … script: on @user_script:7`) up to +62 s, the 15 health 500s to +79 s, the 0 resumes, and the 55 302 head frames lost in 79 sessions (sessions whose first frames arrived while nothing could be written).
- No split-brain writes: the old primary stayed `role:master` to +73.6 s with 0 XADDs.
- The result says nothing about the fix under a correct topology (two healthy replicas). **Re-run needed.**

#### 9.4.4 Rolling restart: invalid
- `rollout restart sts/hope-valkey` with `OrderedReady` waits for every pod to be Ready before replacing one. hope-valkey-1 never was, so the controller replaced nothing: hope-valkey-2 stayed master for all 722 samples, and the rollout command timed out at 15:54:53.
- With trim 0 and no failover, 300 full sessions filled the primary to 80 % of maxmemory; the memory stop rule killed the probe at 15:41:23. The gateway finalised all 300 sessions (300 `Streaming session finalized`) and deleted their audio streams, so the verifier, which ran at 15:49:53, found every acked frame missing (393 533). That number is an artifact, not a loss.
- **Re-run needed**, with the cluster check gating the case.

#### 9.4.5 F-E6-7: a hard stop corrupts a replica's AOF and the replica never recovers
- `appendonly.aof.403.incr.aof` on hope-valkey-1: 784 748 544 bytes (4 KiB-aligned). The last 1 536 bytes are zeros; before them is a partial RESP record of an XADD (`…$5 final $1 0 $2 ts $14 1795703848.025`), written 0.24 s after `qm stop` (847.788).
- So the guest's page cache had extended the file but not written the last block's data: on restart the file ends in zeros, not a clean truncation. `aof-load-truncated yes` covers only a truncated last command, so Valkey exits: `Bad file format reading the append only file … use ./valkey-check-aof --fix`. Exit code 1, CrashLoopBackOff, 27 restarts over ~9.6 h.
- Nothing alerted. The pod's readiness was false, so the Service stopped routing to it, but Sentinel kept it as an `sdown` replica, and the deployment had one replica less from 14:39Z until 00:15Z.
- Recovery used here: rename the AOF directory and let the replica full-sync (13 s). A replica's AOF is rebuildable from the primary; a primary's is not.

#### 9.4.6 F-E6-8: restore lowered memory before the AOF was compacted
- The rolling case grew hope-valkey-2's AOF base to 754 MB (`RDB memory usage when created 1094.35 Mb`). The test keys were then unlinked (used_memory 26 MB), but nothing rewrote the AOF, so its base stayed 1.1 GB.
- At limit 1Gi the pod is OOM-killed while loading (`OOMKilled 137`, 6 restarts). The restore must run `BGREWRITEAOF` on every pod (and wait for `aof_rewrite_in_progress:0`) before lowering memory. This also applies to production: a memory limit set by `used_memory` alone is not enough to restart a pod whose AOF has not been rewritten since a large delete.

### 9.5 Cleanup and deviations
- Per-case deletion of the run's own test data, under the user's "Yes, both":
  | Case | Valkey keys unlinked (MB) | SILO recordings deleted |
  |---|---|---|
  | podkill | 2 080 (1 052.9 MB, of which 238 audio streams 1 038.6 MB) | 2.5 GiB, 2 052 objects |
  | vmstop | 1 794 (12.5 MB) | 1.5 GiB, 1 723 objects |
  | partition | 1 658 (10.5 MB) | 1.6 GiB, 1 738 objects |
  | rolling | 1 800 (16.8 MB) | 2.8 GiB, 2 249 objects |
- local-lvm: 82.28 % before the first case, 82.44 % after the final trim.
- **Deviation 1:** the chain ran partition and rolling with `notready=1` after vmstop; the cluster check was logged but not a gate. Fix: make it a gate (stop the chain when it fails).
- **Deviation 2:** the first restore left valkey-0/2 at cpu 2 / 3Gi / 1536mb for ~8 h (16:29Z to 00:28Z) while reporting "restore done". The restore must check its own result, not just finish.
- **Deviation 3 (approved):** `appendonlydir.bad-20261127T0014Z` (≈ 1.5 GB) is kept on hope-valkey-1's PVC (`/data/local-path/pvc-a01d7774-…_hope-v2_valkey-data-hope-valkey-1` on lab-cpu-1) for inspection. Delete it at teardown, or earlier with the user's word.
- The temporary cpu 2 / 3Gi rollout and the `BGREWRITEAOF`s on 2026-11-27 were restore steps, not user-approved changes beyond the restore.

### 9.6 Findings → guide (r4)
| ID | Finding | Production lesson |
|---|---|---|
| F-E6-2 (r4) | `failover-timeout` 20 s turns the stalled preStop failover into 42 s instead of 122–125 s. The selected replica is still not promoted | 20 s is enough for M. The root cause (why the preStop-selected replica is not promoted) is still open |
| F-E6-3 / F-E6-4 (r4) | Readiness follows the store; 0 ticket refusals after a pod-kill or VM-stop switch; 0 head frames lost in the pod kill | Fixes hold where the topology stayed healthy |
| F-E6-7 | A hard VM stop can leave a replica's AOF with a zero-filled tail; Valkey refuses to start and crash-loops with no alert, and the cluster runs one replica short | Alert on a Valkey pod not Ready for > 5 min and on Sentinel `num-slaves` below 2. For replicas, an init step that runs `valkey-check-aof --fix` (or moves the AOF aside, since a replica resyncs), never for the primary |
| F-E6-8 | After a large delete, the AOF base keeps its old size until rewritten; lowering the memory limit then OOM-kills the pod on start | `BGREWRITEAOF` on every pod before lowering limits; size limits by AOF base as well as used_memory |
| F-E6-9 | VM stop with load: 10 973 interior acked frames lost, with 20 durability errors and 55 564 unwritten seqs | **AC-4 still fails for node loss.** Test the any-replica WAITAOF hypothesis (§9.4.2); if confirmed, require the durability wait to name the replica Sentinel will promote, or use `WAITAOF 1 2` with three data pods |

### 9.7 What is still to run
- **Partition and rolling restart again, with all three Valkey pods healthy** and the cluster check as a gate. Without them, AC-4 for partition and graceful restart is not measured on the fix build.
- **VM stop again**, with the replica offsets recorded at the switch, to test §9.4.2.

### 9.8 Caveats (r4)
- One run per case. Synthetic STT, trim 0.
- The VM stop's `unacked at end` was not captured by the analyser.
- The meaning of close codes 4504 and 4409 is not established.
- `stt_gateway_audio_ack_durability_seconds_count` came back empty from Prometheus: not captured.
- Raw data: `E-6-raw/e6r4.tgz` (four run dirs with events, watcher incl. `R` lines, Sentinel log, probe JSON, verify, metrics, api/STT trails, plus `e6r4-chain.log`); `E-6-raw/e6r4-analysis.txt` (analyser output); `E-6-raw/e6r4-tickets.py` (ticket-route error counter).

## 10. r5: partition and rolling restart re-run (2026-11-27 00:35–01:12Z)

### 10.1 Setup and procedure (differences from §9)
- User: "Yes, re-run both". Same build, Sentinel settings, probe, Valkey (1536mb / cpu 2 / 3Gi), STT, gateway and per-case deletion as r4.
- **n = 240** (not 300): r4's undisturbed 300-session run reached the 80 % memory stop. Ramp is 108 s, so all 240 sessions are live at the failure (+115 s). r5 numbers are not directly comparable with r4's 300-session cases.
- Chain `w7/e6/e6chain-r5.sh` (lab repo ed52970) adds, against r4:
  - a **cluster gate** (all hope-v2 pods Ready, primary with 2 online replicas, 1 Sentinel view; up to 30 × 10 s) at the start, before each case and after the restore; the after-case cluster check now stops the chain when it fails;
  - **`BGREWRITEAOF` on all three pods**, waiting for `aof_rewrite_in_progress:0`, before the restore lowers memory (F-E6-8);
  - a restore self-check (limits and maxmemory on all three pods).
- Placement at the start: valkey-0 lab-cpu-2, valkey-1 lab-cpu-1 (primary), valkey-2 lab-cpu-4; api dfds9, jdznr, zql6v; STT 22gdg, dfq2w, ng985.

### 10.2 UTC timeline
| Time (Z) | Event |
|---|---|
| 00:35:10 | Attempt 1 start. The start gate came after the api affinity patch, saw the rolling api pod (`notready=1`) and stopped the chain; the EXIT-trap restore ran and verified (log `e6r5-chain-attempt1.log`) |
| 00:38:04 | Attempt 2 start; local-lvm 82.19 %; gate passed (try 1) before any change |
| 00:38:17–00:44:01 | Flush (0 keys), Valkey to 1536mb / cpu 2 / 3Gi, prep (entitlement 600, trim 0, STT ×3 6Gi, api ×3 required anti-affinity) |
| 00:44:08 | **partition** probe start; 00:46:09.878 hope-valkey-1 isolated from the other two Valkey pods and the Sentinels for 60 s |
| 00:46:17.85 | `+switch-master` → hope-valkey-0 (+7.97 s) |
| 00:48:16–00:48:33 | Verify (sessions holding): 0 acked missing |
| 00:53:04 | Chaos deleted; 00:53:07 cluster check pass (notready 0, 2 replicas, 1 view) |
| 00:54:00 | Gate before rolling: pass (try 1) |
| 00:54:10 | **rolling** probe start; 00:56:07.850 `rollout restart sts/hope-valkey` (primary hope-valkey-0) |
| 00:56:14–00:56:25 | hope-valkey-2 (replica) restarted: `+sdown` +6.6 s, `+reboot`/`-sdown` +17.8 s; hope-valkey-1 (replica) next (its Sentinel events are outside the analyser's filter: not captured) |
| 00:57:10.41 | hope-valkey-0's preStop: `Executing user requested FAILOVER` (+62.56 s) |
| 00:57:11.65 | `+switch-master` → hope-valkey-1 (+63.80 s); rollout done +78.2 s (00:57:26) |
| 00:58:18–00:58:32 | Verify: 0 acked missing |
| 01:03:03 | Cluster check pass |
| 01:03:33–01:10:52 | Restore: AOF rewrite (base ~4.17 MB ×3), ConfigMap 512mb, rollout to cpu 1 / 1Gi in 77 s (api health non-200 0 of 11), entitlement cleared, trim 30 (system version 22), STT 4Gi HPA 2/2, api HPA 1/1 + affinity; self-check `1/1Gi 536870912` ×3; gate pass (try 4); local-lvm 82.79 % |
| 01:12:27 | SILO recordings under `2026/11/27/` deleted (see §10.5) |

### 10.3 Results
| Measure | Partition | Rolling restart |
|---|---|---|
| Sentinel `+switch-master` after the failure | **+7.97 s** ✓ (≤ 10 s) | +63.80 s after `rollout restart`; **1.24 s after the primary's preStop failover request** |
| New primary first XADD rise | +8.4 s | +64.0 s |
| Sessions created (before the kill) | 240 (240) | 240 (240) |
| Acked frames | 330 261 | 330 272 |
| **Acked frames missing (head / interior)** | **0 / 0** ✓ | **0 / 0** ✓ |
| Resumes / sessions resumed after the kill | 259 / 212 of 240 | 90 / 85 of 240 |
| First resume after the switch p50 / p95 / max | 2.5 / 3.8 / 4.2 s | 2.7 / 3.3 / 4.1 s |
| Probe closes / unacked at end / errors | 1013 ×276 / 0 / 203 (all `Failed to forward audio frame` at +7.4–7.5 s, around the switch; all replayed) | 1013 ×93 / 0 / 0 |
| `resume_unwritten_seqs` (all pods) | 0 | 0 |
| `ttl_refresh_failures` (all pods) | 0 | 0 |
| Durability unmet `short` / `error` / `reconnected` | 2.1 / 0 / 0 | 0 / 4.1 / 8.2 |
| `/health/ready` 503s per api pod | **0** on all 3 | **0** on all 3 |
| `/api/v1/health` non-200 | 0 | 1 × 503 at +63 s |
| Ticket-route errors relative to the switch | 44 × 503, +1.2…+1.7 s; **0 after** ✓ | 6 × 503 at +1.9 s; **0 after** ✓ |
| Old primary after the switch | `role:master` for 65 samples to +73.4 s (still isolated), **0 XADDs**, 13 rejected | slave (362 samples), 7 NA during its restart; 0 writes |
| STT trail | ~3 900 `NOREPLICAS` from the isolated old primary (STT consumers' writes refused, as designed) | ~115 `Error 111 connecting to hope-valkey-0` per pod during its restart; `The previous master is now a slave` ~155 per pod |
| Cluster check after the case | pass | pass |

Verdict against the brief's bar (0 head and 0 interior acked frames lost; 0 ticket-store refusals once the switch settles; partition switch ≤ 10 s): **partition PASS, rolling restart PASS.**

### 10.4 Analysis
- **The r4 partition failure was the missing replica, not the fix.** With two healthy replicas, `min-replicas-to-write 1` refuses writes on the isolated old primary (13 rejected, 0 accepted after the switch) and lets the new primary take them at once (+8.4 s). Every frame acked across the partition was on the new primary when verified.
- The 2 `short` durability waits in the partition window are the gateway refusing to ack frames that did not reach a replica; the client replayed them (0 unacked at end). This is the F-E6-1 fix working: r3 had `short` = 0 and lost 2 658 frames.
- **Graceful restart switches fast.** The StatefulSet restarts the two replicas first, then the primary. The primary's preStop `SENTINEL FAILOVER` promotes a replica in 1.24 s. In the pod kill (§9.4.1) the same preStop request stalls; the difference is that here the master is healthy and terminating normally, as F-E6-2's lesson proposed.
- Readiness stayed 200 on all gateways in both cases: the store was never unavailable for longer than the readiness threshold. Ticket refusals were confined to the first 2 s after each switch.
- The 203 probe errors in the partition are one burst at the switch (`Failed to forward audio frame`), all recovered by replay. They are visible to an SDK client as transient errors.

### 10.5 Cleanup and deviations
| Case | Valkey keys unlinked (MB) | SILO recordings deleted |
|---|---|---|
| partition | 1 912 (1 018.4 MB) | see below |
| rolling | 1 920 (1 057.2 MB) | see below |
- **Deviation:** the chain's recordings step (`e2d-silo-clean.sh`) deletes a fixed date prefix, `2026/11/26/`, but r5 ran on 2026-11-27, so it deleted nothing ("before: 0B" both times). After the chain I listed `hope-recordings-arcaai/2026/11/27/`: 3 770 objects, 4.6 GiB, all written 00:44–01:02Z (the r5 probe window, nothing else ran then). Deleted at 01:12:27Z under the standing per-run rule: after 0 B / 0 objects. `hope-audio/2026/11/27/` held 0 objects. The script should take the date from the run window.
- Attempt 1 (00:35–00:37Z) changed and restored settings but ran no probe; no test data.
- local-lvm 82.19 % at the start, 82.79 % after the final trim.

### 10.6 Findings → guide (r5)
| ID | Finding | Production lesson |
|---|---|---|
| F-E6-1 (r5) | Partition with two healthy replicas: 0 acked frames lost; the gateway refused 2 short waits and the client replayed them | Fix confirmed for partition |
| F-E6-2 (r5) | Graceful restart: preStop failover switches in 1.24 s, 0 frames lost | Keep the preStop failover for graceful termination; the pod-kill stall (§9.4.1) is a separate, still-open root cause |
| F-E6-7 (r5) | r4's partition and rolling failures came from running one replica short | Never start a failover test, a rollout or maintenance with fewer than 2 online replicas; alert on it in production |

### 10.7 Caveats (r5)
- One run per case, 240 sessions, synthetic STT, trim 0.
- `stt_gateway_audio_ack_durability_seconds_count` again came back empty: not captured.
- Raw data: `E-6-raw/e6r5.tgz` (both run dirs, `e6r5-chain.log`, `.out`, `e6r5-chain-attempt1.log`); `E-6-raw/e6r5-analysis.txt`.

## 11. r6: VM stop re-run (2026-11-27 01:30–02:32Z)

### 11.1 Setup and procedure (differences from §10)
- User: "Yes, re-run VM stop", to test the F-E6-9 hypothesis (§9.4.2), and "Yes, auto move-aside" (if the stopped VM's Valkey pod crash-loops on the AOF format error, record the tail, rename its `appendonlydir`, let it resync).
- Chain `w7/e6/e6chain-r6.sh` (lab repo 721b57c): case `vmstop`, n 240, the r5 gates and AOF compaction, plus `aofheal` after a failed cluster check. `e6-case.sh` now saves all three Valkey pods' logs (current and previous container) to `valkey.log`.
- The watcher was changed to record `master_repl_offset`, `slave_repl_offset` and the `slaveN` lines. **Deviation:** the watcher runs from lab-srv-1's `/root/e6/e6-watch.sh`, and only the host's copy was updated, so **offsets were not captured** in r6. Lab-srv-1's copy was updated at 02:33Z for later runs.
- Placement: valkey-0 lab-cpu-2, valkey-1 lab-cpu-1, **valkey-2 lab-cpu-4 (primary, victim)**; api 76dww, 7s6cc, d67mz (d67mz on lab-cpu-4); STT 78565, hxdvx and one more.

### 11.2 UTC timeline
| Time (Z) | Event |
|---|---|
| 01:30:29 | r6 start; local-lvm 82.81 → 81.92 % after trim; gate start pass (try 1) |
| 01:30:51–01:36:46 | Valkey to 1536mb / cpu 2 / 3Gi, prep |
| 01:37:13 | Probe start (240 sessions) |
| 01:39:10.692 | `qm stop 623` (lab-cpu-4, primary hope-valkey-2) |
| 01:39:17.152 | hope-valkey-0 promoted (secondary replication ID valid up to offset 55 310 734 834) |
| 01:39:17.913 | hope-valkey-1: partial resync to hope-valkey-0 **at exactly 55 310 734 834**, accepted with 761 bytes of backlog |
| 01:39:17.95 | `+switch-master` → hope-valkey-0 (+7.26 s) |
| 01:40:13 | `qm start 623`; node Ready at 01:47:15 |
| 01:40:35–01:40:38 | hope-valkey-2 loads its AOF (4 644 keys): **no AOF corruption this time** |
| 01:40:49–01:41:01 | hope-valkey-2 asks to continue its own new history (offset 267): refused (ID mismatch); **full resync** from hope-valkey-0, done |
| 01:41:22–01:41:39 | Verify (sessions holding): 0 acked missing |
| 01:47:10 | Probe done |
| 02:07:22 | Cluster check: `notready=1` (hope-silo-ha-2, not Valkey); `aofheal`: all Valkey pods Ready, nothing to do |
| 02:14:37 | Gate after the case failed (30 tries); chain stops, restore starts |
| 02:14:43–02:26:28 | Restore: AOF rewrite (~4.17 MB ×3), 512mb, cpu 1 / 1Gi (75 s rollout, api health non-200 0 of 11), trim 30 (system version 24), entitlement cleared, STT 4Gi HPA 2/2, api HPA 1/1 + affinity; self-check `1/1Gi 536870912` ×3; restore gate failed (same SILO pod); local-lvm 82.00 % |
| 02:27–02:30 | Diagnosis of hope-silo-ha-2: `path "/data-medisk/silo-ha" does not exist`; `/data-medisk` not mounted on lab-cpu-4 (read-only checks) |
| 02:30:46 | With the user's word ("Yes, mount it"): `mount /data-medisk` on VM 623 (existing fstab line, no fsck) |
| 02:31:49 | hope-silo-ha-2 deleted and Ready; SILO `4 drives online, 0 drives offline, EC:2` |
| 02:32:08 | Gate pass (try 1): notready 0, 2 replicas, 1 Sentinel view |
| 02:32:25 | r6 recordings deleted (§11.5) |

### 11.3 Results
| Measure | r6 VM stop | r4 VM stop (§9.3) |
|---|---|---|
| Sentinel `+switch-master` | **+7.26 s** ✓ | +7.6 s |
| New primary first XADD rise | +10.3 s | +10.3 s |
| Sessions (before the kill) | 240 (240) | 268 (260) |
| Acked frames | 330 295 | 366 008 |
| **Acked frames missing, head / interior** | **0 / 0** ✓ | 0 / 10 973 |
| Resumes / sessions resumed after kill | 225 / 222 of 240 | 300 / 228 of 260 |
| First resume after switch p50 / p95 / max | 11.5 / 17.5 / 31.2 s | 20.1 / 28.0 / 31.3 s |
| Probe closes / unacked / errors | 1013 ×147, 1006 ×6, 4504 ×4 / 0 / 11 (6 unparsed objects, 5 `No active session for this connection`) | 1013 ×242, 4504 ×135, 4409 ×68 / not captured / 0 |
| `resume_unwritten_seqs` | 0 on all pods | 55 564 |
| `ttl_refresh_failures` | 80.6 (76dww) | 180 |
| Durability unmet `error` / `endpoint-mismatch` / `reconnected` | 4.0 / 2.0 / 0 | 20.1 / 0 / 12.1 |
| `/health/ready` non-200 | 76dww, 7s6cc: 2 × 503 each, +4…+7 s. d67mz (on the stopped VM): 45 × `000`, +1…+97 s (unreachable, expected) | 1 × 503 per pod |
| Ticket-route errors | **0** | 6 × 503 at +6…+8 s |
| Old primary after restart | AOF loaded cleanly; full resync (its own post-restart history discarded) | AOF corrupt, crash loop (F-E6-7) |
| Cluster check after the case | fail: hope-silo-ha-2 (F-E6-10); Valkey healthy | fail: hope-valkey-1 (F-E6-7) |

Verdict against the bar (0 head and 0 interior acked frames lost; 0 ticket refusals once the switch settles; switch ≤ 10 s): **PASS.**

### 11.4 Analysis
- **The hypothesis was not tested, because its condition did not arise.** hope-valkey-1's partial resync to the new primary asked for offset 55 310 734 834, which is exactly where hope-valkey-0's old-primary history ends ("valid up to offset"), and needed only 761 bytes of backlog: both replicas were at the same offset when the primary died. A frame acked by `WAITAOF 1 1` was therefore on both, and promoting either loses nothing. Whether r4's loss came from a replica lag difference cannot be decided from r6.
- **r4's 10 973-frame loss did not recur.** The runs differ in load (240 vs 268 sessions; 330 k vs 366 k acked frames), victim node (lab-cpu-4 vs lab-cpu-1) and replica health after the stop (r4's stopped pod never came back). F-E6-9 stays open; one clean pass is not evidence the loss is fixed.
- The old primary's own writes after its restart (offset 267 on a new replication ID) were discarded by the full resync, as they must be. It took 0 client writes: the gateways had already moved.
- The gateway on the stopped node (d67mz) was unreachable for 97 s; the two survivors reported not-ready for ≤ 4 s and had no ticket errors.
- **F-E6-10, SILO after a hard stop.** The node's boot fsck of the medisk disk replayed the journal, found it clean, and was then killed by SIGTERM (`Failed with result 'signal'`), so systemd skipped the `nofail` mount. The hope-silo-ha-2 pod could not mount `/data-medisk/silo-ha` and stayed down from 01:40Z until the manual mount at 02:30Z (about 51 min); SILO kept serving with EC:2 on 3 of 4 drives. A plain `mount` fixed it. Why systemd killed the fsck is not established (not investigated: the boot journal beyond the unit is outside the read-only scope used here).

### 11.5 Cleanup and deviations
- Valkey keys of the run: 1 675 unlinked (11.9 MB).
- SILO: the chain's step again deleted the fixed `2026/11/26/` prefix (nothing). `2026/11/27/` held objects written 01:37–01:49Z only (r6's window; r5's had been deleted at 01:12Z): `hope-recordings-arcaai/2026/11/27/` 927 MiB / 1 273 objects and `hope-audio/2026/11/27/` 370 MiB / 280 objects, deleted at 02:32:25Z under the standing per-run rule, after 0 B.
- Host change with the user's word: `mount /data-medisk` on VM 623 (02:30:46Z). No fsck, no write to the disk by me.
- Deviation: replication offsets not captured (§11.1).
- local-lvm 82.81 % at the start, 82.00 % after the restore trim.

### 11.6 Findings → guide (r6)
| ID | Finding | Production lesson |
|---|---|---|
| F-E6-9 (r6) | VM stop at 240 sessions: 0 acked frames lost; both replicas at the same offset at the stop | Not closed. Re-run at r4's load (300 sessions, needs more Valkey memory or trim on) with offsets recorded, several times, and on lab-cpu-1 |
| F-E6-10 | A hard stop can leave a node's medisk-backed data disk unmounted after boot (fsck killed, `nofail`); the SILO pod on it stays down | Alert on a SILO drive offline; check the data mounts at boot (a mount unit that fails loudly, or a node readiness check for the mount), not `nofail` alone |
| F-E6-7 (r6) | The AOF did not corrupt this time | The zero-tail corruption is intermittent; the alert and replica self-heal from §9.6 still apply |

### 11.7 Caveats (r6)
- One run, 240 sessions, synthetic STT, trim 0.
- Replication offsets: not captured. Durability `seconds_count`: not captured (empty again).
- 6 probe errors were logged as `[object Object]`: their content is not captured.
- Raw data: `E-6-raw/e6r6.tgz` (run dir incl. `valkey.log`, `e6r6-chain.log`, `.out`, `e6r6-post.log`); `E-6-raw/e6r6-analysis.txt`; `E-6-raw/e6r6-offsets.py` (offset tabulator for later runs).

## 12. r7: F-E6-9 re-run at r4's load, with an offset watcher (plan, 2026-11-28)

### 12.1 Goal
- **Test the §9.4.2 hypothesis.** `WAITAOF 1 1` is met by *any* one replica. A frame the old primary acked because the non-promoted replica fsynced it is lost when the other replica is promoted.
- r6 did not test it, because both replicas were level at the stop (§11.4).
- **A run tests the hypothesis only if the promoted replica was *behind* the other one when the primary stopped.** A run with level replicas is reported as "not tested", never as a pass of the hypothesis. AC-4 is judged separately.
- **Prediction from Sentinel's rules:** Sentinel ranks candidates by `replica-priority` (100 on all three), then by replication offset, then by run ID. A behind replica should therefore win only if Sentinel ranked on a stale offset, from INFO polled before the replicas' final offsets. The watcher records Sentinel's view to check this.

### 12.2 Pre-flight (read-only, 2026-11-28 ~02:00Z)
| Item | Value |
|---|---|
| Image | api `sha-afd5c5b0` (dev-2.3 37242d1f5, digest `a84ba31e…`). It contains the W10 E-6 fixes (c65a8e210 is an ancestor), so **no deploy** is needed |
| Valkey | primary hope-valkey-0 (lab-cpu-2); replicas hope-valkey-1 (lab-cpu-1) and hope-valkey-2 (lab-cpu-4). Limits cpu 1 / 1Gi, `maxmemory 512mb`, `appendfsync everysec`, `replica-priority 100` on all three |
| Sentinel | 3 (lab-cpu-1/2/4), quorum 2, `down-after-milliseconds 5000`, `failover-timeout 20000` |
| Durability / trim | `audioDurabilityLevel=replica` (WAITAOF 1 1, v3); trim 30 s (v34) |
| hope-api | 1 pod (HPA 1/1); the chain sets 3/3 with required anti-affinity, as in r4 |
| SILO | 4 drives, all `local-medisk` (`/data-medisk` on lab-cpu-1..4); 0 objects for 2026/11/28 |
| Kept from r4 | `appendonlydir.bad-20261127T0014Z` (~1.5 GB) on hope-valkey-1's PVC, kept for teardown (§9.5) |
| local-lvm / medisk | 84.61 % / 81.01 % |
| Node memory used | lab-cpu-1 17 % of 24 GB, lab-cpu-4 32 % of 12 GB, lab-cpu-2 45 % of 24 GB |

### 12.3 Load and settings (r4's, §9.1)
- **300 sessions × 110 s**, stagger 450 ms, VM stop at +115 s, hold 300 s.
- Probe `e4-probe-r4.mjs` without `--log-all`.
- STT ×3 synthetic at 6Gi, trim 0, entitlement 600, hope-api 3/3 with required anti-affinity, durability `replica` as deployed.
- **Valkey memory:** r4's undisturbed 300 × 110 s reached the 80 % memory stop rule at 1536mb (r5 note). So r7 uses **`maxmemory 2048mb`, limits cpu 2 / 4Gi**. The stop rule stays at 80 % (1 638 MB). 4Gi leaves room for an AOF-rewrite fork, and lab-cpu-4 (12 GB, 32 % used) holds a Valkey pod.
- **Victim: the VM holding the primary, aimed at lab-cpu-1 (VM 620)**, as r6's finding asked.
  - To place the primary there: set `replica-priority 0` on hope-valkey-2, then `SENTINEL FAILOVER`.
  - **Before the run, set `replica-priority` back to 100**, and check that Sentinel's `SENTINEL replicas hope` shows `slave-priority 100` for both replicas. Otherwise the priority would decide the real failover.
  - If the primary cannot be placed on lab-cpu-1 in 4 tries, the run stops the VM holding the primary (never 621 = lab-cpu-2, Traefik), and the write-up says which.
- **3 runs** (r7a/b/c), each with a full gate before and after. The chain does not stop after a "level" run.

### 12.4 The offset watcher (new, `w7/e6/e6-offsets.sh` on lab-srv-1)
1. **Per Valkey pod**, one long-lived `kubectl exec` loop **every 100 ms** with the pod's own epoch. It records `role`, `master_repl_offset`, `slave_repl_offset`, `master_link_status` and the primary's `slaveN` lines (each replica's acked offset and lag). The primary's loop ends with its VM, so its last line is ≤ 0.1 s before the stop.
2. **Sentinel's view**, every 0.5 s from the Sentinel on lab-cpu-2: `SENTINEL replicas hope` (each replica's `slave-repl-offset`, `slave-priority`, flags). It also records the `+selected-slave` / `+promoted-slave` lines from the existing Sentinel log capture.
3. **The exact offsets, from the Valkey logs** (r6's method; `valkey.log` is already saved per case):
   - **X** = the offset up to which the promoted replica's old replication ID is valid ("secondary replication ID … valid up to offset X").
   - **Y** = the offset the other replica asks for in its partial resync to the new primary.
   - Whether that resync was accepted, or fell back to a full resync.
- **Classification per run:** `level` (Y = X), `promoted-ahead` (Y < X: the other replica lags and catches up), or **`promoted-behind` (Y > X: the other replica held Y − X bytes that the new primary never received, and loses them in a full resync)**.
- The 100 ms samples cross-check X/Y and show the lag in the last second before the stop.
- **Not available:** the replicas' *fsynced* AOF offset, which is what `WAITAOF` counts. INFO does not expose it. A replica's received offset is the upper bound.

### 12.5 Bars
| Item | Bar |
|---|---|
| AC-4 per run (unchanged from r6) | 0 head and 0 interior acked frames lost; 0 ticket refusals once the switch settles; `+switch-master` ≤ 10 s |
| Hypothesis, `promoted-behind` runs only | **Supported** if acked frames are lost, the gap Y − X > 0 could hold them (lost frames × bytes per XADD ≤ Y − X, with per-frame XADD size measured from the AOF/backlog rate), and there is no other cause (no AOF corruption on the new primary, no head loss). **Not supported** if acked frames would fit in that gap and 0 were lost |
| Hypothesis, `level` / `promoted-ahead` runs | **Not tested.** The run reports AC-4 only |
| Run validity | Valid only if both replicas were online with the primary at the stop: a gate before the run, and `slaveN` `state=online` in the last primary sample. Otherwise the run is invalid and is recorded |

### 12.6 Disk cost and gates
- **local-lvm:**
  - Valkey AOFs on `local-strict` grow by up to ~1.2–1.4 GB per pod per run (300 sessions, trim 0), which is ~4 GB across three pods (≈ +0.23 points).
  - After each run, the run's keys are unlinked and **`BGREWRITEAOF` runs on all three pods**, waiting for `aof_rewrite_in_progress:0`. This is F-E6-8, now done between runs and not only at the restore.
  - The estimated peak is ~85.2 % from 84.61 %.
  - Gate before each run: local-lvm < 86.5 %; if not, prune + fstrim of / and /data on 620–623 (3 tries). The watcher stops the chain at 88 %.
- **medisk:** recordings go to SILO's four `local-medisk` drives, ~1.3–2.5 GiB per run (r4/r6). They are deleted after each run. medisk has 190 GB free.
- No new images. No VM 411 trim expected.

### 12.7 Cleanup after each run
- Unlink the run's closed synthetic sessions' Valkey keys (`e2d-keyclean.sh` window, as in r4–r6).
- Delete that run's SILO recordings under `hope-recordings-arcaai/2026/11/28/` and `hope-audio/2026/11/28/`, using today's date. r6 hit a fixed-date bug (§11.5), so the chain uses `e13-silo-clean.sh DAY=$(date -u +%Y/%m/%d)` and logs before/after counts.
- Run `BGREWRITEAOF` on all three pods, then trim.
- **Final restore:**
  - maxmemory 512mb and limits cpu 1 / 1Gi, in one rollout after the rewrite, with a self-check (F-E6-8);
  - replica-priority 100 on all;
  - trim 30, entitlement cleared, STT 4Gi with HPA 2/2, api HPA 1/1 and its affinity restored;
  - the gate.

### 12.8 Approvals needed in this session (the user's own word)
1. **`qm stop` / `qm start` of VM 620 (lab-cpu-1)**, 3 times (hard power-off, start after 60 s). The fallback is 622/623 if the primary cannot be placed on lab-cpu-1.
2. **Valkey lab config for the run:**
   - `maxmemory 2048mb` and limits cpu 2 / 4Gi (rolling restarts of `hope-valkey`);
   - the temporary `replica-priority 0` to place the primary;
   - the r4 prep (STT ×3 6Gi, trim 0, entitlement 600, api 3/3 with anti-affinity).

   All are restored at the end.
3. **If the stopped VM's Valkey pod crash-loops on the AOF format error (F-E6-7):** record the tail, rename its `appendonlydir` to `appendonlydir.bad-<UTC>` (nothing deleted), and let it resync. Same as r6's "auto move-aside".
4. **If a data disk is not mounted after the reboot (F-E6-10 / F-E15-3):** `mount /data-medisk` (the existing fstab line) in that VM, then check that the SILO pod is Ready with 4/4 drives.
5. **Disk-gate and cleanup prune + fstrim on 620–623.**
6. **Deleting each run's Valkey test keys and SILO recordings**, as in r4–r6.

Not requested: VM 411; any install; any change to production settings beyond the run's restore; `/mnt/medish`, hope-models, hope-vault-init, and the kept PVCs and databases. The r4 `appendonlydir.bad-…` stays until teardown.

### 12.9 Estimated duration
About 2.5 h:
- prep ~10 min;
- per run ~35 min: case ~15 min, node Ready ~7–8 min, gate, cleanup and rewrite ~10 min;
- restore ~15 min.

## 13. r7: results (2026-11-28 02:00–03:47Z)

### 13.1 Summary
- **The F-E6-9 hypothesis was not tested: all three VM stops were `level`** (Y = X exactly).
  - Both replicas finished the old primary's stream at the same byte, within 0.1 s of each other, and the non-promoted one continued with a partial resync.
  - On this lab no replica is ever behind at a hard stop: the primary's last samples showed lag 0, and both replicas received everything it sent. So the "wrong replica promoted" case does not arise by itself. Testing it needs induced replica lag (§13.7).
- **AC-4 fails in all three runs, from a different loss than r4's.** 0 interior frames were lost, but in each run **the 6 earliest sessions lost their whole audio stream** (8 257 / 8 256 / 8 256 acked frames).
  - These sessions had sent all their audio before the stop and were idle afterwards.
  - About 166–169 s after the stop, each was closed with 1006, its resume was rejected as "freshly created", and its stream was gone (F-E6-11).
- **Other bars:** `+switch-master` +7.19–7.30 s ✓. Ticket refusals 15 s or more after the switch: run a 1 × 503 (at +28.5 s), runs b and c 0. No split-brain writes.
- **F-E6-7 again:** after run b, hope-valkey-1's AOF had a 2 976-byte zero tail. It was moved aside under the user's approval, and the replica resynced.
- F-E6-10 / F-E15-3 did not recur: `/data-medisk` was mounted after every reboot.
- Lab restored and gate green. Test data deleted after each run. local-lvm 84.15 % at the end.

### 13.2 Setup as run (differences from §12)
- Chain `w7/e6/e6chain-r7.sh` (lab repo 68aba29, then 539b12a), offset watcher `e6-offsets.sh`, analyser `e6r7-offsets.py` (copy in `E-6-raw/`).
- Approved by the user in the L-LAB session: "Yes, run r7 (Recommended)" and, for the VM 411 trim, "Yes, trim and run r7 (Recommended)".
- **Attempt 1 (02:00:26–02:10:36Z) held at its disk gate before run a and restored the lab.** 0 sessions ran and no VM was stopped. local-lvm was 86.55 %: prep itself adds about 1.8 points (82.60 → 84.38 % in attempt 2, which fits the STT image being unpacked on nodes that lacked it; inferred), on top of VM 411's CI growth since trim #4 (46.67 → 61.85 %).
  - VM 411 trim #5 (02:31:40–02:32:03Z) gave 61.85 → 46.78 % and local-lvm 86.58 → 84.38 %.
  - The chain's per-run gate was then changed to prune + trim with 3 tries (539b12a).
- Attempt 2 (`e6chain-r7b`, 02:32:25Z) ran a, b and c.
- **Primary placement** (§12.3):
  - run a: the primary was already on hope-valkey-1 (lab-cpu-1) after prep.
  - runs b and c: `replica-priority 0` on hope-valkey-2, then `SENTINEL FAILOVER`; placed at try 2.
  - `replica-priority` was back to 100 on all three before every run, in Valkey's own config and in Sentinel's view.
- Valkey `maxmemory 2048mb`, cpu 2 / 4Gi on all three. Peak primary use was ≤ 74 MB before a run; the 80 % stop rule never fired.

### 13.3 UTC timeline
| Time (Z) | Event |
|---|---|
| 02:32:25 | attempt 2 start; local-lvm 84.38 % → trim 82.60 %; gate pass |
| 02:32:51–02:38:07 | prep (Valkey 2048mb / 4Gi rollout, entitlement 600, trim 0, STT ×3 6Gi, api 3/3); local-lvm 84.38 % |
| 02:39:18 / **02:41:15.764** | run a: probe start / `qm stop 620`; `+switch-master` +7.29 s; node started +64.7 s; `/data-medisk` mounted (02:42:41); node Ready +487 s; cluster check pass |
| 02:52:29 / **02:54:27.193** | run b: probe start / `qm stop 620`; `+switch-master` +7.30 s; node Ready +490 s; **cluster check failed** (hope-valkey-1 crash loop) |
| 03:26:29–03:26:48 | aofheal: hope-valkey-1's `appendonly.aof.122.incr.aof` (34 631 680 B, zero tail 2 976 B; last record an `XACK` at 1795834467.032, 0.16 s before `qm stop`) moved to `appendonlydir.bad-20261128T0326Z`; pod deleted, resynced, Ready; gate pass |
| 03:28:44 / **03:30:41.535** | run c: probe start / `qm stop 620`; `+switch-master` +7.19 s; node Ready +498 s; cluster check pass |
| 03:40:07–03:47:01 | E6-CASES-DONE; restore: AOF rewrite, 512mb, cpu 1 / 1Gi (75 s rollout, api health non-200 0 of 11), priority 100, entitlement cleared, trim 30, STT 4Gi HPA 2/2, api HPA 1/1 + affinity; self-check `1/1Gi 536870912` ×3; gate pass (try 10); local-lvm 84.15 % |

### 13.4 Replica offsets at the stop (`E-6-raw/e6r7-offsets.txt`)
| | run a | run b | run c |
|---|---|---|---|
| Old primary's last 100 ms sample | T−0.09 s, `master_repl_offset` 69 784 989 953; both replicas `online`, lag 0 | T−0.04 s, 71 141 612 453; both online, lag 0 | T−0.09 s, 72 548 611 457; both online, lag 0 |
| hope-valkey-0 at T0 → end of the old stream | 69 786 061 949 → 69 795 864 484 (reached at T+0.87 s) | 71 141 550 040 → 71 152 449 013 (T+0.94 s) | 72 548 615 657 → 72 559 773 163 (T+0.92 s) |
| hope-valkey-2 at T0 → end of the old stream | 69 787 023 803 → same byte (T+0.87 s) | 71 142 506 998 → same byte (T+0.90 s) | 72 548 829 618 → same byte (T+1.00 s) |
| Promoted (Sentinel `+selected-slave`) | hope-valkey-0 (+6.16 s) | hope-valkey-0 | hope-valkey-0 |
| **X** (promoted, old ID valid up to) | 69 795 864 485 | 71 152 449 014 | 72 559 773 164 |
| **Y** (hope-valkey-2 psync request) | 69 795 864 485, accepted (982 B backlog) | 71 152 449 014, accepted (634 B) | 72 559 773 164, accepted |
| **Class** | **level** | **level** | **level** |

- About 10–11 MB of stream reached the replicas *after* the `qm stop` command, over ~0.9 s. That is the old primary still running until the VM was gone. Both replicas received all of it.
- **Sentinel's view was stale but harmless.** In run a, Sentinel's last view before the failover put hope-valkey-2 at 69 783 499 973, about 12 MB behind its real final offset.
  - Sentinel chose hope-valkey-0, which was level anyway. With equal priority and equal offsets, the run ID breaks the tie, which is why hope-valkey-0 won all three times.
  - A stale view could therefore pick a *behind* replica only if the replicas really differed. On this lab they never did.

### 13.5 AC-4 per run (`E-6-raw/e6r7-analysis.txt`, `e6r7-tickets.txt`)
| Measure | run a | run b | run c |
|---|---|---|---|
| Sessions (before the stop) | 264 (259) | 273 (257) | 269 (258) |
| Acked frames | 363 302 | 375 678 | 370 177 |
| **Acked missing, head / interior** | **8 257 / 0** (6 sessions, all empty streams) | **8 256 / 0** (6, empty) | **8 256 / 0** (6, empty) |
| `+switch-master` | +7.29 s ✓ | +7.30 s ✓ | +7.19 s ✓ |
| New primary XADD rising | +22.0 s | +9.5 s | +10.0 s |
| First resume after the switch, p50 / p95 / max | 13.8 / 18.7 / 33.2 s | 11.1 / 17.0 / 25.0 s | 11.7 / 17.4 / 28.2 s |
| Sessions resumed after the stop | 242 / 259 | 241 / 257 | 241 / 258 |
| Probe closes | 1013 ×162, 1006 ×6 | 1013 ×165, 1006 ×6, 4504 ×3 | 1013 ×162, 1006 ×6, 4504 ×4 |
| Unacked at end / probe errors | 0 / 6 | 0 / 6 | 0 / 6 |
| Ticket-route 503s (window vs switch; ≥ 15 s after) | 113 (−3.9…+28.5 s; **1**) | 0 | 59 (+5.9…+9.0 s; 0) |
| `/health/ready` non-200 | 1 (503 at +10 s) | 1 (000 at +28 s) | 2 (+4…+19 s) |
| `resume_unwritten_seqs` | 0 | 0 | 0 |
| `ttl_refresh_failures` (all pods) | 352 | 175 | 89 |
| Durability unmet `error` / `reconnected` / `endpoint-mismatch` | 1.0 / 0 / – | 12.1 / 8.1 / 0 | 10.3 / 8.2 / 4.1 |
| Split-brain writes on the old primary | 0 | 0 | 0 |
| Old primary after restart | AOF loaded, full resync | **AOF zero tail, crash loop (F-E6-7), moved aside** | AOF loaded, full resync |
| **AC-4 bar** (0 head, 0 interior; 0 refusals once settled; switch ≤ 10 s) | **FAIL** (head 8 257; 1 late 503) | **FAIL** (head 8 256) | **FAIL** (head 8 256) |

### 13.6 Analysis: F-E6-11, idle sessions lose their whole stream after a node loss (`e6r7-empty-streams.txt`)
- **Who:** in every run, the 6 lost sessions are exactly the 6 that started first (T−117 to −110 s). Each sent and was acked for all of its 1 376–1 377 frames by T−6.7 to +0.6 s, then held the socket open without sending.
- **What happened:**
  - No close until about **T+166–169 s**, when each socket closed with 1006.
  - The client's resume was then rejected: "Resume rejected — session not resumable (freshly created after grace/cross-instance)" (`stt-ws.gateway.ts`, the `freshlyCreated && lastSeq > resultSeq` branch in 37242d1f5). Its stored state and its audio stream were both gone by the verify at +174 s.
  - Sessions that were still sending after the switch kept their streams.
- **Not a store-client fault after the outage:** the gateways' "Redis command timed out" (8 per run) and "TTL refresh failed twice" lines all fall in T+0…+20 s; none came later.
- **Timing:** ~166 s after a last write is one stored-state TTL plus `resumeMaxReplayAgeMs` (`audioStreamTtlMs`).
- **Hypothesis (not established):** for a session with nothing to write, the keepalive tick (`renewSessionState`) is the only thing that renews its stored state and stream TTL. If the renew failed during the ~7 s with no primary and was taken as "another pod took it over" (the tick's own comment: "a refused renew means another pod took it over, and this pod lets go within one tick"), the gateway stopped holding the session without closing the socket. Nothing renewed it again, and both keys expired one TTL later.
  - Active sessions survive because their writes re-establish them.
  - This matches r3 §6.5 (14 sessions) and the F-E6-5 fix, which retried the PEXPIRE but not the hold.
  - To be checked in code: what `storeWrite` / `renew` does with an error (as opposed to a refusal) and whether the session leaves `sessionsById`.
- **Superseded (orchestrator analysis, 2026-11-28):** the hypothesis above is replaced. F-E6-11 is not a Valkey or renew defect. An idle client of a gateway pod that dies with its node learns of it only at the ingress idle timeout (~180 s). By then its stored state (160 s TTL) and its audio stream (170 s) have expired. Every lost session closed 168.6–169.5 s after its last ack, and the 6 lost per run were the idle sessions on the lab-cpu-1 api pod. The fix is client-side: OD-W7-60, dev-2.3 006f0b1d2 / de10cd693, an idle ping/pong. It is tested in r8 (§14).
- It is deterministic and costs one stream per idle session at each primary loss. For the product that means a consultation paused across a failover loses its audio, though its transcript (already produced) survives. **AC-4 fails on it.**

### 13.7 Findings → guide (r7)
| ID | Finding | Next step |
|---|---|---|
| F-E6-9 (r7) | Not tested again: 3 of 3 VM stops were `level`, because both replicas receive the full stream and finish at the same byte. Sentinel's offset view can be ~12 MB stale at selection, but here it never mattered | To test it, make one replica lag: Chaos Mesh NetworkChaos `delay`/`bandwidth` on one replica's replication link during load, then the VM stop. That needs the user's word. Until then F-E6-9 stays open, with r4's 10 973-frame loss unexplained |
| **F-E6-11** | Idle (fully acked, connected, not sending) sessions lose their stored state and whole audio stream ~166 s after a primary loss, then a false resume is rejected. 6 of 6 idle sessions in each of 3 runs; 0 of the active ones | Code: keep holding (or re-arm) a session whose keepalive renew *errored* during an outage, as opposed to one *refused* by another owner. Add a test that idles a session across a store outage. Then re-run r7 |
| F-E6-7 (r7) | 1 of 3 hard stops corrupted the old primary's AOF (zero tail 2 976 B) | As §9.6. The replica self-heal is needed; it only worked here because of the move-aside approval |
| (lab) | Prep for 300 sessions adds about 1.8 points to local-lvm | Budget it in the disk gate; prune after the restore |

### 13.8 Cleanup and deviations
- Per run, under §12.8:

  | Run | Valkey keys unlinked | Of which audio streams | SILO recordings deleted (2026/11/28) |
  |---|---|---|---|
  | a | 1 930 (647.0 MB) | 145 (634.5 MB) | 642 MiB / 773 objects + 822 MiB / 850 objects |
  | b | 1 922 (13.5 MB) | 2 (0.0 MB) | 836 MiB / 900 + 884 MiB / 859 |
  | c | 1 924 (521.4 MB) | 115 (508.6 MB) | 1.5 GiB / 1 684 + 0 B |

  The "after" counts were 0 B / 0 objects each time.
- **Late recordings:** 44 more objects (33 MiB, `streams/01a22032-…`/`01a22033-…`) were written at 03:39:5x–03:40:4x by run c sessions finalizing during the restore, after run c's cleanup. They were deleted at 03:50:40Z; 0 objects are left for 2026/11/28. Lesson: run the SILO cleanup again after the restore.
- AOF rewritten on all three pods after each run (base ~37.6 MB, or 4.3 MB after run b); the final restore wrote 37.8 MB ×3.
- `/data-medisk` was mounted after all 3 reboots, so no mount repair was needed.
- Kept for teardown on hope-valkey-1's PVC (lab-cpu-1): `appendonlydir.bad-20261127T0014Z` (r4) and now `appendonlydir.bad-20261128T0326Z` (~0.43 GB).
- **Deviation 1:** attempt 1 held at its disk gate. The gate is now prune + trim with 3 tries.
- **Deviation 2:** `e6r7-offsets.py` was fixed during the analysis. Y is now taken from the non-promoted, non-victim replica, the log lines are limited to the stop window (the placement failover had left older psync lines), and the Sentinel view is parsed per replica. All three runs were re-analysed with the fixed version.
- **Deviation 3:** the session's Mac restarted at ~03:33Z. The chain runs on the host and was not affected; the host tunnel was down until the user restored it.
- Host changes, each with the user's own word: VM 411 trim #5, and 3 × `qm stop` / `qm start` of VM 620.

### 13.9 Caveats (r7)
- Synthetic STT, trim 0, one victim node (lab-cpu-1), 3 runs.
- The replicas' *fsynced* AOF offset is not exposed and was not captured. Received offsets bound it from above.
- Durability `seconds_count` came back empty again: not captured.
- The probe's 6 errors per run are logged as `[object Object]`: content not captured.
- The F-E6-11 mechanism is a hypothesis from the logs and the gateway source. It was not reproduced in a test.
- Raw data:
  - `E-6-raw/e6r7.tgz` (sha256 prefix 8eb1197b4c50a165, 3.0 MB; secret scan clean): the three run dirs with events, probe, verify, the Valkey and Sentinel logs, metrics, api/STT trails, watch and `offsets.tgz`, plus both chain logs.
  - `e6r7-offsets.txt`, `e6r7-analysis.txt`, `e6r7-tickets.txt`, `e6r7-empty-streams.txt`, and the analysers `e6r7-offsets.py` and `e6r7-empty-streams.py`.

## 14. r8: r7 re-run on the F-E6-11 fix (plan, 2026-11-28)

### 14.1 Goal
- Show that the OD-W7-60 idle ping/pong (dev-2.3 006f0b1d2, changeset de10cd693) closes F-E6-11 under r7's VM stop.
  - **Mechanism:** a ready socket that hears nothing for `idlePingIntervalMs` (15 s) sends `{"type":"ping"}`. The ack-stall timer (10 s) then fails a socket whose pong never comes. So a client idle on a gateway that died with its node should detect it and resume within ~25 s of the stop, instead of ~169 s.
- Same load and stop as r7: **300 × 110 s, stagger 450 ms, VM stop at +115 s, hold 300 s; the primary placed on lab-cpu-1 (VM 620); 3 runs.**
- F-E6-9 is not the goal. The offset watcher stays on and each run is still classified (§12.4), so a `promoted-behind` run would be reported.

### 14.2 Images and probe
- **api:** the lab build of dev-2.3 at de10cd693 or later, from one cicd pipeline with SKIP_TESTS then `lab-image-sync` of `api`, as the orchestrator runs it.
  - The run records the api digest from the pods, and starts only once all 3 api pods run it.
  - The gateway must answer `{"type":"pong"}`. A quick check before run a: one probe session with a 20 s idle gap must show a pong (§14.4).
- **Probe:** `e4-probe-r8.mjs`, built 2026-11-28 with `w7/e4-probe/build.sh <hope-v2> e4-probe-r8.mjs de10cd693`, which uses vox-node SOURCE at that ref (+ `@arcaai/types` from the same ref) and probe.ts at lab 73a8471.
  - sha256 prefix `40703e11b9474263`, 16 582 lines, `node --check` OK.
  - **Contains `idlePingIntervalMs` (6 hits) and `socket.send(JSON.stringify({ type: "ping" }))` (line 13475).**
  - The SDK still reports version `"5.2.0"`, since package.json was not bumped at that ref. The sha is the identity.
  - It is copied to lab-load `/opt/loadgen/e4-probe-r8.mjs` only at run time, and logged in `LAB-DRIFT.log`. The r4 bundle stays as it is.
- The probe options are unchanged from r7 (`autoResume`, `maxResumeAttempts`, `resumeDelayMs`). `idlePingIntervalMs` takes the served `reconnectPolicy` value, falling back to the option default (15 s).

### 14.3 Chain
`w7/e6/e6chain-r8.sh` = r7's chain (539b12a) with these changes:
- `PROBE=e4-probe-r8.mjs`, and run names `e6r8-a/b/c`.
- **A SILO cleanup again after the restore** (r7 §13.8: late recordings from sessions finalizing during the restore).
- An api digest check in the start gate.
- `e6-case.sh` also saves the api pods' list with their nodes just before the stop (`pods-before` already has it) and the dead pod's last log lines, if they are retrievable.

### 14.4 What is measured for the idle sessions
- **Idle session:** last acked frame before the stop (`lastAckAt < T0`) and no frame sent after it.
- **On the dead api pod:** the gateway that held it was on lab-cpu-1. This is determined two ways:
  - (a) its socket closes or errors after T0 without a client-side cause;
  - (b) it is absent from the surviving pods' trails before T0.

  An idle session that (a) and (b) disagree on is listed separately.
- **Per idle session on the dead pod**, from the probe's `closes`, `sdkCloses`, `opens`, `resumes` and acks (all epoch ms) and the api trails:
  - **detect** = the first close or error after T0, minus T0, with its code (an ack-stall close, not 1006 at ~169 s);
  - **resume** = the next `open` after it, minus T0, with the gateway's `resumed` or "Resume rejected" line;
  - **first ack after the resume**, and whether the session's audio stream is intact at verify (acked missing = 0).
- Pings sent: the probe taps the socket (`Tapped`), so it is checked whether outbound `ping` / inbound `pong` frames can be counted. If they can't, this is reported as not captured, and the pong pre-check is made from the gateway's log instead.
- **Pre-check (before run a, no failure):** one session, idle 20 s after ready. Expected: ≥ 1 ping, ≥ 1 pong, no ack-stall close.

### 14.5 Bars
| Item | Bar |
|---|---|
| AC-4 per run | **0 acked frames lost, head and interior, idle sessions included**; `+switch-master` ≤ 10 s; 0 ticket refusals ≥ 15 s after the switch |
| F-E6-11 per run | Every idle session on the dead pod: **detect ≤ 25 s** after the stop (15 s ping + 10 s ack-stall) and **resume ≤ 35 s** (detect + reconnect/handshake, with the switch at ~+7 s). Each number is reported |
| Validity | A run with **0 idle sessions on the dead pod** does not exercise the fix. It is reported as "not exercised", not as a pass. r7 had 6 idle sessions per run, all on that pod |
| Pre-check | ping and pong both seen; otherwise r8 does not start |

### 14.6 Disk
- local-lvm is **84.20 %**; VM 411 is idle at 46.78 % (2026-11-28 04:28Z).
- The api build adds VM 411 CI growth plus about 0.5 GB of image per lab node: estimated +0.1–0.3 points.
- r7 prep adds about 1.8 points, which the start gate allows for.
- Gate < 86.5 % before every run, with prune + trim (3 tries); stop at 88 %.
- A VM 411 trim only with the user's word, asked separately if a gate needs it.

### 14.7 Approvals needed in this session (the user's own word)
1. `qm stop` / `qm start` of VM 620, ×3. Fallback 622/623 if the primary cannot be placed on lab-cpu-1.
2. As r7:
   - Valkey 2048mb / cpu 2 / 4Gi;
   - temporary `replica-priority 0` to place the primary;
   - the r4 prep (STT ×3 6Gi, trim 0, entitlement 600, api 3/3 with anti-affinity).

   All are restored at the end.
3. The AOF move-aside on the stopped VM's Valkey pod (F-E6-7): rename, nothing deleted.
4. `mount /data-medisk` in the rebooted VM if it is missing (F-E6-10 / F-E15-3).
5. Prune + fstrim on 620–623.
6. Copying `e4-probe-r8.mjs` to lab-load `/opt/loadgen/`.
7. Deleting each run's Valkey test keys and SILO recordings, including after the restore.

Not requested: VM 411 trims (separate ask), any install, or changes beyond the restore. The no-touch list is unchanged.

### 14.8 Duration
About 2.5 h after the api image is in the lab: prep ~10 min, pre-check ~2 min, 3 × ~35 min, restore and cleanup ~15 min.

## 15. r8: results (2026-11-28 04:52–05:54Z)

### 15.1 Summary
- **[Withdrawn — see §15.9: the fix was exercised, 19 idle sessions on the dead pod, 0 lost.]** ~~The F-E6-11 fix was not exercised.~~ In all 3 runs, **0 idle sessions were on the dead api pod**: 18, 18 and 19 idle sessions, all on the two surviving gateways. They stayed connected, exchanged pings and pongs, and lost nothing. So r8 neither passes nor fails the fix. Why no early session landed on the lab-cpu-1 pod this time (r7: 6 of ~18 every run) is **not captured**.
- **The pass line (0 acked frames lost) fails in 2 of 3 runs, from a new interior loss:**

  | Run | Acked frames lost | Sessions |
  |---|---|---|
  | a | 5 991 | 28 |
  | b | 2 893 | 18 |
  | c | 0 | – |

  - **All 3 runs were `level`** (Y = X), so this is not the §9.4.2 "wrong replica" mechanism.
  - **Every lossy session had a second ack-stall close (4504) between +20 and +120 s** after its first resume. The number of such sessions follows the loss: 34 → 28 lossy, 23 → 18, 5 → 0.
  - In r7, every 4504 came at +10.8 s and 0 interior frames were lost.
  - Each gap is 130–261 consecutive frames (10–21 s of audio), starting at about +1 s or +6 s.
- **[Withdrawn — see §15.9: every one of the 19 closed 4504 exactly 10.0 s after the ping.]** ~~A ping with no pong never failed the socket.~~ In 19 of 19 cases (6 / 6 / 7 per run; live gateways during the outage), the socket did not close within 25 s, and the next ping came ~26 s later and was answered. The detection path the fix relies on (ping + 10 s stall) did not act in any observed case. Whether other inbound frames reset the stall timer is **not captured**.
- **Other bars:** switch +7.0–7.6 s ✓; 0 ticket refusals ≥ 15 s after the switch in all 3 runs; no split-brain writes; no AOF corruption; `/data-medisk` mounted after every reboot.
- Lab restored, test data deleted, local-lvm 84.88 %.

### 15.2 Setup as run
- Approved by the user in the L-LAB session: "Yes, deploy and run r8 (Recommended)".
- **Deploy (04:52–04:54:24Z):**
  - `deploy-build.sh sha-b636e7fc`, with KEEP set to every image but api. A dry run first confirmed that only `api` resolved.
  - hope-api, checkpoint-worker and model-publisher now run `api@sha256:0b1f66a2fa99…`; every other image kept its pin (verified per deployment).
  - Pinned in `lab-app/kustomization.yaml` (lab b2d60cc).
  - local-lvm was 86.58 % before (VM 411 at 62.82 % after pipeline 1794) and 84.96 % after the deploy's prune + trim.
- **Probe:** `e4-probe-r8.mjs` on lab-load, sha256 `4829aa6335acc012…`, 738 620 B.
  - Built from vox-node SOURCE at de10cd693, plus probe.ts recording outbound `pings` and inbound `pongs` (lab b2d60cc).
  - Contains `idlePingIntervalMs`.
- **Pre-check (04:56Z):** 1 session, 10 s of audio, then 40 s idle. The last ack was at +10.6 s, pings at +25.6 and +40.6 s, each pong at the same instant, no close. **Passed.**
- **Chain** `e6chain-r8.sh` (lab b2d60cc) = r7's chain plus an api-digest gate and a SILO cleanup after the restore.
  - Its disk gate pruned twice before run a (86.73 → 86.54 → 85.80 %).
  - Primary placement used priority 0 on hope-valkey-0, then the failover, then priority 100 (checked), at try 2 each time.
  - Unlike r7, **hope-valkey-2 was promoted in all three runs.** Equal priority and equal offsets left it to Sentinel's run-ID tie-break, so the run IDs differ from r7's (an inference).

### 15.3 Timeline (UTC)
| Time | Event |
|---|---|
| 04:52:27 | deploy dry run: only `api` resolves for sha-b636e7fc |
| 04:53–04:54:24 | deploy; DEPLOY-DONE; digest check on all three deployments |
| 04:55 / 04:56 | probe installed on lab-load; ping/pong pre-check passed |
| 04:57 | `e6chain-r8` start; prep (Valkey 2048mb / 4Gi, entitlement 600, trim 0, STT ×3 6Gi, api 3/3) |
| 05:03:40–05:07:23 | disk gate: 86.73 % → prune ×2 → 85.80 % |
| 05:08:45 / **05:11:09.394** | run a: start / `qm stop 620`; `+switch-master` +7.31 s |
| 05:21:58 / **05:24:23.349** | run b: start / `qm stop 620`; +7.62 s |
| 05:35:01 / **05:37:25.654** | run c: start / `qm stop 620`; +7.01 s |
| 05:46:48–05:53:26 | E6-CASES-DONE; restore (Valkey 1/1Gi/512mb ×3 self-check, priority 100, entitlement cleared, trim 30, STT 4Gi HPA 2/2, api HPA 1/1 + affinity; gate pass try 8); 54 late recordings deleted after the restore; local-lvm 86.60 % |
| 05:54:32 | cleanup prune + fstrim on 620–623: local-lvm **84.87 %** |

### 15.4 Results per run (`E-6-raw/e6r8-analysis.txt`, `e6r8-offsets.txt`, `e6r8-idle.txt`, `e6r8-loss-and-pings.txt`, `e6r8-tickets.txt`)
| Measure | run a | run b | run c |
|---|---|---|---|
| Sessions (before the stop) | 267 (258) | 278 (259) | 269 (258) |
| Acked frames | 366 666 | 382 492 | 370 170 |
| **Acked missing, head / interior** | **0 / 5 991** (28 sessions) | **0 / 2 893** (18) | **0 / 0** |
| Offsets class (X = Y) | level (73 963 646 724) | level (75 349 589 579) | level (76 780 858 522) |
| `+switch-master` / new primary | +7.31 s / hope-valkey-2 | +7.62 s / hope-valkey-2 | +7.01 s / hope-valkey-2 |
| New primary XADD rising | +22.0 s | +9.8 s | +10.3 s |
| First resume after the switch, p50 / p95 / max | 15.4 / 33.4 / 41.8 s | 10.6 / 24.6 / 38.4 s | 11.5 / 17.9 / 28.2 s |
| Probe closes | 1013 ×167, 4504 ×34, 4409 ×20 | 1013 ×170, 4504 ×22, 4409 ×2 | 1013 ×162, 4504 ×4 |
| Sessions with a 4504 at +0…20 s / **+20…120 s** | 85 / **34** | 86 / **23** | 86 / **5** |
| Lossy sessions with a late 4504 | 28 of 28 | 18 of 18 | – |
| Unacked at end / probe errors | 761 / 83 | 73 / 28 | 0 / 0 |
| Ticket 503s (window vs switch; ≥ 15 s after) | 100 (−3.9…+11.0 s; 0), plus 26 × 404 | 0 | 0 |
| `/health/ready` non-200 | 2 (`000`, +7…+22 s) | 1 | 2 |
| **Idle sessions at the stop: on the dead pod / stayed connected** (corrected, §15.9) | ~~0~~ **6** / 12 | ~~0~~ **6** / 12 | ~~0~~ **7** / 12 |
| Idle pings after T0 with no pong; of them closed (SDK 4504) within 25 s (corrected, §15.9) | 6; ~~0~~ **6** | 6; ~~0~~ **6** | 7; ~~0~~ **7** |
| AOF / data disk after the reboot | clean / mounted | clean / mounted | clean / mounted |
| **Pass line** (0 acked lost, idle included) | **FAIL** | **FAIL** | pass (fix exercised: 7 idle on the dead pod, 0 lost; §15.9) |

### 15.5 Analysis
- **[Withdrawn — see §15.9.]** ~~F-E6-11 is still unverified.~~ All idle sessions were on surviving gateways: same socket, pongs after the stop, no close. So the lab-cpu-1 api pod (`hope-api-864b895d7-sk2x7`, the same pod all three runs, restarted in place after each reboot) held only sending sessions.
  - Those detected the dead pod by the ordinary ack-stall (4504 at +10.7–10.9 s, 85–86 per run).
  - The analyser's rule (an idle session that closes after T0 = on the dead pod) found 6 of 6 in each r7 run, so a miss in r8 is not an analyser artefact.
- **[Withdrawn — see §15.9.]** ~~A missing pong did not trigger detection.~~ 19 idle pings after the stop got no pong; these were on live gateways, during or right after the store outage. Not one socket closed in the following 25 s, and each next ping came ~26 s later and was answered.
  - If the SDK's stall timer is meant to fail a socket 10 s after an unanswered ping, it did not here.
  - Possible reasons, not established: inbound frames other than pong (late transcripts) reset the timer, or the ping does not arm it.
  - **To verify in a unit test** of `realtime-stt-socket` before the next lab run: a ping with no pong and no other inbound frames must close with 4504 within 10 s.
- **The new interior loss is in the resume path, not in Valkey.**
  - Replicas were level and no AOF was corrupt.
  - Every lossy session needed a second ack-stall cycle after its first resume, closing at +30–42 s. Its missing range is 130–261 consecutive frames, starting at about +1 s or +6 s (the 1013 shed).
  - Gaps that long point to frames that fell out of the client's replay ring before the second resume. The later cumulative ack then covered the gap. This is inferred from the data; the ring size was not checked.
  - The difference from r7 (0 interior loss, all 4504 at +10.8 s, 0 unacked at the end) is the build: api `sha-b636e7fc` / vox-node at de10cd693, against api `sha-afd5c5b0` and the 603010dd9 probe in r7.
  - Run c (only 5 late 4504s) lost nothing. So whatever sends sessions into a second stall cycle decides it. The 4409 closes (20 in run a) appear only in r8.
- F-E6-9: r8 adds three more `level` stops, now with hope-valkey-2 promoted. This is the first interior loss seen with level replicas, so at least this loss does not need the any-replica mechanism.

### 15.6 Findings → guide (r8)
| ID | Finding | Next step |
|---|---|---|
| F-E6-11 (r8) | ~~Fix not exercised: 0 of 55 idle sessions were on the dead api pod in 3 runs~~ **Corrected (§15.9): exercised, 19 of 55 idle sessions on the dead pod, all detected ≤ 25.8 s, resumed ≤ 31.3 s, 0 lost** | Re-run with idle sessions forced onto the victim's gateway. For example: idle sessions created after placing the primary, or a probe mode that holds N idle sessions per api pod (needs a probe change) |
| ~~F-E6-12~~ **withdrawn** (§15.9) | ~~An idle ping without a pong did not fail the socket within 25 s (19 of 19 cases)~~ Not a defect: all 19 closed 4504 at ping + 10.0 s (an analyser error) | Unit test in vox-node: ping, no pong, nothing else inbound → close 4504 ≤ 10 s. Fix if it fails. This decides whether OD-W7-60 detects a dead pod at all |
| **F-E6-13** | With api sha-b636e7fc and vox-node de10cd693, sessions that need a second ack-stall cycle after resuming lose 130–261 acked frames (2 of 3 runs, 46 sessions, 8 884 frames), with level replicas. Not seen in r7 on the previous build | Find the change between 37242d1f5 / 603010dd9 and de10cd693 in the resume/ack-stall path. Check the client's replay ring against a ~40 s outage. 4409 closes appear with it |
| F-E6-9 (r8) | 3 more `level` stops; an interior loss can happen with level replicas | Still needs induced replica lag to test the any-replica idea itself |

### 15.7 Cleanup and deviations
- **Test data deleted per run:**

  | Run | Valkey keys | Recordings (hope-recordings-arcaai) | hope-audio |
  |---|---|---|---|
  | a | 1 930 | 1 700 | – |
  | b | 2 100 | 1 827 | 18 |
  | c | 1 980 | 1 685 | – |

  After the restore, a further 54 objects (39 MiB) were deleted. 0 objects are left for 2026/11/28. The pre-check session's key and recording were deleted with run a's cleanup.
- AOF rewritten after each run and at the restore. The cluster check passed after every run, so no move-aside was needed.
- Lab-side offset copies on lab-srv-1 deleted after bundling. The run dirs stay on the host, as for earlier E-6 runs. `e4-probe-r8.mjs` stays on lab-load.
- local-lvm: 84.20 % before the deploy; 86.73 % peak (before run a, after prep); 86.60 % after the restore; **84.87 %** after the cleanup prune + trim. VM 411 is at 62.82 % after pipeline 1794. No VM 411 trim was done.
- **Deviation 1:** the probe was rebuilt a second time after §14 (sha 40703e11 → 4829aa63) to record pings and pongs, which the r4 tap could not count.
- **Deviation 2:** in all three runs the idle sessions fell outside the validity rule (§14.5). The runs are reported as "fix not exercised", not repeated.
- Lab changes, all under the approval: the api rollout, the probe on lab-load, 3 × `qm stop` / `qm start` of VM 620, and the Valkey and priority settings (restored).

### 15.8 Caveats (r8)
- Synthetic STT, trim 0, one victim node.
- The gap times use the probe's frame clock (80 ms per seq from the first frame). A session that buffered while disconnected has later true send times.
- The client's replay-ring size and the cause of the 4409 closes were not examined.
- Raw data:
  - `E-6-raw/e6r8.tgz` (sha256 prefix c663cc527a68096a, 2.5 MB; secret scan clean): three run dirs with probe.json including pings/pongs, verify, Valkey and Sentinel logs, metrics, trails, watch and offsets, plus `e6r8-chain.log` and `e6r8-deploy.log`.
  - `e6r8-offsets.txt`, `e6r8-idle.txt`, `e6r8-analysis.txt`, `e6r8-tickets.txt`, `e6r8-loss-and-pings.txt`, and the analyser `e6r8-idle.py`.

### 15.9 Correction (2026-11-28 ~06:40Z): the F-E6-11 fix WAS exercised; F-E6-12 withdrawn
- **What was wrong.** `e6r8-idle.py` (lab ad2f5fd) put an idle session "on the dead pod" only when a **raw** socket close followed T0. A 4504 ping/ack-stall close is **local**: the SDK fails the socket itself, so it is recorded in the probe's `sdkCloses`, not in `closes`. The analyser therefore scored 0 dead-pod sessions, and §15.4's "closed within 25 s" row read the same raw list. The orchestrator found this from `probe.json`; this section re-scores r8 from the same raw data (`E-6-raw/e6r8.tgz`, unchanged).
- **Fix.** `w7/e6/e6r8-idle.py` now merges raw `closes` and `sdkCloses`, lists each session's unanswered ping (no pong within 5 s), the ping → close delay, the first resume, and the gateway's `priorOwner` for that resume (from `api-trail.txt.gz`). Output: `E-6-raw/e6r8-idle.txt` (replaced; the first version is in git history at acf55ca4a).
- **Re-scored idle sessions (idle = every frame acked by T0 + 2 s):**

  | | run a | run b | run c |
  |---|---|---|---|
  | Idle at the stop | 18 | 18 | 19 |
  | On the dead pod (closed after T0, raw or SDK) / stayed connected | **6** / 12 | **6** / 12 | **7** / 12 |
  | Unanswered pings after T0 (all in these sessions) | 6 | 6 | 7 |
  | Close after the unanswered ping | SDK 4504, ping + 10.00–10.03 s | SDK 4504, + 10.00–10.02 s | SDK 4504, + 10.00–10.05 s |
  | Unanswered ping sent at | T+10.6–14.6 s | T+9.9–14.5 s | T+9.0–15.8 s |
  | **Detect** (4504) after the stop | **T+20.6–24.7 s** | **T+19.9–24.5 s** | **T+19.0–25.8 s** |
  | **Resume** after the stop | **T+22.6–28.5 s** | **T+20.6–31.3 s** | **T+20.0–26.6 s** |
  | `priorOwner` on that resume | sk2x7 ×5, tk75n ×1 | sk2x7 ×6 | sk2x7 ×7 |
  | Acked frames missing in these sessions | **0** | **0** | **0** |
  | Acked frames missing in all idle sessions (55) | 0 | 0 | 0 |

- **Against the §14.5 bars:** resume ≤ 35 s holds for all 19 (max 31.3 s). Detect ≤ 25 s holds for 16 of 19; 3 in run c were at 25.1, 25.4 and 25.8 s. Those three had their last inbound frame at T−0.6, T+0.0 and T+0.8 s (the VM runs ~0.9 s after `qm stop`), so their ping fell at T+15.1–15.8 s and the 10 s stall then put detection just past 25 s. The mechanism worked as designed (15 s idle + 10 s stall from the last inbound frame); the bar was too tight by up to ~1 s, not the client.
- One of the 19 (run a, `01a2208e-b815`) shows `priorOwner` tk75n, a pod that stayed up. Why its socket got no pong is **not captured** (the store's owner record may lag the socket's real gateway after its earlier 1013 rebind at T−117 s; an inference). It was detected and resumed like the others and lost nothing.
- **Consequences:**
  - **F-E6-11: the fix is exercised and holds in r8** — 19 idle sessions on the dead pod, detected by the idle ping in ≤ 25.8 s instead of ~169 s, 0 acked frames lost.
  - **F-E6-12 is withdrawn.** It was an analyser error, not an SDK defect.
  - r8's pass-line verdict is unchanged: runs a and b fail on F-E6-13 (5 991 / 2 893 acked frames, all in sending sessions), run c passes.
  - The §15.5 reading of F-E6-13 ("frames fell out of the replay ring") is superseded by OD-W7-61's cause, which r8's api trail supports: "Session-state claim failed — continuing pod-local" after "Command timed out" **54 / 22 / 0** times, and "Resume skips" lines **50 / 20 / 0** times (runs a / b / c), matching the loss ordering.
- Close-code counts after T0, for the record (raw / SDK): run a 4504 34 / 121, 1013 164 / 164, 4409 20 / 20; run b 4504 22 / 109, 1013 167 / 167, 4409 2 / 2; run c 4504 4 / 91, 1013 159 / 159. §15.4's "Probe closes" row counts raw closes.

## 16. r9: r8 re-run on the F-E6-13 fix (plan, 2026-11-28)

### 16.1 Goal
- Show that OD-W7-61 (dev-2.3 ee3e3aa76, merge 274762fab) closes F-E6-13 under r8's VM stop, and that F-E6-11 still holds.
  - **Gateway:** a resume whose store claim fails is closed **1013 `SESSION_STORE_UNAVAILABLE`** and its pod-local copy is dropped, instead of continuing pod-local.
  - **SDKs:** a resume that would skip unacked frames the client already dropped is refused: `error` with code **`AUDIO_REPLAY_LOST`**, close 1000, no auto-resume.
- Same load and stop as r7/r8: **300 × 110 s, stagger 450 ms, VM stop of lab-cpu-1 (VM 620) at +115 s, hold 300 s; the primary placed on lab-cpu-1; 3 runs.** The offset watcher stays on and each run is classified (§12.4).

### 16.2 Images and probe
- **api:** the lab build of ee3e3aa76 (or later on dev-2.3), from one cicd pipeline with SKIP_TESTS, then `lab-image-sync` of `api`, run by the orchestrator. Deployed with `deploy-build.sh <tag>` and KEEP = every other image (dry run first, as r8). The run records the digest from the three api-image deployments and starts only when all three run it. The digest goes into the chain's gate once known.
- **Probe:** `e4-probe-r9.mjs`, built 2026-11-28 with `w7/e4-probe/build.sh <hope-v2> e4-probe-r9.mjs ee3e3aa76` (vox-node SOURCE + `@arcaai/types` at that ref; local scratchpad, not yet copied anywhere).
  - sha256 `e5d84814e0adde40…`, 16 639 lines, 742 866 B, `node --check` OK. SDK still reports `"5.2.0"`; the sha is the identity.
  - Contains `refuseLossyResume` (2), `AUDIO_REPLAY_LOST` (5), `idlePingIntervalMs` (6).
  - **probe.ts change (lab repo, this commit):** raw closes now keep the close `reason` (to tell a 1013 `SESSION_STORE_UNAVAILABLE` from a 1013 shed), and an `error` event with code `AUDIO_REPLAY_LOST` is recorded in a separate, uncapped `replayLost` list (the `errors` list stays capped at 20 and now prefixes the code). Pings/pongs/sdkCloses as r8.
  - Copied to lab-load `/opt/loadgen/e4-probe-r9.mjs` only at run time, logged in `LAB-DRIFT.log`.
- Pre-check before run a: as r8 (one session, 10 s audio, 40 s idle: ≥ 1 ping, ≥ 1 pong, no close).

### 16.3 Chain
`w7/e6/e6chain-r9.sh` = `e6chain-r8.sh` (b2d60cc) with `PROBE=e4-probe-r9.mjs`, run names `e6r9-a/b/c`, and the new api digest in the gate. Everything else unchanged: prep, placement with `prioverify`, per-run cleanup (keys, SILO, AOF rewrite, aofheal on a failed check), SILO cleanup after the restore, EXIT-trap restore. Written once the digest is known.

### 16.4 What is measured
- **Loss (per run):** acked frames missing at verify, head / interior, idle sessions included (as r8).
- **`AUDIO_REPLAY_LOST`:** count of sessions and events from `replayLost`, each with its seq range (from the message), the time after T0, and that session's acked-missing.
- **1013 `SESSION_STORE_UNAVAILABLE`:** count from the raw close `reason`, cross-checked against the gateway trail; plus the trail's claim-failure ("Session-state claim failed" / "Command timed out") and "Resume skips" counts. Expected with the fix: claim failures may still occur (they are the outage), but each ends in a 1013 close and a later successful resume, and "Resume skips" stays 0.
- **Idle sessions on the dead pod (F-E6-11):** with the fixed `e6r8-idle.py` (raw + `sdkCloses`): detect, ping → close delay, resume, `priorOwner`, acked missing — each number reported.
- Also as r8: switch time, offsets class, resume p50/p95/max, close codes raw and SDK, unacked at end, ticket 503s, `/health/ready`, AOF and data disk after the reboot.

### 16.5 Bars
| Item | Bar |
|---|---|
| **Pass line per run** | **0 acked frames lost** (head and interior, idle included) **and 0 `AUDIO_REPLAY_LOST`**. A replay-loss event is a loss made explicit and fails the run |
| Switch / tickets | `+switch-master` ≤ 10 s; 0 ticket refusals ≥ 15 s after the switch |
| F-E6-11 per idle session on the dead pod | **detect ≤ 26 s, measured from the session's last inbound frame** (orchestrator decision, 2026-11-28; a frame arriving up to ~1 s after `qm stop` moves the ping, §15.9). **Resume ≤ 35 s after the stop.** Each number is reported, and detect is also given relative to the stop |
| Reported, no bar | 1013 `SESSION_STORE_UNAVAILABLE` count; claim failures; "Resume skips" (expected 0) |
| Validity | ≥ 1 idle session on the dead pod per run (r8: 6–7); a run without is "F-E6-11 not exercised" for that run, but still scored for loss |
| Pre-check | ping and pong both seen; otherwise r9 does not start |

### 16.6 Disk (read 2026-11-28 06:28Z)
- **local-lvm 84.91 %.** VM 411 (running) at **62.82 %** of 250 GB (after pipeline 1794, never trimmed since); VM 410 12.64 %.
- Expected cost, from r8: one cicd pipeline grew VM 411 by ~16 points (~40 GB), about **+2.4 points of local-lvm**; the lab deploy's prune + trim then gave back ~1.6 points; r9 prep adds ~1.8 points.
- **Without a VM 411 trim:** ~84.9 → ~87.3 % after the pipeline (above the 86.5 % start gate, under the 88 % stop), ~85.7 % after the deploy, ~87.5 % after prep: the chain's gate would need prune + trim and might not get under 86.5 %.
- **With a VM 411 trim before the pipeline** (trim #5 took VM 411 from 61.85 → 46.78 %, ~2.2 points of local-lvm): ~82.7 → ~85.1 → ~84 → ~85.8 % after prep. Under the gate.
- **Done, 2026-11-28 06:33:56–06:34:21Z (trim #6, the user's word in the L-LAB session: "Yes, trim VM 411 (Recommended)"):** `fstrim -v /` in VM 411 trimmed 57.9 GiB; `/data` does not exist in VM 411 (`fstrim: stat of /data failed`), so only `/` was trimmed. **VM 411 62.82 → 47.41 %, local-lvm 84.91 → 82.66 %.** Nothing deleted.
- **Recommendation (as written before the trim):** trim VM 411 (`/` and `/data` only) before the pipeline starts, with the user's word in the L-LAB session. Then the build may go ahead. Without the trim, the build is still inside the 88 % stop rule, but r9 would likely hold at its gate.

### 16.7 Approvals needed in this session (the user's own word)
1. The VM 411 trim (§16.6), asked separately, before the build.
2. The api deploy (`deploy-build.sh`, api only, KEEP the rest).
3. `qm stop` / `qm start` of VM 620, ×3 (fallback 622/623 if the primary cannot be placed on lab-cpu-1).
4. As r8: Valkey 2048mb / cpu 2 / 4Gi; temporary `replica-priority 0`; the r4 prep (STT ×3 6Gi, trim 0, entitlement 600, api 3/3 with anti-affinity). All restored at the end.
5. The AOF move-aside on the stopped VM's Valkey pod if the cluster check fails (F-E6-7): rename, nothing deleted.
6. `mount /data-medisk` in the rebooted VM if missing.
7. Prune + fstrim on 620–623; copying `e4-probe-r9.mjs` to lab-load; deleting each run's Valkey test keys and SILO recordings, including after the restore.

Not requested: any install, or changes beyond the restore. The no-touch list is unchanged.

### 16.8 Duration
About 2.5 h after the api image is in the lab: deploy ~5 min, prep ~10 min, pre-check ~2 min, 3 × ~35 min, restore and cleanup ~15 min.

## 17. r9: results (2026-11-28 07:04–09:45Z)

### 17.1 Summary
- **The pass line holds in 3 of 3 runs: 0 acked frames lost (head and interior, idle sessions included) and 0 `AUDIO_REPLAY_LOST`.** F-E6-13 does not recur: r8 lost 5 991 / 2 893 / 0 frames on the previous build; r9 lost 0 / 0 / 0 on api sha-30e575fc (OD-W7-61).
- **All three stops were `level`** (Y = X), new primary hope-valkey-0, `+switch-master` +7.67 / +8.72 / +7.45 s. Comparable to r8, which was also level in all three runs; F-E6-13 in r8 did not depend on replica offsets.
- **The new 1013 `SESSION_STORE_UNAVAILABLE` close appeared in run c only: 21 closes**, matching 22 "Session-state claim failed" lines in the gateway trail; runs a and b had 0 claim failures (a: 254 "Command timed out" lines, but none on a claim). **"Resume skips": 0 / 0 / 1.** The one skip (run c, `01a22131-9e13`, 28 seqs) cost nothing: its next resume replayed them (verify: present 1 377 of 1 377, 28 duplicates, 0 missing).
- **F-E6-11 (idle sessions on the dead pod), 6 / 6 / 7:** all detected by an unanswered ping, **≤ 25.5 s after their last inbound frame (bar ≤ 26 s: 19 of 19 pass)**, and 0 frames lost. **Resume ≤ 35 s after the stop: 17 of 19 pass**; two resumed late, at **38.0 s** (run b) and **42.7 s** (run c) (§17.5).
- Other bars: ticket refusals ≥ 15 s after the switch 0 in all runs; unacked at the end 0 / 0 / 0; probe errors 0; AOF clean and `/data-medisk` mounted after every reboot; no move-aside needed.
- Lab restored, test data deleted, local-lvm **84.32 %**, VM 411 47.62 %.

### 17.2 Setup as run
- Approved by the user in the L-LAB session, 2026-11-28: "Yes, deploy and run r9 (Recommended)" and, for the disk, "Yes, trim VM 411 (Recommended)".
- **VM 411 trim #7 (07:27:53–07:28:25Z):** pipeline 1795 had grown VM 411 back to 62.97 % (local-lvm 84.89 %). `fstrim -v /` trimmed 57.5 GiB: VM 411 → 47.61 %, local-lvm → 82.67 %. Nothing deleted.
- **Deploy:** dry run at 07:04Z resolved only `api` for `sha-30e575fc` (digest `sha256:b771ee76745c01be9f01969e56b93c95e9a48ff6430d7eac1a9b51db7acbe649`), then `deploy-build.sh sha-30e575fc` with KEEP = every other image (unit `e6r9-deploy`, 07:28:25–07:30:24Z, DEPLOY-DONE, local-lvm 82.75 %). hope-api, hope-checkpoint-worker and hope-model-publisher run `b771ee76745c`, each 1/1 ready. Pinned in `lab-app/kustomization.yaml` (lab 113c726).
- **Probe:** `e4-probe-r9.mjs` (§16.2), sha256 `e5d84814e0adde40…`, copied to lab-load `/opt/loadgen/` and checked there (same sha, `node --check` OK).
- **Pre-check (07:31:39Z):** 1 session, 10 s audio, 40 s idle: 126 frames all acked, last ack +10.5 s, pings at +25.5 and +40.5 s each answered by a pong at the same instant, no close, no `replayLost`. **Passed.**
- **Chain** `e6chain-r9.sh` (lab 113c726) = `e6chain-r8.sh` with the r9 probe, run names and the digest gate `b771ee76745c`. The digest gate passed. The start gate passed first try after prep (07:38:29Z, try 3 of the cluster gate).
- Primary placement on lab-cpu-1: hope-valkey-1 each run (at try 1 or 2); priority 100 on all three checked after placement.
- api pods: `7wkkg` on lab-cpu-1 (the victim's node; restarted in place after each reboot), `822r7` on lab-cpu-4, `xfvvb` on lab-cpu-2.

### 17.3 Timeline (UTC)
| Time | Event |
|---|---|
| 07:04:13 | deploy dry run: only `api` resolves, digest b771ee76745c |
| 07:27:53–07:28:25 | VM 411 trim #7 |
| 07:28:25–07:30:24 | deploy, DEPLOY-DONE; digest check on all three deployments |
| 07:31:39 | probe installed on lab-load; ping/pong pre-check passed |
| 07:32:48 | `e6chain-r9` start (local-lvm 82.78 %); prep (Valkey 2048mb / 4Gi rollout 77 s, entitlement 600, trim 0, STT ×3 6Gi, api 3/3) |
| 07:39:47 / **07:42:11.932** | run a: start / `qm stop 620`; `+switch-master` +7.67 s |
| 07:53:16 / **07:55:40.291** | run b: start / `qm stop 620`; +8.72 s |
| 08:06:31 / **08:08:56.917** | run c: start / `qm stop 620`; +7.45 s |
| 08:18:20 | E6-CASES-DONE; restore (Valkey 1/1Gi/512mb rollout 75 s, api health non-200 0 of 11; priority 100; HPAs and api affinity restored; gate pass try 7 at 08:24:44) |
| 08:24:58 | 48 late recordings (42 MiB) deleted after the restore; prune + fstrim 620–623; local-lvm 84.30 %; restore done |
| 09:44:53 | final SILO check: 0 objects for 2026/11/28 |

### 17.4 Results per run (`E-6-raw/e6r9-score.txt`, `e6r9-analysis.txt`, `e6r9-offsets.txt`, `e6r9-tickets.txt`)
| Measure | run a | run b | run c |
|---|---|---|---|
| Sessions (before the stop) | 265 (257) | 275 (258) | 274 (260) |
| Acked frames | 364 668 | 378 440 | 377 063 |
| **Acked missing, head / interior** | **0 / 0** | **0 / 0** | **0 / 0** |
| **`AUDIO_REPLAY_LOST`** | **0** | **0** | **0** |
| Offsets class (X = Y) | level (78 171 826 662) | level (79 541 713 894) | level (80 960 681 997) |
| `+switch-master` / new primary | +7.67 s / hope-valkey-0 | +8.72 s / hope-valkey-0 | +7.45 s / hope-valkey-0 |
| New primary role master / XADD rising | +7.0 / +19.5 s | +6.5 / +9.9 s | +7.0 / +10.0 s |
| First resume after the switch, p50 / p95 / max | 13.8 / 18.1 / 29.4 s | 10.6 / 16.6 / 30.4 s | 12.1 / 24.9 / 35.8 s |
| Raw closes after T0 (code, reason) | 1013 `AUDIO_BACKPRESSURE` 154, 1013 `AUDIO_WRITE_FAILED` 8, 4504 `ACK_STALL` 4 | 1013 BACKPRESSURE 153, WRITE_FAILED 5, 4504 4 | 1013 BACKPRESSURE 155, WRITE_FAILED 4, **1013 `SESSION_STORE_UNAVAILABLE` 21**, 4504 4, 4409 1 |
| SDK closes after T0 | 4504 90, 1013 162 | 4504 90, 1013 158 | 4504 91, 1013 180, 4409 1 |
| Sessions with a 4504 at +0…20 s / +20…120 s | 86 / 4 | 86 / 4 | 85 / 6 |
| **Claim failures / "Resume skips"** (api trail) | **0 / 0** | **0 / 0** | **22 / 1** |
| "Command timed out" lines (api trail) | 254 | 21 | 138 |
| Unacked at end / probe errors | 0 / 0 | 0 / 0 | 0 / 0 |
| Ticket 503s (window vs switch; ≥ 15 s after) | 216 (−4.3…+10.4 s; **0**) | 0 | 0 |
| `/health/ready` non-200 | 2 (`000`, +7…+38 s) | 1 (`000`, +7 s) | 3 (`000` ×2, `503`, +1…+47 s) |
| Idle at the stop: on the dead pod / stayed connected | **6** / 12 | **6** / 12 | **7** / 14 |
| Idle detect after last inbound frame (max) | 25.5 s | 25.4 s | 25.5 s |
| Idle resume after the stop (min–max) | 20.7–30.3 s | 18.8–**38.0** s | 20.2–**42.7** s |
| Acked missing in idle sessions | 0 | 0 | 0 |
| AOF / data disk after the reboot | clean / mounted | clean / mounted | clean / mounted |
| **Pass line** (0 acked lost, 0 `AUDIO_REPLAY_LOST`) | **PASS** | **PASS** | **PASS** |

### 17.5 Analysis
- **F-E6-13 is closed in this lab.** The r8 signature was sessions needing a second ack-stall cycle at +20–120 s (34 / 23 / 5) and interior gaps of 130–261 frames. In r9 the +20…120 s 4504s are 4 / 4 / 6, and they are exactly the idle sessions' ping detections (their 4504s fall at +20.0–25.8 s); no sending session needed a second stall cycle, and nothing was lost.
- **The new gateway path was exercised in run c only:** 22 store-claim failures produced 21 closes 1013 `SESSION_STORE_UNAVAILABLE` (the 22nd claim failure's close was not matched in the probe; whether it was a session the probe had already finished is **not captured**). Those sessions resumed later and lost nothing. In runs a and b no claim timed out, so the 1013 path did not fire there; the "Command timed out" lines in a (254) were on other commands.
- **`AUDIO_REPLAY_LOST` never fired**, so the SDK refusal path was not exercised in the lab. The one "Resume skips" warning (run c) was a resume onto a pod that had not written 28 seqs that the client still held; its next resume (after a 4409 "Session resumed elsewhere" at +18.2 s) replayed them. So the skip did not mark unstored frames as acked here.
- **F-E6-11 holds:** 19 idle sessions on the dead pod (`priorOwner` 7wkkg 18, 822r7 1 — the same one-off pattern as r8's tk75n, cause **not captured**). Every one was detected 25.0–25.5 s after its last inbound frame (15 s ping + 10 s stall), which the ≤ 26 s bar accepts.
- **Two late resumes (resume bar):** `01a22125-63b6` (run b) closed 4504 at +23.5 s and opened again only at +38.0 s; `01a22131-7aec` (run c) closed at +20.0 s and opened at +42.7 s. Neither shows an open error or any gateway line between the close and the successful resume — the only gateway line for each is the successful "Continuing a streaming session" on xfvvb. So the delay is on the client before the socket opens (the ticket request or the SDK's resume back-off). Which of the two is **not captured**: the probe does not record ticket requests or resume attempts. An inference worth testing: a ticket request routed to the dead pod's endpoint, which stays in the Service until the node is marked NotReady (~40 s), hangs until its timeout. Both lost nothing.
- Resume p95 / max for all sessions (16.6–24.9 / 29.4–35.8 s) is in r8's range or better (r8: 17.9–33.4 / 28.2–41.8 s).

### 17.6 Findings → guide (r9)
| ID | Finding | Next step |
|---|---|---|
| F-E6-13 (r9) | **Closed in the lab:** 0 acked lost, 0 `AUDIO_REPLAY_LOST`, 3/3 VM stops on sha-30e575fc. 1013 `SESSION_STORE_UNAVAILABLE` 0 / 0 / 21 | None for the lab. The SDK refusal (`AUDIO_REPLAY_LOST`) was not exercised here; its unit tests are the evidence for it |
| F-E6-11 (r9) | Holds: 19 / 19 idle sessions on the dead pod detected ≤ 25.5 s after their last inbound frame, 0 lost | — |
| **F-E6-14** (new) | 2 of 19 dead-pod idle sessions resumed after 35 s (38.0 / 42.7 s); the delay is client-side before the socket opens, with no gateway trace | Record ticket requests and resume attempts in the probe (time, target, result), or check the SDK resume back-off and the ticket request timeout against a dead endpoint. Whether the 35 s bar is a gate or a target is the orchestrator's call |
| F-E6-9 (r9) | 3 more `level` stops (9 level in a row since r7) | Still needs induced replica lag to test |

### 17.7 Cleanup and deviations
- **Test data deleted per run:**

  | Run | Valkey keys | Recordings (hope-recordings-arcaai) | hope-audio |
  |---|---|---|---|
  | a | 1 930 | 772 objects, 657 MiB | 864 objects, 843 MiB |
  | b | 2 033 | 1 281 objects, 1.2 GiB | 435 objects, 426 MiB |
  | c | 2 062 | 1 165 objects, 1.1 GiB | 444 objects, 425 MiB |

  Before run a the chain's flush unlinked 109 leftover synthetic keys (including the pre-check session's); run a's SILO cleanup removed the pre-check recording. After the restore, 48 late recordings (42 MiB) were deleted; at 09:44:53Z 0 objects are left for 2026/11/28.
- AOF rewritten after each run and at the restore (base sizes 34.5–40.9 MB, all three in step). The cluster check passed every time: **no AOF move-aside**, no `/data-medisk` mount needed.
- Run dirs stay on the host (`/root/e6/e6r9-*`), as for earlier runs. `e4-probe-r9.mjs` stays on lab-load.
- local-lvm: 84.89 % before; 82.67 % after trim #7; 84.53 % peak (before run a); 84.30 % after the restore's prune + trim; **84.32 %** at 09:44Z. VM 411 47.62 %.
- **Deviation:** none in the procedure. The scorer `e6r9-score.py` (lab, this commit) was written during the runs; it extends the corrected `e6r8-idle.py` with the r9 counts.
- Lab changes, all under the approval: VM 411 trim #7, the api rollout, the probe on lab-load, 3 × `qm stop` / `qm start` of VM 620, the Valkey and priority settings (restored). Logged in `w7/LAB-DRIFT.log`.

### 17.8 Caveats (r9)
- Synthetic STT, trim 0, one victim node; one load shape (300 × 110 s).
- The 1013 `SESSION_STORE_UNAVAILABLE` path fired in one run only, and the SDK `AUDIO_REPLAY_LOST` refusal never fired; r9 shows the fix removes the loss under this fault, not every branch of it.
- `+switch-master` times come from the Sentinel log; the watcher's "switch-observed" (12–13 s) is a coarse poll.
- Detect "after the last inbound frame" uses the probe's last ack or pong; inbound transcripts are not recorded (the probe runs without `--log-finals`), so a later transcript would make the true figure smaller, not larger.
- Raw data: `E-6-raw/e6r9.tgz` (sha256 prefix fcf953de6144d4b4, 1.6 MB; secret scan clean): three run dirs (probe.json with pings/pongs/close reasons/`replayLost`, verify, Valkey and Sentinel logs, offsets, metrics, trails, watch), `e6r9-chain.log`, `e6r9-deploy.log`. Plus `e6r9-score.txt`, `e6r9-analysis.txt`, `e6r9-offsets.txt`, `e6r9-tickets.txt` and the scorer `e6r9-score.py`.

## 18. r10: F-E6-9 with a slowed replica (plan, 2026-11-28)

### 18.1 Goal
- Test the §9.4.2 hypothesis: `WAITAOF 1 1` is satisfied by **any** one replica, so a frame acked after only the *non-promoted* replica took it is lost when the other replica is promoted. Nine VM stops since r7 were all `level`, so the hypothesis has never been tested. r10 makes one replica lag on purpose.
- Owner's pick, recorded by the orchestrator on 2026-11-28 ("F-E6-9 slowed replica"); r9 merged as dev-2.3 a27f8153d + 96b329bdc.
- **No new images.** api stays `sha-30e575fc` (digest b771ee76745c) and the probe stays `e4-probe-r9.mjs` (sha e5d84814), so F-E6-11 and F-E6-13 are fixed and cannot be confused with this result.
- **Load and stop as r9:** 300 × 110 s, stagger 450 ms, VM stop of lab-cpu-1 (VM 620) at +115 s, hold 300 s; the primary placed on lab-cpu-1 (hope-valkey-1).

### 18.2 Cases
The two replicas are hope-valkey-0 (lab-cpu-2) and hope-valkey-2 (lab-cpu-4). **The lagging replica is hope-valkey-2 in every run**, so only who gets promoted changes.

| Case | Runs | Lag on | replica-priority (hope-valkey-0 / hope-valkey-2) | Expected promotion | Expected class | Tests the hypothesis? |
|---|---|---|---|---|---|---|
| **A, lag the loser** (control) | 1 (`e6r10-a1`) | hope-valkey-2 | 100 / 100 | hope-valkey-0 (equal priority → larger offset wins) | `promoted-ahead` | No: AC-4 only (§12.5) |
| **B, lag the winner** | 3 (`e6r10-b1..b3`) | hope-valkey-2 | 100 / **10** | hope-valkey-2 (lower priority number wins over a larger offset) | **`promoted-behind`** | **Yes** |

- Sentinel orders candidates by `replica-priority` (lower wins, 0 excluded), then by processed replication offset, then run ID. With equal priority it would never promote the lagging replica, so **case B needs `CONFIG SET replica-priority 10` on hope-valkey-2** for the duration of the run. This is recorded per run (Sentinel view + `prioverify`), and set back to 100 after the stop. The stopped node's hope-valkey-1 restarts with the default 100.
- The placement step (temporary `replica-priority 0` on the non-target replica, `SENTINEL FAILOVER`, back to 100) is unchanged from r7–r9 and runs **before** the case-B priority is set.

### 18.3 The lag (Chaos Mesh NetworkChaos `delay`)
- **One NetworkChaos per run**, `e6r10-<run>`, namespace hope-v2:
  - `action: delay`, `delay: {latency: 300ms, correlation: "0", jitter: 0ms}`, `mode: all`;
  - `selector`: pod **hope-valkey-1** (the primary), `direction: to`, `target`: pod **hope-valkey-2**, `mode: all`.
  - This delays only the primary → hope-valkey-2 packets (the replication stream). hope-valkey-0, the Sentinels, the gateways and hope-valkey-2's own REPLCONF ACKs to the primary are not delayed.
- **Why 300 ms:** at r9's load the replication stream is ~1.7 MB/s (X rose 1.37 GB over 808 s between runs a and b), ~1 200 packets/s. netem's default queue is 1 000 packets, so a 1 s delay would drop packets and make the lag erratic. 300 ms (~360 packets queued) keeps the link up with a steady ~0.5 MB lag, about 1 000 frames at r9's ~3 200 frames/s. If the watcher shows < 100 KB of lag in a1's last pre-stop second, b1–b3 use 500 ms (recorded as a deviation).
- **min-replicas-max-lag is 5 s** (`components/redis-ha/valkey.rendered.yaml:659`). The primary's `lag` for a replica is the age of its last REPLCONF ACK, which this chaos does not delay, so both replicas stay "good" and writes are not refused. The 100 ms samples record `lag=` for both.
- **Timing:** applied at **+85 s** (ramp done, ~255 sessions live, 30 s for the lag to settle) and deleted right after `node-stopped`, **before `qm start` at +60 s after the stop**. That matters because hope-valkey-1 restarts on lab-cpu-1 under the same name and would match the selector again.
  - The chaos-daemon that holds the tc rule dies with VM 620, so the delete may hang on its finalizer. If the object is still there 20 s after the delete, it is annotated `chaos-mesh.org/cleanFinalizer=forced`. If it still exists at +55 s, `qm start` waits for it to go (the run stays valid; the wait is recorded).
  - After each run: `kubectl get networkchaos -A` must be empty, and `tc qdisc` inside the restarted hope-valkey-1 must show no netem.
- New `e6-case.sh` case **`vmstop-lag`** (env `LAG_POD=hope-valkey-2 LAG_MS=300 LAG_AT=85`), logging `lag-applied`, `lag-deleted` and `lag-gone` in events.log. Everything else is the `vmstop` case.

### 18.4 Measurements
- As r7–r9: the 100 ms offset watcher (each pod's role, `master_repl_offset`, `slave_repl_offset`, link status, the primary's `slaveN` offset/lag lines), Sentinel's view every 0.5 s, and **X / Y from the Valkey logs**, classified with `e6r7-offsets.py` as `level` / `promoted-ahead` / `promoted-behind`.
- **New per run:**
  - the lagging replica's trail at the stop: primary `master_repl_offset` minus its `slaveN` offset in the last primary sample, and the same from the replica's own `slave_repl_offset`;
  - which replica Sentinel selected (`+selected-slave`) and whether it matched the case;
  - whether hope-valkey-0's resync to the new primary was partial or **full** (a full resync after `promoted-behind` is what discards the Y − X bytes);
  - **per-XADD byte size**, from the AOF/offset growth divided by the XADDs in the same window (`xadd=calls` in the watch samples), to turn Y − X into a frame count;
  - for every lost acked frame: its seq range and the time it was acked against the stop (from verify + probe); whether those frames exist in hope-valkey-0's pre-resync AOF is **not** checkable (its data is replaced by the full resync), so this is reported as not available.
- Plus everything r9 reports: acked missing head / interior, `AUDIO_REPLAY_LOST`, 1013 `SESSION_STORE_UNAVAILABLE`, claim failures, "Resume skips", idle sessions on the dead pod (detect ≤ 26 s from last inbound, resume ≤ 35 s), switch time, tickets, health, AOF and data disk after the reboot. Scorer: `e6r9-score.py` unchanged.

### 18.5 Bars
| Item | Bar |
|---|---|
| AC-4 per run | §12.5: 0 head and 0 interior acked frames lost; 0 ticket refusals once the switch settles; `+switch-master` ≤ 10 s. Plus r9's: 0 `AUDIO_REPLAY_LOST` |
| Hypothesis, `promoted-behind` runs only | **Supported** if acked frames are lost, lost frames × bytes per XADD ≤ Y − X, and there is no other cause (no AOF corruption on the new primary, no head loss). **Refuted** if Y − X could hold ≥ 1 acked frame and 0 were lost. Both counts are reported |
| Hypothesis, `level` / `promoted-ahead` runs | Not tested (AC-4 only). Expected for case A |
| Run validity | Both replicas `state=online` in the last primary sample; the lagging replica trails by > 0 bytes in that sample; Sentinel promoted the replica the case intends. A run failing one of these is recorded as invalid and not repeated more than once |
| Expectation (stated before the run) | Case B is expected to **lose** acked frames, because `WAITAOF 1 1` cannot tell which replica fsynced. A loss would make AC-4 fail by design of the test; it is the evidence, not a regression |

### 18.6 Disk
- local-lvm **84.33 %**, VM 411 47.62 % (2026-11-28 09:53Z). No build, so no VM 411 growth expected.
- r9's prep took local-lvm from 82.78 to 84.53 % (+1.75); each run's AOF growth is rewritten away after it (r9: 84.53 → 83.71 → 83.76 % between runs). Four runs instead of three adds ~13 min, not disk.
- Estimated peak **~86.1 %** after prep, at the 86.5 % start gate; the chain's gate prunes and trims 620–623 up to 3 times, as before. Stop at 88 %.
- If the gate cannot get under 86.5 %, the chain stops before a1 and nothing is lost; a VM 411 trim would be a separate ask.

### 18.7 Approvals needed in this session (the user's own word)
1. **Chaos Mesh NetworkChaos `delay`** (4 objects, one per run, 300 ms on primary → hope-valkey-2 only), each deleted after its stop, with a forced finalizer clean-up if it hangs.
2. `qm stop` / `qm start` of VM 620, **×4**.
3. **`replica-priority`:** the temporary 0 for placement (as before), and **10 on hope-valkey-2 during each case-B run**, back to 100 after.
4. As r9: Valkey 2048mb / cpu 2 / 4Gi; the r4 prep (STT ×3 6Gi, trim 0, entitlement 600, api 3/3 with anti-affinity); all restored at the end.
5. The AOF move-aside on a Valkey pod whose AOF fails the cluster check (F-E6-7): rename, nothing deleted. In case B the full resync of hope-valkey-0 is expected and is not a move-aside.
6. `mount /data-medisk` if missing; prune + fstrim on 620–623; deleting each run's Valkey test keys and SILO recordings, including after the restore.

Not requested: any deploy, any install, any VM 411 trim, or changes beyond the restore. The no-touch list is unchanged.

### 18.8 Duration
About 1.5 h: prep ~10 min, 4 × ~13 min, restore and cleanup ~15 min, plus the `vmstop-lag` case and chain edits (lab repo) before the start.

## 19. r10: results (2026-11-28 09:53–11:05Z)

### 19.1 Summary
- **The §9.4.2 hypothesis is SUPPORTED in 3 of 3 `promoted-behind` runs.** When Sentinel promotes a replica that trails the primary, acked frames are lost. `WAITAOF 1 1` was satisfied by the other replica (hope-valkey-0), and that replica's copy is then thrown away by a full resync to the new primary.

  | Run | Case | Promoted | Class | Y − X | Acked lost | Lost × bytes per XADD vs Y − X |
  |---|---|---|---|---|---|---|
  | a1 | A, lag the loser (control) | hope-valkey-0 | `promoted-ahead` (−69.8 MB) | – | **0** | – |
  | b1 | B, lag the winner | hope-valkey-2 | **`promoted-behind`** | 33.0 MB (3.1 s) | **6 621** (69 head / 6 552 interior, 246 sessions) | 22.7 MB = **69 %** of the gap |
  | b2 | B | hope-valkey-2 | **`promoted-behind`** | 203.2 MB (19.0 s) | **53 893** (4 466 / 49 427, 260 sessions) | 185.2 MB = **91 %** |
  | b3 | B | hope-valkey-2 | **`promoted-behind`** | 84.0 MB (7.9 s) | **21 601** (687 / 20 914, 257 sessions) | 74.7 MB = **89 %** |

  - Every sampled lost frame was sent inside the gap window: [T − gap − 1 s, T + 1 s], 100 % of 2 446 / 2 592 / 2 556 sampled seqs.
  - In each run hope-valkey-0 logged "Discarding previously cached primary state" followed by an RDB full resync.
- **Head loss is the same mechanism, not a second cause.** Every session with head loss (5 / 39 / 15) had its first frame inside the gap window, so its whole stream up to the stop was in the discarded bytes. The §12.5 "no head loss" clause was written to exclude a different cause (the pre-`ready` drop); here it does not apply.
- **The control run lost nothing.** a1 promoted the up-to-date replica (`promoted-ahead`, Y < X by 69.8 MB) and lost 0 of 361 925 acked frames.
- **AC-4 fails in every case-B run, by design of the test**: a ~3–19 s replica lag at the moment of a primary loss is not covered by the current durability contract.
- **Other results:**
  - 0 `AUDIO_REPLAY_LOST` and 0 1013 `SESSION_STORE_UNAVAILABLE` in all four runs.
  - Promotion at +7.0–7.2 s in every run. `+switch-master` came at +7.48 / +16.56 / +7.68 / +16.91 s: in b1 and b3 Sentinel ends the failover only after hope-valkey-0's full resync.
  - F-E6-11 still holds: 5 / 4 / 0 / 1 idle sessions were on the dead pod, detected ≤ 25.6 s after their last inbound frame and resumed ≤ 25.0 s.
- Lab restored, every chaos object removed, test data deleted, local-lvm **84.64 %**.

### 19.2 Setup as run
- **Approval:** given by the user in the L-LAB session, 2026-11-28: "Yes, run r10 (Recommended)".
- **Images:** no deploy. api `b771ee76745c` (sha-30e575fc) on all three api-image deployments, checked again at 11:05Z. Probe `e4-probe-r9.mjs`.
- **Scripts (lab 393e67d):**
  - `e6-case.sh` gains the case `vmstop-lag`; the host's previous copy is kept as `e6-case.sh.pre-r10`.
  - `e6chain-r10.sh` runs a1 then b1–b3, with case B passing `LAG_PRIO=10`.
- **Two edits during the run, between a1 and b1 (lab, this commit):**
  1. After the stop the case script now clears the chaos object's finalizers 20 s after the delete (§19.6, deviation 1).
  2. A `lag_ms.override` file hook was added for the §18.3 500 ms fallback. It was never used.
- **Lag:** NetworkChaos `delay` 300 ms, hope-valkey-1 → hope-valkey-2, applied at T−22.7…−24.0 s.
  - The lag grew steadily while the delay was on. In a1 it went from 6 MB at +3 s to 66 MB at +26 s. This is far above the 100 KB threshold, so b1–b3 stayed at 300 ms.
  - The primary's `lag=` for both replicas stayed 0 (its last-ACK age), so `min-replicas-max-lag 5` never refused writes.
- **Priority (case B):** `replica-priority 10` set on hope-valkey-2 2.3 s after the lag was applied, and reset to 100 52–55 s after the stop. `prioverify` passed before every run.
- **Placement:** the primary was hope-valkey-1 on lab-cpu-1 in all four runs.
- **Replication rate** over the 30 s before each stop: 10.65–10.70 MB/s, 3 088–3 107 XADD/s, so **3 427–3 464 B per XADD**. This counts all replicated traffic divided by XADDs, an upper bound on one frame's share. The §18.3 estimate of 1.7 MB/s was wrong by about 6×, so the lag was ~70–200 MB rather than ~0.5 MB.

### 19.3 Timeline (UTC)
| Time | Event |
|---|---|
| 09:57:01 | `e6chain-r10` start (local-lvm 84.33 %); trim; prep (Valkey 2048mb / 4Gi, entitlement 600, trim 0, STT ×3 6Gi, api 3/3) |
| 10:04:19 / 10:06:20 / **10:06:43.654** | a1: start / lag applied / `qm stop 620`; switch +7.48 s; chaos finalizers cleared by hand 10:08:58; `qm start` 10:09:02 |
| 10:09:22–10:10:37 | a1 verify failed on a corrupted probe copy, re-run by hand (deviation 2) |
| 10:17:53 / 10:19:55 / **10:20:17.980** | b1: start / lag + priority 10 / stop; promoted +7.2 s, switch +16.56 s; chaos gone +50 s |
| 10:31:14 / 10:33:15 / **10:33:39.139** | b2: start / lag + priority / stop; switch +7.68 s; chaos gone +52 s |
| 10:44:31 / 10:46:31 / **10:46:55.560** | b3: start / lag + priority / stop; switch +16.91 s; chaos gone +51 s |
| 10:56:21–11:02:03 | E6-CASES-DONE; restore (NetworkChaos 0, priority 100, Valkey 1/1Gi/512mb rollout 77 s, api health non-200 1 of 11; HPAs and affinity restored; gate pass try 4); 32 late recordings deleted; prune + fstrim; local-lvm 84.64 % |
| 11:05:23 | final check: NetworkChaos 0, r10's PodNetworkChaos records gone, SILO 0 objects for 2026/11/28, api digest b771ee76745c |

### 19.4 Results per run (`E-6-raw/e6r10-gap.txt`, `e6r10-offsets.txt`, `e6r10-score.txt`, `e6r10-analysis.txt`)
| Measure | a1 | b1 | b2 | b3 |
|---|---|---|---|---|
| Sessions (before the stop) | 263 (257) | 264 (260) | 268 (259) | 271 (259) |
| Acked frames | 361 925 | 353 736 | 318 228 | 351 598 |
| **Acked missing, head / interior** | **0 / 0** | **69 / 6 552** | **4 466 / 49 427** | **687 / 20 914** |
| Sessions with loss (with head loss) | 0 | 246 (5) | 260 (39) | 257 (15) |
| Selected by Sentinel | hope-valkey-0 | hope-valkey-2 | hope-valkey-2 | hope-valkey-2 |
| hope-valkey-2 behind the primary, last primary sample (acked offset) | 67.6 MB (T−0.88 s) | 36.5 MB (T−0.08 s) | 197.1 MB (T−0.95 s) | 81.8 MB (T−0.86 s) |
| X (promoted's old history valid up to) | 82 347 283 418 | 83 661 348 775 | 84 746 962 247 | 85 861 813 872 |
| Y (other replica's psync request) | 82 277 443 494 | 83 694 332 721 | 84 950 188 058 | 85 945 777 264 |
| **Class (Y − X)** | promoted-ahead (−69 839 924) | **promoted-behind (+32 983 946)** | **promoted-behind (+203 225 811)** | **promoted-behind (+83 963 392)** |
| Gap as XADDs at the measured B/XADD | – | 9 626 | 59 149 | 24 285 |
| **Lost / gap XADDs** | – | **69 %** | **91 %** | **89 %** |
| Lost-frame send time p5 / p50 / p95 (frame clock) | – | T−2.1 / −1.7 / −1.3 s | T−17.5 / −17.1 / −5.5 s | T−6.5 / −6.1 / −5.2 s |
| Other replica's resync | hope-valkey-2 partial | hope-valkey-0 **full** (RDB, 5 020 keys) | **full** (4 675 keys) | **full** (4 941 keys) |
| Promotion / `+switch-master` | +7.2 / +7.48 s | +7.2 / +16.56 s | +7.1 / +7.68 s | +7.2 / +16.91 s |
| New primary XADD rising | +19.3 s | +16.1 s | +16.2 s | +16.3 s |
| First resume after the switch, p50 / p95 / max | 13.5 / 18.5 / 36.3 s | 12.0 / 17.6 / 27.6 s | 11.1 / 17.1 / 24.8 s | 11.1 / 17.0 / 27.7 s |
| Unacked at end / probe errors | 0 / 0 | 690 / 22 | 3 525 / 88 | 1 403 / 40 |
| "Resume skips" (api trail) / `AUDIO_REPLAY_LOST` | 0 / 0 | 188 / 0 | 102 / 0 | 195 / 0 |
| 1013 `SESSION_STORE_UNAVAILABLE` | 0 | 0 | 0 | 0 |
| Idle on the dead pod; max detect from last inbound / max resume | 5; 25.6 / 25.0 s | 4; 25.6 / 23.2 s | 0 | 1; 25.2 / 21.8 s |
| `/health/ready` non-200 | 2 | 2 | 2 | 2 |
| Cluster check after the run | pass | pass | pass | pass |
| **AC-4** | **PASS** | FAIL (by design) | FAIL (by design) | FAIL (by design) |
| **Hypothesis** | not tested | **supported** | **supported** | **supported** |

### 19.5 Analysis
- **Mechanism, as observed.**
  - The old primary streamed writes to both replicas. hope-valkey-0 kept up (≤ 7 MB behind) and so satisfied `WAITAOF 1 1` for every frame. The gateway acked those frames.
  - hope-valkey-2 trailed by 33–203 MB. Sentinel promoted it because of its lower `replica-priority`: offset is only a tie-break after priority.
  - hope-valkey-0 then asked the new primary for a partial resync at Y > X. That failed on the replication ID, and it full-resynced, discarding Y − X bytes. The frames in those bytes were acked and are gone.
  - The loss is 69–91 % of the gap by XADD count. The rest of the gap is non-XADD traffic (stream metadata, TTL refresh, Lua) and frames that were not yet acked. The ratio rose with the gap, which is consistent with a fixed per-session share of non-frame traffic.
- **Why the gaps differ (33 / 203 / 84 MB).** The delay was the same each run, but the trail is a growing backlog, not a fixed offset. With a 300 ms RTT the TCP window caps the replica's throughput below the 10.7 MB/s write rate, so the trail grows for as long as the delay is on (~23–24 s). How fast it grows depends on the window the connection reached, which is **not captured** (no `ss`/TCP stats were sampled). The loss tracks the gap, not the delay.
- **The resume path does not hide the loss.** The F-E6-13 fixes (gateway 1013 on a failed claim; SDK refusal of a lossy resume) did not fire.
  - The frames were acked, so the clients had already dropped them from their replay rings. No client-side drop was involved, so `AUDIO_REPLAY_LOST` has nothing to report.
  - The gateway's "Resume skips audio this pod never wrote" warning fired 188 / 102 / 195 times in b1–b3 (0 in a1). That is the gateway seeing the hole after the fact.
  - Unacked frames at the end (690 / 3 525 / 1 403) and probe errors appear only in case B.
- **The production-relevant question is when Sentinel would promote a lagging replica without a forced priority.** With equal priorities Sentinel picks the larger processed offset, as a1 shows. But that offset is the replica's *received* stream, not what the primary acked to clients through the *other* replica. Several situations can still promote a replica that trails what was acked:
  - a replica that is both lagging and the only one reachable;
  - stale `INFO` (Sentinel refreshes every ~1 s, the offsets moved ~10 MB/s);
  - an operator-set priority.

  r10 forced the case; it does not measure how often it occurs naturally.
- F-E6-9 itself (the r4 interior loss) is now explained by this mechanism if r4's promoted replica trailed. r4 had no offset watcher, so that remains an inference.

### 19.6 Findings → guide (r10)
| ID | Finding | Next step |
|---|---|---|
| **F-E6-9 (r10)** | **Hypothesis supported (3/3):** with `WAITAOF 1 1` and two replicas, promoting a trailing replica loses the acked frames in Y − X (69–91 % of the gap by XADD count, 6 621–53 893 frames), because the up-to-date replica that acked them is full-resynced | Durability-contract decision for the owner/orchestrator. Options, not evaluated here: `WAITAOF 1 2` (all replicas; costs latency and availability when one replica is slow or down), `min-replicas-to-write 2` (same trade-off), a Sentinel-side guard against promoting the lagging replica (not available in stock Sentinel), or accepting and documenting the window. Then re-run case B |
| F-E6-9 (r10, control) | Equal priority + lagging loser: `promoted-ahead`, 0 lost | — |
| F-E6-11 (r10) | Holds (10 idle sessions on the dead pod across a1/b1/b3, detect ≤ 25.6 s, resume ≤ 25.0 s) | — |
| F-E6-15 (new, lab tooling) | Deleting a NetworkChaos whose source pod's node is powered off hangs on its finalizer, even with `cleanFinalizer=forced`; clearing `metadata.finalizers` works (50–52 s after the stop) | Keep in `e6-case.sh`; worth a line in the chaos runbook |

### 19.7 Cleanup and deviations
- **Test data deleted per run:**

  | Run | Valkey keys | Recordings (hope-recordings-arcaai) | hope-audio |
  |---|---|---|---|
  | a1 | 1 847 | 1 362 objects, 1.0 GiB | 210 objects, 315 MiB |
  | b1 | 1 946 | 1 239 objects, 1.1 GiB | 440 objects, 427 MiB |
  | b2 | 1 668 | 1 463 objects, 1.2 GiB | 0 |
  | b3 | 1 880 | 1 729 objects, 1.5 GiB | 0 |

  After the restore, 32 late recordings (26 MiB) were deleted. At 11:05:23Z 0 objects are left for 2026/11/28.
- **Chaos objects:**
  - Each run's NetworkChaos was deleted before its `qm start`, and the restore deleted all NetworkChaos (left: 0). r10's PodNetworkChaos records (hope-valkey-1, hope-valkey-2) were already gone at 11:05Z.
  - Three older PodNetworkChaos records remain, created 2026-11-24 / 11-26 by earlier experiments: hope-valkey-sentinel-1, hope-valkey-sentinel-2, prometheus. All have an empty spec. They were left as they are, for the lab teardown list.
- **AOF:** rewritten after each run and at the restore. The cluster check passed after every run, so there was no move-aside. hope-valkey-0's full resyncs in case B are replication, not repair. `/data-medisk` was mounted after every reboot.
- **local-lvm:** 84.33 % at start; peak 84.62 % (after prep); 83.79–83.88 % between runs; **84.64 %** after the restore. VM 411 47.62 %, untouched.
- **Deviation 1 (chaos delete):** a1's NetworkChaos did not finish deleting after the stop, even with the forced annotation (lag-gone=NO after 107 s). It was cleared by hand (`metadata.finalizers: []`) at 10:08:58Z, 4 s before a1's `qm start`. So the restarted hope-valkey-1 got no delay rule, and its PodNetworkChaos record had `spec: {}`. b1–b3 cleared it automatically 50–52 s after the stop.
- **Deviation 2 (a1 verify):** the first mid-hold verify of a1 (10:09:22Z) read a corrupted probe snapshot on lab-srv-1, and failed with `JSONDecodeError: Extra data`.
  - The cause was mine: a `push.sh` copy I started to lab-srv-1 for a side check ran at the same moment as the run's own push and overwrote it (push.sh uses a fixed chunk path).
  - The local snapshot was intact. It was pushed again and verified at 10:10:37Z, while sessions were still holding (they hold until ~10:13:50Z). The result is in `verify.json`, and the re-run is logged in events.log.
  - No side push was made during the later runs.
- **Deviation 3 (estimate):** the §18.3 replication-rate estimate (1.7 MB/s) was ~6× low. The lag was therefore 33–203 MB, not ~0.5 MB. This made the test stronger, not weaker.

### 19.8 Caveats (r10)
- Synthetic STT, trim 0, one victim node, one lag shape (netem delay on one link). The lag size was not controlled (§19.5).
- Case B forced the promotion with `replica-priority 10`. r10 shows what happens *when* a trailing replica is promoted, not how likely that is in production.
- "Bytes per XADD" is all replicated traffic over XADD calls: an upper bound on one frame's share, so the fit (≤ 100 % of the gap) is conservative.
- Lost-frame send times use the frame clock (80 ms per seq from the first frame) and only verify's per-session samples (~2 500 seqs per run, not every lost frame).
- Whether the discarded bytes on hope-valkey-0 held exactly the lost frames can't be checked: the full resync replaced its data. The fit comes from the offsets, the counts and the timing.
- **Secret scan:** one match in `e6r10-a1/stt-trail.txt.gz`. It is a redis-py connection repr in a "No master found" log line, where the app already logs `username=<REDACTED>` and `password=<REDACTED>`. No credential is present, and the bundle is otherwise clean.
- **Raw data:** `E-6-raw/e6r10.tgz` (sha256 prefix 558e2a35190dfd0d, 2.2 MB) holds the four run dirs (probe.json, verify, Valkey and Sentinel logs, offsets, chaos.yaml, metrics, trails, watch) and `e6r10-chain.log`. Also saved:
  - `e6r10-gap.txt`, `e6r10-offsets.txt`, `e6r10-score.txt`, `e6r10-analysis.txt`;
  - the analyser `e6r10-gap.py`.

## 20. r11: r10 re-run on the F-E6-9 fix (plan, 2026-11-28)

### 20.1 Goal
- Show that OD-W7-62 (dev-2.3 378794a53, merge 591b78437) closes F-E6-9.
  - Durability level `replica` now sends `WAITAOF 1 N`, where N = the replicas `online` on that primary at wait time (from `INFO replication`), minimum 1.
  - A frame is acked only after **every** online replica has fsynced it. So promoting a trailing replica can no longer discard acked frames.
- **Same setup as r10 (§18):** NetworkChaos `delay` 300 ms on hope-valkey-1 (primary) → hope-valkey-2 from +85 s; VM stop of lab-cpu-1 at +115 s; 300 × 110 s, hold 300 s.
  - a1 = case A (lag the loser, equal priority), 1 run.
  - b1–b3 = case B (lag the winner, `replica-priority 10` on hope-valkey-2), 3 runs.
  - Chain `e6chain-r11.sh` = `e6chain-r10.sh` with run names `e6r11-*` and a new api digest gate. `e6-case.sh` is unchanged from lab 16cfacc (`vmstop-lag`, finalizer clear).
- **Probe stays `e4-probe-r9.mjs`** (vox-node ee3e3aa76: idle ping, `AUDIO_REPLAY_LOST` refusal, 60 s replay ring).

### 20.2 Image
- api: the lab build of 378794a53 (or later on dev-2.3), from one cicd pipeline with SKIP_TESTS and then `lab-image-sync` of `api`, run by the orchestrator.
- Deployed with `deploy-build.sh <tag>`, KEEP = every other image, dry run first. The digest of all three api-image deployments goes into the chain gate.
- **Pre-check after the deploy (no load):** `/metrics` on each api pod exposes `stt_gateway_audio_durability_replicas_required`, and it reads **2** once one durability wait has run (the r9 ping/pong pre-check session provides that wait). If it reads 1 or is absent, r11 does not start.

### 20.3 What the fix should do here (predictions, stated before the run)
1. **Acks stall while the delay is on, in every run, a1 included.**
   - hope-valkey-2 trails by 33–203 MB, growing (r10 §19.5), and is still `online`. So N = 2, and each wait must reach hope-valkey-2's fsync.
   - The wait timeout is `sttStreaming.audioDurabilityTimeoutMs` = **2 000 ms** (default; `stt-gateway.descriptors.ts:282`). Once the trail exceeds ~2 s of writes, every wait should come back **`short`** and no ack is sent.
   - Expected: durability `short` rises from the first seconds after +85 s, and acks stop for the rest of the delay (~23–24 s before the stop).
2. **The client's ack-stall timer fires during the delay.** The SDK closes 4504 after 10 s without an ack (r8/r9: ping + 10 s stall). So most sending sessions should close 4504 about 10–12 s after the delay starts, i.e. **before** the VM stop, and resume onto another gateway. There they hit the same stall, because the same primary and replicas are involved. This churn is expected, not a fault.
3. **At the stop, the unacked window is about the whole delay** (~23–24 s ≈ 290–300 frames per sending session at 80 ms). The client replay ring holds 60 s, so it should not overflow before the stop.
4. **After the stop (case B):**
   - The new primary is hope-valkey-2, which holds everything it received. The old primary is gone, and hope-valkey-0 full-resyncs from hope-valkey-2 as in r10, so it is not `online` for ~8–10 s.
   - During that window N = max(online, 1) = 1 with 0 online replicas. `WAITAOF 1 1` then cannot be met (no replica), so waits stay `short` until hope-valkey-0 is back. A `topology` or `not-connected` unmet reason may also appear.
   - Acks should resume once hope-valkey-0 is online (r10: resync finished +16.2–16.9 s). The clients' rings still hold the unacked frames and resend them on resume.
   - **Expected: 0 acked frames lost.** The frames the old primary wrote but hope-valkey-2 never got were never acked, so they are replayed, not lost.
5. **Total time without an ack** ≈ delay before the stop (~24 s) + time to an online replica after it (~16–17 s) + resume time ≈ **40–45 s**. That is inside the 60 s ring, but not by much. A session whose ring overflows should surface as `AUDIO_REPLAY_LOST` (an explicit fail).
6. **Case A (a1):** hope-valkey-0 (not lagging) is promoted at +7 s. hope-valkey-2 then partial-resyncs from it (`promoted-ahead`), possibly slowly, since the delay is deleted only after `node-stopped`. Acks resume once both are online. Also expected: 0 lost.

### 20.4 Measurements (new in r11 marked ★)
- As r10:
  - X / Y and the class (`e6r7-offsets.py`) and the gap fit (`e6r10-gap.py`);
  - `e6r9-score.py`: loss, `AUDIO_REPLAY_LOST`, 1013 `SESSION_STORE_UNAVAILABLE`, claim failures, "Resume skips", idle sessions on the dead pod;
  - `e6-analyse.py` (switch, resumes, closes, unacked at end), tickets, health.
- ★ **Prometheus, through `hope-prom.py --at <epoch>`,** scrape 15 s, so windows are rounded up to whole scrapes. Windows: **pre** = [T0−40, T0−25] (before the delay), **lag** = [T0−23, T0] (delay on), **post** = [T0, T0+60].
  - `sum by (reason) (increase(stt_gateway_audio_ack_durability_unmet_total[w]))`: the durability `short` counts and the other reasons.
  - `max(stt_gateway_audio_durability_replicas_required)` and `min(...)`, sampled every 15 s from T0−60 to T0+120: **the gauge before, during and after the delay and the stop.**
  - Ack latency, server side: `histogram_quantile(0.5 | 0.95 | 0.99, sum by (le) (rate(stt_gateway_audio_ack_lag_seconds_bucket[w])))`, the age of the oldest forwarded-but-unacked frame per session per tick.
    - This is the closest available measure of ack latency. Its top bucket is 30 s, so p99 > 30 s is reported as "> 30 s".
    - The same for `stt_gateway_audio_ack_durability_wait_seconds` by `outcome`.
  - Unacked frames: the quantiles of `stt_gateway_audio_unacked_frames` over the lag window, plus `sum(stt_gateway_audio_writes_in_flight)` at T0.
  - `sum by (kind) (increase(stt_gateway_audio_ack_sent_total[w]))` per window: **acks sent during the lag window** (expected ~0 after the first ~2 s).
- ★ **Client side, from probe.json:**
  - 4504 closes in the lag window (count, and time after the delay start);
  - resumes in the lag window;
  - for every session, the last ack before the delay and the first after the stop. So "no ack for t seconds" is computed per session (p50 / p95 / max), as the client-side counterpart of the ack-lag histogram.
  - **Unacked at the stop is not directly recorded** (the probe has no snapshot at T0). It is estimated per session as frames sent by T0 (frame clock) minus the last ack before T0, and reported as an estimate.
  - Ring overflow = `replayLost` events (any > 0 fails the run and is listed with its seq range).
- **Not captured:** per-frame client ack latency. r9's probe records only `maxAck`, `ackCount` and `lastAckAt`; a probe change would rebuild the bundle, which the brief keeps at r9.

### 20.5 Bars
| Item | Bar |
|---|---|
| **Pass line per run** | **a1 and b1–b3: 0 acked frames lost** (head and interior, idle included) and **0 `AUDIO_REPLAY_LOST`** |
| Class | b1–b3 must still be `promoted-behind` (Y > X) for the run to test the fix. a1 `promoted-ahead`. A b run that comes out `level` or `promoted-ahead` is invalid for the fix and recorded |
| Reported, no bar | durability `short` and other unmet reasons per window; the gauge before/during/after; ack-lag p50/p95/p99 per window; acks sent in the lag window; 4504 closes and resumes in the lag window; per-session no-ack span; estimated unacked at the stop; switch time; `+switch-master`; health; tickets |
| Validity | As r10 §18.5: both replicas `state=online` in the last primary sample, hope-valkey-2 trailing > 0 bytes in it, and Sentinel promoting the replica the case intends. The gauge read 2 before the delay |

A pass means the fix trades the r10 loss for an ack stall while a replica lags. That stall is part of the result, and its size is reported, so the owner can judge the availability cost.

### 20.6 Disk (read 2026-11-28 11:48Z)
- **local-lvm 84.67 %.** VM 411 (running) at **47.62 %** of 250 GB; it was trimmed at 07:28Z and has run no pipeline since, so nothing is to be gained by trimming it now.
- **Build:** one cicd pipeline grew VM 411 by ~15 points (~38 GB) in r8 and r9, about **+2.3 points of local-lvm**: ~84.7 → **~87.0 %**. That is above the 86.5 % start gate and below the 88 % stop.
- **A VM 411 trim right after the pipeline** (trim #6 / #7 gave back 2.25 / 2.22 points) returns it to ~84.8 %. The api-only deploy's prune + trim gives back ~0.1–1.6 points.
- **r11 itself:** r10 went from 84.33 % at the start to an 84.62 % peak, and 84.64 % after the restore, with all four runs' AOF growth rewritten away. r11 has the same shape, so about +0.3 points.
- **Expected peak ~85.2 % with the trim. Without it, ~87.3 %,** and the chain's start gate would probably hold.

### 20.7 Approvals needed in this session (the user's own word)
1. A VM 411 trim (`/` only) right after the build pipeline (asked separately, now).
2. The api deploy (`deploy-build.sh`, api only, KEEP the rest).
3. Chaos Mesh NetworkChaos `delay` 300 ms on primary → hope-valkey-2, 4 objects, each deleted after its stop (finalizer clear if needed).
4. `qm stop` / `qm start` of VM 620, ×4.
5. `replica-priority`: temporary 0 for placement; 10 on hope-valkey-2 in b1–b3, back to 100 after each.
6. As r10: Valkey 2048mb / cpu 2 / 4Gi and the r4 prep, restored at the end; an AOF move-aside if a cluster check fails (rename only); `mount /data-medisk` if missing; prune + fstrim on 620–623; deleting each run's test keys and recordings, including after the restore.

Not requested: any install, or changes beyond the restore. The no-touch list is unchanged.

### 20.8 Duration
About 1.5 h after the api image is in the lab: deploy ~5 min, pre-check ~2 min, prep ~10 min, 4 × ~13 min, restore and cleanup ~15 min.

## 21. r11: results (2026-11-28 12:10–13:45Z)

### 21.1 Summary
- **The r11 pass line FAILS in all 4 runs, but on the explicit signal rather than on silent loss.**
  - **The F-E6-9 loss is fixed: 0 acked frames lost in a1 and in b1–b3.** In r10 the same three promoted-behind stops lost 6 621 / 53 893 / 21 601. Y − X was again large (152.8 / 116.1 / 116.9 MB), and none of it held an acked frame.
  - **But 137–165 sessions per run (52–62 %) raised `AUDIO_REPLAY_LOST`**, a1 included. The first came 53.5–61.8 s after the delay started. That is the 60 s client replay ring overflowing.
- **Cause (new F-E6-16): after the stop, no durability wait succeeded until the *old primary* rejoined as a replica**, 100.7–148.6 s after the stop. One healthy replica (hope-valkey-0) was online from +14–16 s.
  - From the stop until then, every wait was unmet with reason **`error`** (66–72 per 30 s; the `short` reason ends at +15 s). Tick acks were **0** from about +15 s to +105 s (b3), +120 s (a1, b1) and +165 s (b2).
  - `stt_gateway_audio_durability_replicas_required` read **2** on every sample from T0−60 to T0+120 s, while the new primary had 0 and then 1 online replica.
  - The gateway logs nothing for the `error` (0 lines). Why the wait errors is **not captured**. Candidates: N still 2 while one replica is online, or the wait failing on a stale connection or topology. This needs a code read.
- **During the delay itself, acks slowed but did not stop.**
  - In the lag window ([T0−30, T0], whose first ~7 s precede the delay), ack-lag p50 / p95 / p99 was 5.0–11.5 / 17.1–24.1 / 19.5–28.8 s. Durability `short` was 27–76 per window, while some waits still met (22–196).
  - No client 4504 came before the stop. The first 4504 was at L+24.0–26.1 s, just after T0.
- **Unacked at the end of the run: 114 872–132 116 frames per run**, against 0–1 403 in r9 and r10. Those frames were sent but never stored and never acked, mostly by the sessions that hit `AUDIO_REPLAY_LOST` and stopped resuming. 23–30 streams in b1–b3 were left empty.
  - The loss is explicit, as the F-E6-13 refusal intends, but it is large: verify shows sent 283 830–306 868 and present 185 277–223 692 per run.
- Lab restored, every chaos object removed (finalizers included), test data deleted, local-lvm **84.44 %**.

### 21.2 Setup as run
- **Approval:** given by the user in the L-LAB session, 2026-11-28: "Yes, trim after the build (Recommended)" and "Yes, deploy and run r11 (Recommended)".
- **VM 411 trim #8 (12:10:05–12:10:36Z),** after pipeline 1796: `fstrim -v /` trimmed 58.3 GiB. VM 411 went from 63.68 to 47.81 %, local-lvm from 87.08 to 84.76 %.
- **Deploy:** a dry run at 12:10:39Z resolved only `api` for `sha-01d393aa` (digest `851e7d9e86d53ac3…`). Then `deploy-build.sh` (unit `e6r11-deploy`, 12:16:19–12:18:44Z) ran with KEEP = every other image. All three api-image deployments run `851e7d9e86d5`, 1/1. Pinned in `lab-app` (lab bfb3d5e).
- **Pre-check (12:19:10Z):** one session, 126 frames, all acked. Pings and pongs at +26.0 / +41.0 s, no close. **Gauge `stt_gateway_audio_durability_replicas_required` = 2.** Passed.
- **Chain:** `e6chain-r11.sh` = `e6chain-r10.sh` with the digest gate `851e7d9e86d5` (lab bfb3d5e). The probe was `e4-probe-r9.mjs`.
- **New scorers (lab bfb3d5e, 8c105a1, this commit):**
  - `e6r11-prom.sh`: windows pre / lag / post, and the gauge every 15 s;
  - `e6r11-acktl.sh`: acks and waits in 30 s windows stepped by 15 s, from T0−30 to T0+240;
  - `e6r11-client.py`: 4504s, resumes and `AUDIO_REPLAY_LOST` against the delay start;
  - `e6r11-promsum.py`.
- **Lag and placement as r10.** Delay applied at T−21.6 / −22.8 / −23.0 / −23.7 s. At the last primary sample hope-valkey-2 trailed by 146–157 MB in a1 / b1 and 116 MB in b2 / b3. Replication ran at 10.38–10.54 MB/s, 3 080–3 126 XADD/s.

### 21.3 Timeline (UTC)
| Time | Event |
|---|---|
| 12:10:05–12:10:39 | VM 411 trim #8; deploy dry run |
| 12:16:19–12:18:44 | deploy sha-01d393aa; digest check |
| 12:19:10 | pre-check passed, gauge 2 |
| 12:20:49 | `e6chain-r11` start (local-lvm 82.97 % after trim); prep |
| 12:27:51 / **12:30:17.000** | a1: start / stop |
| 12:41:34 / **12:43:58.845** | b1: start / stop |
| 12:55:03 / **12:57:27.267** | b2: start / stop |
| 13:08:50 / **13:11:16.018** | b3: start / stop |
| 13:21:10–13:27:35 | E6-CASES-DONE; restore (NetworkChaos 0, priority 100, Valkey 1/1Gi/512mb rollout 77 s, api health non-200 1 of 11; gate pass try 7); 24 + 8 late objects deleted; local-lvm 84.42 % |
| 13:31–13:45 | Prometheus windows and ack timeline queried; final check: NetworkChaos 0, SILO 0 objects, local-lvm 84.44 % |

### 21.4 Results per run (`E-6-raw/e6r11-score.txt`, `e6r11-client.txt`, `e6r11-promsum.txt`, `e6r11-acktl.txt`, `e6r11-gap.txt`, `e6r11-offsets.txt`, `e6r11-analysis.txt`)
| Measure | a1 | b1 | b2 | b3 |
|---|---|---|---|---|
| Sessions (before the stop) | 267 (258) | 265 (258) | 262 (259) | 265 (260) |
| Class (Y − X) | promoted-ahead (−143.3 MB) | **promoted-behind (+152.8 MB)** | **promoted-behind (+116.1 MB)** | **promoted-behind (+116.9 MB)** |
| Promoted / role master / `+switch-master` | hope-valkey-0 / +6.5 / +90.06 s | hope-valkey-2 / +7.3 / +17.18 s | hope-valkey-2 / +7.1 / +7.60 s | hope-valkey-2 / +6.7 / +15.34 s |
| **Acked missing (head / interior)** | **0 (0 / 0)** | **0 (0 / 0)** | **0 (0 / 0)** | **0 (0 / 0)** |
| **`AUDIO_REPLAY_LOST` (sessions)** | **165** | **137** | **141** | **145** |
| First `AUDIO_REPLAY_LOST` after the delay start (after the stop) | L+59.9 s (T+38.3) | L+61.8 s (T+39.0) | L+60.3 s (T+37.3) | L+53.5 s (T+29.8) |
| Verify: sent / present / acked | 306 868 / 223 692 / 174 752 | 284 155 / 185 277 / 169 030 | 283 830 / 191 154 / 168 924 | 286 992 / 191 843 / 167 939 |
| Unacked at end (probe) / empty streams | 132 116 / 0 | 115 125 / 30 | 114 872 / 23 | 119 053 / 23 |
| Pre window: ack-lag p50 / p95 / p99 | 0.63 / 1.79 / 1.96 s | 0.26 / 1.29 / 1.86 s | 0.20 / 0.89 / 1.38 s | 0.22 / 1.28 / 1.86 s |
| **Lag window: ack-lag p50 / p95 / p99** | **9.96 / 19.10 / 23.85 s** | **5.02 / 17.12 / 19.55 s** | **6.59 / 18.73 / 25.98 s** | **11.45 / 24.08 / 28.82 s** |
| Lag window: unacked frames p50 / p95 / p99 (per session per tick) | 131 / 242 / 337 | 62 / 226 / 246 | 82 / 240 / 397 | 149 / 345 / 469 |
| **Lag window: durability `short`** / waits met / tick acks | 27 / 22 / 1 536 | 54 / 196 / 13 112 | 62 / 120 / 8 080 | 76 / 40 / 2 672 |
| Post window [T0, T0+60]: unmet `error` / `reconnected` / tick acks | 111 / 7 / **0** | 119 / 15 / **0** | 121 / 12 / **0** | 124 / 11 / **0** |
| Post window: ack-lag p95 / p99 | ≥ 30 / ≥ 30 s (top bucket) | ≥ 30 / ≥ 30 s | ≥ 30 / ≥ 30 s | ≥ 30 / ≥ 30 s |
| **Gauge `replicas_required`, T0−60…T0+120 (max / min)** | 2 / 2 throughout | 2 / 2 throughout | 2 / 2 throughout | 2 / 2 throughout |
| hope-valkey-0 / hope-valkey-2 online to the new primary | (promoted) / +16.6 s | +16.3 s / (promoted) | +16.0 s / (promoted) | +15.3 s / (promoted) |
| **Old primary hope-valkey-1 rejoined (sync finished)** | **+111.1 s** | **+115.5 s** | **+148.6 s** | **+100.7 s** |
| **First 30 s window with tick acks again (ends at)** | **T0+120 s** | **T0+120 s** (226), +135 s (3 698) | **T0+165 s** | **T0+105 s** |
| SDK 4504 closes in [L, T0] / in [T0, T0+60] (sessions) | 0 / 715 (267) | 0 / 608 (235) | 0 / 654 (239) | 0 / 660 (242) |
| First 4504 after the delay start | L+24.0 s | L+25.9 s | L+26.1 s | L+25.9 s |
| Resumes [T0, T0+60] / all after the stop | 808 / 1 325 | 841 / 1 429 | 842 / 1 700 | 785 / 1 178 |
| 1013 `SESSION_STORE_UNAVAILABLE` / "Resume skips" | 0 / 0 | 3 / 0 | 2 / 0 | 3 / 0 |
| Gateway "ack lag is high" WARN lines | 0 | 0 | 0 | 0 |
| `/health/ready` non-200 | 1 | 1 | 1 | 1 |
| Cluster check after the run / AOF move-aside | pass / none | pass / none | pass / none | pass / none |
| **Pass line** (0 acked lost, 0 `AUDIO_REPLAY_LOST`) | **FAIL** (replay lost) | **FAIL** (replay lost) | **FAIL** (replay lost) | **FAIL** (replay lost) |

### 21.5 Analysis
- **The F-E6-9 mechanism is closed.**
  - The promoted replica again lacked 116–153 MB of the old primary's stream, about 11–15 s of writes.
  - With `WAITAOF 1 2` no frame in those bytes had been acked, because hope-valkey-2 had never fsynced it. So the full resync of hope-valkey-0 discarded only unacked frames, and verify finds 0 acked missing.
- **What fails is ack liveness after the failover, not durability.**
  - From about T0+15 s every durability wait fails with reason `error`, on all three gateways, until the old primary has rejoined. The new primary had a healthy, online replica from +14–16 s. The waits only succeed again once the restarted old primary has finished its full resync (+100.7 / 111.1 / 115.5 / 148.6 s).
  - The ack timeline matches that moment in every run: the first 30 s window with tick acks ends just after it.
  - In between, clients get only `ready` and `resume` acks (fresh sockets, continued sessions), not ticks. The time without a tick ack (~85–150 s after the stop, plus ~22 s of delay before it) exceeds the 60 s ring.
  - So `AUDIO_REPLAY_LOST` starts at L+53.5–61.8 s, i.e. ~60 s after the last acks, in 52–62 % of sessions. The sessions that refuse to resume then stop sending, which is where the 115 000–132 000 unacked frames at the end come from.
- **Why the waits error is not captured.** The gateway emits no log line for the `error` unmet reason, and its "ack lag is high" WARN produced 0 lines in all four runs, despite ack-lag > 5 s. The gauge stayed 2 while the new primary had one online replica. Two readings, neither confirmed:
  - (a) N is computed as 2 for the whole window. The gauge would show that, though a `WAITAOF 1 2` with one replica should come back `short` after 2 s, not `error`.
  - (b) The wait fails before it reaches `WAITAOF`, for example on the gateway's view of the topology including the dead or resyncing member. In that case the gauge is simply not updated.

  A read of the durability-wait path at 378794a53 decides between them. The fix should make a primary with ≥ 1 online replica ack again within seconds of the switch.
- **During the delay (before the stop) the fix behaved as predicted (§20.3.1),** with one difference: acks slowed rather than stopped. Waits alternated between met and `short` (lag-window met 22–196, short 27–76), ack-lag p99 rose to 19.5–28.8 s, and no client reached its 10 s ack-stall before the stop (0 4504s in [L, T0]). Prediction 2 (4504 churn before the stop) did not happen.
- **a1's `+switch-master` at +90.06 s** is new. hope-valkey-0 had the master role from +6.5 s, and Sentinel S1 / S2 saw it at +9.5 s. Why Sentinel ended the failover only at +90 s is **not captured**; one Sentinel (S0) was on lab-cpu-1 and reported only at +89.4 s.
- **The orchestrator's question.** In the lag window no session passed 60 s unacked: the window lasts only ~23 s, and lag-window ack-lag p99 ≤ 28.8 s. The overflow happens after the stop.
  - The number of sessions that passed 60 s unacked is at least the 137–165 that raised `AUDIO_REPLAY_LOST`. An overflow implies it, and the probe has no ack timeline to count more.
  - The first `AUDIO_REPLAY_LOST` came at L+53.5–61.8 s.
  - So the fix needs either a bound on the post-failover ack outage (F-E6-16) or a longer ring. A lag bound before the stop alone would not have prevented this.

### 21.6 Findings → guide (r11)
| ID | Finding | Next step |
|---|---|---|
| **F-E6-9 (r11)** | **Fixed for durability:** 0 acked frames lost in 3/3 promoted-behind stops (Y − X 116–153 MB) and the control | — |
| **F-E6-16** (new) | After a primary loss with `WAITAOF 1 N`, every durability wait fails (`error`) until the dead primary rejoins as a replica (+100–149 s), although the new primary has an online replica from +14–16 s. Tick acks are 0 for ~85–150 s, the 60 s client ring overflows, and 52–62 % of sessions raise `AUDIO_REPLAY_LOST`, with 115 000–132 000 frames never stored. The gauge reads 2 throughout; no gateway log for the error | Read the durability-wait path at 378794a53 (how N is computed after a failover, and what raises `error`). Log the `error` cause (rate-limited). Fix so a primary with ≥ 1 online replica acks within seconds. Then re-run r11 (the same chain) |
| F-E6-16a (observability) | The "ack lag is high" WARN produced 0 lines in all 4 runs, despite ack-lag ≥ 30 s | Check whether `observeAckLag` runs while waits fail |
| F-E6-17 (new, minor) | a1 `+switch-master` +90 s, although the promotion was at +6.5 s | Look at Sentinel's failover-end condition with one Sentinel on the stopped node |
| Delay before the stop | Acks slowed (ack-lag p99 19.5–28.8 s) but no client reached its 4504 stall before the stop | — |

### 21.7 Cleanup and deviations
- **Test data deleted per run:**

  | Run | Valkey keys | Recordings (hope-recordings-arcaai) | hope-audio |
  |---|---|---|---|
  | a1 | 1 791 | 1 214 objects, 1 005 MiB | 437 objects, 93 MiB |
  | b1 | 1 570 | 899 objects, 991 MiB | 391 objects, 104 MiB |
  | b2 | 1 678 | 728 objects, 617 MiB | 773 objects, 177 MiB |
  | b3 | 1 595 | 1 078 objects, 1.0 GiB | 392 objects, 91 MiB |

  After the restore, 24 recordings (28 MiB) and 8 hope-audio objects (521 KiB) were deleted. At the final check 0 objects are left for 2026/11/28.
- **Chaos objects:**
  - Every run's NetworkChaos was gone before its `qm start` (lag-gone=yes at +49–52 s), via the script's finalizer clear. The restore found NetworkChaos 0.
  - No r11 PodNetworkChaos records remain. The three older empty ones (2026-11-24 / 11-26) are still there, as noted in §19.7.
- **AOF:** rewritten after each run and at the restore. The cluster check passed after every run, so no move-aside. `/data-medisk` was mounted after every reboot.
- **local-lvm:** 87.08 % after the build; 84.76 % after trim #8; 82.97 % at the chain start; peak 84.72 % (after prep); 84.05–84.12 % between runs; 84.42 % after the restore; **84.44 %** at the end. VM 411 47.81 %.
- **Deviation 1:** the first pull of the run data at 13:31Z produced a broken tarball (the Prometheus script's status lines were on the same stdout). It was pulled again cleanly. No data was lost.
- **Deviation 2:** the plan's 15 s `increase` windows return nothing at a 15 s scrape. The timeline uses 30 s windows stepped by 15 s, and the plan's lag window is [T0−30, T0], whose first ~7 s precede the delay.
- **Deviation 3:** the per-session "unacked > 60 s" count and the estimated unacked at the stop could not be measured as planned. The r9 probe has no ack timeline, and the gateway WARN never fired. They are reported as the lower bound (sessions with `AUDIO_REPLAY_LOST`) and the server-side unacked-frames quantiles.

### 21.8 Caveats (r11)
- Synthetic STT, trim 0, one victim node, one lag shape. The old primary's rejoin time (100–149 s) depends on the VM boot and the full resync, so a faster rejoin would shorten the outage without fixing F-E6-16.
- Prometheus quantiles come from 15 s scrapes over 30–60 s windows. The ack-lag histogram tops out at 30 s.
- The `error` cause is inferred only from timing. The code path was not read in this lane.
- **Raw data:**
  - `E-6-raw/e6r11.tgz` (sha256 prefix dadbe789bf633c7b, 2.6 MB; secret scan clean apart from the app's own `<REDACTED>` placeholders) holds the four run dirs (probe.json, verify, Valkey and Sentinel logs, offsets, chaos.yaml, metrics, **prom.txt**, trails, watch), `e6r11-chain.log` and `e6r11-deploy.log`.
  - Also saved: `e6r11-score.txt`, `e6r11-client.txt`, `e6r11-promsum.txt`, `e6r11-acktl.txt`, `e6r11-gap.txt`, `e6r11-offsets.txt`, `e6r11-analysis.txt`, and the scripts `e6r11-prom.sh`, `e6r11-acktl.sh`, `e6r11-client.py`, `e6r11-promsum.py`.

### 21.9 Addendum (2026-11-28 ~14:20Z): the durability-wait error text, from the lab Loki (read-only)
- **Why api-trail missed it.** `e6-case.sh:99` keeps only api log lines matching `redis|valkey|sentinel|shed|resum|grace|READONLY|NOREPLICAS|ECONN|ticket|ready|unwritten|ttl`. Neither "Audio durability wait failed" (StreamingAudioBridgeService) nor "Audio ack lag is high" (SttWsGateway) matches, so both were filtered out. That makes the "0 WARN lines" in §21.4 / F-E6-16a a capture artefact, not a gateway defect.
  - The filter now also matches `durability|ack lag` (lab, this commit; installed on the host).
  - The r11 api pods bndxl / dhptb / jzxpz were replaced by the restore, which leaves one pod at 1/1 (66shz). Their container logs are gone, so the lab's own Loki was queried instead: `{k8s_namespace_name="hope-v2", k8s_container_name="api"}` via `w7/e6/e6-loki-query.py`, read-only. Raw lines are in `E-6-raw/e6r11-loki-warns.jsonl.gz`; the summary is in `E-6-raw/e6r11-loki-durability.txt`.
- **The error is the same in every one of the 170 failed waits: `Command timed out` (Error)**, at the bridge's 5 s rate limit, on both pods Loki holds:

  | Run | Failed waits (bndxl / dhptb) | First | Last | Old primary rejoined | "Audio ack lag is high" (bndxl / dhptb), first → last |
  |---|---|---|---|---|---|
  | a1 | 38 (19 / 19) | T+3.6 s | **T+106.1 s** | +111.1 s | 824 (415 / 409), T−16.9 → T+111.4 s |
  | b1 | 42 (21 / 21) | T+3.6 s | **T+112.0 s** | +115.5 s | 802 (404 / 398), T−18.4 → T+115.5 s |
  | b2 | 54 (27 / 27) | T+4.6 s | **T+144.3 s** | +148.6 s | 916 (473 / 443), T−18.5 → T+148.7 s |
  | b3 | 36 (18 / 18) | T+3.5 s | **T+97.8 s** | +100.7 s | 751 (392 / 359), T−19.8 → T+98.8 s |

  - The last timeout falls 3–5 s before the old primary's resync finished, which is when its pod and address came back.
  - The ack-lag WARN fired from ~T−17…−20 s, a few seconds into the delay, until the same moment.
- **jzxpz (lab-cpu-2) has 0 lines in Loki** for the b1 window, against ~21 000 each for bndxl (lab-cpu-3) and dhptb (lab-cpu-4). Its logs never reached Loki, and the pod is gone, so they are lost. Why lab-cpu-2's Alloy did not ship them is **not captured**.
- **What this supports.** From ~T+3.5 s until the dead primary's pod returns, every durability wait times out, and no other error appears. This fits the orchestrator's theory: the durability connection stays bound to the old primary's socket, so each `INFO` / `WAITAOF` on it times out until lab-cpu-1 comes back and the connection resets. It does not prove where the connection points; that needs the code path or a connection-level log. It is not "N stuck at 2 with one replica online", because that would show `short`, not a timeout.

## 22. r12: r11 re-run on the F-E6-16 fix (plan, 2026-11-28)

### 22.1 Goal
- Show that the F-E6-16 fix (dev-2.3 a584fed62; docs a377a1748) lets durability waits succeed soon after a primary VM stop, so acks resume before the client's 60 s replay ring overflows.
  - **Cause, from the orchestrator:** `installDeadLinkRecycle` (`redis-client.factory.ts`) recycled the socket on any `Command timed out` while the client was ready. Two kinds of stale timeout fired on the healthy socket to the new primary about 1 ms after `ready`: a command first written on the old, dead socket, and an already timed-out command that ioredis replays from its offline queue. With one durability round per second, the durability client flapped connect / ready / close until the old primary came back (r11: +100.7 to +148.6 s).
  - **Fix:** a command is judged by its first send. Only a timeout of a command first sent on the still-current socket recycles it.
  - **Orchestrator's local repro** (redis 8, primary + 2 replicas + 3 sentinels, `docker pause` of the primary, the gateway's durability path): unfixed 2 of 8 trials looped (~260 readies, no met wait in 40 s); fixed 0 of 8 looped, first met wait 9.6–12.1 s after the freeze. Not re-checked here.
- **Same setup as r11 (§20), unchanged:** NetworkChaos `delay` 300 ms hope-valkey-1 (primary) → hope-valkey-2 from +85 s; VM stop of lab-cpu-1 at +115 s; 300 × 110 s, hold 300 s; a1 = case A (1 run), b1–b3 = case B (`replica-priority 10` on hope-valkey-2, 3 runs).
  - Chain `e6chain-r12.sh` = `e6chain-r11.sh` with run names `e6r12-*`, files `e6r12-*`, and the new api digest in the gate.
  - `e6-case.sh` = lab 0ca6801: the only change since r11 is the api-trail filter, which now also keeps `durability|ack lag` lines.
  - Probe stays `e4-probe-r9.mjs`.

### 22.2 Image
- api: the lab build of a584fed62 (or a377a1748, same code), from one cicd pipeline plus `lab-image-sync`, run by the orchestrator.
- Deployed with `deploy-build.sh <tag>`, KEEP = every other image, dry run first. Pre-check as r11: one session, all acked, gauge `stt_gateway_audio_durability_replicas_required` = 2.

### 22.3 Predictions (stated before the run)
1. **During the delay: as r11.** Ack-lag p50 ~5–11 s in the lag window, `short` unmet, no 4504 before the stop. The fix does not touch this phase.
2. **After the stop, `error` unmet only in the first ~10–15 s** (orchestrator's bar). That is Sentinel's switch (+7–9 s in r11) plus one reconnect to the new primary.
3. **Then `short` until a second replica is online.** In case B the new primary is hope-valkey-2, and hope-valkey-0 full-resyncs from it (r11: online from +14–16 s). With N = 1 (one online replica), waits should start to meet from about then. In case A, hope-valkey-0 is promoted and hope-valkey-2 partial-resyncs.
4. **Tick acks resume at about +15–20 s.** The longest no-ack span per session would be ~24 s of delay + ~15–20 s ≈ **40–45 s**, under the 60 s ring. The margin is about 15 s, so a session that also lost time to a 4504 resume could still overflow. Any `AUDIO_REPLAY_LOST` fails the run.
5. **0 acked frames lost**, as r11 (WAITAOF 1 N is unchanged).

### 22.4 Measurements (new in r12 marked ★)
- All of r11 §20.4: offsets class, gap fit, `e6r9-score.py`, `e6r11-client.py`, `e6r11-prom.sh`, `e6r11-promsum.py`, `e6-analyse.py`.
- ★ **Tick-ack resume time per run:** from `e6r11-acktl.sh` (30 s windows stepped by 15 s, T0−30 to T0+240), the first window end after T0 with `kind="tick"` acks > 0. It is resolved to about 15 s, so it is also read from the client side: the first ack after T0 in each session (`lastAckAt` only records the last ack, so the client side gives the resume time only for sessions that stopped acking at the stop; this is a limit of the r9 probe).
- ★ **Unmet by reason per 30 s window:** the same `e6r11-acktl.sh` output, tabulated per run for `error`, `short` and any other reason.
- ★ **"Audio durability wait failed" lines:** from the run's `api-trail.txt.gz` (the filter now keeps them) and from the lab Loki (`e6-loki-query.py`, read-only). Per run: count per pod, distinct `error` text, first and last time against T0. Also per pod, whether Loki holds its lines at all (r11: jzxpz had 0).
- ★ "Audio ack lag is high" WARN counts per pod and the first / last time, from the same two sources.
- Not captured: per-frame client ack latency (the probe is unchanged); the durability client's connect / ready / close events (the gateway does not log them).

### 22.5 Bars
| Item | Bar |
|---|---|
| **Pass line per run** | **0 acked frames lost**, **0 `AUDIO_REPLAY_LOST`**, and durability unmet `error` **only in [T0, T0+15 s]** (no `error` in an acktl window that starts after T0+15 s) |
| Class | b1–b3 `promoted-behind`, a1 `promoted-ahead`, as r11. Otherwise the run is invalid for the fix and recorded |
| Reported, no bar | tick-ack resume time; unmet per reason per window; ack-lag p50/p95/p99 per window; durability-wait failure lines and their error text; the gauge; 4504s and resumes; unacked at the end; switch time; health; tickets |
| Validity | As r11 §20.5 |

### 22.6 Disk (read 2026-11-28 ~15:00Z)
- **local-lvm 84.52 %.** One cicd pipeline grew local-lvm by ~2.3 points in r11 (to 87.08 %), above the 86.5 % start gate.
- **VM 411 trim right after the pipeline**, only if local-lvm is ≥ 86.5 % then (trim #8 gave back 2.32 points). Expected start ~84.8 %, peak ~85.2 %, as r11.

### 22.7 Approvals (the user's own word in the L-LAB session, 2026-11-28)
- "Yes, build and run r12 (Recommended)": the api deploy (api only, KEEP the rest), NetworkChaos `delay` 300 ms ×4 (each deleted, finalizers cleared), `qm stop` / `qm start` of VM 620 ×4, `replica-priority` 0 for placement and 10 on hope-valkey-2 in b1–b3 (reset after each), the r11 prep and restore, AOF move-aside if a cluster check fails, `mount /data-medisk` if missing, prune + fstrim on 620–623, and deleting each run's test keys and recordings, including after the restore. These are the same items as r11 §20.7, which the question asked about as one re-run.
- "Yes, trim after the build (Recommended)": VM 411 `fstrim /` only, and only if ≥ 86.5 % after the build.

### 22.8 Duration
About 1.5 h after the image is in the lab, as r11.

## 23. r12: results (2026-11-28 15:16–16:40Z)

### 23.1 Summary
- **The F-E6-16 fix works.** After the stop, acks to the clients resume within **[+15, +30] s** in all 4 runs. In r11 they took +105 to +165 s. Durability waits meet again once the first surviving replica is back online (+15.8 to +16.9 s). They no longer wait for the old primary, which rejoined at +110 to +118 s.
- **The pass line still FAILS in 3 of 4 runs, but only just:** `AUDIO_REPLAY_LOST` in **1 / 2 / 0 / 1** sessions (a1 / b1 / b2 / b3), against 137–165 in r11. **b2 passes.**
  - **0 acked frames lost in all 4 runs** (356 992 / 326 523 / 333 017 / 325 240 acked). b1–b3 were promoted-behind (Y − X 104 / 125 / 143 MB) and a1 promoted-ahead, so the runs are valid.
  - The 4 overflowing sessions hit `AUDIO_REPLAY_LOST` 63.9–68.0 s after the delay started (T+40.1 to +44.0 s). That is the 60 s client replay ring, as predicted in §22.3 (4): the margin is thin. Acks were slow for ~24 s during the delay, then stopped for ~30 s (the windows [T0−15, T0+15] carry **0** tick acks in every run).
- **The durability `error` bar holds by the window measure and misses by 2–3 s by the log times.**
  - Prometheus: `error` unmet appears only in the windows that end at +15 and +30 s (8–26 per window). The window [T0+15, T0+45] has **0** in every run, so per §22.5 the bar holds.
  - Logs: the last "Audio durability wait failed" was at **T+9.3 to +10.5 s in a1, and T+17.0 to +18.1 s in b1–b3**, all `Error: Command timed out`. That is 2–3 s past T0+15 s in the b runs. The owner should decide which reading counts.
- **Other changes against r11:**
  - Unacked frames at the end were 787 / 4 674 / 3 958 / 5 415, against 114 872–132 116 in r11.
  - 4504 closes in [T0, T0+60] were 99–106, against 608–715.
  - The gauge `stt_gateway_audio_durability_replicas_required` now follows the online replicas: 2 until +15 s, then 1 from +30 s, then 2 or 0 at +120 s as the old primary rejoins. In r11 it read 2 throughout.
  - A new unmet reason, `reconnected`, appears at 4–14 per window in [T0, T0+45] in b1–b3 (0 in a1).
- **Log capture gaps:**
  - The lab Loki again has **no api lines from lab-cpu-2** (pod dpd8q). r11's missing pod jzxpz was also on lab-cpu-2, so this repeats.
  - kubelet log rotation cut the runs' api-trail short: b2's starts at T+22 s.
  - So b2's lab-cpu-2 durability lines are **not captured**. Every other pod and run has at least one source.
- Lab restored, NetworkChaos 0, test data deleted, local-lvm **84.03 %**.

### 23.2 Setup as run
- **Approval:** given by the user in the L-LAB session, 2026-11-28: "Yes, build and run r12 (Recommended)" and "Yes, trim after the build (Recommended)". The orchestrator's quoted standing approval was not used as approval.
- **Image:** pipeline 1797 (cicd 6b534db1e = dev-2.3 a377a1748, containing a584fed62), build-api 36381 (179 s), run by the orchestrator. L-LAB played `lab-image-sync` 36417 (15:16:49–15:17:12Z, `LAB_REGISTRY=10.10.1.80:5000`, `LAB_IMAGES=api`).
  - A second `lab-image-sync` 36420 and `scan-gitleaks` 36419 ran on the same pipeline at 15:17:15Z. L-LAB did not start them; they were probably the orchestrator's.
  - `api:sha-6b534db1` = `sha256:51a61dbb38fd…`.
- **VM 411 trim #9 (15:18:34–15:19:09Z):** local-lvm was at 86.76 %, at or above 86.5 %, with 0 CI job containers running. `fstrim -v /` trimmed 58.7 GiB. VM 411 went from 63.04 to 48.01 %, local-lvm from 86.76 to 84.56 %.
- **Deploy:** dry run at 15:17:38Z, which resolved only `api`. Then `deploy-build.sh sha-6b534db1` (unit `e6r12-deploy`, 15:19:21–15:21:00Z) with KEEP = every other image. hope-api, hope-checkpoint-worker and hope-model-publisher were all 1/1 on `51a61dbb38fd`. local-lvm was 83.06 % after the post-prune. Pinned in `lab-app` (lab 7dd49f6).
- **Pre-check (15:21:27Z):** one session, 127 / 127 acked, pongs at +26.8 / +41.8 s, no close. **Gauge = 2.** Passed.
- **Chain:** `e6chain-r12.sh` (lab 93a7c79) with `API12=51a61dbb38fd`. `e6-case.sh` = lab 0ca6801. Probe `e4-probe-r9.mjs`.
- **Lag and placement as r11.** The delay was applied at T−22.3 / −24.0 / −24.1 / −22.7 s. At the last primary sample, hope-valkey-2 trailed by 76 / 105 / 127 / 136 MB. Replication ran at 10.33–10.47 MB/s, 3 079–3 105 XADD/s. There were 260 / 260 / 268 / 265 sessions of the 300 configured; r11 had 262–267.
- **New scorers (lab, this commit):** `e6r12-acktl-tab.py` (tabulates `e6r11-acktl.sh` output) and `e6r12-loki-sum.py` (Loki WARN lines per run and pod, de-duplicated on ts + pod + session + text).

### 23.3 Timeline (UTC)
| Time | Event |
|---|---|
| 15:16:49–15:17:12 | lab-image-sync 36417 |
| 15:17:38 | deploy dry run |
| 15:18:34–15:19:09 | VM 411 trim #9 (86.76 → 84.56 %) |
| 15:19:21–15:21:00 | deploy sha-6b534db1 |
| 15:21:27 | pre-check passed, gauge 2 |
| 15:23:05 | `e6chain-r12` start (local-lvm 83.09 %); flush of 94 old keys; Valkey up (rollout 76 s, api health non-200 0 of 11); prep check 15:28:14 |
| 15:29:35 / **15:31:32.832** | a1: probe start / stop |
| 15:42:04 / **15:44:01.881** | b1 |
| 15:55:25 / **15:57:23.057** | b2 |
| 16:08:35 / **16:10:33.225** | b3 |
| 16:19:51–16:25:46 | E6-CASES-DONE; restore (NetworkChaos 0, priority 100, Valkey 1/1Gi/512mb rollout 76 s, api health non-200 0 of 11, gate pass try 4, recordings 20 → 0 objects); local-lvm 84.02 % |
| 16:26–16:40 | data pulled (`e6r12.tgz` sha256 ea6c65ec95a72ee3); Prometheus windows, ack timeline and Loki queried (read-only); final check NetworkChaos 0, local-lvm 84.03 % |

### 23.4 Results per run (`E-6-raw/e6r12-score.txt`, `-client`, `-gap`, `-offsets`, `-promsum`, `-acktl`, `-loki-durability`)
| | a1 | b1 | b2 | b3 |
|---|---|---|---|---|
| Class (Y − X) | promoted-ahead (−76.0 MB) | promoted-behind (+104.3 MB) | promoted-behind (+125.3 MB) | promoted-behind (+142.5 MB) |
| Sentinel switch observed | +12 s (hope-valkey-0) | +12 s (hope-valkey-2) | +12 s (hope-valkey-2) | +12 s (hope-valkey-2) |
| First surviving replica online (`Done loading RDB`) | +16.9 s (V2) | +16.5 s (V0) | +15.8 s (V0) | +15.8 s (V0) |
| Old primary back (last `Done loading RDB` of V1) | +117.6 s | +111.7 s | +110.4 s | +111.7 s |
| **Acked frames lost** | **0** | **0** | **0** | **0** |
| **`AUDIO_REPLAY_LOST` sessions** | **1** (L+63.9 s, seq 591–627) | **2** (L+64.1 s, 311–369; L+68.0 s, 79–185) | **0** | **1** (L+64.1 s, 481–537) |
| **Pass line** | FAIL | FAIL | **PASS** | FAIL |
| Tick acks, window [T0−15, T0+15] | 0 | 0 | 0 | 0 |
| Tick acks, window [T0, T0+30] (resume) | 3 446 | 4 624 | 744 | 4 058 |
| Tick acks, window [T0+15, T0+45] | 24 554 | 21 144 | 12 312 | 20 346 |
| `error` unmet in windows ending +15 / +30 / +45 s | 0 / 8 / 0 | 26 / 10 / 0 | 8 / 24 / 0 | 22 / 14 / 0 |
| `short` unmet in windows ending +0 / +15 / +30 s | 40 / 34 / 0 | 56 / 16 / 0 | 48 / 40 / 0 | 64 / 22 / 0 |
| `reconnected` in windows ending +15 / +30 / +45 s | 0 / 0 / 0 | 4 / 12 / 0 | 0 / 14 / 2 | 4 / 12 / 0 |
| Last "durability wait failed" (all pods with lines) | T+10.5 s | T+18.1 s | T+17.0 s (dbh5m only) | T+17.7 s |
| Ack-lag p50 / p95 / p99, lag window [T0−30, T0] | 7.2 / 18.0 / 19.6 s | 11.0 / 19.9 / 27.8 s | 7.6 / 14.8 / 18.7 s | 9.6 / 18.9 / 20.0 s |
| Ack-lag p50 / p95 / p99, post [T0, T0+60] | 0.17 / 28.0 / 30.0 s | 0.15 / 25.3 / 30.0 s | 0.18 / 30.0 / 30.0 s | 0.14 / 24.4 / 30.0 s |
| Gauge max/min at +15 / +30 / +120 s | 2/2, 1/1, 1/0 | 2/2, 1/1, 1/0 | 2/2, 2/1, 2/0 | 2/2, 1/1, 2/0 |
| SDK 4504 in [T0, T0+60] (sessions) | 106 (106) | 102 (102) | 101 (101) | 99 (99) |
| Raw 1013 after T0: BACKPRESSURE / WRITE_FAILED / other | 154 / 2 / 0 | 155 / 60 / 0 | 154 / 109 / 1 SESSION_STORE + 1 TICKET_STORE | 153 / 48 / 0 |
| Resumes [T0, T0+60] | 261 | 294 | 337 | 270 |
| Sent / present / acked frames | 357 779 / 357 289 / 356 992 | 331 197 / 326 922 / 326 523 | 336 975 / 333 017 / 333 017 | 330 655 / 325 377 / 325 240 |
| Unacked at end (probe) | 787 | 4 674 | 3 958 | 5 415 |
| Empty streams (verify) | 0 | 21 | 26 | 28 |
| Test keys unlinked / recordings deleted | 2 045 / 563 + 1 274 objects | 1 711 / 1 496 + 4 | 1 835 / 1 643 | 1 733 / 1 375 |

- Prometheus windows are 30 s wide and stepped by 15 s, with a 15 s scrape. So "resume in [+15, +30]" means: none in [T0−15, T0+15], some in [T0, T0+30].
- The client-side per-session first-ack-after-T0 is **not captured**. The r9 probe stores only `lastAckAt`, so the resume time comes from the gateway counters and is resolved to about 15 s.
- **"Audio durability wait failed" lines** (`E-6-raw/e6r12-loki-durability.txt`; raw `e6r12-loki-warns.jsonl.gz`). Every one is `Error: Command timed out`, at the bridge's 5 s rate limit.

  | Run | dbh5m (lab-cpu-3) | dpd8q (lab-cpu-2) | p2mkm (lab-cpu-1, stopped VM) |
  |---|---|---|---|
  | a1 | 2, T+5.3 → +10.5 (Loki + trail) | 2, T+4.1 → +9.3 (trail only) | 0 (its last Loki line is at T−0.6 s) |
  | b1 | 3, T+4.9 → +17.7 | 3, T+4.1 → +18.1 (trail only) | 0 (last line T−1.4 s) |
  | b2 | 3, T+4.3 → +17.0 (Loki only) | **not captured** (not in Loki; trail starts T+22 s) | 0 (last line T−1.5 s) |
  | b3 | 3, T+4.3 → +17.2 | 3, T+3.8 → +17.7 (trail only) | 0 (last line T−0.1 s) |

- **"Audio ack lag is high"** (WARN at > 5 s, once per 30 s per session):
  - dbh5m: 132 / 124 / 129 / 125 lines, from T−17.5…−19.9 s to about T+30 s (b2: T+110.7 s).
  - dpd8q, from the trail: 127 / 129 / – / 128.
  - p2mkm: 82–83 lines until its VM stopped.
  - Max `lagSeconds` per session, a lower bound from the trail: 52.4 / 56.8 / 60.0 / 58.9 s.

### 23.5 Analysis
- **The fix does what the orchestrator predicted.**
  - Durability waits now fail only while the stopped primary is still the target: Sentinel's switch was observed at +12 s, and the waits fail for one reconnect after it.
  - They then meet as soon as the first surviving replica finishes its full resync, at +15.8–16.9 s. That is N = 1, and the gauge drops to 1 by +30 s.
  - The old primary's return at +110–118 s no longer matters.
  - The `reconnected` reason (b runs) shows the durability client switching sockets once or twice after the switch instead of looping. In r11 there were 66–72 `error` per 30 s until the rejoin; here, 8–26 per window and only up to +30 s.
- **The no-ack span is now about 50–55 s per sending session:** ~24 s of slow acks during the delay, ~30 s of none around the stop, then a resume. That leaves only ~5–10 s of the 60 s ring.
  - 4 sessions of 1 053 went over. They overflowed at L+63.9–68.0 s, within ~4 s of the 60 s mark.
  - The client-side cause of their extra seconds (a 4504 close, a reconnect, or a late first frame) is **not captured** (the probe records no per-frame ack times).
  - The pass line now depends on that margin, not on a defect in the failover path.
- **`short` from T0−15 to T0+15 is the delay, not the fix.** With N = 2, each wait must reach hope-valkey-2, which trailed by 76–136 MB, so the 2 s wait comes back short. That is as r11.
- **The late `short` at +120…+150 s (b2: 14 + 2, b3: 16)** fits the old primary rejoining: the gauge goes back to 2 at +120 s, and the new replica must catch up. It came as the probes finished, and no session failed then.
- **Durability `error` timing.** The last failures at T+17.0–18.1 s in b1–b3 come 1–2 s after V0 finished loading (+15.8–16.5 s). That suggests the failing commands were sent to the new primary before it had an online replica, or on the socket before the reconnect. Which it is, is **not captured**: the gateway logs only the rate-limited WARN.

### 23.6 Findings → guide (r12)
- **F-E6-16: fixed.** Acks resume within [+15, +30] s of a primary VM stop, against +105–165 s, and `AUDIO_REPLAY_LOST` falls from 137–165 to 0–2 sessions per run.
- **F-E6-18 (new, margin): the no-ack span after a primary VM stop during replica lag is ~50–55 s, against a 60 s client replay ring.** 4 of 1 053 sessions overflowed. The options are the owner's: a larger ring, a shorter `audioDurabilityTimeoutMs` path while a replica lags, or accepting rare explicit loss. They are not tested here.
- **F-E6-19 (new, observability): api container logs from lab-cpu-2 never reach the lab Loki** (r11 jzxpz, r12 dpd8q). kubelet rotation also truncates the run's api-trail within ~2 minutes at this WARN rate. Why lab-cpu-2's log shipping fails is **not captured**.

### 23.7 Cleanup and deviations
- After each run: NetworkChaos deleted (0 left), test keys unlinked (counts above), recordings deleted to 0 objects, AOF compacted.
- After the restore: recordings 20 → 0 objects. The pre-check session's keys were removed by the chain's opening flush (94 keys).
- `/data-medisk` was not mounted after the VM 620 reboot in a1 and b1. `mountwatch` mounted it (`mount-rc=0`, ext4 rw). In b2 and b3 it came up mounted. In a1 and b1, mountwatch saw no SILO pod at 1/1 on lab-cpu-1 within 5 min; that pod's later state was not separately checked, but the restore gate passed (notready = 0).
- 3 old, empty PodNetworkChaos objects (from before r12) are still present, left for teardown as before.
- New on lab-srv-1: `/root/e6lq.py` (a copy of `e6-loki-query.py`), added to the teardown list.
- **Deviation:** one sync (36420) and one scan (36419) on pipeline 1797 that L-LAB did not start; no effect on the image (same digest).
- No AOF move-aside was needed. Nothing outside the lab was touched.

### 23.8 Caveats (r12)
- One b run passed and three failed on 1–2 sessions each. With so few events per run, 4 runs cannot separate "rarely over the margin" from a pass rate of, say, 90 %.
- The durability-wait counts per pod omit dpd8q in b2 (not captured).
- Resume times are resolved to ~15 s (scrape and window).

## 24. r13: r12 re-run on the 120 s client replay ring (plan, 2026-11-29)

### 24.1 Goal
- Show that OD-W7-63 (the user's decision in the orchestrator's session, 2026-11-29: "Raise ring to 120 s") closes F-E6-18.
  - dev-2.3 ae9ddd5fd (docs 65f28781a): `DEFAULT_REPLAY_RING_MAX_BYTES` 1 920 000 → **3 840 000** bytes in `@arcaai/vox-node` `RealtimeSttSocket`, `@arcaai/vox` `SttWebSocketClient` and `@arcaai/stt` `StreamingBackendSTTProvider`. That is 1 500 frames of 80 ms at 16 kHz, 16-bit. `replayRingMaxBytes` still overrides it.
- **The gateway is unchanged:** the api stays sha-6b534db1 (`51a61dbb38fd`), so there is no build, deploy or trim.
- **Same chain as r12:** `e6chain-r13.sh` = `e6chain-r12.sh` with run names `e6r13-*` and the new probe.

### 24.2 Probe
- `e4-probe-r13.mjs` (sha256 `f4b0c39694d64806`): `probe.ts`, bundled from vox-node **source** at ae9ddd5fd (`build.sh … ae9ddd5fd`, vox-node 5.2.0).
  - The bundle reads `DEFAULT_REPLAY_RING_MAX_BYTES = 384e4`. A first build from the checkout's built `dist` still read `192e4` (stale dist) and was discarded.
  - The probe does not pass `replayRingMaxBytes`, so the SDK default applies.
- **New in r13:** a 1 s sample per session, from the first frame, of `ua` = framesSent − maxAck (what the SDK ring holds) and `bl` = the probe's gated backlog. Also `unackedPeak` {n, t}.
- Pre-check (2026-11-29 ~00:25Z): 1 session, 126 / 126 acked, `ua` 10–13 frames while sending, no close.

### 24.3 Bars
| Item | Bar |
|---|---|
| **Pass line, every run** | **0 acked frames lost and 0 `AUDIO_REPLAY_LOST` in all 4 runs** |
| Class | b1–b3 promoted-behind, a1 promoted-ahead, as r12 |
| ★ Reported | peak unacked frames per session in the lag + failover window [L, T0+60] (p50 / p95 / max, and in seconds at 80 ms), against the 1 500-frame ring; overall `unackedPeak`; everything r12 §23.4 reports |

- **Prediction:** r12's no-ack span was ~50–55 s, about 625–690 frames. That is well inside 1 500, so 0 `AUDIO_REPLAY_LOST`.

### 24.4 Disk and approval
- local-lvm **84.03 %** (r12 end). No pipeline, so no trim.
- **Approval:** the user's own word in the L-LAB session, 2026-11-29: "Yes, run r13 (Recommended)". It covers the same items as r12: NetworkChaos delay 300 ms ×4 (each deleted, finalizers cleared), `qm stop` / `qm start` of VM 620 ×4, `replica-priority` 0 for placement and 10 on hope-valkey-2 in b1–b3 (reset after each), the prep and restore, AOF move-aside if a cluster check fails, `mount /data-medisk` if missing, prune + fstrim on 620–623, and deleting each run's test keys and recordings.

## 25. r13: results (2026-11-29 00:23–02:40Z)

### 25.1 Summary
- **r13 PASSES: 0 acked frames lost and 0 `AUDIO_REPLAY_LOST` in all 4 runs** (a1 and b1–b3). r12 had 1 / 2 / 0 / 1 sessions.
  - Acked frames: 364 680 / 305 492 / 342 654 / 316 500.
  - The runs are valid: a1 promoted-ahead (Y − X −162 MB), b1–b3 promoted-behind (+192 / +88 / +173 MB).
  - **F-E6-18 is closed by OD-W7-63** (120 s ring).
- **Peak unacked frames per session in [L, T0+60]:**
  - p50 529–549, p95 617–634, max 668–788 frames = 42–44 / 49–51 / 53–63 s.
  - That is **45–53 % of the 1 500-frame ring**.
  - 2 sessions (1 in b1, 1 in b3) peaked above the old 750-frame ring (788 and 771 frames). They would have hit `AUDIO_REPLAY_LOST` before OD-W7-63.
  - The peak comes at T+20…+24 s (p50), just before acks resume.
- **Durability waits failed only at T+3.3 to +11.2 s,** all `Error: Command timed out`, 4 per run on the two surviving pods. That is inside the 15 s bar by the logs too; r12 had up to T+18.1 s.
- **Acks resumed in [T0, T0+30] in a1, b1 and b2, and in [T0+15, T0+45] in b3.** The window [T0−15, T0+15] carried 0 tick acks in every run, as in r12.
- **F-E6-7 recurred twice.** In a1 and b1, hope-valkey-1 (on the stopped VM) crash-looped on a zero-filled AOF tail (1 856 and 738 zero bytes).
  - The chain's `aofheal` moved the directory aside (rename only) after the 20 min cluster-check wait. That is why a1 and b1 took ~36 min each.
  - Waits still met with one online replica (N = 1).
- Lab restored, NetworkChaos 0, test data deleted (including 56 late keys), local-lvm **84.90 %**.

### 25.2 Setup as run
- **Approval:** the user's own word in the L-LAB session, 2026-11-29: "Yes, run r13 (Recommended)".
- **No build, deploy or trim.** The api stayed on sha-6b534db1 (`51a61dbb38fd`, chain gate passed).
- **Probe:** `e4-probe-r13.mjs` (sha256 `f4b0c39694d6`, §24.2) on lab-load. Chain `e6chain-r13.sh` (lab aa75fa4, md5 `3df1aa354c0a`). `e6-case.sh` = lab 0ca6801.
- **Lag and placement as r12.** The delay was applied at T−22.5 / −23.7 / −23.9 / −24.2 s. Sessions: 265 / 261 / 268 / 265.
- **New scorer:** `e6r13-unacked.py` (lab, this commit).

### 25.3 Timeline (UTC, 2026-11-29)
| Time | Event |
|---|---|
| ~00:23 | probe installed and pre-checked |
| 00:27:13 | `e6chain-r13` start (local-lvm 84.26 %); Valkey up (rollout 77 s, health non-200 0 of 11); prep check 00:32:36 |
| 00:33:53 / **00:35:50.868** | a1: probe start / stop |
| 00:44:07–01:04:15 | a1: cluster-check waits (hope-valkey-1 crash-loops, F-E6-7) |
| 01:07:59 | a1: `aofheal` moves `appendonlydir.bad-20261129T0107Z`; gate passes 01:08:17 |
| 01:09:52 / **01:12:17.263** | b1 |
| 01:44:16 | b1: `aofheal` moves `appendonlydir.bad-20261129T0144Z` |
| 01:46:04 / **01:48:29.645** | b2 (no AOF fault) |
| 01:59:22 / **02:01:49.701** | b3 (no AOF fault) |
| 02:11:07–02:18:17 | E6-CASES-DONE; restore (rollout 77 s, health non-200 1 of 11, gate pass try 4, recordings 0); local-lvm 84.89 % |
| 02:18–02:40 | data pulled (`e6r13.tgz` sha256 23fad459eacb6523); Prometheus, ack timeline, Loki (read-only); late key clean (56 keys, 8 sessions); final check NetworkChaos 0, local-lvm 84.90 % |

### 25.4 Results per run (`E-6-raw/e6r13-score.txt`, `-unacked`, `-client`, `-gap`, `-offsets`, `-promsum`, `-acktl`, `-loki-durability`)
| | a1 | b1 | b2 | b3 |
|---|---|---|---|---|
| Class (Y − X) | promoted-ahead (−162.3 MB) | promoted-behind (+191.9 MB) | promoted-behind (+87.8 MB) | promoted-behind (+172.6 MB) |
| Switch observed / first surviving replica online | +13 s / +17.8 s (V2) | +12 s / +16.4 s (V0) | +12 s / +16.1 s (V0) | +12 s / +17.7 s (V0) |
| Old primary back | not before the run ended (F-E6-7, healed at ~+1 690 s) | same | +116.3 s | +115.4 s |
| **Acked frames lost** | **0** | **0** | **0** | **0** |
| **`AUDIO_REPLAY_LOST`** | **0** | **0** | **0** | **0** |
| **Pass line** | **PASS** | **PASS** | **PASS** | **PASS** |
| ★ Peak unacked per session p50 / p95 / p99 / max (frames) | 549 / 617 / 667 / 748 | 529 / 629 / 682 / 788 | 531 / 625 / 665 / 668 | 537 / 634 / 686 / 771 |
| ★ … in seconds (80 ms frames) | 43.9 / 49.4 / 53.4 / 59.8 | 42.3 / 50.3 / 54.6 / 63.0 | 42.5 / 50.0 / 53.2 / 53.4 | 43.0 / 50.7 / 54.9 / 61.7 |
| ★ Max as % of the 1 500-frame ring; sessions over the old 750 | 50 %; 0 | 53 %; 1 | 45 %; 0 | 51 %; 1 |
| ★ Time of the peak vs T0, p5 / p50 / p95 | −1 / +24 / +28 s | −2 / +20 / +26 s | −2 / +21 / +28 s | −3 / +20 / +27 s |
| ★ Probe backlog (gated, outside the ring) peak p50 / p95 / max | 155 / 226 / 363 | 142 / 672 / 676 | 144 / 637 / 690 | 138 / 671 / 674 |
| Tick acks, windows ending +0 / +15 / +30 / +45 s | 4 190 / 0 / 4 052 / 16 856 | 7 561 / 0 / 222 / 15 526 | 4 176 / 0 / 678 / 14 792 | 4 156 / 0 / 0 / 9 408 |
| `error` unmet, windows ending +15 / +30 / +45 s | 0 / 0 / 0 | 2 / 30 / 0 | 8 / 20 / 0 | 0 / 32 / 0 |
| `short` unmet, windows ending +0 / +15 / +30 s | 30 / 22 / 0 | 50 / 48 / 0 | 48 / 54 / 0 | 56 / 54 / 0 |
| `reconnected`, windows ending +30 / +45 s | 0 / 0 | 6 / 6 | 16 / 0 | 2 / 14 |
| "Durability wait failed" lines (two surviving pods), first → last | 4, T+5.1 → +11.2 s | 4, T+3.3 → +8.9 s | 4, T+4.5 → +10.3 s | 4, T+3.6 → +9.0 s |
| Ack-lag p50 / p95 / p99, lag window | 9.3 / 20.1 / 28.0 s | 6.1 / 14.9 / 18.9 s | 6.9 / 14.9 / 18.9 s | 6.5 / 19.0 / 26.8 s |
| Gauge max/min at +15 / +30 / +45 s | 2/2, 2/1, 1/1 | 2/2, 2/1, 1/1 | 2/2, 2/1, 1/1 | 2/2, 2/2, 1/1 |
| SDK 4504 in [T0, T0+60] / resumes | 104 / 262 | 101 / 256 | 105 / 247 | 109 / 340 |
| Raw 1013 after T0: BACKPRESSURE / WRITE_FAILED / other | 155 / 3 / 0 | 154 / 41 / 4 SESSION_STORE + TICKET_STORE | 153 / 10 / 1 TICKET_STORE | 155 / 112 / TICKET_STORE; 1 × 4409 |
| Sent / present = acked frames | 364 680 / 364 680 | 312 933 / 305 492 | 345 032 / 342 654 | 322 735 / 316 500 |
| Unacked at end (probe) / empty streams | 0 / 0 | 7 441 / 39 | 2 378 / 19 | 6 235 / 35 |
| Test keys unlinked / recordings deleted | 1 865 / 1 270 + 440 | 1 554 / 390 + 1 110 | 1 840 / 1 388 + 190 | 1 695 / 399 + 1 145 |

- **Loki has all three api pods in r13** (qlbn2 lab-cpu-3, 58hsb lab-cpu-4, s6nl9 lab-cpu-1); no api pod ran on lab-cpu-2. So F-E6-19 was not exercised.
- **a1 shows 0 `error` in Prometheus but 4 "durability wait failed" lines in Loki.** The counter's 30 s `increase()` around a single-digit change can round to 0 between scrapes. Prometheus is the coarser source; the log lines are taken as authoritative.
- **Ring vs backlog.** `ua` counts frames handed to the SDK and not yet acked, which is what the SDK ring holds. While a socket is down, the probe holds new frames in its own gated backlog (`bl`, up to 690 frames) and hands them over on `resumed`. The ring peak therefore includes the replayed backlog only after resume.

### 25.5 Analysis
- **The 120 s ring removes the overflow with room to spare.** The worst session used 788 of 1 500 frames. The r12 overflows were at ~750 frames, and here 2 of 1 059 sessions went above 750, matching r12's 4 of 1 053.
  - The margin is now ~47 % of the ring, about 57 s of audio more than the worst case seen.
- **The fix from r12 holds and the failure window shrank.** Durability timeouts ended by +11.2 s, against +17–18 s in r12. The difference may come from the old primary never rejoining in a1/b1 (F-E6-7) or from run-to-run spread; this was **not isolated**.
- **b3's resume came one window later** ([+15, +45] rather than [0, +30]), with 32 `error` in [0, +30]. Its peak unacked (771) is the second highest. It still passed.
- **F-E6-7 recurred in 2 of 4 VM stops** (r4, r7 and now r13). It is a hard-power-off AOF fault, handled by the move-aside. It does not affect the pass line, but it cost ~40 min of run time and leaves ~413 MB per occurrence on VM 620's `/data`.

### 25.6 Findings → guide (r13)
- **F-E6-18: closed by OD-W7-63** (ring 120 s): 0 `AUDIO_REPLAY_LOST` in 4 of 4 runs, peak ring use ≤ 53 %.
- **F-E6-16: still fixed.** Durability timeouts only until +11.2 s.
- **F-E6-7: recurred ×2.** The open item is unchanged: an alert or `aof-load-truncated` handling for a zero-filled tail is the owner's call.
- **F-E6-19: not exercised** (no api pod on lab-cpu-2); still open.

### 25.7 Cleanup and deviations
- Per run: NetworkChaos deleted (0 left), test keys unlinked, recordings to 0 objects, AOF compacted, `/data-medisk` came up mounted after every reboot.
- **After the restore:** 56 keys of 8 r13 sessions that closed after their run's clean were unlinked at ~02:20Z (`e2d-keyclean.sh 1795912133-1795918284 --delete`). 2 sessions not closed or consultation-bound were kept by the tool.
- **Moved aside (rename only, not deleted):** `appendonlydir.bad-20261129T0107Z` and `-0144Z`, 413 MB each, on VM 620's `/data`. With the earlier two, there are now 4 dirs, ~2.7 GB, on the teardown list.
- PodNetworkChaos: 5 during the runs, back to the 3 old empty ones after the restore.
- **Deviation:** a1 and b1 each took ~36 min instead of ~13 min (F-E6-7 wait). Otherwise none.

### 25.8 Caveats (r13)
- 4 runs × ~265 sessions. The ring headroom (≥ 47 %) is measured at this load and this lag (300 ms, ~24 s before the stop). A longer lag or stop-to-switch time would use more.
- `ua` is sampled every 1 s, so a peak between samples can be up to ~12 frames higher.
- In a1 and b1 the old primary never rejoined during the run, so the "old primary rejoins" phase (late `short`, gauge back to 2) was exercised only in b2 and b3.

## Scripts and how to reproduce
- Deployment folder: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e6/README.md` (every script, steps, the r1-r13 run table, deviations).
- Entry script per run (pve-node1, as a systemd unit): `e6chain-r13.sh` (latest; `API12=51a61dbb38fd`), earlier `e6chain.sh`, `e6chain-r2.sh` ... `e6chain-r12.sh`; one case: `e6-case.sh <run> <podkill|vmstop|partition|rolling|vmstop-lag> [n] [dur] [kill-at] [hold]`.
- Verifier `e6-verify.py <probe.json>`; scorers `e6r9-score.py`, `e6r10-gap.py`, `e6r13-unacked.py`.
- Raw data: `E-6-raw/` (`e6.tgz` for r1-r3, `e6r4.tgz` ... `e6r13.tgz` and the analysis txt files).
