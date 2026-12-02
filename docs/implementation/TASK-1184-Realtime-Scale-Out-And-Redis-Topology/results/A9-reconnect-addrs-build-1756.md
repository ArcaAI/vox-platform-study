# A9 + A8b + guard-lease index on Profile S (lab): build 1756 `sha-19ddcb0e`, first check and idle window (2026-11-22)

## 0. Summary
- **All three fixes hold.**
  - **A9 (#79):** under load, HELLO fell from 4.6/s to **0.30/s** and `errorstat_ERR` from 4.5/s to **0.21/s**. On the wire there were 2 MAINT_NOTIFICATIONS replies in 60 s, against 239 on A7. STT no longer reconnects on every quiet blocking read.
  - **A8b (#80):** `HLEN {stt:admission}:addrs` equalled the live workers (3) in **42 of 42** samples over the load window. P2C spread was **6 / 7 / 7** (−10 / +5 / +5 %).
  - **Guard-lease index (F-A7-2, #81):** idle SCAN is a **median of 0.0/s**, against 21.5/s on A7. p95 and max are 9/s, from STT's 600 s pass and the gateway's boot adoption SCAN.
- **The A7 sweep index still holds:** idle HGETALL median 0.7/s at STT ×3, net out 7.3 KB/s.
- **Data:** 30 001 acked, 0 duplicates; pending entries across the 20 audio streams were 0 during the hold.
- **Not product effects** (§7): the AUTH rate (1.51/s) is the measurement tooling's `valkey-cli` connections, and the broad "reconnect/claim" log counts were false positives.
- **New lab gap (#82):** no final is punctuated in the lab. The Cadence-Fast weights are not provisioned, the load fails silently, and the 12 `reason: timeout` lines are only the cold start.

## 1. Setup
| Item | Value |
|---|---|
| Build | pipeline 1756, `sha-19ddcb0e` (cicd `19ddcb0e0`): A9 no client socket timeout on blocking reads (`9cf22b6dc`), A8b prune decodes both sides (`b079a64a7`), guard-model test-lease index (`e6b9377d9`), worker_lease `held()` KEYS indexes; on top of 1755 |
| Digests | api `e28986a7…`, stt-ml-runtime `8ddc4268…`, vllm `5a782ee6…`, admin-console `f3e4c335…`, database `83b90527…`, guardrail `6ea8979a…`, harness `2f2437dd…`, harness-worker `43be946d…`, nlp `ee8d6619…`, qdrant-init `35a58b53…`, text `ebe398a4…`, tts `6f6b69a1…`. **stt-worker kept at 1755** `da9b1ce8…` (not synced yet, 0 replicas). LM Studio unchanged |
| Deployment | `task-1184-lab` `f122165` (pins). Rolled out by `w7/deploy-build.sh sha-19ddcb0e` with `KEEP=stt-worker`, 07:58–08:05 UTC; running imageIDs verified (`deploy.log`) |
| Topology | Profile S; STT ×3 (HPA 3/3) on lab-cpu-1/2/…; hope-api ×1; Valkey on lab-cpu-2; vLLM ×2 |
| Valkey | as A7, `latency-monitor-threshold` 10 ms |
| Load | N=20, 120 s, `lab-realtime-transcription-vllm`, `speech/speech-0.wav`, `e4-probe-w2d.mjs --log-finals`, hold 60 s, trimming 30 s |
| Scripts | `w7/a9-chain.sh`, `w7/first-load.sh` (as run: deployment `02a3ec2`), `w7/a7-idle.sh` (`IDLE_DIR`, `SAMPLES=30`), `w7/err79-wire.sh`, `w7/deploy-build.sh` (`53cf59f`) |
| Host | local-lvm 85.94 % before the deploy, 87.10 % after; 87.89 % at 08:21, then 85.28 % after a prune + fstrim (untrimmed deleted image layers, not run data) |

## 2. Method
| Step | UTC |
|---|---|
| Prune + fstrim, rollout of 13 deployments, prune | 07:58–08:05 |
| STT ×3, settle 60 s | 08:05–08:06 |
| First load run: snapshot; probe; addrs/spread sampler every 5 s; wire capture +30..+90 s; pending scan mid-hold; snapshot; STT logs saved | 08:06:32–08:10:11 (219 s) |
| Idle ×3 (STT restarted): 29 × 10 s windows | 08:10:16–08:19:42 |
| Attribution checks (AUTH at idle; log event names; punctuation) | 08:15–08:30 |

## 3. Raw data
`A9-raw/b1756-sha-19ddcb0e/`:
- `deploy.log` (digests, rollout, prunes, running imageIDs) and `a9-chain.log`;
- `a9-first/`: `first-load.log`, `addrs-spread.txt` (HLEN, live workers, per-worker `active_sessions` every 5 s), `wire.txt`, `redis-before.txt`, `redis-after.txt`, `setup.txt`, `probe.json`, `verify.*`, `events.log`, `resources/`;
- `a9-first-idle/`: `a7-idle.log`, `x3-samples.txt`.

STT logs are in `lab-srv-1:/root/w8-logs/a9-first/`.

## 4. Metrics
### 4.1 Load window, against A7 (both N=20, 120 s)
| Metric | A7 (1755, STT ×1, 210 s) | **A9 (1756, STT ×3, 219 s)** |
|---|---|---|
| HELLO/s | 4.64 | **0.30** |
| CLIENT SETINFO/s | 9.3 | 0.60 |
| AUTH/s | 0.27 | 1.51 (tooling, §7) |
| errorstat_ERR/s | 4.54 | **0.21** |
| `-ERR` replies on the wire (60 s) | 239, all MAINT_NOTIFICATIONS to STT | 2, MAINT_NOTIFICATIONS to 2 STT pods |
| Commands failed / rejected | none | none |
| XAUTOCLAIM/s | 2.2 | 2.18 |
| XCLAIM / XPENDING | 0 / 0 | 0 |
| XREADGROUP/s, XACK/s | 198, 150 | 191, 145 |
| Pending entries across audio streams (mid-hold) | NOT CAPTURED | **0** (20 streams) |
| Verify | 30 003 acked, 0 dup | 30 001 acked, 0 dup |

A7 ran at STT ×1 and A9 at ×3, so the per-pod reconnect rate on A9 is lower still. The remaining 0.30 HELLO/s (66 connections in 219 s) is pool growth as sessions start, not a periodic reconnect: the wire shows 2, not one per quiet read.

### 4.2 Addresses and spread (every 5 s, 42 samples)
- `HLEN addrs` against live workers: **3 = 3 in 42 / 42 samples**, minimum 3.
- Steady spread, peak 20 sessions, worker hash `active_sessions`: 6mtrk 6.0 (−10 %), 9sdf5 7.0 (+5 %), v8tf9 7.0 (+5 %).

### 4.3 Idle, STT ×3 (29 × 10 s windows)
| Metric | A7 (1755) | **A9 (1756)** |
|---|---|---|
| HGETALL/s median / max | 0.7 / 1.0 | 0.7 / 1.0 |
| SCAN/s median / p95 / max | 21.4 / 33.1 / 74.5 | **0.0 / 9.0 / 9.1** |
| ops/s median | 88 | 62 |
| net out KB/s median | 7.6 | 7.3 |
| ERR/s | 0 | 0 |
| addrs vs live | 0 / 3 | **3 / 3** at start and end |
| retained session hashes | 5934 | 4776 |

## 5. Results against the orchestrator's checks
| Check | Result |
|---|---|
| `HLEN addrs` == 3 throughout | **Pass**: 42 / 42 |
| P2C spread | **Pass**: 6 / 7 / 7, within ±10 % |
| HELLO/s ≈ 0 under load | **Pass**: 0.30/s, from 4.6 |
| errorstat_ERR ≈ 0 under load | **Pass**: 0.21/s, from 4.5 |
| Idle SCAN/s ≈ 0 apart from the 600 s pass and the boot SCAN | **Pass**: median 0.0, max 9.1 |
| Pending and reclaim against A7 | pending 0; XAUTOCLAIM calls unchanged (2.2/s, the periodic orphan check); reclaimed entries in STT logs: `stt.stream.session_claimed` is placement, not reclaim (§7) |

## 6. Findings (F-table ready)
| ID | Finding | Cause | Production lesson |
|---|---|---|---|
| F-A9-1 | STT reconnect churn gone (HELLO 4.6/s → 0.3/s at N=20) | `socket_timeout=None` on blocking-reader and pub/sub roles (A9) | Deployment check: HELLO/s under steady load ≈ 0 |
| F-A9-2 | Routing table correct (`addrs` = live workers, 42/42) | A8b decodes the live set | Alert on `HLEN addrs ≠ live workers` |
| F-A9-3 | Idle SCAN ~0 | the guard-lease sweep reads an index SET | Idle Redis load after A7 + F-A7-2 is ~60 ops/s, ~7 KB/s out, independent of history |
| F-A9-4 | No final is punctuated in the lab (#82) | Cadence-Fast weights not provisioned; the load fails with a single warn | A failed punctuation load should log at error level, emit a metric and gate readiness |

## 7. Caveats
- **AUTH 1.51/s is the tooling.** The new addrs/spread sampler opens 6 `valkey-cli` connections per 5 s (HLEN, ZCOUNT, SCAN, 3 × HGET); `valkey-cli` sends AUTH without HELLO. Idle check at 08:15 UTC: AUTH +9, connections +10, HELLO +0 in 30 s, with only the idle sampler and two reads running.
- **The "reconnect 10–12" and "claim 18–21" counts in `first-load.log` are false positives** from broad patterns.
  - "reconnect" matched `timeout` in `stt.vllm.model_bound` (field `timeout_s`) and in the punctuation line.
  - "claim" matched `stt.stream.teardown_stash_claimed` (one per session: 6 / 7 / 7) and "Tail flush already claimed … waiting" (12 / 14 / 14).
  - Real Redis error or reconnect lines: 0 on all pods. `first-load.sh` now counts the exact events (deployment `a0d091f`).
- A7's comparison run was STT ×1 and A9's ×3; both N=20.
- trimming on: the verifier's missing count is meaningless; AC-3 is E-4's job.
- stt-worker runs the 1755 image (0 replicas, not exercised).

## 8. Implication for the guide
- Blocking Redis readers must not inherit a client socket timeout at or below their BLOCK time.
- After A7, A8b, A9 and the lease index, idle Redis cost on Profile S is ~60 ops/s and ~7 KB/s, flat in retained history and STT pods. Live load is now the only driver of Redis sizing.
- Punctuation must be provisioned and monitored as a dependency (#82).

## Scripts and how to reproduce

- Deployment folder: hope-v2-deployment: deployment/k8s/overlays/lab-multinode/w7/a9/README.md.
- Entry script (pve-node1, root): `KEEP=stt-worker /root/a9-chain.sh sha-19ddcb0e [a9-first]` (deploy, STT x3, first load run, idle window); helpers `deploy-build.sh`, `first-load.sh`, `a7/a7-idle.sh`.
- Raw data: `A9-raw/b1756-sha-19ddcb0e/` (this directory).
