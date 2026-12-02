# E-13: Valkey Cluster readiness (OD-6) — lab, 2026-11-27

## 1. Summary
- **r10 on the F-E13-16 fix (§25 plan, §26 results; api sha-23032849): the api fix holds; the partition PASSES; the VM stop misses one bar by ~5 s.** The api's "Command timed out" stops 12.9–13.8 s after the failover (r9: 15+ min). Readiness held, no restart, 0 NOREPLICAS, 0 give-ups. Partition: failover 10.57 s; 0 of 250 107 acked lost; every shard acked in every window (longest gap 22 s); 0 split-brain XADDs (23 288 unreplicated bytes discarded, 0 acked). VM stop: 0 acked lost while held, failover at Ta+6.7 s, AOF repair 916 bytes. But the shard that lost one replica went ~65 s without acks, against the 60 s F-E13-15 allowance. New: D-16 (partition detector read the isolated node's view). Lab restored, local-lvm 86.15 %.
- **r9 on the fixed Cluster (§23 plan, §24 results; OD-W7-65: 3 primaries × 2 replicas, AOF repair): the Valkey fix holds, but the run FAILS on the api.** VM stop: 0 NOREPLICAS (r8: 5 643), 0 F-E13-14 failures, the AOF repair cut 904 bytes on the restarted replica and it rejoined without a crash loop (F-E13-12 fixed), failover 12.2 s, 0 acked missing while held. New blocking F-E13-16: after the node loss the api's Redis Cluster client kept timing out for 15+ min, so every partition-case session was refused and readiness said "Redis is unreachable" until a restart. 46/100 give-ups (an STT pod was also on the stopped VM, D-15). Lab restored, local-lvm 84.79 %.
- **r8, VM stop with the layout arranged (§21 plan, §22 results, api sha-be0f4f6b): FAIL on the bar, but 0 acked lost while held.** The healthy shard was acked through the stop (F-E13-11 fix holds). The other two shards had no replica after the stop and never resumed: `min-replicas-to-write 1` blocks even the promoted primary, and P crash-looped on a bad AOF tail (F-E13-12). 17 of 27 healthy-shard sessions gave up, because resume tickets and other tenant-wide keys hash to the replica-less shards (new F-E13-14). F-E13-13's mechanism: the audio-stream TTL refresh is a write, so those shards' acked audio expired 150–180 s after the stop. The boot gate held (F-E15-3 recurred: /data-medisk unmounted) and the disk was mounted with the user's word. Lab restored, local-lvm 86.72 %.
- **r7 on the F-E13-11 fix (§19 plan, §20 results, api sha-be0f4f6b): the partition PASSES and the fix works.** The two shards that kept their replica were acked in every 30 s window during the partition (r6c: 0 for 45 s); failover 18.4 s; 0 split-brain acked writes; 0 `AUDIO_REPLAY_LOST`. **F-E13-13 is explained:** the 12 empty streams were exactly the 12 give-up sessions on the isolated shard, whose audio keys were deleted whole after they ended, before the verifier ran (timing, not loss). The VM stop was skipped for placement, so the replica-less-shard case of F-E13-11 is still untested. local-lvm 86.75 % after the restore.
- **r6 real failover (§16 plan; §17 VM stop, §18 partition; 2026-11-29): partition PASSES, VM stop FAILS "acks resume".**
  - **Partition (§18, r6c, fresh Cluster):** failover 18.4 s; 0 of 214 171 acked lost; 0 split-brain acked writes (the isolated primary took 0 XADDs); acks resumed at T+73–78 s with no api restart; 0 `AUDIO_REPLAY_LOST`. 25 sessions gave up resuming in the stall (none of their frames acked).
  - **VM stop (§17, r6b):** failover 12.65 s, but acks stopped for all 100 sessions on all 3 shards and never resumed. One durability wait covers every shard (F-E13-11, also seen in the partition as a 45 s whole-pod stall), and the third shard's only replica, on the same VM, crash-looped on a bad AOF tail after the power-off (F-E13-12).
  - F-E13-13 (87 105 acked frames missing in r6b) was not reproduced in r6c. The new sampler shows live streams are not trimmed and that ended sessions' audio keys are removed whole: most likely a verifier-timing artefact, not proven.
  - F-E13-9: hostnames only in CLUSTER SLOTS in both cases; boot gate held. Lab restored.
- **F-E13-8 re-test (§15, api sha-afd5c5b0 = dev-2.3 `37242d1f5`): all 3 bring-ups pass the bar.** Each was a fresh Cluster with all 10 clients restarted right after the switch. Results: 0 × "binding store unavailable", 0 × 503, 20/20 handshakes, 0 acked lost (7 523 / 7 520 / 7 520), full api logs from container start.
  - The health-monitor half of F-E13-8 occurred on every bring-up ("Redis not reachable yet", `already connecting/connected`, ~10 s after start) and is fixed: 0 heartbeats skipped, against 48–240 on every pre-fix Cluster api pod.
  - The cache half (an ioredis `'error'` while ready; per the fix lane, the cause of the r3 stuck pod) did **not** occur: 0 "Redis error" lines. That half is fixed in code and tests but **not exercised in the lab**.
- **F-E13-5 still fixed (§14, §15.4):** a primary pod kill on the bring-up-3 api process gave 250 108 acked, 0 lost, 0 unacked, `topology` ≈ 2, then 0. On sha-af34805e (§14) two kills gave 250 115 / 250 112 and the same result.
- **First run, before the fixes (§2–§13):** control 0 of 250 115 lost; primary pod kill ×2 lost 0 acked but stalled every ack on the pod until an api restart (F-E13-5); live reshard of 1 000 slots clean.
- **Other results:**
  - a pod kill causes no Valkey failover (F-E13-6, back as master in 8.5–10.7 s);
  - a restarted node can advertise its old IP for itself (F-E13-9);
  - a fresh api sheds its first 1–2 sessions with 1013 AUDIO_WRITE_FAILED and they resume losslessly (F-E13-10, pre-existing).
- **Status:** done. The lab is restored to Sentinel, the settings are restored, and the Cluster, its PVCs and the test data are deleted. Not run: a VM stop / partition (real failover), more than one api pod, and forcing the cache-error start for F-E13-8 (a).

## 2. Pre-flight (read-only, before the unblock)
| Check | Result |
|---|---|
| Clients and their Redis config | Every Redis client takes `REDIS_MODE` / `REDIS_ENDPOINTS` / `REDIS_SENTINEL_*` from `hope-platform-config-d5h5gck2g5` (`sentinel`, three Sentinel seeds, name `hope`) and the password from `hope-secrets`. Clients: hope-api, hope-checkpoint-worker, hope-model-publisher, hope-stt, hope-stt-batch-temporal, hope-stt-worker (0 replicas), hope-guardrail, hope-harness-worker, hope-nlp, hope-text, hope-tts, hope-vllm-asr-gpu0/1 |
| Valkey ACL users | `default` only; Secret `hope-valkey-auth` keys `default`, `sentinel` |
| TS cluster support | `packages/applications/src/services/baseServices/redis/connection/redis-connection-spec.ts` (modes standalone / sentinel / cluster); `redis-client.factory.ts:219` `installSameSlotGuard(new Redis.Cluster(...))` |
| Python cluster support | `packages/py-env/src/hope_env/redis_connection.py:445` `AsyncRedisCluster` (async roles); `:462` the sync `broker` role refuses cluster mode |
| STT startup (deployed sha-da09747b) | `apps/stt/src/stt/main.py:246` → `configure_broker()` → `create_sync_redis(..., "broker")`: STT could not start on a Cluster (F-E13-1) |

## 3. Unblock and preparation
- **OD-W7-57:**
  - The F-E13-1 fix is merged on dev-2.3 as `6eb47b02e`: the STT web app installs a Dramatiq `StubBroker` under `REDIS_MODE=cluster`. The Dramatiq worker still refuses cluster mode, so batch ran on Temporal.
  - vLLM stays on Sentinel and was not restarted (F-E13-4).
- **Build:**
  - Pipeline 1789 = cicd `fbd119200` = dev-2.3 `6eb47b02e`, synced by job 36025 (pipeline 1790). Tag `sha-fbd11920`: api `sha256:8541d894311d…`, stt-ml-runtime `sha256:f10729ccb43b…`.
  - Rolled out 10:13:20–10:18:09Z by `deploy-build.sh`, KEEP = every other image. stt-batch-temporal stayed on its image (0839e265); its `temporal_batch_worker` already installs a StubBroker.
- **Disk:**
  - local-lvm went 85.13 % → 86.79 % (stt image pulls, plus runner VM 411 at 60.28 → 70.19 % from pipeline 1789).
  - VM 411 trim #3 (the user's own word): fstrim 84.9 GiB; vm-411-disk-1 70.19 → 47.88 %; local-lvm 86.84 → 83.59 %.
- **Tooling** (lab repo `deployment/k8s/overlays/lab-multinode/w7/e13/`, commits 25f1aae, e07bf22, 091ebd8, 2fb573a):
  - `e13-updown.sh` (F-E13-2, targeted apply):
    - `up` saves the platform ConfigMap, applies only `valkey-cluster/valkey-cluster.yaml`, waits for 6 Ready pods and `cluster_state:ok`, patches `REDIS_MODE=cluster` plus 6 seeds, and restarts the 10 clients.
    - `down` reverses this and deletes the Cluster objects and PVCs.
  - `e13-verify.py` (F-E13-3): acked-frame verifier. Each read is routed to the slot-owning primary.
  - `e13-keyclean.py`: test-key deletion. Same rule as e2d: closed, consultation-free sessions in the run window, routed per primary.
  - `e13-case.sh` and `e13-watch.sh`: the case driver and the 1 s watcher.
  - `e13chain.sh` and `e13chain-r2.sh`: chains with an EXIT-trap restore.
  - `e13-silo-clean.sh`: deletes the run's recordings.
  - `e13-analyse.py`: summarises the run dirs.
- **User approval in the L-LAB session:** "Yes, run E-13". It covered:
  - Cluster deploy (6 × 2Gi PVC);
  - the client switch and restarts;
  - the settings changes;
  - primary kills ×5 and a reshard;
  - deletion of the Cluster, its PVCs and the test data.

## 4. Setup
| Item | Value |
|---|---|
| Valkey Cluster | `valkey/valkey:9.1.3`, 3 primaries + 3 replicas, `cluster-node-timeout 5000`, `cluster-require-full-coverage yes`, `min-replicas-to-write 1`, AOF everysec, maxmemory 768mb, PVC 2Gi local-strict, hostname announce. Placement: primaries -0 lab-cpu-2, -1 lab-cpu-3, -2 lab-cpu-1; replicas -3 (of -2) lab-cpu-4, -4 (of -0) lab-cpu-1, -5 (of -1) lab-cpu-2. Slots 0-5460 / 5461-10922 / 10923-16383 |
| Clients switched | hope-api, checkpoint-worker, model-publisher, stt (2 pods, synthetic ASR), stt-batch-temporal, guardrail, harness-worker, nlp, text, tts. vLLM gpu0/1 stayed on Sentinel; the Sentinel set stayed up |
| Settings | `stt.batch.engine` dramatiq (v32) → temporal (v33); `stt.streaming.audioTrimIntervalS` 30 (v26) → 0 (v27, so the verifier sees every entry); entitlement unchanged (100 < plan default 150). Durability level `replica` (WAITAOF 1 1, unchanged) |
| hope-api | 1 pod, sha-fbd11920 |
| Load | `e4-probe-r4.mjs` on lab-load: n synthetic STT sessions, 450 ms stagger, 200 s of audio, 120 s hold. Fault at +90 s after the probe start |
| Fault | podkill = `kubectl delete pod --grace-period=0 --force` on one primary; reshard = `valkey-cli --cluster reshard` of 1 000 slots from one primary to another, live, `--cluster-pipeline 10` |

## 5. Procedure (reproducible)
1. `e13chain.sh` (on pve-node1, as systemd unit `e13chain`):
   - trim the lab disks; check the local-lvm gate (< 86.5 %);
   - log the SILO prefixes (both 0 objects before E-13);
   - apply the settings;
   - run `e13-updown.sh up`;
   - gate: 0 pods not ready, `cluster_state:ok`, 3 masters, 3 connected replicas.
2. For each case, `e13-case.sh <run> <case> n 200 90 120`:
   - start the watcher and the probe; apply the fault at +90 s;
   - verify while the sessions hold;
   - collect the probe output, Valkey / api / stt logs, the watch log and Prometheus metrics;
   - run the cluster check.
   - The chain then deletes the run's test keys (`e13-keyclean.sh <window> --delete`) and recordings (`e13-silo-clean.sh`).
3. `e13chain-r2.sh` (unit `e13chain2`) for the reproduction and the reshard, with an api restart after each case. Its EXIT trap runs the restore:
   - `e13-updown.sh down`;
   - settings dramatiq / 30;
   - `e14-check.sh`.
4. `python3 e13-analyse.py <run dirs>`.

## 6. Timeline (UTC, 2026-11-27)
| Time | Event |
|---|---|
| 10:13:20–10:18:09 | Rollout sha-fbd11920 (api + stt) |
| 11:24:10–11:25:28 | VM 411 trim #3 |
| 11:25:49 | E-13 chain start; settings temporal / trim 0 at 11:26:04 |
| 11:26:07–11:26:40 | Cluster applied, 6/6 Ready, create Job: all 16 384 slots covered |
| 11:26:48–11:31:05 | ConfigMap → cluster; 10 clients restarted, all rolled out; 0 container restarts; both STT pods log `stt.broker.skipped` (`redis_mode_cluster`) |
| 11:32:31 | e13-1 control start (n100) |
| 11:39:28 | e13-1 done |
| 11:40:06 | e13-2 podkill start |
| 11:41:43.8 | Kill hope-valkey-cluster-0 (primary of 0-5460, lab-cpu-2) |
| 11:41:52.1 | New -0 pod: AOF loaded (1.61 s), ready, same node id; replica -4 full resync (replication id mismatch) |
| 11:41:54 | -0 `Cluster state changed: ok`; the other 5 nodes stayed `ok` throughout; replica -4 never promoted |
| 11:41:50–11:45:50 | api: 1 629 "Error forwarding audio frame" (11:41:50 only), "ack lag high" for every session every 30 s, "Resume skips audio this pod never wrote" 11:42:50–11:44, shedding waves 11:41:40–50 and 11:45:20–50 |
| 11:44:36 | Manual verify of e13-2 (while the sessions held) |
| 11:54:18 | e13-2 done (its own wait loop ran ~11 min, see deviation D-3) |
| 11:54:37 | e13-3 started; 11:55:22 **stopped by the operator**: `topology` still rising (41 in 2 min) with acks not advancing, so case 3 would only re-measure the stuck state |
| 11:55:38–11:56:13 | hope-api rollout restart |
| 11:57:00–11:58:40 | e13-4 control after the api restart (n20 × 60 s): clean |
| 12:00:12 | Chain r2 start |
| 12:00:31 / 12:02:08.3 | e13-5 podkill start / kill hope-valkey-cluster-1 (lab-cpu-3) |
| 12:02:20.5 | -1 back as master, `cluster_state:ok` (9.95 s after the kill); no failover |
| 12:08:34 | e13-5 done; then keys and recordings deleted, api restarted |
| 12:10:10 / 12:11:47.3 | e13-6 reshard start / reshard 1 000 slots -2 → -0 |
| 12:12:09.5 | Reshard done (22.3 s), `--cluster check` OK, all slots covered |
| 12:17:15 | e13-6 done |
| 12:18:28–12:23:34 | Restore: ConfigMap → sentinel, 10 clients restarted, Cluster objects + 6 PVCs deleted (0 left), dramatiq (v34), trim 30 (v28), health check, trim |

## 7. Results
### 7.1 Per case
| Case | n × audio | Fault | Acked | Acked lost | Unacked at end | Resumes | Closes | Probe errors | Unmet waits (reason) | xadd p99 | Wait p99 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| e13-1 control | 100 × 200 s | none | 250 115 | **0** | 0 | 2 | 1013 ×2 | 0 | 0 | 41 ms | 1.38 s |
| e13-2 podkill -0 | 100 × 200 s | primary pod kill | 94 596 (verified at +271 s) | **0** | **155 519** | 3 195 | 4504 ×2 154, 1013 ×1 046, 4409 ×3 | 158 | topology 3 226, reconnected 4 | 187 ms | 0.94 s |
| e13-4 control after api restart | 20 × 60 s | none | 15 021 | **0** | 0 | 1 | 1013 ×1 | 0 | 0 | 4.5 ms | 1.36 s |
| e13-5 podkill -1 | 100 × 200 s | primary pod kill | 94 392 | **0** | **155 723** | 3 217 | 4504 ×2 181, 1013 ×1 038, 4409 ×9 | 106 | topology 3 199, reconnected 4 | 135 ms | 0.93 s |
| e13-6 reshard | 100 × 200 s | 1 000 slots -2 → -0, live | 250 109 | **0** | 0 | 1 | 1013 ×1 | 0 | 0 | 43 ms | 1.28 s |

- Verified reads per owner: e13-1 36/33/31; e13-2 32/34/34; e13-5 31/40/29; e13-6 46/20/34 (after the reshard -0 owns the moved slots).
- `stt_gateway_audio_resume_unwritten_seqs_total` was ~48 100 (e13-2) and ~46 900 (e13-5). These are resumes that skipped seqs the pod never wrote: client-side gaps (`gaps` 118 244 / 117 622 in the verifier), not acked loss.
- e13-3 was stopped by the operator, so no result.

### 7.2 Redis error lines in the service logs (pattern counts over the case window)
| Case | api | stt |
|---|---|---|
| e13-1, e13-4, e13-6 | 0 | 0 |
| e13-2 | NOREPLICAS 337 (338 matching lines) | NOREPLICAS 39 |
| e13-5 | MOVED 415, CLUSTERDOWN 171, NOREPLICAS 359 (1 432) | NOREPLICAS 27 |

CROSSSLOT, TRYAGAIN and READONLY were 0 in every case.

### 7.3 Pod kill: Cluster behaviour
| | e13-2 (-0) | e13-5 (-1) |
|---|---|---|
| Killed pod back as master, `cluster_state:ok` | +10.4 s (watch) | +9.95 s (case loop) / +8.5 s (watch) |
| Watcher, killed pod | NA from +1.8 s, own state `fail` +7.0…+10.4 s | NA +1.4 s, `fail` +5.5…+8.5 s |
| Other 5 nodes | `ok` throughout | `ok` throughout |
| Replica promoted | no | no |
| Replica resync | full (replication id mismatch) | (not captured) |
| api `/health/ready` | 200 ×654, no non-200 | 200 ×473 |

### 7.4 Gateway after the kill (e13-2, api logs, 11:41:40–11:46)
| Message | Count |
|---|---|
| Error forwarding audio frame (all at 11:41:50) | 1 629 |
| Audio ack lag is high (~100 every 30 s until the end) | 790 |
| Resume skips audio this pod never wrote | 539 |
| Failed to setex key (Command timed out) | 231 |
| Shedding (AUDIO_WRITE_FAILED) / (AUDIO_BACKPRESSURE) | 149 / 55 |
| Redis connection closed | 147 |
| XREADGROUP error, retrying | 88 |

Unmet `topology` over the 2 min after each kill case: e13-3 window 41, e13-5 680. Both were **0 after the api restart**.

### 7.5 Reshard
- 1 000 slots moved in 22.3 s; `--cluster check` OK; 0 MOVED / ASK / TRYAGAIN lines in api or stt.
- All 100 sessions finished; 0 unacked; 0 lost; 3 duplicates.

## 8. Analysis
- **The stall is in the gateway, not the Cluster.**
  - The Cluster was `ok` on 5 of 6 nodes the whole time, and the killed shard was back in ≤ 10.4 s.
  - The gateway's Cluster durability wait (`packages/applications/src/services/stt/streaming/streamingAudioBridge.service.ts` `waitForAudioDurability` → `clusterDurabilityTargets`) returns `topology` when a node key in a writer's `slots[]` (`host:port`) has no match among the durability client's `nodes('master')`.
  - After the restart the primary has a new pod IP. The match then failed on every interval (~6.7/s) for the rest of the run. No met wait means no ack advances for any session on the pod: the shard is irrelevant, because one wait covers every primary.
  - A fresh api process (new clients) cleared it at once (e13-4: 0 unmet).
  - Which of the two clients keeps the stale address was **not established**. Neither sets `slotsRefreshInterval` or `natMap` (`redis-client.factory.ts:203-211`). The fix lane must reproduce it in a test.
- **No acked audio was lost** in any case.
  - With WAITAOF 1 1 the restarted primary reloaded its own fsynced AOF, so its replica's full resync from it dropped nothing that had been acked.
  - The unacked audio was replayed by the clients while it was still held; seqs the client no longer held are client-side gaps, counted by `resume_unwritten_seqs`.
- **No failover on pod kill.** The StatefulSet recreated the pod (same PVC, same node id in `nodes.conf`) faster than the Cluster declared it failed (node-timeout 5 s plus majority agreement). So a pod kill on k3s is a ~8–10 s outage of one shard, not a promotion. A failover needs the node to stay away (a VM stop or a partition), which E-13 did not run.
- **NOREPLICAS:** while the replica did its full resync, `min-replicas-to-write 1` refused writes on that shard (api 337 / 359, stt 39 / 27 lines). This is expected and bounded by the resync time.
- **e13-5 only:** 415 MOVED and 171 CLUSTERDOWN api lines (e13-2 had none). The cause was not analysed.

## 9. Findings
| ID | Finding | Fix / lesson |
|---|---|---|
| F-E13-1 | (fixed, `6eb47b02e`) hope-stt configured the Dramatiq broker at startup and the broker role refuses cluster mode | Verified: `stt.broker.skipped reason=redis_mode_cluster`, 0 restarts. The Dramatiq worker still refuses cluster mode; batch must run on Temporal |
| F-E13-2 | `hope-m-valkey-cluster` re-applies the whole overlay | Targeted apply `e13-updown.sh` worked: up 5 min, down 5 min, 0 objects left |
| F-E13-3 | The verifier must be cluster-aware | Done. Piped `valkey-cli -c` is NOT enough (it read ~40 % of streams as empty and keyclean deleted nothing); route each command to the slot owner |
| F-E13-4 | vLLM reads the Redis config | Left on Sentinel (OD-W7-57); the two topologies ran side by side without issue |
| **F-E13-5** | **(fixed in `98e9c01d0`, verified §14) Was a BLOCKER (code, apps/api + applications).** After a Cluster primary pod restart with a new IP, `waitForAudioDurability` returns `topology` on every interval until hope-api restarts, so no session on that pod is acked again (155 519 / 155 723 frames unacked; 0 acked lost). Reproduced on two shards | Rebuild the durability targets from the live topology (refresh the slots, or match by node id or announced hostname instead of `ip:port`) and fall back per node, not all-or-nothing. Add a test where a primary returns on a new address. Alert on `stt_gateway_audio_ack_durability_unmet_total{reason="topology"}` sustained > 30 s. Production lesson: on a Cluster today, any primary restart needs an api restart |
| F-E13-6 | A primary pod kill on k3s does not fail over: the pod is back as master in 8.5–10.4 s with its own AOF; the replica full-resyncs | A real failover test needs a VM stop or a partition (not run). Size the alerting and preflight for a ~10 s single-shard outage on pod restart |
| F-E13-7 | One durability wait covers every primary, so one shard's trouble stops acks pod-wide | With the F-E13-5 refresh fix the window is about one interval (§14), so it is no longer a blocker; per-primary waits remain an improvement |
| **F-E13-8** | **(fixed in `37242d1f5`, §15: half (b) verified in the lab, half (a) not exercised)** A hope-api pod that started at 13:06:03Z, 11 s after the Cluster pods were Ready and the ConfigMap was switched, never reached the store. For 30 min: WS handshake "deferred — session binding store unavailable" (1013) on 100/100 sessions in every case, 1 288 × 503 "Stream session store is unavailable", setex "Command timed out", 0 frames acked, while the Cluster accepted writes. One api restart cleared it. The same switch timing worked in the first run, so this is a race | Make the api's Cluster clients recover from a failed or stale start (refresh, or reconnect on timeouts) and gate readiness on the store; add a bring-up test. Production lesson: after switching to a Cluster, verify a session works and restart hope-api if it does not |
| F-E13-9 | After the r3-2 kill, hope-valkey-cluster-0's own CLUSTER NODES entry (`myself`) still showed its OLD IP 10.42.6.92 while the pod was on 10.42.6.96 | A stale address can come from the node itself, not only from a client cache. Relevant to F-E13-5 / F-E13-8: matching by announced hostname is safer than by IP |
| F-E13-10 | (pre-existing, seen on every image tested) On a fresh hope-api the first 1–2 STT sessions are shed ~0.23 s after open: `Shedding an STT socket` reason AUDIO_WRITE_FAILED with inFlightBytes 0 / ackedSeq 0, then `Audio writer reconnected with unconfirmed audio`. The writer's first connect appears to be counted as a reconnect | Harmless here (the client resumes, 0 lost), but it is a 1013 that the bar for a fresh pod has to allow. Fix: do not treat the writer's first `ready` as a reconnect. Seen with Cluster mode, not checked on Sentinel |

## 10. Cleanup
| Item | Result |
|---|---|
| Test keys | 574 (e13-1, deleted by hand after the keyclean fix), 553 (e13-2), 515 (e13-3 + e13-4), 587 (e13-5, 565 MB), 651 (e13-6, 792 MB): all unlinked; then the whole Cluster was deleted |
| Recordings (SILO `hope-recordings-arcaai/2026/11/27/`) | 1.8 GiB / 1 086 objects (e13-1), 988 MiB / 1 167 (e13-2), 239 MiB / 592 (e13-3+4), 993 MiB / 1 154 (e13-5), 1.8 GiB / 1 099 (e13-6): all deleted, 0 left; `hope-audio/2026/11/27/` 0 throughout |
| Cluster | Job, StatefulSet, PDB, Service `hope-valkey-cluster-hl`, ConfigMap `hope-valkey-cluster-conf`, PVC data-hope-valkey-cluster-0..5 deleted; 0 objects, 0 PVCs |
| Platform ConfigMap | REDIS_MODE sentinel, the 3 Sentinel seeds, name `hope`, username `sentinel` (restored from the saved copy) |
| Settings | stt.batch.engine dramatiq (v34), audioTrimIntervalS 30 (v28) |
| Health check 12:23Z | pg 3/3 sync_standbys 2, Vault 3 unsealed / 1 leader / raft spread 0, SILO 4/4, Valkey 2 replicas, nodes ready; 1 pod not ready at the check, 0 when rechecked |
| Disk | local-lvm 83.86 % after the final trim |

## 11. Deviations
- D-1: Verifier r1 (piped `valkey-cli -c`) misread e13-1: 40 empty streams, 100 055 "missing". Re-verified at 11:44Z on the still-present streams with r2: 0 missing, 0 empty. e13-2 onwards used r2.
- D-2: Keyclean r1 deleted nothing for e13-1 (its qualify step failed on too few replies). r2 deleted the 574 keys by hand.
- D-3: The e13-2 case loop waited for a replica promotion that never came (~11 min), so its own verify ran after the sessions closed (`verify.json` = 0 present). The manual `verify-manual.json` at +271 s is the result. The loop was fixed for later cases (it now ends on "no-failover"), and the case script was swapped by `mv` so the running copy was not touched.
- D-4: The plan was podkill ×5. Only 2 ran (e13-2, e13-5); e13-3 was stopped after F-E13-5 was clear, as further kills would have measured the stuck state. e13-4 (a short control after the api restart) and the api restarts in r2 were added.
- D-5: The first two deploy attempts did not run (the script was not executable; then a proxmox-mcp-plus container restart). The deploy then ran as a detached unit.
- D-6: The watcher's CLUSTER NODES lines ("N") were not written. Node flags come from the case's `failover.log` and the per-pod role/state lines.

## 12. Raw data
- `E-13-raw/e13.tgz` (sha256 2dcc0104…, 3.0 MB) contains:
  - every run dir (events, failover, probe, verify, manual / r2 verify, watch, metrics, Valkey / api / stt logs);
  - `e13-chain.log`, `chain.out`, `chain2.out`, `deploy.out`;
  - `api-before-restart.log.gz` (hope-api, 20 min before the 11:55Z restart).
- `E-13-raw/e13-analysis.txt`: `e13-analyse.py` output.
- Secret scan: only env var names in a warning, no values.
- Lab-side copies stay in pve-node1 `/root/e13/` and lab-srv-1 `/root/e13/`.

## 13. Caveats
- One api pod, two STT pods, synthetic ASR, 100 sessions. A real failover (VM stop, partition) and a multi-api-pod setup were not run.
- The F-E13-5 root cause (which client keeps the stale address) is a hypothesis.
- Session-create latency during the kill was not captured. The probe's start latency field read 0 in this probe version.
- The `met` count query (`stt_gateway_audio_ack_durability_wait_seconds_count{outcome="met"}`) returned 0 even in clean runs, so the label is probably wrong. Recovery is shown by the unmet counters and by 0 unacked, not by that query.
- e13-5's MOVED / CLUSTERDOWN lines were counted, not analysed.

## 14. Re-test of the F-E13-5 fix (2026-11-27 13:04–14:03Z)
### 14.1 Setup and approvals
- Fix: dev-2.3 `98e9c01d0`. On a `topology` miss the durability wait calls `refreshSlotsCache` on the durability Cluster client and on every writer, and retries on the next interval. Cause per the fix lane: ioredis 6.0.0 has no default `slotsRefreshInterval`, and the durability client sends nothing while its view is stale, so it never refreshed.
- Build: pipeline 1792, api only, sync job 36137. Tag `sha-af34805e`, api `sha256:6cad567dce31…`. Rolled out by `deploy-build.sh` (unit e13deploy2), KEEP = every other image.
- Disk:
  - At the deploy: local-lvm 86.12 % before, 84.32 % after; runner VM 411 47.88 → 63.16 %.
  - During the client switch: lab node image pulls took local-lvm to 86.63 %. An image prune and fstrim on 620–623 brought it to 86.17 % before the first case gate.
  - After the restore it was 86.81 %; the same cleanup brought it to 84.60 %.
- The user's own word in the L-LAB session: "Yes, re-test the fix" (same procedure and cleanup as E-13).
- Same Cluster, settings and probe as §4: temporal (v35), trim 0 (v29), 100 sessions × 200 s, kill at +90 s.
- Lab repo: `e13chain-r3.sh` (f23a2d3), `e13chain-r4.sh`.

### 14.2 Timeline (UTC)
| Time | Event |
|---|---|
| 13:04:27 | api sha-af34805e rolled out |
| 13:04:55–13:11:20 | Chain r3: settings, Cluster up (6/6 Ready 13:05:52), ConfigMap → cluster, 10 clients restarted (api pod start 13:06:03) |
| 13:12:35–13:35 | e13r3-1 control, e13r3-2 podkill -0, e13r3-3 podkill -1: **all invalid** (F-E13-8, 0 acked) |
| 13:35:2x | Chain r3 stopped by the operator before its restore |
| 13:36:09–13:36:44 | hope-api rollout restart (on the Cluster) |
| 13:39–13:41 | e13r3-4 control after the api restart (n20 × 60 s): clean |
| ~13:42 | r3 test data deleted (946 keys of 223 sessions, 140 recordings); chain r4 started (no api restart from here on) |
| 13:44:35 / 13:44:48 | e13r3-5: kill hope-valkey-cluster-0 / back as master, `cluster_state:ok` after 10.37 s |
| 13:52:11 / 13:52:24 | e13r3-6: kill hope-valkey-cluster-1 / back as master after 10.65 s |
| 13:57:47–14:02:49 | Restore: ConfigMap → sentinel, clients restarted, Cluster + 6 PVCs deleted (0 left), dramatiq (v36), trim 30 (v30), health check |

### 14.3 Results
| Case | Fault | Acked | Acked lost | Unacked at end | Resumes | Closes | Probe errors | Unmet over the run (reason) | Unmet, last 2 min after the case |
|---|---|---|---|---|---|---|---|---|---|
| e13r3-1/2/3 | none / podkill -0 / podkill -1 | 0 | n/a | 100 each | 0 | 1013 ×100 each | 200 (r3-1) | none recorded | INVALID (F-E13-8) |
| e13r3-4 control after api restart | none | 15 024 | **0** | 0 | 1 | 1013 ×1 | 0 | 0 | — |
| **e13r3-5** | podkill -0 | **250 115** | **0** | **0** | 123 | 1013 ×141, 4409 ×1 | 21 | topology 2.1, reconnected 4.1, error 1.1 | 0 |
| **e13r3-6** | podkill -1 | **250 112** | **0** | **0** | 148 | 1013 ×132, 4409 ×16 | 27 | topology 2.1, reconnected 4.1, error 6.2 | 0 |

- Compare the first run (same fault, old build): `topology` 3 226 / 3 199, 155 519 / 155 723 frames unacked, 2 154 / 2 181 × 4504 closes. Now: 0 × 4504, `topology` ≈ 2 per kill (the interval length was not measured), and acks resumed by themselves.
- Duplicates: 2 464 / 2 558 (resume replays, expected); 0 gaps.
- `resume_unwritten_seqs`: 0 (r3-5) and ~155 (r3-6).
- Redis error lines (api / stt): r3-5 MOVED 320, NOREPLICAS 207 / NOREPLICAS 30; r3-6 MOVED 289, NOREPLICAS 330 / NOREPLICAS 126. CROSSSLOT, CLUSTERDOWN and TRYAGAIN were 0.
- api "Request failed" during the kill windows: r3-5 283 lines, r3-6 163 lines (HTTP 503s on the session routes while the shard was out; clients retried).
- Watcher, killed pod: -0 NA at +2.4 s, `fail` +6.9…+9.9 s; -1 NA +1.3 s, `fail` +2.3…+6.3 s. The other nodes stayed `ok`, and neither replica was promoted (F-E13-6 again). api `/health/ready` was 200 throughout (416 / 414 samples).
- Refresh storm: none. Topology misses stopped after about one interval. The 426 / 312 api lines that match "refresh" are the session ticket-refresh route, not slot refreshes.

### 14.4 Cleanup
| Item | Result |
|---|---|
| Test keys | 946 (r3-1..4, 223 sessions), 662 (r3-5), 673 (r3-6): unlinked; then the Cluster was deleted |
| Recordings | 140 objects / 108 MiB (r3-1..4), 1 037 / 1.8 GiB (r3-5), 1 059 / 1.8 GiB (r3-6): deleted, 0 left. SILO day prefixes were 0 before r3 |
| Cluster | All objects and PVC data-hope-valkey-cluster-0..5 deleted; 0 left |
| ConfigMap / settings | REDIS_MODE sentinel; stt.batch.engine dramatiq (v36); audioTrimIntervalS 30 (v30) |
| Health check 14:02Z | pg 3/3, Vault 3 unsealed / raft spread 0, SILO 4/4, Valkey 2 replicas; 1 pod not ready at the check, 0 at the recheck |
| Disk | local-lvm 84.60 % after the lab-node image prune and trim |

### 14.5 Deviations and caveats
- R-1: r3's three cases are invalid (F-E13-8). The chain was killed before its restore, the api was restarted once, and r4 then ran the two kills on that api process with no restart in between, as the bar requires.
- R-2: local-lvm passed 86.5 % twice, from image pulls after client restarts. An unused-image prune plus fstrim on 620–623 brought it back each time. No case started above the gate.
- R-3: The "met waits" count query still returns 0 (wrong label, §13). "Acks resumed" is shown by 0 unacked at the end and by 0 unmet in the 2 min after each case.
- Not run: a VM stop or partition (real failover), more than one api pod, and a bring-up re-test for F-E13-8.

### 14.6 Raw data
- `E-13-raw/e13r3.tgz` (sha256 cbdbd072…, 1.2 MB) contains:
  - run dirs e13r3-1..6;
  - `e13r3-chain.log`, `chain3.out`, `chain4.out`, `deploy2.out`.
- `E-13-raw/e13r3-analysis.txt`.
- Secret scan clean.

## 15. Re-test of the F-E13-8 fix: bring-up race ×3 (2026-11-27 14:47–15:46Z)
### 15.1 Setup and approvals
- Fix: dev-2.3 `37242d1f5`, which includes the F-E13-5 fix `98e9c01d0`. It has two parts:
  - (a) `RedisCacheService` no longer latches `connected=false` on an ioredis `'error'` while the client stays ready;
  - (b) `ServiceHealthMonitoringService` keeps its client after a failed first connect instead of nulling it.
- Build: pipeline 1793, api only (build-api 173 s), sync job 36193. Tag `sha-afd5c5b0`, api `sha256:a84ba31efc8a…`. Rolled out 14:47:19–14:49:25Z by `deploy-build.sh` (unit e13deploy3), KEEP = every other image. Lab pin: lab repo `aa8bce8`.
- Approvals: the user's own word in the L-LAB session, "Yes, trim and re-test". It covered:
  - VM 411 trim #4;
  - deploying the api;
  - Cluster up and client switch, with the api starting right after the switch, ×3;
  - a 20-session control and one primary pod kill;
  - restoring Sentinel and deleting the Cluster, PVCs and test data.
- VM 411 trim #4, 14:23:50–14:24:46Z: builder cache 0 B, images 4.94 GB, fstrim 64.3 GiB; vm-411-disk-1 63.16 → 46.67 %; local-lvm 84.63 → 82.22 %.
- Chain: `e13chain-r5.sh` (lab repo d7ac08d, cc996be, 02941f6; sha256 on the host 71fa01ed…). Each bring-up:
  1. Fresh Cluster: apply, 6/6 Ready, create Job, all 16 384 slots covered.
  2. ConfigMap → cluster.
  3. All 10 clients restarted at once.
  4. Readiness gate.
  5. Probe n20 × 30 s (kill none) on that api process.
  6. Delete test keys and recordings.
  7. Full down (ConfigMap restore, clients restarted, Cluster and PVCs deleted).
- After bring-up 3, on the same api process: control n20 × 60 s, then podkill hope-valkey-cluster-0 with n100 × 200 s, kill at +90 s.
- Settings during the run: temporal (v37/v39), trim 0 (v31/v33). Probe, Cluster and verifier as in §4.
- **Full api logs from container start** (new): one `kubectl logs -f --timestamps` follower per api pod (unit `e13apilog-<pod>` on VM 610).
  - It started as soon as each new pod existed and survives log rotation.
  - Coverage check: every log's first line is within 1 s of the api container's `startedAt`, e.g. 14:53:22.998Z vs 14:53:22Z. The r3 logs started 4 min after the pod.
- Bar per bring-up (from the orchestrator): 0 × "binding store unavailable", 0 × "Stream session store is unavailable" (503), all handshakes succeed, 0 acked lost. Also record any "Redis error" / "Redis not reachable yet" line from pod start, and whether the cache then served.

### 15.2 Timeline (UTC)
| Time | Event |
|---|---|
| 14:47:44 | api sha-afd5c5b0 rolled out (pod 69b7456974-4t94t, Sentinel) |
| 14:52:05 | Chain r5a start: settings temporal / trim 0 |
| 14:53:09 / 14:53:21 | Bring-up 1: Cluster 6/6 Ready / ConfigMap → cluster, 10 clients restarted; api pod 7464d76f49-2m8m6 container start 14:53:22 |
| 14:53:32.569 | Bring-up 1 api: "Redis not reachable yet for health monitoring" (error "Redis is already connecting/connected") |
| 14:56–14:57 | local-lvm 86.62–86.72 % (image pulls, new PVCs); operator image prune + fstrim on 620–623 → 85.43 % |
| 14:58:36–15:00:53 | e13b-1-bringup (n20 × 30 s), cleanup |
| 15:00:53–15:05:20 | Full down 1 (0 objects, 0 PVC left) |
| 15:05:41–15:06:10 | local-lvm 86.71 % after the chain's trim → chain held before bring-up 2 and ran its restore (dramatiq v38, trim 30 v32, check green) |
| 15:07:23 | Chain r5b (START=2, disk gate now retries prune + fstrim 3 × 90 s) |
| 15:08:37 / 15:08:48 | Bring-up 2: 6/6 Ready / switch; api 64bcfdcf76-vkqbx container start 15:08:49; "not reachable yet" 15:08:58.999 |
| 15:14:16–15:16:29 | e13b-2-bringup, cleanup |
| 15:16:29–15:20:27 | Full down 2 |
| 15:18:18 | local-lvm 87.51 % → operator prune + fstrim → 85.73 %; from 15:19 a watcher did prune + fstrim at ≥ 87 % (15:25:05 87.10 → 85.75; 15:42:49 87.07 → 86.04) |
| 15:21:13 / 15:21:22 | Bring-up 3: 6/6 Ready / switch; api 64b466dd4d-xfdng container start 15:21:24; "not reachable yet" 15:21:35.295 |
| 15:25:32–15:27:50 | e13b-3-bringup, cleanup |
| 15:27:50–15:30:53 | e13b-4-control (n20 × 60 s, same api process), cleanup |
| 15:32:40 / 15:32:53 | e13b-5-podkill: kill hope-valkey-cluster-0 / back as master, `cluster_state:ok` after 10.26 s (no failover) |
| 15:38:18–15:43:20 | E13B-DONE; restore: ConfigMap → sentinel, clients restarted, Cluster + 6 PVCs deleted (0 left), dramatiq (v40), trim 30 (v34), health check; local-lvm 85.18 % |

### 15.3 Results: bring-ups
| Run | api pod (container start) | "Redis not reachable yet" (health) | "Redis error" | binding store unavailable | 503 store unavailable | Timed out / cache errors | Heartbeat skipped | Sessions / handshakes OK | Acked | Acked lost | Unacked end | Closes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| e13b-1-bringup | 7464d76f49-2m8m6 (14:53:22) | 1 (+10.6 s) | 0 | **0** | **0** | 0 / 0 | 0 | 20 / 20 | 7 523 | **0** | 0 | 1013 ×1 (F-E13-10) |
| e13b-2-bringup | 64bcfdcf76-vkqbx (15:08:49) | 1 (+9.6 s) | 0 | **0** | **0** | 0 / 0 | 0 | 20 / 20 | 7 520 | **0** | 0 | 1013 ×2 (F-E13-10) |
| e13b-3-bringup | 64b466dd4d-xfdng (15:21:24) | 1 (+10.5 s) | 0 | **0** | **0** | 0 / 0 | 0 | 20 / 20 | 7 520 | **0** | 0 | 1013 ×1 (F-E13-10) |
| e13b-4-control | same as bring-up 3 | — | 0 | 0 | 0 | 0 / 0 | 0 | 20 / 20 | 15 023 | **0** | 0 | none |

- Every bring-up passes the bar.
- Handshakes: every session opened and reached ready (`readyCount` ≥ 1), and all 20 sessions finished.
- The 1013 closes are not the binding store.
  - Each is the gateway shedding the first session(s) on a fresh api, ~0.23 s after open: `"Shedding an STT socket — audio writes backed up" reason AUDIO_WRITE_FAILED inFlightBytes 0 ackedSeq 0`, followed by `"Audio writer reconnected with unconfirmed audio" sessions 1`. The client resumed (resumes 1 / 2 / 1) and lost nothing.
  - On the warm api (e13b-4-control) there were 0 closes.
  - The same lines appear on the pre-fix images (first run e13-1-none, r3-4), so this is not a regression (F-E13-10).
- Other per-run metrics:
  - `durability_unmet` 0 for every reason; `resume_unwritten_seqs` 0.
  - xadd p99 4.97–8.71 ms; durability-wait p99 1.16–1.44 s.
  - api `/health/ready` 200 on every sample (109–145).
  - 0 CROSSSLOT / MOVED / CLUSTERDOWN / TRYAGAIN / NOREPLICAS / READONLY lines in the api and stt logs.
  - Verifier: 0 gaps, 0 empty streams, duplicates 3 / 4 / 3 / 0 (resume replays).
- **Which half of F-E13-8 the lab exercised:**
  - **(b) health monitor: exercised on 3 / 3 bring-ups and fixed.**
    - Each Cluster api pod's health monitor failed its first connect ~10 s after start with `Redis is already connecting/connected`: its connect raced the shared Cluster client's own connect.
    - With the fix the client was kept, and none of the 3 pods logged "Heartbeat storage skipped".
    - Every pre-fix Cluster api pod skipped heartbeats on every 30 s tick for its whole life: 102 (e13-1-none), 240 (first-run pod before its restart), 114 (r3-1), 48 (r3-4) and 102 (r3-5) lines. Those logs start after pod start, so their own start line is not captured.
    - No Sentinel-mode pod logged the "not reachable yet" line.
  - **(a) cache 'error' while ready: NOT exercised.** 0 "Redis error" lines in any of the 7 api logs from pod start, and 0 cache error lines.
    - The r3 symptom (every handshake 1013 "binding store unavailable") did not recur, but its trigger did not occur either.
    - So this half is **fixed in code and unit tests, not exercised in the lab**.
    - r5 switched only after the create Job had finished and all slots were covered, as r3 did (same `e13-updown.sh`). The r3 trigger therefore looks like a timing window that this procedure hits only rarely: seen once (r3) and not in the 3 r5 starts. How often it occurs is not measured.

### 15.4 Results: F-E13-5 regression (e13b-5-podkill, same api process as bring-up 3)
| Run | Acked | Acked lost | Unacked end | Resumes | Closes | Probe errors | Unmet over the run (reason) | Unmet, last 2 min |
|---|---|---|---|---|---|---|---|---|
| **e13b-5-podkill** | **250 108** | **0** | **0** | 112 | 1013 ×116, 4409 ×1 | 30 ("Failed to forward audio frame") | topology 2.0, reconnected 4.1, error 1.0 | **0** |
| e13r3-5 (§14, sha-af34805e) | 250 115 | 0 | 0 | 123 | 1013 ×141, 4409 ×1 | 21 | topology 2.1, reconnected 4.1, error 1.1 | 0 |

- **F-E13-5 still fixed.** `topology` ≈ 2 for the kill, then 0; acks resumed by themselves, with no api restart. Duplicates 1 332, gaps 0, `resume_unwritten_seqs` 0.
- api log during the kill: every line below falls in 15:32:43–15:32:54, inside the 13 s outage (kill 15:32:40, back 15:32:53). Counts compared with e13r3-5:

  | api log line | r5 | e13r3-5 |
  |---|---|---|
  | "binding store unavailable" | 1 | 19 |
  | 503 store unavailable | 24 | 158 |
  | "Strict read failed" | 3 | 14 |
  | Command timed out | 104 | 54 |
  | Too many Cluster redirections | 1 454 | 854 |
  | Failed to setex | 136 | 199 |
  | NOREPLICAS | 107 | 207 |
  | "treating the link as dead" | 2 | 1 |
  | Heartbeat skipped | 0 | 102 |

- Pattern counts (analyser): api MOVED 598 / NOREPLICAS 107, stt NOREPLICAS 8; CROSSSLOT, CLUSTERDOWN, TRYAGAIN, READONLY 0.
- Cluster (watcher, from the kill): hope-valkey-cluster-0 NA at +2.1 s, `master/fail` from +7.2 s, `master/ok` again at +11.9 s; the case's no-failover check fired at +12.7 s (10.26 s after the pod was back). No replica was promoted (F-E13-6 again).
- api `/health/ready`: 402 × 200 and 1 × `000` (one probe sample timed out during the kill; e13r3-5 had 416 × 200). xadd p99 0.27 s over the run.
- More timeouts and redirections than r4, but fewer 503s and binding failures. One run each, so the difference may be noise.

### 15.5 Cleanup
| Item | Result |
|---|---|
| Test keys (Cluster) | e13b-1 135, e13b-2 134, e13b-3 136, e13b-4 134, e13b-5 671: unlinked (20 / 20 / 20 / 20 / 100 closed synthetic sessions; 0 kept); then each Cluster was deleted |
| Recordings (SILO) | 119 / 54 MiB, 120 / 54 MiB, 120 / 54 MiB, 139 / 108 MiB, 1 057 / 1.8 GiB: deleted, 0 left. SILO day prefixes were 0 before r5 and 0 at the end (`SHOW=1`) |
| Cluster | 3 bring-ups, each fully torn down (down1 15:05:20, down2 15:20:27, restore 15:42:47): 0 objects, 0 PVCs left |
| ConfigMap / settings | REDIS_MODE sentinel; stt.batch.engine dramatiq (v40); audioTrimIntervalS 30 (v34) |
| Health check 15:43Z | pg 3/3 sync_standbys 2, Vault 3 unsealed / raft spread 0, SILO 4/4, Valkey 2 replicas; 1 pod not ready at the check, 0 at the recheck |
| api log copies | Copied into the raw bundle; then `/root/e13/apilogs` on VM 610 was deleted and every `e13apilog-*` / `e13watch-*` unit stopped (0 left) |
| Disk | local-lvm 85.19 % at the end |

### 15.6 Deviations and caveats
- R-4: The chain stopped once on its own disk gate. After down 1 local-lvm read 86.71 % right after the trim, so r5a held before bring-up 2 and restored the lab. Deleted PVC space appears to be released some seconds after the down returns.
  - The gate now retries prune + fstrim 3 × 90 s, and START=2 resumed the numbering (r5b).
  - Bring-ups 1 (r5a) and 2–3 (r5b) therefore ran in two chain invocations, but each was a fresh Cluster with all clients restarted, as the plan requires.
- R-5: local-lvm went over 86.5 % three times inside a case window: 86.72 % at 14:57, 87.51 % at 15:18, 87.10 % at 15:25. Each time an image prune + fstrim on 620–623 brought it back to ~85.7 %, and no case started above the gate. Each Cluster up/down cycle adds ~2–3 %, from pulls and from writes that need a trim. The 88 % stop was never reached.
- R-6: The probe client and the api pods have different clocks. Times in §15.2 come from the api logs and the chain log; probe epochs were converted with `date -u`.
- R-7: The "met waits" count query still returns 0 (§13, R-3).
- Not run:
  - a VM stop or partition (real failover);
  - more than one api pod;
  - forcing the cache 'error' at start (half (a) of F-E13-8), e.g. by blocking the api's connect to one seed during bring-up. That would need a fault-injection approval.

### 15.7 Raw data
- `E-13-raw/e13r5.tgz` (sha256 ff34c754…, 0.94 MB) contains:
  - run dirs e13b-1..5 (events, probe.json, verify, metrics, api/stt logs over the window, watch);
  - `e13b-chain-a.log` / `chain5a.out` (r5a), `e13b-chain.log` / `chain5.out` (r5b), `deploy3.log`, `e13chain-r5.sh`, `e13b-analysis.txt`;
  - `e13b-apilogs.tgz` (sha256 d0142339…): the 7 full api pod logs from container start, 69b7456974 → 9489d555d.
- `E-13-raw/e13r5-analysis.txt`.
- Secret scan clean: only key names (TTS_SERVICE_TOKEN, MQTT_PASS in a re-warm warning), the `credentialClass apiKey` label and the X-Service-Token header name. 0 matches for Vault / JWT / API-key value patterns.

## 16. r6: real failover on the Cluster, VM stop and partition (plan, 2026-11-29)

### 16.1 Goal and decisions
- The first real Valkey Cluster failovers in E-13. Until now, pod kills never promoted a replica (F-E13-6). The user's word in the orchestrator's session: "Yes, go".
- **F-E13-9 needs no code change** (orchestrator's reading):
  - The Cluster runs with `cluster-preferred-endpoint-type hostname` + `cluster-announce-hostname`.
  - ioredis 6 keys its slot map on `CLUSTER SLOTS` items[j][0], which is that hostname. A stale IP in a node's own `myself` entry therefore should not reach a client.
  - r6 checks this instead of patching.
- **Build:** none. The api stays sha-6b534db1 (dev-2.3 a377a1748), which has F-E13-5 (98e9c01d0), F-E13-8 (37242d1f5) and the E-6 fixes.
- **Probe:** `e4-probe-r13.mjs` (current SDK: 120 s replay ring, `AUDIO_REPLAY_LOST`, 1 s unacked samples), not r4's `e4-probe-r4.mjs`.

### 16.2 Setup and cases (one api process: the one the switch starts)
- **Setup:**
  - local-lvm gate: lab-disk prune + fstrim ×3, then a VM 411 trim if still ≥ 86.5 %;
  - settings temporal / trim 0;
  - `e13-updown.sh up` (fresh 3+3 Cluster, ConfigMap → cluster, 10 clients restarted; vLLM stays on Sentinel);
  - full api log follower; gate (0 not ready, `cluster_state:ok`, 3 masters, 3 connected replicas).
- **Case 1 `e13r6-1-vmstop`, n100 × 200 s, hold 400 s:**
  - At +90 s, `qm stop` of the VM that holds a primary. The chain picks the primary alone on a node that is not the api pod's node, so the api process survives.
  - Off 240 s, then `qm start`. The loop waits on that VM only (D-9 fix: no bare `wait`).
  - After the boot: the boot gate (`findmnt`, the k3s-agent drop-in, mount and k3s timestamps), the rejoin of the old primary as a replica, and every node's `myself` line.
- **Case 2 `e13r6-2-partition`, n100 × 200 s, hold 200 s:**
  - At +90 s, a Chaos Mesh NetworkChaos `partition`, both ways, between a primary pod (not on the api node) and every pod in `hope-v2`, for 60 s.
  - Then deleted, with finalizers forced if needed (E-6 r10). Then the rejoin and the `myself` lines.

### 16.3 Measurements, per case
- Acked lost / duplicates / unacked at the end (`e13-verify.py` through the Cluster, while the sessions hold), and `AUDIO_REPLAY_LOST`.
- **Failover time:** fault → the replica `master` with `cluster_state:ok` from its own view (1 s poll, `failover.log`), and the rejoin time of the old primary.
- **Durability unmet by reason (`topology` included) and acks by kind,** 30 s windows every 15 s from T−30 to T+420 (`acktl.txt`). This gives how long `topology` lasts and when acks resume.
- **Log counts:** MOVED / ASK / CLUSTERDOWN / TRYAGAIN / NOREPLICAS / CROSSSLOT / READONLY in the api (full follower log) and stt logs.
- **Partition only:** split-brain = acks of frames written to the isolated old primary that are not on the new one. This shows up in the verifier's acked-missing. The isolated primary's XADD counter during the partition is read from the watcher as a cross-check.
- **F-E13-9:** `CLUSTER SLOTS` endpoints (items[j][0], IP-looking ones counted) and every node's `myself` line, before and after each case and after the restart / heal. The api's `topology` misses must return to 0 with the api restart count unchanged.

### 16.4 Bars and a prediction
- **Pass line, both cases:** 0 acked lost, 0 split-brain acked writes, and acks resume after the failover with no api restart.
- **Prediction (stated before the run):**
  - The lab Cluster has `min-replicas-to-write 1`. After the VM stop, the promoted replica has no replica of its own until the stopped node is back, its old primary rejoins and syncs: ≥ 240 s + boot.
  - Writes to that shard (about 1/3 of the sessions) should therefore get NOREPLICAS, and their acks should stall for about 4–5 min.
  - That is longer than the 120 s client ring, so **`AUDIO_REPLAY_LOST` is likely in case 1** for sessions on that shard.
  - In case 2 the stall should be about 60 s + resync, inside the ring.
  - This is recorded, not designed around: the orchestrator's bars stand.

### 16.5 Approvals, disk, cleanup
- The user's own word in the L-LAB session, 2026-11-29:
  - "Yes, run E-13 r6 (Recommended)": Cluster up + switch, VM stop ×1, partition ×1, restore Sentinel, delete the Cluster / PVCs / test data / recordings, lab-disk prune + fstrim.
  - "Yes, if needed (Recommended)": a VM 411 trim if the gate still fails.
- local-lvm 86.25 % at planning (gate 86.5 %, stop 88 %).
- Per case: test keys deleted (`e13-keyclean.sh` window) and recordings deleted. At the end: Cluster and PVCs deleted, ConfigMap → Sentinel, clients restarted, settings back to dramatiq / 30, `e14-check.sh`.
- Scripts (lab `w7/e13/`, this commit): `e13chain-r6.sh` (unit `e13chain-r6`) and `e13-case-r6.sh`.

## 17. r6 results: VM stop (FAIL); partition not run (2026-11-29 05:24–06:20Z)

### 17.1 Summary
- **VM stop `e13r6-1b-vmstop`: FAIL on "acks resume".** The failover itself was fast: hope-valkey-cluster-5 was `master` with `cluster_state:ok` **12.65 s** after `qm stop`, and the old primary rejoined as a replica at T+279.6 s.
  - Acks stopped for **all 100 sessions on all 3 shards** at T+0.4 s and never resumed (0 tick acks from T+30 s to T+420 s; client last ack T+0.4 s in every session). The api process did not restart.
  - Cause 1 (**F-E13-11**, gateway): one durability wait covers every session on every shard and needs every shard to answer. One shard without a replica stops every ack on the pod.
  - Cause 2 (**F-E13-12**, Valkey): lab-cpu-4 also held hope-valkey-cluster-3, the only replica of the third shard. After the restart it crash-looped on `Bad file format reading the append only file appendonly.aof.6.incr.aof`, the Cluster form of F-E6-7. That shard had no replica, and refused writes with NOREPLICAS, until the teardown.
- **Acked lost: not decided (F-E13-13).** The verifier counted 87 105 of 93 511 acked frames missing, all at the stream head (0 interior), 88 of 100 streams empty. It happens on all 3 shards, including the one the stop never touched, so it is not explained by the failover. The data does not show what removed them.
- **Partition `e13r6-2-partition`: not run.** The chain's gate after the VM stop failed (5 of 6 Valkey replicas, F-E13-12) and the chain ended into its restore, as designed. Its STOP line was lost because of a chain bug (D-10).
- **F-E13-9:** CLUSTER SLOTS listed hostnames only before and after the stop (0 IP endpoints). hope-valkey-cluster-1's own `myself` line kept its old IP (10.42.7.37 vs pod 10.42.7.46) after the restart, which F-E13-9 predicted. Clients key on the hostname, and this did not cause the stall.
- **Boot gate (F-E15-3 fix) held on VM 623:** `/data` and `/data-medisk` mounted at 05:41:18, k3s-agent active at 05:41:24, drop-in sha256 9be48e4e….
- **Lab restored and green:** Sentinel back, the Cluster and its 6 PVCs deleted, 0 NetworkChaos, settings dramatiq / 30, recordings 0, local-lvm 84.62 %.

### 17.2 Setup and approvals
- The user's own word in the L-LAB session (§16.5): "Yes, run E-13 r6 (Recommended)" and "Yes, if needed (Recommended)" (VM 411 trim; not needed).
- **r6 freeze (D-8):** the first picker chose hope-valkey-cluster-2 on lab-cpu-2. lab-cpu-2 held the PG primary, the Vault leader and both CNPG operator pods. The chain was frozen at 05:31:06Z, before any stop, and killed at 05:34:20Z (SIGKILL, so no EXIT trap ran) after the user's word "Use lab-cpu-4 instead (Recommended)".
- **r6b** (unit `e13chain-r6b`, script sha256 890bb953a5f9…) continued on the **same Cluster and api process** (hope-api-584d9769df-52bg4 on lab-cpu-3, started 05:25:32Z, 0 restarts throughout). It cleaned the aborted run, then picked with an unsafe-node filter (PG primary, Vault leader, CNPG operators): victim hope-valkey-cluster-1 on lab-cpu-4 (VM 623), replica hope-valkey-cluster-5 on lab-cpu-1.
- **Placement before the stop:**

| Node | Cluster pods | Other |
|---|---|---|
| lab-cpu-1 | cluster-5 (replica of 1) | stt q65q8 |
| lab-cpu-2 | cluster-2 (primary 10923-16383) | PG primary, Vault leader, CNPG operators |
| lab-cpu-3 | cluster-0 (primary 0-5460), cluster-4 (replica of 0) | api, stt gc5k2, stt-batch-temporal |
| lab-cpu-4 (VM 623) | **cluster-1 (primary 5461-10922), cluster-3 (replica of 2)** | — |

- The picker preferred a primary alone on its node. No such primary existed off the api node and off the unsafe nodes, so it fell back to lab-cpu-4, which also held cluster-3. The chain logged this, but it was not flagged to the user before the run (D-11).
- Settings during the run: `stt.batch.engine` temporal, `stt.streaming.audioTrimIntervalS` 0 (version 51, set at 05:24 before the STT restart at 05:25:33). Probe `e4-probe-r13.mjs`, n100 × 200 s, stagger 450 ms, stop at +90 s, VM off 240 s, hold 400 s.

### 17.3 Timeline (UTC, T0 = `qm stop 623` at 05:37:06.111)
| Time | T | Event |
|---|---|---|
| 05:24:23 | | r6 start, local-lvm 86.25 % → 84.83 % after prune + trim |
| 05:24:58–05:29:32 | | Cluster up, ConfigMap → cluster, clients restarted; gate ok (try 4) |
| 05:30:14 | | r6 `e13r6-1-vmstop` probe started (victim cluster-2 on lab-cpu-2) |
| 05:31:06 / 05:34:20 | | chain frozen / killed, no stop happened |
| 05:35:15 | | r6b `e13r6-1b-vmstop` start; probe started 05:35:29 |
| 05:37:06.1 | 0 | `qm stop 623` (lab-cpu-4); stopped rc 0 at T+2.2 s |
| 05:37:06.5 | +0.4 | last ack seen by any client |
| 05:37:18.8 | +12.65 | cluster-5 `master`, `cluster_state:ok` |
| 05:39:05–05:39:41 | +119.5…+155.0 | `AUDIO_REPLAY_LOST` in 15 sessions |
| 05:41:08.8 | +242.6 | `qm start 623` rc 0 |
| 05:41:18 / 05:41:24 | | `/data`, `/data-medisk` mounted / k3s-agent active |
| 05:41:45.7 | +279.6 | cluster-1 rejoined as `slave` |
| 05:41:50–05:42:30 | | verifier (sessions holding) |
| 05:57:47 | | latest captured start of cluster-3: AOF load fails, `Bad file format` |
| 06:00:03 | +1377 | last NOREPLICAS in the captured STT log (log captured then) |
| 06:01:40 | | case done |
| ~06:14:30 | | gate after the stop failed (60 tries, `replicas=2`), chain exits 1, EXIT trap restore |
| 06:14:35–06:20:19 | | ConfigMap → Sentinel, clients restarted, Cluster + PVCs deleted, settings restored, recordings cleaned, `e14-check`, trims |

### 17.4 Results
**Failover**
| Measure | Value |
|---|---|
| `qm stop` → replica `master` + `cluster_state:ok` (1 s poll, own view) | **12.65 s** (`failover.log`: still `slave` at T+7.0 s, `master` at T+12.65 s) |
| VM off | 242.6 s |
| `qm stop` → old primary rejoined as replica | 279.6 s |
| Third shard (10923-16383) replica after restart | **never back**: cluster-3 `slave,fail`, crash loop on a bad AOF tail (F-E13-12) |
| api restarts | 0 (same process 05:25:32Z through the teardown) |

**Acks and durability (Prometheus, 30 s windows, `e13r6-analysis.txt`)**
| Window end | tick acks | resume acks | ready | unmet `topology` | unmet `reconnected` | unmet `error` | waits met |
|---|---|---|---|---|---|---|---|
| T−30 … T0 | 5 906–6 000 | 0 | 0–24 | 0 | 0 | 0 | 60 |
| T+15 | 3 600 | 15 | 0 | 2 | 2 | 0 | 36 |
| T+30 | **0** | 171 | 0 | 2 | 2 | 14 | **0** |
| T+45 … T+420 | **0** | 258 → 32 | 4–74 (resumes from T+195) | 0 | 0 | 26–32 per window (~1/s) | **0** |

- durability_unmet over the whole run (1 549 s): `error` 559, `topology` 2, `reconnected` 2. `topology` lasted one window (T+15 to T+30) and went back to 0 with no api restart.
- p99 XADD 54.8 ms; p99 durability wait 4.18 s; resume unwritten seqs 0.
- "Acks resume" (time until acks resume): **did not happen** within the run. The resume and ready acks after T+30 s are handshake acks on reconnect; they carry no new durable seq.

**Client (`probe.json`, 100 sessions)**
| Measure | Value |
|---|---|
| Acked (sum of maxAck) / sent | 93 511 / 144 651 |
| Unacked at the end | 51 140 frames (max 1 784 in one session) |
| Unacked peak per session (1 s samples) | p50 148, p95 1 602, max 1 784 frames (ring 1 500 = 120 s) |
| SDK closes | 1013 × 992, 4504 × 215, 1000 × 15, in 100 sessions; 725 resumes |
| `AUDIO_REPLAY_LOST` | 15 sessions, T+119.5 … T+155.0 s |
| Sessions that gave up resuming | 75 ("could not be resumed") |
| BRIDGE_ERROR | 30 sessions |

- The 1013 closes went on all run (189 in the first 30 s, then 16–104 per 30 s up to T+600 s). The api shed sessions whose audio it could not confirm.

**Verifier (`e13-verify.py` through the Cluster, while the sessions held)**
| Shard (CRC16 of the session id) | Sessions | Acked | Acked missing | Interior | Empty streams | Present |
|---|---|---|---|---|---|---|
| A 0-5460 (cluster-0, replica cluster-4, not touched) | 33 | 31 280 | 24 874 | 0 | 26 | 7 395 |
| B 5461-10922 (cluster-1 stopped → cluster-5) | 37 | 34 335 | 34 335 | 0 | 32 | 255 |
| C 10923-16383 (cluster-2; replica on the stopped VM) | 30 | 27 896 | 27 896 | 0 | 30 | 0 |
| **Total** | 100 | 93 511 | **87 105 (all head)** | 0 | 88 | 7 650 |

- 357 duplicates (shard A), 137 001 gaps.
- Every acked frame was acked before T+0.4 s, so every missing frame had been acked and stored before the stop.

**Error counts in the logs (captured from T0−~1 000 s to 06:00Z)**
| Log | MOVED | ASK | CLUSTERDOWN | TRYAGAIN | NOREPLICAS | CROSSSLOT | READONLY |
|---|---|---|---|---|---|---|---|
| api (pod log since the run start) | 0 | 0 | 0 | 0 | 1 181 | 0 | 0 |
| stt (2 pods) | 0 | 0 | 0 | 0 | 2 637 | 0 | 0 |

- STT NOREPLICAS: 9 in T+30…T+60, then 50–105 per 30 s from T+240 s to the end of the capture (T+1 377 s), 90 per 30 s from T+960 s.
- The api pod log has the stack traces only; the gateway's WS lines were not in it (not captured).

**F-E13-9 (`events.log`)**
- `CLUSTER SLOTS` before: 3 ranges, 6 hostname endpoints, `ip_endpoints 0`. After: 0-5460 cluster-0 + cluster-4, 5461-10922 cluster-5 + cluster-1, 10923-16383 cluster-2 only; `ip_endpoints 0`.
- `myself` after the restart: cluster-1 `10.42.7.37:6379@16379,hope-valkey-cluster-1…` while the pod IP was 10.42.7.46; cluster-3 had no line (not answering).
- api `topology` unmet: 2, then 0 from T+45 s, with 0 api restarts.

**Boot gate on VM 623:** `/data /dev/vdb`, `/data-medisk /dev/vdc`; both mounts active 05:41:18 (monotonic 3.7 s and 4.2 s), k3s-agent active 05:41:24 (10.0 s), `RequiresMountsFor=/data-medisk /data`, drop-in sha256 9be48e4ef7f15dee…. No NOT-mounted line.

### 17.5 Findings
| ID | Finding | Evidence | Impact / next |
|---|---|---|---|
| **F-E13-11** | The gateway's durability wait is ONE wait for every session on every shard (`stt-ws.gateway.ts` `runDurabilityWait` → `streamingAudioBridge.service.ts` `waitForAudioDurability`: `Promise.all` over the shards, `allMet = waits.every(...)`, any throw → `error`). A shard that cannot take the probe write (NOREPLICAS) stops every ack on the pod | 0 tick acks on all 3 shards from T+30 s; `error` unmet ~1/s; shard A was untouched and also got no acks | A one-shard fault becomes a whole-pod ack stall, and with F-E13-12 a stall without end. Needs a per-shard wait (sessions on healthy shards acked) — a gateway code change, the orchestrator's call |
| **F-E13-12** | After a hard power-off, a Cluster replica crash-loops on a truncated AOF increment (`Bad file format reading the append only file appendonly.aof.6.incr.aof`); the shard keeps no replica, so with `min-replicas-to-write 1` it refuses every write | cluster-3 `slave,fail`, no `myself` line, `valkey.log` C3; STT NOREPLICAS to the end | Same mechanism as F-E6-7 (Sentinel). Needs `aof-load-truncated yes` (or a repair step in the pod start), and a placement rule that keeps a primary and another shard's only replica off the same node. The 3+3 on 4 nodes made this co-location possible |
| **F-E13-13** | Acked frames are missing from the stream head on all 3 shards (87 105 / 93 511; 88 streams empty), including the shard the stop never touched | verifier table above; at the cleanup the primaries held 15.7–18.6 MB, against 213–328 MB before r6b, and only 12.4 MB was unlinked by the test cleanup | Not explained by the data. Where a stream still had frames, 5 started exactly at maxAck + 1, which is the pattern of STT's consumed-audio `XTRIM MINID`, but the trim setting read 0. **Not counted as acked lost and not as a pass.** Update (§18.5): not reproduced in r6c; live streams were not trimmed, and ended sessions' audio keys are removed whole, so a verifier-timing artefact is the most likely reading |

### 17.6 Deviations
- **D-8** (r6 freeze): above; the aborted `e13r6-1-vmstop` had no fault.
- **D-12:** the aborted run's test keys were NOT deleted by `clean`: its window end came from a ` done$` line, and the line written for it ended "(aborted before the stop)". 0 keys matched. They went with the Cluster PVCs at the restore. Its recordings (593 MiB, 703 objects) were deleted.
- **D-10:** in `e13chain-r6b.sh` the `log()` definition sat after a `#` on line 12 and was commented out. Every `log` line of r6b was lost (`log: command not found`), including the gate-failure STOP. Lines written with `tee` (cleanup, settings, checks) were kept. The chain still stopped and restored correctly.
- **D-11:** the victim node also held another shard's only replica; not flagged before the run.
- Partition case not run.

### 17.7 Cleanup
- Per case: `e13r6-1b-vmstop` keys unlinked 625 (12.4 MB); recordings 1.6 GiB / 847 objects and 1.1 MiB / 20 objects deleted.
- Restore (06:14:35–06:20:19): NetworkChaos 0; watchers stopped; `e13-updown.sh down` (ConfigMap → Sentinel, clients restarted, StatefulSet, PDB, Service, ConfigMap, Job and 6 PVCs deleted, 0 left); settings `stt.batch.engine` dramatiq (v42), `audioTrimIntervalS` 30 (v52); recordings 0; `e14-check`: pg 3/3, vault unsealed 3, silo 4/4, valkey replicas 2, nodes 0 not ready.
- `e14-check` showed `pods_notready=1` at 06:20 (pods still rolling); at 06:21 every hope-v2 pod was ready and all 9 nodes Ready. Lab VMs 610–630 running. local-lvm 84.62 % (06:2xZ).

### 17.8 Raw data
- `E-13-raw/e13r6.tgz` (sha256 e839813b884ee414…): `e13r6-1b-vmstop/` (events, failover, watch, verify, probe, acktl, metrics, api / stt / valkey logs), `e13r6-1-vmstop/` (aborted), `e13r6-chain.log`.
- `E-13-raw/e13r6-analysis.txt`: shard table, client figures, ack / durability table.

### 17.9 Caveats
- One VM stop, one api pod, 100 sessions. The stall is a design property (F-E13-11), so one run is enough to show it, but not to size it.
- The api pod log has stack traces only; the gateway's WS-level lines were not captured, so per-session gateway reasons are not available.
- F-E13-13 is open: no keyspace or command-count samples were taken during the run.

## 18. r6c: partition re-run (PASS) (2026-11-29 06:37–07:01Z)

### 18.1 Summary
- **Partition `e13r6c-partition`: PASS on the bar.** 0 of 214 171 acked frames lost, 0 split-brain acked writes, and acks resumed with no api restart (same process throughout, 0 restarts).
- **Failover:** hope-valkey-cluster-5 was `master` with `cluster_state:ok` **18.4 s** after the partition started (chaos applied at T+2.3 s). The isolated primary hope-valkey-cluster-1 accepted **0** XADDs from T+4 s until the heal, and rejoined as a replica (T+64 s from its own view, T+117.0 s from cluster-0's).
- **F-E13-11 confirmed:** tick acks fell to 0 for every session on all 3 shards from T+30 s to T+75 s, although only one shard was affected. Acks came back in T+73–78 s (p50 T+74 s), ~11–15 s after the chaos delete was requested. The ring held: unacked peak max 954 of 1 500 frames, **0 `AUDIO_REPLAY_LOST`**.
- **25 sessions gave up resuming** ("could not be resumed", first at T+61.3 s) and ended with 3 141 frames unacked (max 143 each). None of them were acked, so this is not loss. It is a client-side give-up in the stall (compare F-E6-14).
- **F-E13-13 (from §17) not reproduced:** 0 acked missing, 0 empty streams. The new sampler shows the audio streams were **not** trimmed while the sessions were live. It also shows audio keys of ended sessions being removed whole from about 337 s after the probe start. The r6b verifier ran later (381 s) than this one (275 s), so the most likely reading of F-E13-13 is a verifier-timing artefact. That reading is a candidate, not proven (§18.5).
- **F-E13-9:** CLUSTER SLOTS hostnames only before and after (`ip_endpoints 0`). Every `myself` line matched its pod IP after the heal: no pod restarted, so no new IP.
- **Lab restored and green:** ConfigMap `sentinel`, 0 Cluster pods / PVCs, 0 NetworkChaos, 0 pods not ready, all 10 lab VMs running, settings dramatiq / 30, recordings 0, local-lvm 85.77 %.

### 18.2 Setup and approvals
- The user's own word in the L-LAB session: "Write up, then re-run" (after §17, commit 539128c3f), on top of the §16.5 approvals.
- Chain `e13chain-r6c.sh` (sha256 ecb47b69c028…, lab repo c9c1af2) = r6 setup on a **fresh** Cluster + the partition case only. Fixes: `log()` on its own line and checked (D-10); `clean()` window end from the last events line (D-12). New sampler `e13-xlen.sh` (fe35e09cd381…, on lab-srv-1): every 15 s per Cluster pod, role, `stt:{*}:audio` key count and summed XLEN, used_memory, and cumulative `xtrim / xdel / del / unlink / expire / pexpire` calls. Dry-run against the Sentinel pods before the run.
- Settings: `stt.batch.engine` temporal (v43), `audioTrimIntervalS` 0, set before the client restart. api hope-api-65b754cc46-7m948 on lab-cpu-3, started 06:38:18Z.
- Placement: lab-cpu-1 cluster-1 (primary 5461-10922, the victim, alone on its node), stt 6tbf9; lab-cpu-2 cluster-4; lab-cpu-3 cluster-0 (primary 0-5460), cluster-5 (replica of 1), api, stt lq96s, stt-batch-temporal; lab-cpu-4 **cluster-2 (primary 10923-16383) and cluster-3, its own replica**. A primary and its own replica on one node is the co-location F-E13-12 warns about; it did not matter for a partition.
- Probe `e4-probe-r13.mjs`, n100 × 200 s, stagger 450 ms, partition at +90 s for 60 s, hold 200 s. NetworkChaos `partition`, `direction: both`, cluster-1 ↔ every pod in `hope-v2`.

### 18.3 Timeline (UTC, T0 = partition start 06:46:24.862)
| Time | T | Event |
|---|---|---|
| 06:37:08 | | r6c start, local-lvm 84.64 % → 83.49 % after prune + trim |
| 06:37:36–06:44:04 | | Cluster up, ConfigMap → cluster, clients restarted; gate ok (try 4) |
| 06:44:25 | | local-lvm 86.27 % after prune + trim (gate 86.5 %: passed) |
| 06:44:42.6 | −102.3 | probe started |
| 06:46:24.9 / 06:46:27.2 | 0 / +2.3 | partition start / chaos applied |
| 06:46:43.3 | +18.4 | cluster-5 `master`, `cluster_state:ok` |
| 06:47:27.8 | +62.9 | chaos delete requested |
| 06:47:38–06:47:43 | +73…+78 | acks resume (first unacked drop ≥ 20 frames / s per session) |
| 06:47:49.3 / 06:48:13.0 | +84.4 / +108.1 | finalizer forced / finalizers cleared |
| 06:48:19.5 | +114.6 | chaos gone, NetworkChaos 0 |
| 06:48:21.9 | +117.0 | cluster-1 rejoined as `slave` (cluster-0's view) |
| 06:49:17–06:49:52 | +172…+207 | verifier (sessions holding) |
| 06:53:30.7 / 06:53:37.4 | +425.8 / +432.6 | probe done / cluster 6/6 ready, 3 masters, 3 replicas |
| 06:55:14–06:55:30 | | case done; keys cleaned; gate ok; E13R6C-DONE |
| 06:55:30–07:01:19 | | EXIT trap restore: ConfigMap → Sentinel, Cluster + PVCs deleted, settings, recordings, `e14-check`, trims |

### 18.4 Results
**Failover and split-brain**
| Measure | Value |
|---|---|
| Partition → replica `master` + `cluster_state:ok` | **18.4 s** (still `slave` at T+7.0 and T+12.7 s) |
| Isolated old primary (cluster-1) XADD calls, T+4 … T+60 s | **0** (42 077 flat; 859 in T0…T+4 s before the cut took hold) |
| cluster-1 role | `master` until T+60 s, `slave` from T+64 s, replicating from T+72 s |
| Rejoin seen by cluster-0 | T+117.0 s |
| Split-brain acked writes | **0** (verifier acked missing 0) |
| api restarts | 0 |

**Acks and durability (Prometheus, 30 s windows, `e13r6c-analysis.txt`)**
| Window end | tick acks | resume acks | unmet `topology` | unmet `reconnected` | unmet `error` | waits met |
|---|---|---|---|---|---|---|
| T−30 … T0 | 5 792–6 000 | 0 | 0 | 0 | 0 | 58–60 |
| T+15 | 3 600 | 0 | 0 | 2 | 0 | 36 |
| T+30 | 200 | 299 | 4 | 2 | 12 | 2 |
| T+45 … T+75 | **0** | 580–642 | 0 | 0 | 28–30 | **0** |
| T+90 | 1 502 | 312 | 0 | 0 | 10 | 38 |
| T+105 … T+150 | 1 246–2 508 | 0 | 0 | 0 | 0 | 54–60 |
| T+165 → | 130 → 0 (audio ended) | 0 | 0 | 0 | 0 | 16 → 0 |

- Over 610 s: unmet `error` 58, `topology` 2, `reconnected` 2. p99 XADD 243.5 ms, p99 durability wait 4.41 s. Resume unwritten seqs 26 273 (replayed frames written again after a resume).
- api log: 175 × "Command timed out", 1 × "Audio durability wait failed", 0 binding unavailable, 0 503, 0 Redis error.

**Client (`probe.json`, 100 sessions)**
| Measure | Value |
|---|---|
| Acked / sent | 214 171 / 217 312 |
| Unacked at the end | 3 141 frames, all in the 25 give-up sessions (max 143) |
| Complete sessions (every frame acked) | 75 |
| Unacked peak per session | p50 900, p95 938, max 954 frames (ring 1 500), at T+72.9 s p50 |
| Acks resume per session | T+73 min, p50 74, p95 77, max 78 s (n = 75) |
| SDK closes | 1013 × 445, 4504 × 228, 4409 × 28, in 100 sessions; 676 resumes |
| `AUDIO_REPLAY_LOST` | **0** |
| Gave up resuming | 25 sessions, first at T+61.3 s |
| BRIDGE_ERROR | 344 errors |

**Verifier:** 100 sessions, acked 214 171, **acked missing 0** (head 0, interior 0), 0 empty streams, present 216 843, duplicates 8 582 (resume replays), gaps 469 (frames never acked).

**Error counts (api / stt logs since the run start):**
| Log | MOVED | ASK | CLUSTERDOWN | TRYAGAIN | NOREPLICAS | CROSSSLOT | READONLY |
|---|---|---|---|---|---|---|---|
| api | 0 | 0 | 0 | 0 | 214 | 0 | 0 |
| stt | 0 | 0 | 0 | 0 | 16 | 0 | 0 |

**F-E13-9:** `CLUSTER SLOTS` before: 3 ranges, 6 hostname endpoints; after: 5461-10922 cluster-5 + cluster-1; `ip_endpoints 0` both times. `myself` before, after the heal and at the end: every node's address equals its pod IP. `topology` unmet 4 in one window, then 0, with 0 api restarts.

### 18.5 F-E13-13 evidence (`e13-xlen.sh`, 240 lines, `e13r6c-xlen-tab.txt`)
- **Live streams are not trimmed.** The summed XLEN per primary only grew while audio flowed: cluster-0 678 → 77 430 and cluster-2 1 019 → 68 048, both until T+150 s; cluster-5 36 772 → 79 947. The `xtrim` counters went up by a few calls per 15 s, but no audio stream got shorter while its session was live. So STT's consumed-audio trim did not run on the audio streams (setting 0), which rules out the §17 candidate.
- **Audio keys of ended sessions are removed whole.** Key counts on the primaries were 33 / 32 / 35 until T+217 s. They were 26 / 21 / 35 at T+234 s (= probe start + 337 s), 26 / 21 / 25 at T+466 s, and 0 / 0 / 7 at T+515 s. Each drop takes whole keys with their entries, while the `del` counters rise.
- **Timing:** the r6c verifier ran at probe start + 275 s, before the first drop. The r6b verifier ran at probe start + 381 s, after the point where r6c had already lost 18 of 100 keys. r6b also had 75 sessions that gave up early.
- **Reading:** most likely the r6b verifier read sessions whose audio keys had already been removed after they ended, so F-E13-13 is a verifier-timing artefact, not acked loss. That is a candidate, not proven: r6c shows 18 keys gone at that point, against 88 empty in r6b, and which component removes the keys was not captured. **Next:** verify before any key can be removed (verify at the end of the audio, before the hold), or hold the keys while verifying.

### 18.6 Deviations
- local-lvm was 86.27 % before the partition. That was under the 86.5 % gate, so it went ahead; 85.77 % after the restore.
- The sampler's isolated-primary sample at T+14…T+49 s read `xlen=0` for cluster-1 with 35 keys. Its exec path was not partitioned; the cause was not checked. The other primaries' samples are complete.
- The chaos needed the forced finalizer (T+84.4 s) and the cleared finalizers (T+108.1 s), as in E-6 r10. The traffic healed at the delete request (cluster-1 `slave` at T+64 s).

### 18.7 Cleanup
- Case: keys unlinked 536 (7.2 MB; 5 `stt:{id}:audio` keys left by then); recordings 1.5 GiB / 959 objects deleted.
- Restore 06:55:30–07:01:19: NetworkChaos 0; sampler and watchers stopped; `e13-updown.sh down` (ConfigMap → Sentinel, clients restarted, Cluster objects and 6 PVCs deleted); settings `stt.batch.engine` dramatiq (v44), `audioTrimIntervalS` 30; recordings 0; `e14-check` pg 3/3, vault 3 unsealed / 1 leader, silo 4/4, valkey replicas 2, nodes 0 not ready (pods still rolling at 07:01; at 07:4xZ 0 not ready).
- local-lvm 85.77 %.

### 18.8 Raw data
- `E-13-raw/e13r6c.tgz`: `e13r6c-partition/` (events, failover, watch, xlen, verify, probe, acktl, metrics, chaos.yaml, api / stt / valkey logs) and `e13r6c-chain.log`.
- `E-13-raw/e13r6c-analysis.txt`: client figures, ack / durability table, XLEN / XTRIM table.

### 18.9 Caveats
- One partition, one api pod, 100 sessions.
- The partition healed at the delete request, so the effective partition was ~63 s and not exactly 60 s.
- The 25 give-up sessions are a client-side outcome of a 45 s whole-pod ack stall (F-E13-11); with per-shard waits, the two healthy shards' sessions would not have stalled.

## 19. r7: the r6 cases again on the F-E13-11 fix (plan, 2026-11-29)

### 19.1 Goal and build
- **F-E13-11 fix** (dev-2.3 22b4ac7dd, OD-W7-64, recorded by the orchestrator in b7005cec7): in Cluster mode the durability wait is settled per primary (`allSettled`). An unmet wait in which some primaries confirmed returns `metSessionIds` and those sessions are acked; only the failing primaries' keys are kept and probed again. A writer reconnect during the wait still acks nothing. Sentinel is unchanged.
- **Build:** lab build C = cicd be0f4f6b, tag `sha-be0f4f6b`, api only (the orchestrator's push). lab-image-sync with `LAB_IMAGES=api`, then `deploy-build.sh sha-be0f4f6b` with KEEP = every image but api (hope-api, checkpoint-worker, model-publisher by digest). The chain refuses to start unless the api digest is the synced one.

### 19.2 Cases (one api process, one fresh Cluster)
- Setup as r6c: lab-disk gate (prune + fstrim; a VM 411 trim if still ≥ 86.5 %), settings temporal / trim 0, `e13-updown.sh up`, full api log follower, gate, `e13-xlen.sh` sampler.
- **Case 1 `e13r7-1-partition`** (first, while the Cluster is whole): as §18. NetworkChaos `partition` of a primary not on the api node ↔ every hope-v2 pod at +90 s for 60 s; n100 × 200 s, hold 200 s.
- **Case 2 `e13r7-2-vmstop`** (second, it leaves a shard without a replica on purpose): as §17. The picker wants a primary that is not on the api node, not on a node with the PG primary, the Vault leader or a CNPG operator, and **whose node also holds another shard's only replica** (the r6b placement, so F-E13-12 comes back and F-E13-11 is tested on it). If no node fits, case 2 is skipped and reported; placement is not forced. VM off 240 s; n100 × 200 s, hold 400 s; boot gate after the start.
- **Early verify (F-E13-13):** in both cases a first `e13-verify.py` pass starts at T+40 s, while every session is still held (the first give-up in r6b/r6c was at T+61 s). The normal pass runs as before.

### 19.3 Bars (the orchestrator's)
- 0 acked lost; 0 split-brain acked writes.
- **Healthy shards keep being acked:** the sessions on shards that keep a replica get tick acks in every 30 s window after T+30 s.
- The stopped (or isolated) primary's shard resumes after its failover. In case 2 the shard whose replica was on the stopped VM may stay unacked; that is reported as F-E13-12, not as a fail of this bar.
- Per shard (CRC16 of the session id → slot range): acks per 30 s window, with an ack counted when the session's unacked count falls in a 1 s sample; unmet reasons (Prometheus, pod-wide); `AUDIO_REPLAY_LOST` and give-ups per shard.

### 19.4 Approvals, disk, cleanup
- The user's own word in the L-LAB session, 2026-11-29: "Yes, run r7 (Recommended)" (deploy sha-be0f4f6b to the lab api only, Cluster up, VM stop ×1 with unsafe nodes excluded, partition ×1, early verify, full cleanup and restore) and "Yes, if needed (Recommended)" (VM 411 `fstrim /` only if the gate still fails after the lab trims, and only with 0 runner jobs). The orchestrator's "Yes, go" in its own session is noted, not used as approval.
- local-lvm 85.78 % at 07:58:45Z (start gate 86.5 %, stop 88 %).
- Per case: test keys and recordings deleted. At the end: ConfigMap → Sentinel, clients restarted, Cluster + PVCs deleted, settings dramatiq / 30, `e14-check`, trims. NetworkChaos removed with finalizers. VMs running.

## 20. r7 results: partition on the F-E13-11 fix (PASS); VM stop skipped (2026-11-29 08:16–08:45Z)

### 20.1 Summary
- **The F-E13-11 fix works.** During the partition the two shards that kept their replica were acked in every 30 s window (17–38 sessions per window until the audio ended), and the pod-wide tick acks never fell to 0. In r6c on the old build they were 0 for 45 s.
  - The isolated shard (A) got 0 acks in T+30…T+60 s and resumed at T+72 s (p50), as in r6c.
  - Shards B and C dipped only for the first wait after the cut (first ack drop at T+9 s).
- **Partition `e13r7-1-partition`: PASS on the bar.**
  - Failover 18.4 s. 0 split-brain acked writes: the isolated primary took 0 XADDs from T+4 s to the heal.
  - Acks resumed with no api restart, and there was 0 `AUDIO_REPLAY_LOST`.
  - 0 acked frames lost among the 88 sessions whose audio was still stored at the verifier.
- **F-E13-13 is explained: the verifier read deleted keys of sessions that had already ended (timing), not acked loss.** The final verifier counted 10 503 acked frames missing in 12 sessions (12 empty streams, all head, 0 interior). Those are exactly the 12 shard-A sessions that gave up resuming (T+59.1…67.2 s).
  - Their 12 audio keys were deleted whole on the new primary between T+149 and T+166 s: key count 33 → 21, while summed XLEN stayed level before and after. The verifier ran at T+174 s, after that.
  - On shards B and C the 6 and 5 give-up sessions' keys went the same way at T+216…T+232 s (38 → 32, 29 → 24), after the verifier, so they were still counted present.
  - Matching counts (12 / 6 / 5) and times make this the cause of F-E13-13 in r6b too (75 give-ups there). The deletion is the system's own clean-up of an ended session's audio, not a Valkey loss.
- **The early verifier pass (T+36 s) failed.** `e13-verify.py` took the first pod that answers PONG as its view, and that was the isolated old primary. Its CLUSTER NODES had a slot range with no live owner, so the run asserted out (D-13). Fixed after the run (`e13-verify.py` sha256 17623da19cfc…: the view must give every slot a live master; tested on a full and an isolated map); no data from that pass.
- **VM stop `e13r7-2-vmstop`: skipped, as planned.** The fresh Cluster put both remaining primaries' nodes out of reach:
  - cluster-2 and cluster-4 (primaries) were on lab-cpu-4 with the api;
  - cluster-1 was alone on lab-cpu-1;
  - lab-cpu-2 (cluster-3, replica) is the PG-primary / Vault-leader / CNPG node.
  - No node held a primary plus another shard's replica, so F-E13-11 with a replica-less shard (the r6b case) is **not tested** on the fix.
- **F-E13-9:** CLUSTER SLOTS hostnames only, before and after.
- **Lab restored:** ConfigMap `sentinel`, 0 Cluster pods / PVCs, 0 NetworkChaos, 0 pods not ready, settings dramatiq (v46) / 30, recordings 0. **local-lvm 86.75 %**: above the 86.5 % start gate, below the 88 % stop.

### 20.2 Setup and approvals
- The user's own word in the L-LAB session (§19.4): "Yes, run r7 (Recommended)" and "Yes, if needed (Recommended)" (VM 411 trim; not used).
- **Build and rollout:**
  - pipeline 1798 (cicd be0f4f6b = dev-2.3 b7005cec7, F-E13-11 fix 22b4ac7dd), build-api 36439 success 08:11:53–08:14:22Z;
  - lab-image-sync 36475 played by L-LAB with `LAB_IMAGES=api`, success 08:16:32–08:16:56Z; registry api:sha-be0f4f6b = sha256:ca96416efe37;
  - local-lvm 87.93 % after the build (VM 411 62.39 %); lab prune + fstrim brought it to 85.68 %;
  - `deploy-build.sh sha-be0f4f6b`, KEEP = every image but api; dry run showed 3 set-image lines (api, checkpoint-worker, model-publisher); rollout 08:17:33–08:20:04Z, all 1/1 on ca96416efe37, local-lvm 85.56 %. Lab repo pin 7a5a7ef / 2bb3deb.
- **Chain:** `e13chain-r7.sh` (sha256 646cd0daf7e5…, lab 5c3201b) with `API12=ca96416efe37`; the digest gate passed (08:20:54Z). Case script `e13-case-r7.sh` (4bb7c0818df1…), sampler `e13-xlen.sh`.
- Settings temporal (v45), `audioTrimIntervalS` 0 (v55), set before the client restart. api hope-api-5fb578499c-hjrrt on lab-cpu-4, started 08:21:48Z, 0 restarts through both checks.
- **Placement:** lab-cpu-1 cluster-1 (primary 5461-10922); lab-cpu-2 cluster-3 (replica of 2); lab-cpu-3 cluster-0 (primary 0-5460, the victim), cluster-5 (replica of 1); lab-cpu-4 cluster-2 (primary 10923-16383), cluster-4 (replica of 0), api.
- Partition: NetworkChaos `partition`, both ways, cluster-0 ↔ every pod in `hope-v2`, 60 s at +90 s; n100 × 200 s, hold 200 s, `EARLY_S=40`.

### 20.3 Timeline (UTC, T0 = partition start 08:29:23.592)
| Time | T | Event |
|---|---|---|
| 08:20:52 | | r7 start; digest gate ok; local-lvm 85.39 % after trims |
| 08:21:14–~08:27 | | Cluster up, ConfigMap → cluster, clients restarted; gate ok |
| 08:27:42.8 | −100.7 | probe started |
| 08:29:23.6 / 08:29:26.0 | 0 / +2.4 | partition start / chaos applied |
| 08:29:42.0 | +18.4 | cluster-4 `master`, `cluster_state:ok` |
| 08:29:59.9–08:30:18.7 | +36.3…+55.1 | early verifier: AssertionError "a slot has no live owner" (D-13) |
| 08:30:22.7–08:30:30.8 | +59.1…+67.2 | 12 shard-A sessions give up resuming |
| 08:30:26.4 | +62.9 | chaos delete requested |
| 08:30:35–08:30:37 | +72…+74 | shard A acks resume |
| 08:31:18.9 / 08:31:21.3 | +115.3 / +117.7 | chaos gone (finalizer forced +84.7, cleared +108.7) / cluster-0 rejoined as `slave` |
| 08:31:52–08:32:09 | +149…+166 | shard A: the 12 give-up sessions' audio keys deleted |
| 08:32:17.6–08:32:51.4 | +174.0…+207.8 | final verifier |
| 08:33:07–08:33:16 | +216…+232 | shards B / C: the 6 / 5 give-up sessions' keys deleted |
| 08:36:25.9 / 08:38:09 | +422.3 / +525.7 | probe done / case done (keys 540 unlinked, recordings 1.5 GiB / 842 objects deleted) |
| 08:38:23 | | gate ok (3 masters, 3 replicas) |
| 08:38:46 | | vmstop pick: NONE → SKIP; E13R7-DONE |
| 08:38:47–08:45:02 | | EXIT trap restore |

### 20.4 Results
**Failover and split-brain**
| Measure | Value |
|---|---|
| Partition → replica `master` + `cluster_state:ok` | **18.4 s** (`slave` T+7.0 s, `slave,fail?` T+12.6 s, `master` T+18.4 s) |
| Isolated old primary (cluster-0) XADD calls, T+4 … T+69 s | **0** (35 986 flat; replication writes from T+74 s) |
| Rejoin of cluster-0 as replica | T+117.7 s |
| Split-brain acked writes | **0** |
| api restarts | 0 |

**Acks per shard (client 1 s unacked samples; a session counts in a window when its unacked count falls at least once)**
| Window start (T+) | −30 | 0 | 30 | 60 | 90 | 120 | 150 → |
|---|---|---|---|---|---|---|---|
| A 0-5460 (isolated) | 33/33 | 20/33 | **0/33** | 21/33 | 21/33 | 14/33 | 0 (audio ended) |
| B 5461-10922 | 38/38 | 38/38 | **26/38** | 32/38 | 32/38 | 17/38 | 0 (audio ended) |
| C 10923-16383 | 29/29 | 29/29 | **17/29** | 24/29 | 24/29 | 14/29 | 0 (audio ended) |
- The counts below the session total in B and C are sessions that were shed (1013) and resuming, or had given up. Every window had acked sessions on B and C, so the bar is met.

**Acks and durability, pod-wide (Prometheus, 30 s windows, `e13r7-analysis.txt`)**
| Window end | tick acks | resume acks | unmet `topology` | unmet `reconnected` | unmet `error` | waits met / unmet |
|---|---|---|---|---|---|---|
| T−30 … T0 | 5 800–6 000 | 0 | 0 | 0 | 0 | 58–60 / 0 |
| T+15 | 3 802 | 0 | 2 | 0 | 0 | 34 / 7 |
| T+30 … T+75 | **938–1 272** | 381–680 | 0–2 | 0–4 | 12–30 | 0–4 / 28–35 |
| T+90 | 3 080 | 164 | 0 | 0 | 4 | 48 / 4 |
| T+105 … T+150 | 786–3 646 | 0 | 0 | 0 | 0 | 54–60 / 0 |
- Over 604 s: unmet `error` 55, `reconnected` 4, `topology` 2. Waits were "unmet" while shard A failed, yet the other shards' sessions were acked from the same waits (the fix's `metSessionIds`).
- p99 XADD 182.6 ms, p99 durability wait 3.78 s, resume unwritten seqs 0.
- api log: 0 timed out, 0 durability failed, 0 binding unavailable, 0 503.

**Client per shard (`probe.json`)**
| Shard | Sessions | Unacked peak p50 / max | First ack drop after T0 (p50) | Gave up | `AUDIO_REPLAY_LOST` | SDK 1013 closes | Unacked at end |
|---|---|---|---|---|---|---|---|
| A | 33 | 885 / 908 | T+72 s (max 74, n = 21) | 12 (T+59.1…67.2) | 0 | 555 | 1 056 |
| B | 38 | 119 / 769 | T+9 s | 6 (T+64.5…69.0) | 0 | 64 | 155 |
| C | 29 | 116 / 781 | T+9 s | 5 (T+65.4…69.6) | 0 | 47 | 130 |
- All: acked 215 470 / sent 216 811, unacked at the end 1 341, 643 resumes. Ring 1 500 frames: max peak 908.

**Verifier (final pass, T+174 s)**
| Shard | Acked | Acked missing | Empty streams | Of those, gave up |
|---|---|---|---|---|
| A | 63 025 | 10 503 (head) | 12 | 12 |
| B | 86 674 | 0 | 0 | — |
| C | 65 771 | 0 | 0 | — |
- 4 098 duplicates (resume replays). Owners at the verifier: cluster-4 33, cluster-1 38, cluster-2 29.

**Error counts (api / stt logs since the run start):** api 0 lines of any kind (0 NOREPLICAS); stt 54 NOREPLICAS; MOVED / ASK / CLUSTERDOWN / TRYAGAIN / CROSSSLOT / READONLY 0 in both.

**F-E13-9:** `ip_endpoints 0` before and after. `myself` lines matched the pod IPs (no pod restarted).

**Sampler (`e13-xlen.sh`, 258 lines):**
- Shard A's new primary cluster-4 held 33 keys with summed XLEN 31 927, flat from T+14 to T+65 s: no writes reached shard A then.
- It then grew to 63 784 at T+149 s, and at T+166 s fell to 21 keys / 53 005.
- Shards B and C kept growing through the partition (B 37 813 → 88 963, C 28 621 → 67 381).

### 20.5 Findings
| ID | Status after r7 |
|---|---|
| **F-E13-11** | **Fixed for a partition** (sha-be0f4f6b): healthy shards keep being acked while one shard has no writable primary. Not yet tested with a shard that lost its only replica (the r6b case): the VM stop was skipped for placement |
| **F-E13-12** | Not exercised (no VM stop) |
| **F-E13-13** | **Explained: verifier timing.** Audio keys of sessions that gave up are deleted whole some 90–160 s after the give-up, and a verifier that runs after that counts their acked frames as missing. Not Valkey loss. **Product question, not tested:** an abandoned session's acked audio is removed from Valkey after it ends. Whether its recording was uploaded first (as for a reaped session, §17) was not checked per session |
| **D-13** | The verifier must take a pod with a full slot map as its view (skip nodes that see a range with no live owner, or prefer a node that is not the victim) |

### 20.6 Deviations
- local-lvm reached 87.93 % after the CI build, 0.07 points under the 88 % stop, before the lab trims. It ended at 86.75 %, above the 86.5 % start gate: the next run needs a trim first.
- Early verifier failed (D-13); the r7 evidence for F-E13-13 comes from the sampler and the give-up matching instead.
- VM stop not run (placement).

### 20.7 Cleanup
- Case: keys unlinked 540 (100 qualifying sessions); recordings 1.5 GiB / 842 objects deleted.
- Restore 08:38:47–08:45:02: NetworkChaos 0; sampler and watchers stopped; `e13-updown.sh down` (ConfigMap → Sentinel, clients restarted, Cluster objects and 6 PVCs deleted, 0 left); settings dramatiq (v46) / trim 30; recordings 0; `e14-check` pg 3/3, vault 3 / 1 leader, silo 4/4, valkey replicas 2. At 08:46:55Z: 0 pods not ready, all lab VMs running, local-lvm 86.75 %.

### 20.8 Raw data
- `E-13-raw/e13r7.tgz` (sha256 a03ac0241c8ffad8…): `e13r7-1-partition/` (events, failover, watch, xlen, verify, verify-early.err, probe, probe-early, acktl, metrics, chaos.yaml, api / stt / valkey logs) and `e13r7-chain.log` (with the pick data).
- `E-13-raw/e13r7-analysis.txt`: per-shard verifier and client tables, the per-shard ack-window table, the Prometheus table, the sampler table.

### 20.9 Caveats
- One partition, one api pod, 100 sessions. The VM-stop half of the fix is untested.
- The per-shard ack table is from client samples (an unacked drop in a 1 s sample), not from a per-shard gateway metric; the gateway exports none.
- The give-ups on B and C (11 sessions) happened although their shards were acked. They follow 1013 sheds (`reconnected` unmet ×4 sheds every session with unproven audio, pod-wide) and the SDK's resume budget; not analysed further.

## 21. r8: VM stop with the layout arranged (plan, 2026-11-29)

### 21.1 Goal
- r7's untested half: F-E13-11 (fix sha-be0f4f6b, still deployed, ca96416efe37) when one shard loses its ONLY replica, plus whether F-E13-12 (replica crash loop on a bad AOF tail after a power-off) comes back.
- The orchestrator asked for the layout to be arranged on purpose. In its session the user answered "Yes, run r8".

### 21.2 Layout arrangement (`e13-arrange.py`, lab-srv-1; role changes only, no pod moves)
- **Target:** one lab-cpu node X holds a primary P and the only replica R of another shard, and not P's own replica.
- **X must not be** the api pod's node, the PG primary's node, the Vault leader's node or a CNPG operator's node.
- **Moves**, chosen from what the eligible node with two Cluster pods holds:

| X holds | Move |
|---|---|
| Two primaries | `CLUSTER FAILOVER` (graceful) on one primary's replica elsewhere; that primary becomes R |
| Two replicas | `CLUSTER FAILOVER` on one of them; it becomes P |
| A primary and its own replica | Swap that replica with another shard's replica, `CLUSTER REPLICATE` ×2 |

- After each move: wait for 3 masters with slots, 3 connected replicas with `master_link_status:up`, one per shard. The chain records the layout before and after, `cluster_state:ok`, and a `pick7` cross-check before the probe starts.
- **If no eligible node holds two Cluster pods:** one Cluster down/up for a new placement, then arrange again. If it still does not fit, the VM stop is skipped and reported.

### 21.3 Run (`e13chain-r8.sh`, case script `e13-case-r7.sh`)
- Settings temporal / trim 0. Fresh Cluster, `e13-updown.sh up`, gate. Sampler `e13-xlen.sh`.
- `e13r8-vmstop`: n100 × 200 s on one api process. `qm stop` of X's VM at +90 s, off 240 s, a wait on that VM only (D-9), boot gate, rejoin. Hold 400 s.
- Early verifier at T+40 s and the normal pass, both with the D-13 view fix (sha256 17623da19cfc…).
- Then: Valkey pod restart counts (F-E13-12), keys and recordings deleted, gate (expected to fail if R crash-loops), EXIT trap restore.

### 21.4 Bars (the orchestrator's)
- 0 acked lost, and no api restart.
- Sessions on the third shard (both pods kept) are acked in every 30 s window after T+30 s.
- P's shard resumes after its replica is promoted.
- R's shard, now without a replica, may stay unacked under `min-replicas-to-write 1`; it is reported separately: its sessions' ack windows, NOREPLICAS, `AUDIO_REPLAY_LOST` and give-ups.
- Also reported: whether R crash-loops (F-E13-12), per-shard acks per window, unmet reasons, and the `findmnt` / boot gate.

### 21.5 Approvals and disk
- The user's own word in the L-LAB session, 2026-11-29:
  - "Yes, run r8 (Recommended)": trims, Cluster up, role changes only, VM stop ×1 on an eligible VM, full cleanup and restore.
  - "Yes, one retry (Recommended)": one extra Cluster down/up.
  - "Yes, if needed (Recommended)": VM 411 `fstrim /`.
- local-lvm was 86.76 % before the trims and 85.43 % after the lab prune + fstrim at 08:54Z. No VM 411 trim (gate passed).

## 22. r8 results: VM stop with the arranged layout (FAIL on the bar) (2026-11-29 08:54–09:47Z)

### 22.1 Summary
- **0 acked lost while every session was held.** The early verifier at T+40 s gave 97 905 acked, 0 missing, 0 empty streams on all 3 shards, with the D-13 view fix. The api did not restart.
- **FAIL on two bars. The third shard was acked, but the two shards that lost a replica never resumed, and most of the third shard's sessions gave up.**
  - **Shard A** (cluster-0 + cluster-4, kept both pods): tick acks in every 30 s window (258–300 per window from T+30 to T+135 s; r6b had 0). But only 10 of its 27 sessions stayed acked; 17 gave up resuming (T+64…72 s).
  - **Shard C** (P = cluster-2 stopped, cluster-3 promoted after 12.53 s): **0 acks after T+0.4 s.** `min-replicas-to-write 1` refuses every write on the promoted primary, because its only replica was P, which went down with the VM. So P's shard cannot resume after its promotion. Then P crash-looped on a bad AOF tail after the restart (F-E13-12 again, on P this time), so C kept no replica to the end.
  - **Shard B** (cluster-1; its only replica R = cluster-5 was on the stopped VM): **0 acks after T+0.4 s**, as allowed. R rejoined cleanly only after the boot-gate fix (§22.4).
- **New F-E13-14:** shard A's give-ups come from cross-shard control-plane keys, not from shard A.
  - Stream-ticket mints were refused 2 064 times ("ticket store unavailable, refusing the mint"): each `stream-ticket:<random>` key hashes to any shard, so with 2 of 3 shards refusing writes most resume tickets cannot be stored.
  - Also refused: the tenant's API-key rate-limit key (3 118 SETEX, slot 11494 on shard C), the api's WS instance registry key (2 331) and BullMQ queues (3 146 "Failed to queue job").
  - A session on a healthy shard therefore cannot resume while another shard is replica-less.
- **F-E13-13 mechanism found:** the gateway gives each audio stream a TTL (state TTL + resume replay age) and refreshes it with `PEXPIRE` on every keepalive tick (`refreshAudioStreamTtl`). `PEXPIRE` is a write, so on a replica-less shard it fails with NOREPLICAS ("Audio stream TTL refresh failed twice", 29 warnings, rate-limited), and the stream expires one TTL after its last good refresh.
  - The sampler shows all 38 shard-C keys gone at T+149…165 s and all 35 shard-B keys at T+165…181 s, while those shards took no writes at all (a DEL would have been refused).
  - The give-up sessions in r6b and r7 lost their streams the same way: no pod refreshed them any more.
  - **So acked audio on a shard that loses its replica is lost about 150–180 s later**, unless STT consumed it. This is acked loss over a longer horizon than the verifier's window.
- **Boot gate (F-E15-3 fix): held for the first time.** After `qm start 623`, `/data-medisk` was not mounted: its fsck recovered the journal and was clean, then the mount job was dropped (F-E15-3). k3s-agent stayed inactive, as the drop-in intends, so lab-cpu-4 and its two Valkey pods did not come back by themselves.
  - With the user's word ("Mount it and continue (Recommended)"), the chain was frozen at 09:26:54Z, the mount was started at 09:27:13Z and k3s-agent at 09:27:17Z, the node was Ready by 09:28:33Z, and the chain resumed at 09:28:51Z.
- **F-E13-9:** CLUSTER SLOTS hostnames only before and after (`ip_endpoints 0`).
- **Lab restored and green:** ConfigMap `sentinel`, 0 Cluster pods / PVCs, 0 NetworkChaos, 0 pods / nodes not ready, settings dramatiq (v48) / 30, recordings 0, both data mounts on lab-cpu-4. **local-lvm 86.72 %** (above the 86.5 % start gate).

### 22.2 Setup and approvals
- The user's own word in the L-LAB session: "Yes, run r8 (Recommended)", "Yes, one retry (Recommended)" (not needed), "Yes, if needed (Recommended)" (VM 411 trim; not needed), and during the run "Mount it and continue (Recommended)".
- api sha-be0f4f6b (ca96416efe37), digest gate passed 08:57:22Z. hope-api-869c59c6c7-n9clm on lab-cpu-3, started 08:58:13Z, 0 restarts through the run.
- Chain `e13chain-r8.sh` (sha256 38b4d7a2c927…, lab 60ab282), case `e13-case-r7.sh`, arranger `e13-arrange.py` (6006389828e2…), verifier with the D-13 fix (17623da19cfc…). Settings temporal (v47), trim 0.
- **Layout (arranger try 1, no role change needed):**

| Node | Pods | Note |
|---|---|---|
| lab-cpu-1 | cluster-1 (primary 5461-10922) | |
| lab-cpu-2 | cluster-4 (replica of 0) | unsafe (PG primary, Vault leader, CNPG operators) |
| lab-cpu-3 | cluster-0 (primary 0-5460), cluster-3 (replica of 2) | api node |
| **lab-cpu-4 (VM 623)** | **cluster-2 = P (primary 10923-16383), cluster-5 = R (only replica of cluster-1)** | eligible |

- The pick7 cross-check gave the same target. The gate after the arrangement was ok, and `cluster_state:ok` before the probe.
- **local-lvm:** 87.97 % after the Cluster bring-up. The chain's gate waited 90 s and re-trimmed: 85.44 %. Then the VM stop started.

### 22.3 Timeline (UTC, T0 = `qm stop 623` at 09:07:31.937)
| Time | T | Event |
|---|---|---|
| 08:54:45 | | trims: local-lvm 86.76 → 85.43 % |
| 08:57:20 | | r8 start; digest gate ok |
| ~08:57–09:03:21 | | Cluster up, clients switched, gate; arranged (no change needed) |
| 09:03:45 / 09:05:41 | | local-lvm 87.97 % → gate wait → 85.44 % |
| 09:05:54.9 | −97.0 | probe started (n100 × 200 s, hold 400 s) |
| 09:07:31.9 | 0 | `qm stop 623`; stopped rc 0 at T+2.3 s |
| 09:07:32.3 | +0.4 | last ack on shards B and C |
| 09:07:44.5 | +12.53 | cluster-3 `master`, `cluster_state:ok` |
| 09:08:11.9–09:08:31.5 | +40…+60 | early verifier: 0 acked missing |
| 09:08:30–09:09:04 | +58…+95 | give-ups: A 17 (T+64…72), B 28 (T+63…152), C 25 (T+58…95) |
| 09:09:32–09:10:03 | +120…+151 | `AUDIO_REPLAY_LOST`: B 3, C 6 |
| 09:10:01–09:10:33 | +149…+181 | all audio keys on shards C then B expire |
| 09:11:34.8 | +242.8 | `qm start 623` rc 0 |
| 09:11:45 | | boot: /data mounted; /data-medisk fsck clean, mount dropped; k3s-agent held |
| 09:19:21–09:20:23 | +710…+772 | final verifier (late: the rejoin wait could not succeed) |
| 09:20:40 | +788 | probe done |
| 09:26:54 | | chain main shell frozen (SIGSTOP); user's word asked |
| 09:27:13 / 09:27:17 | | `/data-medisk` mounted / k3s-agent started (user's word) |
| 09:28:02 | | cluster-2 (P) AOF load fails: `Bad file format reading … appendonly.aof.3.incr.aof`; CrashLoopBackOff |
| 09:28:33 / 09:28:51 | | lab-cpu-4 Ready; cluster-5 (R) rejoined / chain resumed (SIGCONT) |
| 09:33:04 | | cluster-check ready 5/6, `cluster_state:ok`, 3 masters, 2 replicas |
| 09:34:40 / 09:41:10 | | case done / gate after the case failed (replicas 2), as expected |
| 09:41:11–09:47:31 | | EXIT trap restore |

### 22.4 Results
**Failover, boot gate, F-E13-12**
| Measure | Value |
|---|---|
| `qm stop` → replica `master` + `cluster_state:ok` | **12.53 s** |
| VM off | 242.8 s |
| Boot gate | **held**: /data mounted 09:11:45; /data-medisk not mounted (fsck "recovering journal … clean", then the mount job dropped); k3s-agent inactive with RequiresMountsFor; drop-in sha256 9be48e4e… |
| Node back | only after the manual mount (user's word): Ready 09:28:33 |
| R (cluster-5) after the restart | rejoined as replica of cluster-1, restarts 0 |
| P (cluster-2) after the restart | **CrashLoopBackOff, 6 restarts by 09:34**, bad AOF incr file (F-E13-12) |
| api restarts | 0 |

**Acks per shard (client 1 s samples; sessions with ≥ 1 ack per 30 s window)**
| Window start (T+) | −30 | 0 | 30 | 60 | 90 | 120 | 150 | 180 → |
|---|---|---|---|---|---|---|---|---|
| A 0-5460 (kept both) | 27/27 | 27/27 | **10/27** | 10/27 | 10/27 | 6/27 | 0 (audio ended) | 0 |
| B 5461-10922 (lost R) | 35/35 | 35/35 | **0/35** | 0 | 0 | 0 | 0 | 0 |
| C 10923-16383 (P stopped) | 38/38 | 38/38 | **0/38** | 0 | 0 | 0 | 0 | 0 |

**Acks and durability, pod-wide (Prometheus, 30 s windows)**
| Window end | tick | resume | ready | unmet `topology` | unmet `reconnected` | unmet `error` | waits met / unmet |
|---|---|---|---|---|---|---|---|
| T−30 … T0 | 5 834–6 000 | 0 | 0–34 | 0 | 0 | 0 | 60 / 0 |
| T+15 | 3 564 | 28 | 0 | 2 | 2 | 0 | 34 / 8 |
| T+30 … T+135 | **192–300** | 140–224 | 0 | 0–2 | 0–2 | 11–30 | 0 / 28–30 |
| T+150 … T+165 | 28–100 | 102–126 | 0 | 0 | 0 | 12–26 | 0 / 12–26 |
| T+180 → T+420 | 0 | 28–84 | 2–58 | 0 | 0 | 0 | 0 / 0 |
- Over 1 705 s: unmet `error` 132, `topology` 2, `reconnected` 2. p99 XADD 59.9 ms, p99 durability wait 4.02 s, resume unwritten seqs 0.
- Every wait from T+30 s on was "unmet" (two primaries failed), yet shard A's live sessions were acked from the same waits: the fix's per-primary `metSessionIds`.

**Client per shard (`probe.json`)**
| Shard | Sessions | Acked / sent | Unacked at end | Unacked peak p50 / max | Last ack (p50 / max) | Gave up | `AUDIO_REPLAY_LOST` | SDK closes |
|---|---|---|---|---|---|---|---|---|
| A | 27 | 42 298 / 43 199 | 901 | 86 / 517 | T+10 / T+146 s | 17 (T+64…72) | 0 | 1013 × 28 |
| B | 35 | 32 165 / 49 073 | 16 908 | 154 / 1 597 | T+0 / T+0 | 28 (T+63…152) | 3 (T+120…127) | 1013 × 522, 4504 × 1, 1000 × 3 |
| C | 38 | 34 803 / 57 074 | 22 271 | 162 / 1 586 | T+0 / T+0 | 25 (T+58…95) | 6 (T+120…151) | 1013 × 588, 1000 × 6 |

**Verifier**
| Pass | Acked | Acked missing | Empty streams |
|---|---|---|---|
| Early, T+40 s (every session held) | 97 905 | **0** | 0 |
| Final, T+710 s | 109 266 | 109 266 (all head) | 100 (every key had expired or been removed by then) |
- The final pass is not a loss count: it ran after every audio key had gone (sampler: shard A's last keys at T+705 s). See F-E13-13 above for what that means for B and C.

**Error counts:** api 5 643 NOREPLICAS lines in the pod log (mostly BullMQ `bzpopmin` markers; the full follower log has 18 001 NOREPLICAS messages, 2 064 refused ticket mints, 3 118 rate-limit SETEX, 2 331 WS-registry SETEX, 3 146 failed job queues, 29 TTL-refresh warnings). stt 6 047 NOREPLICAS. MOVED / ASK / CLUSTERDOWN / TRYAGAIN / CROSSSLOT / READONLY 0.

**F-E13-9:** `ip_endpoints 0` before and after. After the restart: 10923-16383 cluster-3 only; 5461-10922 cluster-1 + cluster-5. cluster-2 and cluster-5 had no `myself` line in the first post-restart read (node still held).

**Sampler (audio keys / summed XLEN per primary):**
- cluster-0 (A): 27 keys, growing to 43 721 at T+149 s. Then 10 keys at T+247 s and 0 at T+705 s, as A's give-up and ended sessions' streams expired.
- cluster-1 (B): 35 keys, 37 525, flat from T+10 s; **0 at T+181 s**.
- cluster-3 (C): 38 keys, 35 544, flat from T+10 s; **0 at T+165 s**.

### 22.5 Findings
| ID | Finding | Evidence | Next |
|---|---|---|---|
| **F-E13-11** | Fixed for the healthy shard: shard A was acked through the stop while two primaries failed every wait | 192–300 tick acks per window, T+30…T+135 s | — |
| **F-E13-12** | Recurred, on the stopped primary P this time | cluster-2 CrashLoopBackOff, bad AOF incr, 6 restarts | `aof-load-truncated yes` or a repair step; orchestrator's call |
| **F-E13-13** (mechanism) | An audio stream on a replica-less shard expires ~150–180 s after the stop: the gateway's TTL refresh is a `PEXPIRE` write that NOREPLICAS refuses. Acked audio not yet consumed is lost then | all B / C keys gone at T+149…181 s with no writes possible; 29 "TTL refresh failed twice" warnings | Gateway / ops decision: e.g. refresh-free TTL while held, or `min-replicas-to-write 0` with a different durability rule |
| **F-E13-14** (new) | Cross-shard control-plane keys make every session depend on every shard. Stream tickets (`stream-ticket:<random>`), the tenant API-key rate-limit key, the WS instance registry and BullMQ queues land on arbitrary shards. With two shards replica-less, 2 064 ticket mints were refused, and 17 of 27 sessions on the healthy shard gave up resuming | api follower log counts; A's give-ups had no successful resume after their 1013 close | Hash-tag the ticket key to the session's slot (`stream-ticket:{<sessionId>}…`), make the rate limiter fail open on NOREPLICAS; orchestrator's call |
| **F-E15-3** | Recurred on VM 623; the boot gate held as designed, but the node then stays out until a person mounts the disk | bootgate lines, 09:11:45 boot, fsck clean, mount dropped | A retry / `x-systemd.device-timeout` or an `After=systemd-fsck@` ordering fix for the medisk mount; orchestrator's call |

### 22.6 Deviations
- Chain frozen 09:26:54–09:28:51Z for the manual mount (user's word), as in E-15 r2.
- The final verifier ran at T+710 s because the rejoin loop waited for P, which could not return while the node was held; its result is not used as a loss count.
- local-lvm 87.97 % after the Cluster bring-up (0.03 under the stop); the chain's gate re-trimmed to 85.44 % before the stop.
- Keys: the case cleanup unlinked 334 keys (62 qualifying sessions); 38 sessions were "not closed" and kept, and they went with the Cluster PVCs at the restore.

### 22.7 Cleanup
- Case: 334 keys unlinked; recordings 473 MiB / 460 objects deleted.
- Restore 09:41:11–09:47:31: NetworkChaos 0; sampler and watchers stopped; `e13-updown.sh down` (ConfigMap → Sentinel, clients restarted, Cluster objects and 6 PVCs deleted, 0 left at 09:46:47); settings dramatiq (v48) / 30; recordings 0; `e14-check` pg 3/3, vault 3 / 1 leader, silo 4/4, valkey replicas 2, 0 pods / nodes not ready.
- 09:47:49Z: 0 pods not ready, all lab VMs running, lab-cpu-4 `/data` + `/data-medisk` mounted, k3s-agent active. local-lvm 86.72 %.

### 22.8 Raw data
- `E-13-raw/e13r8.tgz` (sha256 f13eb4aba9268de3…): `e13r8-vmstop/` (events, failover, watch, xlen, verify-early / verify, probe-early / probe, acktl, metrics, api / stt / valkey logs) and `e13r8-chain.log` (arranger and pick data).
- `E-13-raw/e13r8-analysis.txt`: per-shard verifier, ack-window and client tables; Prometheus table; sampler table; api follower-log message counts.

### 22.9 Caveats
- One VM stop, one api pod, 100 sessions.
- The F-E13-14 cause of shard A's give-ups is inferred from the gateway log counts and the absence of successful resumes; the SDK does not log each ticket request.
- Whether the expired B / C audio had been consumed by STT before it expired was not measured per frame.

## 23. r9: the fixed Cluster, 3 × 2 replicas + AOF repair (plan and pre-checks, 2026-11-29)

### 23.1 Decision and scope
- **OD-W7-65** (the user's "Fix Cluster now" in the orchestrator's session).
- **Lab overlay `valkey-cluster/`:** 3 primaries × 2 replicas (9 pods, `--cluster-replicas 2`), each shard's 3 pods on 3 different lab-cpu nodes, `min-replicas-to-write 1` kept, and an AOF-tail repair before `valkey-server`.
- **Then E-13 r9 on api sha-be0f4f6b (no build):** (a) VM stop of a node holding a primary and a replica of another shard; (b) the r7 partition.
- **Approvals:** the user's own word in the L-LAB session:
  - "Yes, change and run r9 (Recommended)";
  - "Yes, before r9 (Recommended)" for the VM 411 trim;
  - "Yes, if fsck was clean (Recommended)" for mounting /data-medisk and starting k3s-agent on the stopped VM without asking again when its fsck was clean.

### 23.2 Overlay changes (lab repo)
- **StatefulSet:** `replicas: 9`. `nodeAffinity lab.hope/role In [cpu]` plus a `topologySpreadConstraints` max skew 1 on the hostname (DoNotSchedule) gives 3/2/2/2 over lab-cpu-1..4 (the gpu and srv nodes are tainted anyway).
- **Create Job:** 9 nodes, `--cluster-replicas 2`.
- **Kustomization:** 9 seeds.
- **Memory budget:**
  - `maxmemory 768mb` stays; limit 1 Gi, request 256 Mi per pod. At most 3 pods on a node = 3 Gi of limits.
  - lab-cpu-3/4 have 12 Gi allocatable (2.9 / 4.6 Gi used), lab-cpu-1/2 have 24 Gi (8.4 / 10.6 Gi used), so no change is needed.
  - The runs so far peaked at ~330 MB used_memory per primary.
- **`aof-repair.sh`** (in the ConfigMap, run first in the container):
  - It checks the multi-part AOF with `valkey-check-aof <manifest>`.
  - It repairs only when the fault is in the LAST incr file: it copies that file, runs `valkey-check-aof --fix` with the `y` answer piped in (non-interactive), keeps the cut bytes as `/data/aof-repair/<time>-<file>.cut-tail` on the same PVC, and logs `AOF-REPAIR file= bytes_before= bytes_after= bytes_cut=`.
  - A fault elsewhere stops the pod (exit 1) instead of losing data silently.
- **Scripts:**
  - `e13-updown.sh` (NP=9);
  - `e13-arrange9.py`: SPREAD + TARGET with the fewest CLUSTER REPLICATE / FAILOVER moves, each move only while its source shard keeps another replica;
  - `e13-case-r9.sh`: 9-pod loops; the failover is any replica of the victim becoming master; `END_VERIFY=1`; `MEDISK_FIX=1`, which mounts only when the journal shows `lab-medisk: clean,`;
  - `e13chain-r9.sh`, plus the verifier, sampler, keyclean and watcher extended to 9 pods.

### 23.3 What Valkey 9.1.3 already covers (test pod, 09:56Z)
- `aof-load-truncated yes` is the default. A **partial last command** (37 bytes cut) loads anyway: 2 999 / 3 000 keys, with the log line "Truncating the AOF … loaded anyway because aof-load-truncated is enabled".
- **No setting tolerates a zero-filled block.** `config get aof*` lists `aof-load-truncated`, `aof-rewrite-cpulist`, `aof-rewrite-incremental-fsync`, `aof-timestamp-enabled` and `aof-use-rdb-preamble`, and nothing for corrupt tails.
- `valkey-check-aof` handles the multi-part manifest ("Start to check INCR files", "All AOF files and manifest are valid").

### 23.4 Repair proof on a copy (throwaway pod `e13aof/aoftest`, Valkey 9.1.3 by digest, emptyDir; 3 000 keys written with `appendfsync always`, then `kill -9`)
| Fault in the last incr file (694 916 bytes) | Starts without repair? | `aof-repair.sh` | After repair |
|---|---|---|---|
| Last 4 096 bytes zero-filled (the F-E15-2 / F-E13-12 shape) | **No**: "Bad file format reading the append only file" | cut 4 176 bytes (ok_up_to 690 740); tail kept (4 176 bytes) | **starts, 2 982 / 3 000 keys** (the 18 commands in the zeroed block are lost; a Cluster replica resyncs them from its primary) |
| 4 096 zero bytes appended | **No**, same error | cut 4 096 bytes | starts, 3 000 / 3 000 |
| Partial last command (37 bytes cut) | yes (`aof-load-truncated`) | cut 195 bytes | starts, 2 999 / 3 000 |
| Base RDB damaged (not the last incr file) | — | **refused**: "the fault is not in the last incr file", exit 1 | not repaired (by design) |
- The pod and its namespace were deleted after the test. Log: `/root/e13/aoftest.log` on lab-srv-1, copied to `E-13-raw/e13r9-aoftest.log`.

### 23.5 Runs (chain `e13chain-r9.sh`)
- **Setup:** settings temporal / trim 0; `e13-updown.sh up` (9 pods), gate (9/9 ready, 3 masters, 6 replicas); `e13-arrange9.py`. The chain stops before any case if SPREAD + TARGET is not met after one Cluster down/up.
- **(a) `e13r9-a-vmstop`:** n100 × 200 s, `qm stop` of the TARGET node's VM at +90 s, off 240 s, hold 400 s. Verifier passes at T+40 s (held), right after every session ended (`END_VERIFY`), and at the usual time. Boot gate, and the medisk fix if needed. Restart counts and `aof-repair` lines of every pod.
- Then a full gate and a SPREAD check.
- **(b) `e13r9-b-partition`:** the r7 partition (60 s at +90 s, a primary off the api node), with the same verifier passes.
- **Per case:** F-E13-14 counters from the api follower log (refused ticket mints, rate-limit / registry SETEX failures, failed queue jobs, TTL-refresh warnings, NOREPLICAS).

### 23.6 Bars (the orchestrator's)
- 0 acked lost, including the verify right after every session has finished normally.
- Every shard acked in every 30 s window after T+30 s.
- 0 NOREPLICAS after the promotion.
- 0 give-ups caused by F-E13-14 keys.
- No api restart.
- The restarted node rejoins without a crash loop; if its AOF is repaired, the bytes cut are reported.
- **Limit stated before the run:** an audio key lives one TTL after its last refresh, so the "after every session has ended" pass runs straight after the probe ends and reports how many streams are still there.

### 23.7 Disk
- 09:54Z: lab prune + fstrim 86.73 → 85.55 %. VM 411 `fstrim /` freed 55.9 GiB (62.39 → 48.20 %), so local-lvm was 83.48 %.

## 24. r9 results: the fixed Cluster holds at the Valkey level; the run FAILS on the api's Redis client (2026-11-29 10:03–11:2xZ)

### 24.1 Summary
- **What the Cluster fix (OD-W7-65) changed, and it held**, case (a), VM stop of lab-cpu-4:
  - **0 NOREPLICAS** in the api and stt logs (r8: 5 643 / 6 047). All F-E13-14 counters were 0 (ticket mints refused, rate-limit / registry SETEX, failed queue jobs, TTL-refresh warnings; r8: 2 064 / 3 118 / 2 331 / 3 146 / 29).
  - **The AOF repair worked live.** cluster-3 (R) came back with a bad incr tail; `aof-repair.sh` cut **904 bytes** of `appendonly.aof.4.incr.aof` (47 546 368 → 47 545 464), kept the tail on its PVC, and the pod started and rejoined. cluster-1 (P)'s AOF was clean. Restart counts 1 / 1 (the node reboot), no crash loop (F-E13-12 fixed).
  - **Failover** to cluster-6 in **12.22 s**. P rejoined as a replica at T+277.6 s.
  - **Boot gate:** both data disks mounted (10:34:06 / 10:34:07), k3s-agent active 10:34:13. F-E15-3 did not recur this time.
  - **Early verify** (T+40 s, every session held): **105 860 acked, 0 missing.**
- **The run FAILS the pass line, for reasons outside Valkey:**
  - **F-E13-16 (new, blocking): the api's Redis Cluster client stays stuck after a node loss.**
    - "Command timed out" began at the VM stop (10:29:58Z): 479 in the first minute, then ~125 per minute without a break through case (b). The api's own "treating the link as dead and reconnecting" fired 15 times without curing it.
    - The durability wait failed with it ("Audio durability wait failed — Command timed out").
    - In case (b) **every one of the 100 session creates** (`POST /audio/transcription-jobs/stream/session`) failed with "Command timed out", so case (b) has **no sessions**.
    - From 10:46:16Z, about 23 s into the partition, the readiness probe returned 503 "Redis is unreachable" and **never recovered**: the api was still not ready at 11:15Z, when the restore's rollout restart replaced it.
    - Most likely the client keeps sockets to the old IPs of pods on the powered-off VM: no TCP reset arrives, the nodes are keyed by hostname, and the pods came back on new IPs (F-E13-9's risk). This is a reading, not proven.
  - **Give-ups on every shard:** 46 of 100 sessions (A 14, B 15, C 17) at T+59…73 s. They follow from F-E13-16 (stuck commands, shed sockets, resumes that run out of their window) and from **the stopped VM also hosting one of the two STT pods** (`hope-stt-954549b74-6lc26` on lab-cpu-4: all 100 sessions "Session recovered" on the other pod). The test did not exclude STT from the victim node (D-15).
  - **Shard C (lost replica R, kept one) had 0 acked sessions in T+30…60 s,** with 116 SDK 4504 (ack-stall) closes. Candidate cause: the durability wait asks every online replica, and the dead R counts as online until Valkey drops it. Not proven (F-E13-15, candidate).
  - **api restart:** the r9 api (hope-api-8576c6b57c-sl8jl) restarted once at 10:21:49Z, at start-up during the client switch and before any case: "VaultSecretsProvider.boot() FATAL: cannot authenticate to Vault … timeout of 5000ms" while all 10 clients restarted. No restart during the cases.
- **Case (b) partition:** the failover itself worked: cluster-8 `master` in **24.11 s**, cluster-2 rejoined at T+117.4 s, chaos removed. No sessions ran (F-E13-16), so nothing is scored.
- **Verify after the sessions ended (case a):** 115 795 of 178 089 acked frames missing, 66 empty streams, all at the head. Every empty stream at the held verify (31) belongs to a session that gave up; the rest are expired keys of ended sessions (F-E13-13 mechanism, §22). It is not a loss count. **0 interior missing** in every pass.
- **Lab:** restored by the chain's EXIT trap (§24.7). Chaos Mesh left one empty PodNetworkChaos record per partition target pod (teardown list).

### 24.2 Setup
- **Approvals:** the user's own word in the L-LAB session: "Yes, change and run r9 (Recommended)", "Yes, before r9 (Recommended)" (VM 411 trim, done), "Yes, if fsck was clean (Recommended)" (not needed).
- **Try 0** (10:03–10:19Z) ended in setup: chain bug D-14 (an unbound `$2` in a pipeline subshell ran the EXIT restore). No case ran. Fixed in lab 020c000e. The restart is try 1, 10:20:13Z.
- **Bring-up:** 9 pods Ready, 3 masters / 6 replicas (gate try 4, 10:27:17Z). The arranger found SPREAD ok and a TARGET with **no move needed**:

| Node | Pods (shard = primary's name) |
|---|---|
| lab-cpu-1 | cluster-2 (P of C 10923-16383), cluster-4 (A) |
| lab-cpu-2 | cluster-0 (P of A 0-5460), cluster-6 (B), cluster-8 (C) |
| lab-cpu-3 | cluster-5 (A), cluster-7 (B) |
| lab-cpu-4 (VM 623, victim) | **cluster-1 (P of B 5461-10922), cluster-3 (replica of C)** |

- The api was on lab-cpu-2; STT pods were on lab-cpu-4 and lab-cpu-2.
- local-lvm: 83.80 % after the start trims, 84.51 % before (a), 83.74 % before (b).

### 24.3 Timeline (UTC; Ta = `qm stop 623` 10:29:53.588; Tb = partition 10:45:53.462)
| Time | T | Event |
|---|---|---|
| 10:20:13 | | r9 try 1 start; digest gate ok |
| 10:21:49 | | the new api crashes at boot (Vault auth timeout); restarts, then Ready |
| 10:27:17 / 10:27:25 | | gate ok / arranged (no move) |
| 10:28:16.7 | Ta−96.9 | probe (a) started |
| 10:29:53.6 | Ta | `qm stop 623` |
| 10:29:58 | Ta+5 | first "Command timed out" (durability wait) |
| 10:30:05.8 | Ta+12.2 | cluster-6 `master`, `cluster_state:ok` |
| 10:30:33–10:30:50 | Ta+40…57 | early verify: 105 860 acked, 0 missing |
| 10:30:52–10:31:06 | Ta+59…73 | 46 give-ups (all shards) |
| 10:33:56 | Ta+242.4 | `qm start 623` |
| 10:34:06–10:34:13 | | both data disks mounted, k3s-agent active (gate passed) |
| 10:34:26 / 10:34:28 | | cluster-1 AOF clean, loaded / cluster-3 AOF-REPAIR cut 904 bytes |
| 10:34:31 | Ta+277.6 | cluster-1 rejoined as replica |
| 10:34:38–10:35:11 | Ta+284…318 | held verify |
| 10:40:33 / 10:40:36–10:41:22 | Ta+640 / +642…689 | probe (a) done / verify after the sessions ended |
| 10:43:29 | | gate ok (9/9, 3 / 6); SPREAD ok |
| 10:44:12 | Tb−101 | probe (b) started: 100 / 100 session creates fail ("Command timed out" → "Transcription is temporarily unavailable") |
| 10:45:53.5 / 10:45:55.9 | Tb / Tb+2.4 | partition / chaos applied |
| 10:46:16 | Tb+23 | api readiness 503 "Redis is unreachable" (until the restore) |
| 10:46:17.6 | Tb+24.1 | cluster-8 `master`, `cluster_state:ok` |
| 10:47:48 / 10:47:50.8 | Tb+115 / +117.4 | chaos gone / cluster-2 rejoined |
| 11:15:55 | | gate after (b) FAILED (api not ready); E13R9-DONE; restore |

### 24.4 Results, case (a) VM stop
**Acks per shard (sessions with ≥ 1 ack per 30 s window)**
| Window start (Ta+) | −30 | 0 | 30 | 60 | 90 | 120 | 150 → |
|---|---|---|---|---|---|---|---|
| A 0-5460 (untouched) | 23/23 | 23/23 | 9/23 | 9/23 | 9/23 | 6/23 | 0 (audio ended) |
| B 5461-10922 (P stopped → cluster-6) | 35/35 | 26/35 | 20/35 | 20/35 | 20/35 | 14/35 | 1 → 0 |
| C 10923-16383 (lost replica R) | 42/42 | 17/42 | **0/42** | 25/42 | 25/42 | 19/42 | 1 → 0 |

**Pod-wide (Prometheus):**
- Tick acks fell to 292 in the Ta+30 window, then 738–1 136 (Ta+45…75), then 2 454–3 158 (Ta+90…135).
- Unmet over 867 s: `error` 2, `topology` 2, `reconnected` 2. Waits met 0 in Ta+30…60, back to 54–60 from Ta+90.

**Client per shard**
| Shard | Sessions | Gave up | `AUDIO_REPLAY_LOST` | SDK closes | Unacked peak p50 / max | Unacked at end |
|---|---|---|---|---|---|---|
| A | 23 | 14 (Ta+64…73) | 0 | 1013 × 23 | 84 / 129 | 951 |
| B | 35 | 15 (Ta+59…68) | 0 | 1013 × 36 | 192 / 232 | 1 215 |
| C | 42 | 17 (Ta+67…73) | 0 | 4504 × 116, 1013 × 26 | 778 / 788 | 2 341 |

**Verifier**
| Pass | Acked | Missing (head / interior) | Empty streams | Of those, gave up |
|---|---|---|---|---|
| Early, Ta+40 s (all held) | 105 860 | **0 / 0** | 0 | — |
| Held, Ta+284 s | 178 089 | 28 255 / 0 | 31 (A 14, C 17) | 31 |
| After every session ended, Ta+642 s | 178 089 | 115 795 / 0 | 66 | 31 + 35 expired |

**api (pod scan):** 0 restarts during the case; "Command timed out" 2 041 by the end of (a) and 2 499 by the end of (b); "Stream session store is unavailable" (503) 20; durability wait failed 2.

**Error counts:** api 55 lines matching the Redis error pattern, NOREPLICAS 0, MOVED / ASK / CLUSTERDOWN / TRYAGAIN / CROSSSLOT / READONLY 0. stt 0.

### 24.5 Results, case (b) partition
- Failover 24.11 s (cluster-8). The isolated cluster-2 rejoined at Tb+117.4 s. NetworkChaos removed (0 left).
- Probe: 100 / 100 sessions failed to start ("HopeAPIError: Transcription is temporarily unavailable. Please retry."). All three verifier passes saw 0 sessions.
- F-E13-14 counters for the r9 api after (b): 1 SETEX failure, everything else 0.

### 24.6 Findings
| ID | Status after r9 |
|---|---|
| **F-E13-12** | **Fixed by the AOF repair** (cluster-3: 904 bytes cut, clean start, rejoined; test-pod proof in §23.4) |
| **F-E13-14** | **Not reached with 2 replicas per shard:** 0 refused tickets / SETEX / queue failures (the replica-less shard is gone). The key-placement design issue stays for any shard that does lose all replicas |
| **F-E13-13** | 0 TTL-refresh failures with 2 replicas; the end-of-session verify still sees ended sessions' streams expire (by design of the TTL) |
| **F-E13-16** (new) | The api's ioredis Cluster client does not recover from a powered-off node: "Command timed out" for 15+ min, every new session refused, readiness "Redis is unreachable" until a restart. Gateway / client config (commandTimeout, keepAlive, DNS re-resolve of hostnames, a forced slot refresh or reconnect on timeout); orchestrator's call |
| **F-E13-15** (candidate) | Shard C's 30 s ack gap after losing one of its two replicas: the "all online replicas" wait may count the dead replica until Valkey drops it |
| **D-15** | The VM-stop node also ran an STT pod; the next run must keep STT (and the api) off the victim node |
| **D-14** | Chain bug, try 0 (fixed) |

### 24.7 Cleanup
- Case (a): keys cleaned per the window; recordings deleted. Case (b): 0 keys to unlink (no sessions), recordings 0.
- EXIT trap restore from 11:15:57Z: NetworkChaos 0; watchers and sampler stopped; `e13-updown.sh down` (ConfigMap → Sentinel, clients restarted, which also replaced the stuck api; Cluster objects and 9 PVCs deleted); settings restored; recordings cleaned; `e14-check`; trims. Final state in §24.9.

### 24.8 Raw data
- `E-13-raw/e13r9.tgz` (sha256 4032f82afb505755…): `e13r9-a-vmstop/`, `e13r9-b-partition/`, `e13r9-chain.log`, `e13r9-chain-try0.log`.
- `E-13-raw/e13r9-analysis.txt`: shard tables, Prometheus table, api counters.
- `E-13-raw/e13r9-aoftest.log`: the test-pod proof.

### 24.9 Final lab state (11:21:56Z)
- ConfigMap `sentinel`; 0 Cluster pods / PVCs (0 left at 11:20:48Z); 0 NetworkChaos; 0 pods / nodes not ready; a fresh api (hope-api-7c9b7dc4b5-kwx7m, 1/1, 0 restarts).
- Settings dramatiq (v52) / trim 30; recordings 0; `e14-check` pg 3/3, vault 3 / 1 leader, silo 4/4, valkey replicas 2.
- All lab VMs running. local-lvm 84.79 %.
- 53 empty PodNetworkChaos records (one per pod Chaos Mesh touched in the partitions); kept for teardown with the earlier three.

### 24.10 Caveats
- One VM stop; the partition has no session data.
- The F-E13-16 cause (stale sockets to the old pod IPs) is inferred from the timing and the restart cure, not traced in the ioredis client.
- The api follower log for the r9 api is partial (the follower started at the switch and does not include the restarted container's first boot).

## 25. r10: r9 again on the F-E13-16 fix (plan, 2026-11-29)

### 25.1 Build and decisions
- **F-E13-16 fix:** dev-2.3 5f53865f6 (`installClusterDeadLinkRecycle`). Every node the Cluster adds gets the command-role dead-link recycle, and a dead link also refreshes the slot map, at most once per command deadline.
- **F-E13-15** is recorded by the orchestrator as bounded by `repl-timeout` (60 s). The wait is not made lag-bounded (OD-W7-63).
- **Lab build C:** cicd 23032849 = dev-2.3 0006a3ec4, pipeline 1799, build-api 36495 success, tag `sha-23032849`, api digest sha256:b2b738e4fab2…, lab-image-sync 36531 (api only).
- **scan-gitleaks 36529 failed: 49 findings, all false positives in `E-13-raw/e13r9-analysis.txt`.** Rule generic-api-key on lines `api …: hope-api-<pod>`. Reworded in hope-v2 a5ad149e3; a local `gitleaks dir` on E-13-raw now finds 0. The image is not affected.
- **Disk:** local-lvm 87.19 % after the build (VM 411 64.19 %), lab prune + fstrim → 85.87 % (12:27Z).

### 25.2 Changes from r9 (lab repo)
- **D-15 (victim free of api and STT):** `e13-arrange9.py` with `AVOID_APP_NODES=1` treats a node with any hope-api or hope-stt pod as ineligible.
- **Fallback if no node fits** (user's word: "Yes, temporary patch (Recommended)"):
  - arrange without that rule;
  - add a preferred node anti-affinity term (weight 100, `kubernetes.io/hostname NotIn [victim]`) to hope-stt and hope-api, roll both out, and re-check;
  - the restore removes that term again.
- **`e13-apiwatch.sh`:** every 5 s, the api pods' Ready condition and restart count, and the cumulative "Command timed out" / "Redis is unreachable" counts from the full follower log. These are the bars that the timeouts stop within ~15 s of the failover and that readiness stays 200.
- **No re-placement retry:** if neither path gives SPREAD + TARGET, case (a) is not run.

### 25.3 Cases and bars
- Cases as r9: (a) VM stop (EARLY_S 40, END_VERIFY, MEDISK_FIX), then (b) partition, each after a full gate and a SPREAD check. Partition split-brain from the isolated primary's XADD counter.
- **Pass line (the orchestrator's):**
  - 0 acked lost, held and after the sessions end;
  - every shard acked in every 30 s window after T+30 s, except up to 60 s on a shard that lost a replica (F-E13-15);
  - 0 NOREPLICAS and 0 F-E13-14 give-ups;
  - api "Command timed out" stops within ~15 s of the failover;
  - readiness stays 200;
  - no api restart.
- Limit as r9: the after-end verify reports streams that have expired by TTL.

### 25.4 Approvals
- The user's own word in the L-LAB session, 2026-11-29:
  - "Yes, deploy and run r10 (Recommended)": sync + deploy the api only, the Cluster, VM stop ×1, partition ×1, cleanup, restore; same rules as r9 plus the api/STT-free victim.
  - "Yes, temporary patch (Recommended)".
  - "Yes, if needed (Recommended)": VM 411 trim.

## 26. r10 results: the F-E13-16 fix holds; the partition passes; the VM stop misses one bar by ~5 s (2026-11-29 12:30–13:14Z)

### 26.1 Summary
- **The api now recovers from a node loss (F-E13-16 fixed).**
  - **VM stop:** "Command timed out" rose to 167 by Ta+12 s and to 170 by Ta+26 s, then stopped. The last one came 13.8 s after the failover was observed. r9 had 2 041 over 15+ min.
  - **Partition:** the timeouts rose to 288 and stopped at Tb+23.5 s, 12.9 s after the failover. r9 refused every session.
  - **Readiness:** ready in all 320 five-second samples, with 0 "Redis is unreachable". The api was the same pod for the whole run, with 0 restarts.
- **Partition (case b): PASSES every bar.**
  - Failover in 10.57 s (cluster-3).
  - **0 acked lost** held and after the sessions ended (250 107 acked, 0 missing, 0 empty).
  - Every shard was acked in every 30 s window; the longest gap between acks was 22 s.
  - 0 give-ups and 0 `AUDIO_REPLAY_LOST`.
  - **Split-brain: 0 XADDs.** The isolated primary's XADD counter stayed at 115 498 from Tb+1.6 s until it rejoined. It went minority / CLUSTERDOWN at Tb+8.5 s, before the new primary was elected at Tb+10.57 s, so the two never took writes at the same time.
- **VM stop (case a): passes every bar but one, by ~5 s.**
  - 0 acked lost held, 0 NOREPLICAS, 0 give-ups.
  - Shards B and C were acked in every window. C's primary was stopped and failed over to cluster-5 at Ta+6.7 s.
  - **Shard A, which lost one of its two replicas, had no acks for 65 s (p50; max 66.3 s).** That is past the 60 s allowance for F-E13-15. Its windows were 7/29 for Ta+0…30, 0/29 for Ta+30…60, and 29/29 from Ta+60.
  - The cause is the F-E13-15 mechanism: the durability wait came back `short` 22–28 times per 15 s for Ta+45…90, until `repl-timeout` dropped the dead replica. Orchestrator's call whether the 60 s bound includes the ~5 s of detection and ack interval.
- **F-E13-14:** 0 give-ups.
  - (a): 60 SETEX failures, 30 of them the api's own socket-registry keys, at Ta+7.7…8.6 ("Command timed out").
  - (b): 9 stream-ticket mints refused and 9 SETEX failures ("Connection is closed") at Tb+10.3…11.3, plus 1 TTL-refresh warning.
  - In both cases every affected session resumed.
- **D-15 resolved:** with `AVOID_APP_NODES=1` the arranger found lab-cpu-3, which runs no api or STT pod, so no temporary anti-affinity patch was needed.
- **AOF repair worked live again:** 916 bytes cut on cluster-8.
- **D-16 (new; detection only):** the chain logged "NO-SWITCH" for the partition. Its detector read the isolated victim's own stale view. The Valkey logs show the real failover.
- **Lab restored:** Sentinel; 0 Cluster objects or PVCs; local-lvm 86.15 %. One STT pod and one pooler pod were evicted on lab-cpu-1 for ephemeral storage during the restore rollout; their replacements are Running.

### 26.2 Setup
- **Approvals:** the user's own word in this session. "Yes, deploy and run r10 (Recommended)"; "Yes, temporary patch (Recommended)" (not needed); "Yes, if needed (Recommended)" (VM 411 trim, not needed).
- **Build:** api `sha-23032849` (dev-2.3 0006a3ec4, includes 5f53865f6), digest sha256:b2b738e4fab2… on hope-api, hope-checkpoint-worker and hope-model-publisher. Lab pin a58e744.
- **Chain** `e13chain-r10.sh` as `e13chain-r9.sh`, plus the AVOID arrange, the fallback patch (unused) and `e13-apiwatch.sh`. Started 12:30:47Z; gate ok 12:37:42 (9/9, 3 masters / 6 replicas).
- **Arrange (AVOID_APP_NODES=1):** the api was on lab-cpu-1, STT on lab-cpu-2 / lab-cpu-4, and lab-cpu-2 is unsafe, so lab-cpu-3 was the only eligible node. 3 changes:
  - REPLICATE cluster-3 → cluster-0;
  - REPLICATE cluster-5 → cluster-2;
  - FAILOVER on cluster-8.
  - SPREAD ok; TARGET lab-cpu-3 P=cluster-8, R=cluster-3, a replica of cluster-0.

| Node | Pods at case (a) |
|---|---|
| lab-cpu-1 | api; cluster-2 (C), cluster-6 (B) |
| lab-cpu-2 (unsafe) | STT; cluster-0 (P of A 0-5460), cluster-5 (C), cluster-7 (B) |
| lab-cpu-3 (VM 622, victim) | **cluster-8 (P of C 10923-16383), cluster-3 (replica of A)** |
| lab-cpu-4 | STT; cluster-1 (P of B 5461-10922), cluster-4 (A) |

- **Case (b) layout** (`arrange check-b`):
  - P of A = cluster-0 on lab-cpu-2, with replicas cluster-3 (lab-cpu-3) and cluster-4 (lab-cpu-4);
  - P of B = cluster-1;
  - P of C = cluster-5, after case (a).
  - **Victim: cluster-0.** It is a primary and not on the api node, so lab-cpu-2 being unsafe does not matter for a partition.
- **local-lvm:** 85.86 % at the start, 86.41 % before (a), 86.66 % after (a), 86.02 % before (b), 86.11 % after (b), 86.00 % after the restore, 86.15 % at 13:2xZ. Never at the 88 % stop.

### 26.3 Timeline (UTC; Ta = `qm stop 622` issued 12:40:36.333; Tb = partition kill 12:56:40.053)
| Time | T | Event |
|---|---|---|
| 12:30:47 | | r10 chain start; digest gate ok |
| 12:37:42 / 12:38:11 | | gate ok / arranged (3 changes) |
| 12:38:59.2 | Ta−97.2 | probe (a) started |
| 12:40:36.3 / 12:40:38.6 | Ta / Ta+2.2 | `qm stop 622` / node stopped |
| 12:40:43.0 | Ta+6.7 | cluster-5 wins the election (valkey log) |
| 12:40:44.0–12:40:44.9 | Ta+7.6…8.6 | api: 67 Lua EVAL, 60 SETEX, 33 GET "Command timed out"; 10 × 503 "Stream session store unavailable" |
| 12:40:48.9 | Ta+12.6 | chain sees cluster-5 `master` + `cluster_state:ok` |
| 12:40:51–12:41:52 | Ta+15…75 | shard A: 114 SDK 4504 ACK_STALL closes; durability `short` |
| 12:41:02.6 | Ta+26.3 | last "Command timed out" (heartbeat) |
| 12:41:16–12:41:33 | Ta+40…57 | early verify: 115 556 acked, 0 missing |
| ~12:41:42 | Ta+~65 | shard A acks resume |
| 12:44:39 / 12:44:49 / 12:44:55 | Ta+242.7 | `qm start 622` / both data disks mounted / k3s-agent active (gate held) |
| 12:45:05 | | cluster-8 AOF-REPAIR cut 916 bytes; cluster-3 AOF clean |
| 12:45:13.5 | Ta+277.1 | cluster-8 rejoined as replica |
| 12:45:19–12:45:55 | Ta+283…319 | held verify: 250 113 acked, 0 missing |
| 12:51:21 / 12:51:23–12:52:13 | Ta+645 / +647…696 | probe (a) done / verify after the sessions ended |
| 12:54:20 | | gate ok after (a) |
| 12:54:58.2 | Tb−101.9 | probe (b) started |
| 12:56:40.1 / 12:56:42.4 | Tb / Tb+2.3 | partition kill / chaos applied |
| 12:56:41.7 | Tb+1.6 | last watcher sample with cluster-0 reachable: XADD calls 115 498 (unchanged afterwards) |
| 12:56:44.8 | Tb+4.7 | first api "Command timed out" |
| 12:56:48.6 | Tb+8.5 | cluster-0: "I am part of a minority partition" (cluster down) |
| 12:56:50.6 | Tb+10.57 | cluster-3 wins the election (epoch 12); the other replica (10.42.7.166) partial-resyncs to it (0 bytes) |
| 12:56:51.3 | Tb+11.3 | 9 stream-ticket mints refused |
| 12:57:03.6 | Tb+23.5 | last "Command timed out" |
| 12:57:15–12:57:33 | Tb+35…53 | early verify: 138 672 acked, 0 missing |
| 12:57:44.7 | Tb+64.6 | chain: "NO-SWITCH observed in 60 s" (D-16) |
| 12:57:47.0 / 12:58:08.8 / 12:58:32.8 / 12:58:39.6 | Tb+66.9…119.6 | chaos delete / finalizer forced / finalizers cleared / gone |
| 12:57:46.7 | Tb+66.6 | cluster-0 reconfigures itself as a replica of cluster-3; partial resync refused (offset 397 543 489 vs 397 520 201); full resync 12:57:51 |
| 12:58:42.0 | Tb+122.0 | chain sees cluster-0 rejoined |
| 12:59:34–13:00:01 | Tb+173…201 | held verify: 250 107 acked, 0 missing |
| 13:02:45 / 13:02:47–13:03:20 | Tb+365 / +367…400 | probe (b) done / verify after the sessions ended |
| 13:05:23 / 13:05:25 | | gate ok after (b) / E13R10-DONE, restore start |
| 13:13:49 | | restore done |

### 26.4 Results, case (a) VM stop
**Acks per shard (sessions with ≥ 1 ack / sessions with frames still to be acked, per 30 s window)**
| Window start (Ta+) | −30 | 0 | 30 | 60 | 90 | 120 | 150 → |
|---|---|---|---|---|---|---|---|
| A 0-5460 (lost replica cluster-3) | 29/29 | 7/29 | **0/29** | 29/29 | 29/29 | 20/20 | done |
| B 5461-10922 (untouched) | 42/42 | 42/42 | 42/42 | 42/42 | 42/42 | 30/30 | done |
| C 10923-16383 (P stopped → cluster-5) | 29/29 | 29/29 | 29/29 | 29/29 | 29/29 | 19/19 | done |

- "Needing" here means the window overlaps the time between the session's first frame and its last ack. r9 §24.4 counted every session; its rows are not directly comparable.

**Client per shard**
| Shard | Sessions | Longest gap between acks after Ta (max / p50) | Gave up | `AUDIO_REPLAY_LOST` | Closes | Unacked peak p50 / max | Unacked at end |
|---|---|---|---|---|---|---|---|
| A | 29 | **66.3 / 65.0 s** | 0 | 0 | 1013 WRITE_FAILED × 29 (Ta+0…15), 4504 ACK_STALL × 114 (Ta+15…75) | 819 / 835 | 0 |
| B | 42 | 16.0 / 10.0 s | 0 | 0 | 1013 WRITE_FAILED × 43 (42 at Ta+0…15, 1 before Ta) | 173 / 181 | 0 |
| C | 29 | 16.6 / 14.6 s | 0 | 0 | 1013 BACKPRESSURE × 51 (Ta+0…15), 4409 resumed elsewhere × 2 | 206 / 250 | 0 |

- Every session got one close in Ta+0…15 s, the api-wide stall while its client recycled links, and then resumed.
- 34 client errors, all `NO_SESSION` at Ta+525…549, after "Streaming session finalized" (Ta+503…587). They do not affect audio: every frame was acked. Not compared with r9.

**Pod-wide (Prometheus, per 15 s)**
- Tick acks fell from ~6 000 to 3 252 (Ta+15), 808 (Ta+30) and 1 050–2 060 (Ta+45…75), then were back at 5 168 from Ta+90.
- Durability `short` was 24 / 28 / 22 for Ta+45 / 60 / 75; met was 0 for Ta+30…60.
- Unmet over 875 s: short 37.8, topology 2.0, reconnected 2.0, error 1.0. Resume unwritten seqs 103. p99 XADD 0.46 s; p99 durability wait 4.78 s.

**Verifier**
| Pass | Acked | Missing (head / interior) | Empty streams |
|---|---|---|---|
| Early, Ta+40 s (all held) | 115 556 | **0 / 0** | 0 |
| Held, Ta+283 s | 250 113 | **0 / 0** | 0 |
| After every session ended, Ta+647 s | 250 113 | 125 053 / 0 | 50 |

- **The after-end missing frames are streams that expired after their sessions ended** (the r9 limit, §25.3). The pass ran 60–190 s after the sessions were removed. The missing frames fall on all three shards in proportion (A 32 513, B 55 024 untouched, C 37 516), and 0 are interior. It is not a loss count.

**api and Valkey**
- **"Command timed out", same pod hope_api b478d9bf9-r4swq:** 2 at Ta+7.0 s, 167 at Ta+12.2 s, 170 at Ta+27.7 s, then flat.
  - The log groups are 67 Lua EVAL, 60 SETEX, 33 GET, 3 request failures and 1 durability wait, at Ta+3.9…10.8 s. 2 heartbeat timeouts followed at Ta+26.2…26.3 s.
  - The api's dead-link recycle fired 5 times ("treating the link as dead and reconnecting", Ta+3.9…8.4 s), with 7 reconnects.
  - 22 "XGROUP CREATE failed: None of startup nodes is available" at Ta+8.9…10.0 s (continuing).
- **Counters:** store_503 10, durability_failed 1, ticket_refused 0, registry SETEX 30, ratelimit 0, queue 0, TTL-refresh 0.
- **Valkey:** NOREPLICAS 0 in the api, STT and all Valkey logs. MOVED appears only in 100 normal client lines; CLUSTERDOWN / TRYAGAIN 0 in the logs.
- **XADD `rejected_calls` rose at Ta+7…10 s:** cluster-0 +710, cluster-1 +724, cluster-5 +43. This is the brief cluster-wide `cluster_state:fail` between the FAIL mark and the election. The error type was not captured (the watcher records cmdstat, not errorstats). Most likely CLUSTERDOWN, retried by the client.

### 26.5 Results, case (b) partition
**Acks per shard:** every window from Tb−30 to the end was full. A was 28/28, B 37/37 and C 35/35 through Tb+90, then 11/11, 19/19 and 21/21 as sessions finished.

| Shard | Sessions | Longest gap (max / p50) | Gave up | `AUDIO_REPLAY_LOST` | Closes | Unacked peak p50 / max |
|---|---|---|---|---|---|---|
| A (P isolated → cluster-3) | 28 | 22.0 / 19.0 s | 0 | 0 | 1013 BACKPRESSURE × 28, 4409 resumed elsewhere × 20 (Tb+15…30) | 192 / 264 |
| B | 37 | 22.0 / 13.0 s | 0 | 0 | 1013 WRITE_FAILED × 37 | 100 / 162 |
| C | 35 | 22.0 / 15.0 s | 0 | 0 | 1013 WRITE_FAILED × 35 | 101 / 158 |

**Verifier**
| Pass | Acked | Missing | Empty streams | Duplicates | Present / sent |
|---|---|---|---|---|---|
| Early, Tb+35 s | 138 672 | **0** | 0 | 5 494 | 164 347 / 140 405 |
| Held, Tb+173 s | 250 107 | **0** | 0 | 5 494 | 250 207 / 250 107 |
| After the sessions ended, Tb+367 s | 250 107 | **0** | 0 | 5 494 | 250 107 / 250 107 |

**Split-brain (the isolated primary cluster-0)**
- **XADD counter:** 115 498 at Tb+1.6 s, the last reachable sample, and still 115 498 at Tb+8.6 s and at Tb+66.2 s (by then a replica). So **0 XADDs** after Tb+1.6 s; `rejected_calls` stayed at 710, which dates from case (a).
- **Cluster state:** cluster-0 went into minority at Tb+8.5 s and refused commands from then on. cluster-3 was elected at Tb+10.57 s.
- **The unreplicated tail:** at the election, cluster-3 had replication offset 397 520 200. When cluster-0 rejoined it asked for 397 543 489, so **23 288 bytes** of its replication stream never reached a replica. cluster-3 refused the partial resync, and cluster-0 discarded the bytes in a full resync at 12:57:51.
  - The bytes were written before the partition took full effect. XADD count is not the measure: the stream also carries PEXPIRE, expiry DELs and PINGs. The content was not captured, because the PVC was deleted at the restore.
  - **0 of them were acked:** acked_missing is 0 in every pass, and those frames were replayed (5 494 duplicates; resume unwritten seqs 888).
- **The new primary:** cluster-3 had 39 rejected XADDs at its promotion, and cluster-1 / cluster-5 had +696 / +644 at Tb+10.7…12.7 s. Same reading as case (a): the ~100 ms cluster-wide fail window, error type not captured.

**api**
- **"Command timed out":** 204 at Tb+7.6 s, 230 at Tb+12.8 s, 283 at Tb+18.1 s, 288 at Tb+23.3 s, then flat. The last one logged was at Tb+23.5 s.
  - The log groups are 47 GET, 42 request failures, 21 "Session-state claim failed — continuing pod-local", 2 durability waits, 1 TTL refresh, 1 EVAL and 3 heartbeats.
  - The dead-link recycle fired 9 times, with 13 reconnects.
- **Sessions:** all 100 were shed at Tb+7.1…12.8 s and reconnected within the grace window at Tb+13.3…21.0 s. 20 were handed over and resumed on another socket.
- **Counters:** ticket_refused 9, SETEX 9 ("Connection is closed", Tb+10.3 s), TTL-refresh warning 1, NOREPLICAS 0, durability_failed 3 (cumulative; 2 in case b), restarts 0.

### 26.6 Findings
| ID | Status after r10 |
|---|---|
| **F-E13-16** | **Fixed (5f53865f6 holds):** the timeouts stop 12.9–13.8 s after the failover; readiness held; no restart |
| **F-E13-15** | Reproduced and bounded. The lost-replica shard was ~65 s without acks (r9: 0/42 for one window). `short` durability results until `repl-timeout` dropped the dead replica. ~5 s over the 60 s allowance |
| **F-E13-14** | 0 give-ups. Transient refusals in the failover seconds only: (a) 60 SETEX; (b) 9 ticket mints, 9 SETEX, 1 TTL refresh |
| **F-E13-12** | AOF repair worked again (cluster-8, 916 bytes) |
| **Split-brain** | 0 XADDs on the isolated primary after Tb+1.6 s; it went CLUSTERDOWN 2 s before the new primary existed; 23 288 unreplicated bytes discarded, 0 acked |
| **D-15** | Resolved: victim lab-cpu-3 held no api or STT pod |
| **D-16** (new) | The partition switch detector (`nodes()` in `e13-case-r9.sh`) takes the first pod that answers, which was the isolated victim (kubectl exec does not cross the pod network). It saw its own stale view, so it logged NO-SWITCH. Detection only, no effect on the data. The fix, as D-13: read from a node that reports `cluster_state:ok` and is not the victim |
| **Lab-1** (new) | During the restore rollout, lab-cpu-1's kubelet evicted a pooler pod and an STT pod for ephemeral storage, and briefly refused the local-path PVC-delete helper pods (13:12–13:14Z). The PVs were deleted afterwards and no Cluster volume dir is left on any node. DiskPressure is False now; / is at 43 % |

### 26.7 Cleanup
- **Per case:** keys unlinked, 527 in (a) and 561 in (b). Recordings deleted: 910 objects / 1.4 GiB in (a) and 968 / 1.7 GiB in (b); 0 left.
- **EXIT-trap restore, 13:05:25–13:13:49Z:**
  - NetworkChaos 0; sampler, apiwatch and watcher stopped;
  - `e13-updown.sh down`: ConfigMap → Sentinel; all 10 clients restarted; Cluster StatefulSet, Job, PDB, headless Service, ConfigMap and 9 PVCs deleted, 0 left at 13:12:17;
  - settings `stt.batch.engine` → dramatiq (v54), trim 30 (v64); recordings 0; `e14-check`; prune + trim.
- **No avoid-term patch** was applied, so there was none to remove; hope-api and hope-stt keep only their own anti-affinity.
- Evicted pod records (`hope-stt-6d5b8fb475-zm4sh`, `hope-postgres-pooler-7776bc4b6c-7lmgq`) are left as they are; their ReplicaSets have replacements Running.

### 26.8 Raw data
- `E-13-raw/e13r10.tgz` (sha256 808990e1a1149…): `e13r10-a-vmstop/`, `e13r10-b-partition/`, `e13r10-chain.log`, `e13r10-apiwatch.txt`.
  - In the chain-log copy, the 59 `api …` / `apicount …` lines read `| pod hope_api <rs>-<id>` instead of `: hope-api-<rs>-<id>`, to avoid the gitleaks generic-api-key false positive (as a5ad149e3). Nothing else is changed.
- `E-13-raw/e13r10-analysis.txt`: shard tables, closes, api message groups, apiwatch changes, XADD cmdstat, replication offsets, Prometheus, and the three scoring scripts.
- `gitleaks dir --redact -c .gitleaks.toml` on both files, with the archive unpacked and its .gz files expanded: no leaks found.

### 26.9 Final lab state (13:2xZ)
- ConfigMap `sentinel`; 0 Cluster pods / PVCs / PVs; 0 NetworkChaos; 52 empty PodNetworkChaos records (teardown list).
- PG 3/3 healthy (hope-pg-1 primary). The restore's `e14-check` at 13:13 saw 2/3 ready; it was 3/3 by 13:2xZ. The cause of the 2/3 reading was not captured.
- Vault 3 unsealed / 1 leader; silo 4/4; Sentinel valkey 0/1/2 Running.
- api hope-api-f6ff5f666-jnrfb 1/1; hope-stt 2/2. Not-ready pods are only the evicted pod records above and the two old gpu-process-exporter ImagePullBackOff pods.
- local-lvm 86.15 %. Lab VM roots: lab-cpu-1 43 %, lab-cpu-2 66 %, lab-cpu-3 53 %, lab-cpu-4 53 %.

### 26.10 Deviations
- D-16, as above: the logged "switch-observed" time is missing for (b), so the failover time comes from the Valkey logs.
- In (a) the chain's "switch-observed 12.55 s" is a polling time that also waits for `cluster_state:ok`. The election itself was at Ta+6.7 s.
- The plan's "split-brain from the isolated primary's XADD counter" was met from the 1 s cmdstat watcher. There is no sample between Tb+1.6 and Tb+8.6 s, because kubectl exec to the victim timed out. The flat counter afterwards bounds that gap.

### 26.11 Caveats
- One VM stop and one partition.
- The 65 s stall in shard A is measured from the `qm stop` command. The VM went off 2.2 s later.
- The kind of rejected XADD calls (CLUSTERDOWN vs other) was not captured.
- The after-end verify cannot tell TTL expiry from loss, so the held verify is the binding one.

## Scripts and how to reproduce
- Scripts and operator steps: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e13/README.md` (file table, approvals per run, runs r1 to r10, script deviations).
- Entry scripts (pve-node1): `systemd-run --unit=e13chain-r10 bash /root/e13/e13chain-r10.sh` for the final run; earlier runs use `e13chain.sh`, `e13chain-r2.sh` to `e13chain-r9.sh` (r6b, r6c variants). Cases: `e13-case.sh`, `e13-case-r6.sh`, `e13-case-r7.sh`, `e13-case-r9.sh`; Cluster up/down: `e13-updown.sh up|down` on lab-srv-1.
- Raw data: `E-13-raw/` (`e13.tgz`, `e13r3.tgz`, `e13r5.tgz`, `e13r6.tgz`, `e13r6c.tgz`, `e13r7.tgz` to `e13r10.tgz` with `*-analysis.txt`).
