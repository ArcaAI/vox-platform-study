# Valkey S → M: standalone → `replicaof` → Sentinel (TASK-1184 W6b, the runbook step only)

## Summary

- **Owner of the manifests: L-W6** (`components/redis-ha`, valkey-helm 1.0, OD-22). This file is the migration step that sits in the data-tier S→M sequence (`data-tier-ha-s-to-m.md` step 6). Wherever the two disagree, the component's README wins.
- **Path (ticket §5.1, §5.10):** new Sentinel-managed nodes replicate from today's standalone `hope-redis` (`REPLICAOF`). One of them is then promoted, and clients switch to Sentinel mode by **configuration only** (§5.2 connection spec, W1). There is **no key change**: the keys are already hash-tagged (OD-6).
- **Window:** seconds. Clients reconnect at the switch; audio frames in flight are replayed by the client ack/replay contract (OD-10). AOF and `WAITAOF` follow E-3.
- **Status:** not run. The exact Service, Secret and Helm release names come from L-W6's component.

## 1. Steps

1. **Before:** a fresh RDB of the standalone, kept off-cluster (as in TASK-1184 §9.1a: `valkey-cli --rdb`). Confirm that clients are on a W1 build that supports `mode: sentinel` (§5.2).
2. **Deploy the Sentinel set** (L-W6's component): a primary, 2 replicas and 3 Sentinels, one per node, on `local-strict`. It starts empty.
3. **Replicate from the standalone:** on the new set's primary, `REPLICAOF hope-redis 6379`, with `masterauth` set to `REDIS_PASS`. Wait for `master_link_status:up` and the initial sync to finish. The two replicas cascade from it. Sentinels must not fail it over during this phase; follow the component's instructions for adding the monitor only after step 5.
   ```bash
   valkey-cli -a "$REDIS_PASS" INFO replication | grep -E 'role|master_link_status|master_sync_in_progress'
   valkey-cli -a "$REDIS_PASS" DBSIZE        # equal on the old and new primary
   ```
4. **Freeze, then promote** (seconds): stop writes (scale the gateway and the STT and harness workers to 0, or accept the reconnect). Check that `master_repl_offset` is equal on both sides, then run `REPLICAOF NO ONE` on the new primary.
5. **Arm Sentinel** on the new primary (`SENTINEL MONITOR`, or the chart's configuration), then switch the clients: `hope-secrets` / platform config to the Sentinel mode of the §5.2 spec (sentinel addresses and master name). Roll the clients.
6. **Verify:**
   ```bash
   valkey-cli -p 26379 SENTINEL get-master-addr-by-name <master-name>     # the new primary
   valkey-cli -a "$REDIS_PASS" INFO replication                            # connected_slaves:2, min-replicas-to-write 1
   valkey-cli -a "$REDIS_PASS" CONFIG GET min-replicas-to-write
   ```
   Then run a live STT session end to end, and E-6 (primary kill) on the lab.
7. **Old standalone:** scale it to 0 after the soak and keep its PVC until the owner decides.

## 2. Rollback

Before step 5, clients never left `hope-redis`: delete the new set. After step 5, point the clients back at standalone mode. The old instance holds the state as of the freeze. Writes made since then are queue and session state that the client replay contract re-sends; there is no clinical record in Redis.
