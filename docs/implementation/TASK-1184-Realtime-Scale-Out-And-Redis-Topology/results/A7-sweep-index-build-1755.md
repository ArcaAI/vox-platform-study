# A7 on Profile S (lab): build 1755 `sha-b2c7af21`, idle baseline, first load run, #79 and #80 (2026-11-22)

## 0. Summary
- **The A7 sweep index works.** Idle HGETALL dropped from 631/s (×1) and 1169/s (×3) on build 1754 to a median of **0.3/s and 0.7/s**. Idle net out dropped from 5.2 / 9.6 MB/s to **7.5 / 7.6 KB/s**. HGETALL no longer scales with retained sessions × STT pods (#77 fixed).
- **The steady idle SCAN that remains (~21.5/s) is the gateway, not STT** (F-A7-2): `GuardModelTestLeaseService` walks the whole keyspace (`MATCH guardrail:model-test-lease:* COUNT 200`, 21 670 keys) every 5 s. The 600 s full STT pass shows only as the 363/s maximum.
- **#79 is explained** (F-A7-1).
  - On the wire, 239 of 239 error replies were `-ERR unknown subcommand 'MAINT_NOTIFICATIONS'`, all to the STT pod. That is redis-py 8.1's connect handshake, which Valkey 8.1 rejects.
  - One error per new STT connection, about 4.6 reconnects/s at N=20 (HELLO +975 against ERR +954). The orchestrator traced it to redis-py's 5 s default `socket_timeout` against STT's 5 s `BLOCK` reads, fixed as A9.
- **Build 1755 regression (#80, F-A7-3):** the A8 prune deletes every live STT address on every beat, so `{stt:admission}:addrs` is always empty and W8 routing falls back to the Service.
  - **Every multi-STT result on 1755 is invalid for routing.** The ×3 idle baseline is valid for the sweep only.
  - Fixed as A8b, carried with A9 in build commit `a11760681`.
  - W8 acceptance on build 1754 is unaffected, because 1754 has no A8.
- **The first load run** (N=20, 120 s, STT ×1) is clean: 30 003 acked, 0 duplicates, no command with failed or rejected calls.

## 1. Setup
| Item | Value |
|---|---|
| Build | pipeline 1755, `sha-b2c7af21` (cicd `b2c7af212` = dev-2.3 `91172ab55`: W8 A7 open-session sweep index `9f8f04367`, A8 dead-address prune `e48eaaa19`, on 1754's W9/A6/W2g). Digests: api `f57110ef…`, stt-ml-runtime `e68b2b61…`, stt-worker `da9b1ce8…`, vllm `6ae73d3a…`, text `cb304227…`, tts `d47f1be2…`, nlp `d7afe96d…`, guardrail `d0d9c18b…`, harness `00641d2b…`, harness-worker `ca51bb40…`, admin-console `cacf83bf…`, database `2b9220b9…`, qdrant-init `65b5a8e5…` (all resolved by tag from `10.10.1.80:5000`) |
| Deployment | `task-1184-lab` `ff356d2` (overlays pinned to 1755). Rolled out 06:17–06:20 UTC with `kubectl set image` by digest, the same as 1754; running `imageID`s were verified |
| Topology | Profile S. Valkey `hope-redis-0` on lab-cpu-2 (10.42.6.140); hope-api ×1 on lab-cpu-1 (10.42.5.134); STT ×1 for the first run and the ×1 idle, ×3 for the ×3 idle; vLLM ×2; LM Studio 0 |
| Valkey | as in W8 (8.1.10, 512 MB noeviction, AOF everysec) plus **`latency-monitor-threshold` 10 ms**, set 05:13 UTC and recorded in `setup.txt` from now on |
| Settings | `stt.streaming.audioTrimIntervalS` 30; other `stt*` as in W8 |
| Load (first run) | N=20, 120 s, agent `lab-realtime-transcription-vllm`, `speech/speech-0.wav`, `e4-probe-w2d.mjs --log-finals`, hold 60 s |
| Scripts | deployment `w7/a7-first.sh` `8259d553…`, `w7/a7-idle.sh` `91d10eaa…`, `w7/err79-wire.sh` (deployment `f55fdaa`), `w8-setup.sh` `4ac555c0…` |
| Host | local-lvm 84.15 % before the pulls, 85.36 % after, 83.95 % after pruning the 1754 images |

## 2. Method
UTC timeline:

| Step | Time |
|---|---|
| Prune of unused images + fstrim on all lab nodes | 06:12–06:16 |
| Rollout of 13 deployments | 06:17–06:20 |
| First load run (`a7-first.sh`): snapshot, probe, wire capture +30..+90 s on lab-cpu-2, snapshot | 06:21:15–06:24:45 |
| Idle ×1 (`a7-idle.sh`): STT restart, 60 s settle, 65 × 10 s windows of `INFO all` | 06:24:48–06:38:59 |
| Idle ×3 | 06:38:59–06:54:25 |
| #80 check: HLEN addrs × 200 at 50 ms; HKEYS/HDEL over 30 s | 06:30–06:31 |
| SCAN attribution: CLIENT LIST × 60 at 1 s, then × 30 with idle times; MONITOR 5 s (SCAN lines only) | 06:4x |

- **Wire capture** (`err79-wire.sh`): node `tcpdump` inside the Valkey pod's network namespace (`nsenter`). It reads the server → client direction only (`tcp src port 6379`), so client commands and AUTH are never captured. Only the matched `-ERR…` lines (≤ 200 bytes) and the client address are kept. It was validated at 05:37 with one test unknown command (ERR +1).

## 3. Raw data
`A7-raw/b1755-sha-b2c7af21/`:
- `a7-first/`: `a7-first.log`, `setup.txt`, `redis-before.txt`, `redis-after.txt`, `wire.txt`, `events.log`, `probe.json`, `verify.*`, `etcd.txt`, `local-lvm.txt`, `resources/`.
- `a7-idle/`: `a7-idle.log`, `x1-samples.txt`, `x3-samples.txt` (raw `INFO` lines every 10 s).
- The CLIENT LIST and MONITOR attributions are quoted in §4.3. They are not stored separately (MONITOR output beyond the SCAN lines was not kept).

## 4. Metrics
### 4.1 Idle baseline (65 × 10 s windows each)
| Metric | 1754 ×1 (W8 A1 baseline) | **1755 ×1** | 1754 ×3 (W8 A3 baseline) | **1755 ×3** |
|---|---|---|---|---|
| HGETALL/s | 631 | **median 0.3, p95 0.5, max 0.5** | 1169 | **median 0.7, p95 0.9, max 1.0** |
| SCAN/s | 65.6 | median 21.6, p95 32.4, max 363 (the 600 s pass) | 113 | median 21.4, p95 33.1, max 74.5 |
| ops/s | 761 | median 80, p95 105, max 722 | 1354 | median 88, p95 104, max 735 |
| net out | 5.2 MB/s | **median 7.5 KB/s**, p95 13.8, max 72 | 9.6 MB/s | **median 7.6 KB/s**, p95 79, max 85 |
| ERR/s | — | 0 | — | 0 |
| clients / blocked | 192 / 14 | 192 / 14 | 201 / 14 | 198 / 14 |
| retained session hashes | 6307 | 5989 | 6407 | 5934 |
| addrs vs live workers | 2 / 1 (#78 stale) | **0 / 1 (#80)** | 4 / 3 | **0 / 3 (#80)** |

The 1754 figures are single 10 s baselines, not 65-window medians.

### 4.2 First load run (N=20, 120 s, STT ×1, 210 s window)
| Metric | Value |
|---|---|
| Verify | 30 003 acked, 0 duplicates (missing 21 893 is meaningless with trimming on) |
| Commands failed / rejected | none (every `cmdstat` +0) |
| errorstat_ERR | +954 (4.5/s) |
| HELLO / CLIENT SETINFO / AUTH | +975 (4.6/s) / +1950 / +56 |
| XREADGROUP / XREAD / XACK / XADD | +41 521 / +189 / +31 540 / +32 306 |
| XAUTOCLAIM / XCLAIM / XPENDING calls | +460 (2.2/s) / 0 / 0. Reclaimed entry counts: NOT CAPTURED (Redis counts calls only; that STT pod's logs went with its restart at 06:24) |
| LATENCY | not read in this run (threshold 10 ms is on; the N=20 run on 1754 showed aof-write 14 ms, command 11 ms) |
| Per-hop latencies, per-pod resources | in `resources/`; not analysed (a functional check, not a load point) |

### 4.3 Attribution of the remaining idle SCAN (STT ×3, idle)
- CLIENT LIST every 1 s for 60 s: only two connections show `cmd=scan`, both on 10.42.5.134 = `hope-api-54655d6d57-d2vd6`.
  - `hope-cache` (id 512744): `cmd=scan` in 30 of 30 samples, minimum idle 1 s. **This is the active one.**
  - `hope-run-stream-hub-control`: `cmd=scan` but idle ≥ 317 s, a stale last command.
- No STT pod and not redis_exporter. 1398 SCAN calls in 60 s (23/s).
- MONITOR for 5 s, SCAN lines only: 107 × `SCAN <cursor> MATCH guardrail:model-test-lease:* COUNT 200` from 10.42.5.134, and nothing else. DBSIZE 21 670, so ~108 calls make one full pass.
- Code (dev-2.3 `91172ab55`): `packages/applications/src/services/guardrail-policy/guard-model-test-lease.service.ts`. `SWEEP_INTERVAL_MS = 5_000` (`:16`), `setInterval(sweep)` (`:73`), `leases()` → `redis.scan('guardrail:model-test-lease:*')` (`:190`), through `redis-scan.ts` `scanKeys` with COUNT 200.

### 4.4 #79 on the wire (60 s, during the first load run)
- 239 `-ERR`-type replies matched, all `-ERR unknown subcommand 'MAINT_NOTIFICATIONS'`, all to 10.42.5.135 = `hope-stt-7757874c6d-84t9r` (lab-cpu-1).
- STT's Python lock pins redis-py 8.1.0.

### 4.5 #80 check (STT ×1, 06:30 UTC)
- HLEN `{stt:admission}:addrs` was 0 in 200 of 200 samples 50 ms apart.
- The worker is live: score in the future, `stt:worker:stt-hope-stt-5f8bcbbdb9-mw8vd` present, `POD_IP=10.42.6.186` set through the downward API.
- HKEYS +6 and HDEL +6 in 30 s: one prune per 5 s beat.

## 5. Results against expectations
| Expectation (orchestrator) | Result |
|---|---|
| Idle HGETALL/s ~0 apart from the 600 s full pass | **Pass**: 0.3 / 0.7 median, max 1.0. The full pass shows in SCAN (max 363), not as HGETALL bursts above 5/s (0 windows) |
| Idle SCAN/s ~0 apart from the 600 s pass | **Partial**: STT's SCAN is gone, but the gateway's lease sweep adds a steady ~21.5/s (F-A7-2) |
| addrs = live workers only (A8) | **Fail**: addrs is empty (#80) |
| #79 error text on the wire, mapped to a pod | **Done**: `CLIENT MAINT_NOTIFICATIONS` from STT |

## 6. Findings (F-table ready)
| ID | Finding | Cause | Production lesson |
|---|---|---|---|
| F-A7-1 | Valkey `errorstat_ERR` grows with load (4.5/s at N=20, ~26/s at N=100), with no command attributed | redis-py 8.1 sends `CLIENT MAINT_NOTIFICATIONS` on every connect; Valkey 8.1 lacks it. STT reconnects about every 4–5 s per session because redis-py's asyncio default `socket_timeout` (5 s) equals STT's `XREADGROUP BLOCK` (5 s): every quiet read times out on the client and the connection is dropped (orchestrator, fixed in A9 `9cf22b6dc`) | Blocking readers need `socket_timeout=None` (or > BLOCK). An error count no `cmdstat` carries is a handshake or unknown-command error: look on the wire. Prod targets Redis 8, where the handshake succeeds and the churn would be invisible |
| F-A7-2 | Idle SCAN ~21.5/s from the gateway | `GuardModelTestLeaseService.sweep` scans the whole keyspace every 5 s for `guardrail:model-test-lease:*` | Cost = DBSIZE / 200 per 5 s per gateway replica, and every master on a Cluster. Index the leases (a SET or ZSET kept on load/finish) or lengthen the interval |
| F-A7-3 | `{stt:admission}:addrs` always empty on 1755 (#80) | A8's prune compares decoded field names with the undecoded `ZRANGEBYSCORE` bytes (`decode_responses=False`); its test used `decode_responses=True` | Test Redis code with the same decode mode as production. A routing table that is silently empty falls back without any error: alert on `HLEN addrs < live workers` |
| F-A7-4 | A7 removes the idle HGETALL load: −99.95 % at ×1 and ×3 | Open-session index instead of a keyspace sweep (#77) | Idle Redis cost is now independent of retained history × STT pods |

## 7. Caveats
- **Multi-STT routing on 1755 is invalid** (#80): the ×3 idle is valid for the sweep and SCAN only. No routing, spread or failover result is taken from 1755.
- The first load run is STT ×1 with trimming on. It is a functional and error check, not an AC-3 or latency measurement.
- 1754 idle figures are one 10 s window each; 1755 figures are medians of 65 windows.
- `POD_IP=` shows empty in `setup.txt` because `kubectl set env --list` prints `valueFrom` fields without a value; the pod has it (§4.5).
- Two pods have no IP at capture time (`hope-guardrail-7f67f9b9c4-csrs9`, `hope-redis-exporter-66dc65ddc-ljtjh`), probably old ReplicaSet or Pending pods from the rollout. They are not in the SCAN path. Not analysed.
- The SCAN attribution used MONITOR for 5 s on an idle Redis; only SCAN lines were kept.

## 8. Implication for the guide
- After A7, idle Redis cost is set by the gateway's periodic sweeps, not by STT. Every keyspace SCAN on a timer needs an index or a long interval before production keyspaces (DBSIZE in the 10⁶ range).
- Set `socket_timeout=None` for every blocking Redis reader (XREADGROUP/XREAD BLOCK, pub/sub). Confirm "HELLO/s ≈ 0 under load" as a deployment check.
- Alert on `HLEN {stt:admission}:addrs` against live workers (#78 grew it, #80 emptied it).

## Scripts and how to reproduce

- Deployment folder: hope-v2-deployment: deployment/k8s/overlays/lab-multinode/w7/a7/README.md.
- Entry scripts (pve-node1, root): `/root/a7-first.sh [vmid=621]` then `/root/a7-idle.sh [replicas...]` (default `1 3`); helper `err79-wire.sh` is in the shared `w7/` folder.
- Raw data: `A7-raw/b1755-sha-b2c7af21/` (this directory).
