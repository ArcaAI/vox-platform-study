# E-18 and E-18b — inference serving scale-out and failover; text per-replica capacity (Profile S lab)

## Summary
- **E-18** tests gateway pod kill, STT pod kill and a node loss (`qm stop 623`, lab-cpu-4) under 48 live STT sessions plus text load, and repeats the node loss across builds 1757 to 1767 as each fix lands. Final verdict: PASS on b1767s (resume p95 22.1 s, bar <= 25 s, acked_missing 0, 0 duplicate finals); earlier node repeats b1757, b1760, b1763, b1766 and b1767 FAILED (see Runs).
- **E-18b** measures hope-text x1 vs x2 behind one LM Studio: engine-limited (x2/x1 throughput 1.06 at C = 8, 1.03 at C = 16); text spread at x2 FAILS at C = 2 (37/6), passes at C = 4/8/16.
- Result docs: hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-18-inference-serving-failover.md` and `E-18b-text-per-replica-capacity.md`.

## What it tests and the pass bars
**E-18** (criteria table, doc §5; node repeats §11-§17):
- spread even (24 / 24 sessions per gateway before the failure);
- sessions resumed, not dropped (gw 28/28, stt 24/24 claimed, node: every frozen session resumed);
- 0 acked audio lost (`acked_missing` must be 0);
- no duplicate or missing finals;
- errors and latency recorded; fleet caps hold (vLLM running <= 13 per GPU, connection cap 32 fleet-wide);
- text 5xx / timeouts recorded;
- node repeats: resume (stop -> ready) **p95 <= 25 s**; 0 x 1013 shed storm; 0 x 4408; no gateway black-holing ("no available server" = 0) while the REST route has 5xx.

**E-18b** (doc summary and §4):
- 0 errors at every step;
- 0 silently truncated streams (every stream ends with `done`);
- text-pod spread at x2 even (reported as +-% between the two pods);
- scaling bar: x2/x1 throughput ratio < 1.2 means the engine, not text, is the limit;
- knee = highest C with p95 total <= 2 x its C = 2 value and 0 errors.

## Files
Shared helpers called from this folder, not in it: `w7/e4/e4-run.sh` (probe runner and failure injector), `w7/e4/e4-resume-report.py`, `/root/e4-verify.py`, `w7/e4-probe/build.sh` (builds `e4-probe-*.mjs` onto lab-load), `w7/w8/w8-setup.sh`, `w7/w8/w8-sampler.sh`, `w7/lms/lms-textload.sh`, `w7/hope-prom.py`, `w7/quiet.sh` (disk gate), `w7/lvmguard.sh` (fstrim at >= 87 %), `w7/deploy-build.sh`, `w7/silo-clean.sh`, `bootstrap/pve/gx.sh`, `push.sh`. `e18n2-chain.sh` (used by b1763, b1766, b1767) is generated from `e18-chain.sh` by `mk-e18n2.py` and is not stored in this folder.

| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `README.md` | this file | | |
| `e18-chain.sh` | E-18 chain: pin gateway x2 + STT x2, LM Studio 1, trim 0 (gated on STT's own `applied` line), per run (gw / stt / node) start watcher, sampler, text load (C = 2), probe via `e4-run.sh` with the failure at +90 s, collect Prometheus windows, logs, verify; then trim 30, LM Studio 0, unpin | usage `e18-chain.sh [runs...]` (default `gw stt node`); env `N` 48, `DUR` 180, `HOLD` 240, `TEXT_C` 2, `PROBE` (default `e4-probe-edc.mjs`; b1760 used `e4-probe-e1.mjs`); reads `/root/e18/pin.json`, `unpin.json`; output `/root/e4/e18-<run>/`; log `/root/e18-changes.log` | pve-node1 (drives 610, 611, 630, `qm`) |
| `mk-e18n2.py` | generates `/root/e18n2-chain.sh` from `/root/e18-chain.sh` (b390fa26): run name `e18-<run>$TAG`, per-pod gateway scrape, Prometheus range export, count of the WARN "Audio ack lag is high" | none; asserts each patch matches once | pve-node1 |
| `e18n3-chain.sh` | e18n2 plus Traefik JSON access log capture since run start (`traefik-access.log.gz`) (OD-W7-41); used for b1767h | env as `e18-chain.sh` plus `TAG`, `PROBE`; e.g. `TAG=-b1767h PROBE=e4-probe-e6.mjs e18n3-chain.sh node` | pve-node1 |
| `e18n4-chain.sh` | e18n3 plus `LMS` (LM Studio replicas during the run, default 1; 0 makes every text request a 503 `POOL_UNHEALTHY`) and `TEXT_BACKOFF` (text-load backoff after a failure, default 5 s) (OD-W7-43); used for b1767s and by `w7/e7/e7c-chain.sh` | env as e18n3 plus `LMS`, `TEXT_BACKOFF` | pve-node1 |
| `e18-watch.sh` | 5 s watcher: ready/desired of hope-api, stt, text, harness, harness-worker, mlflow, guardrail, lmstudio, vLLM gpu0/gpu1, qdrant, endpoint counts, nodes not Ready | `<out> <seconds>` | lab-srv-2 (off the nodes under test) |
| `gwscrape.sh` | scrape every hope-api pod's `/metrics` directly every 2 s (port-forward per pod), keeps `stt_gateway_audio_*`, `stt_gateway_prehandshake_*`, sessions, cpu | `<out prefix> <duration s> [interval s=2]` | lab-srv-1 |
| `hope-prom-range.py` | range query of the platform Prometheus to JSON | `<start> <end> <step s> <out.json> '<promql>' ...` | lab-srv-1 |
| `gxfetch.sh` | copy a binary file out of a guest in 1 MiB chunks via the guest agent, sha256 check | `gxfetch.sh <vmid> <guest file> <local file>` | pve-node1 |
| `e18n_an.py` | node-repeat analysis: SDK close codes, stop -> 4504 and resume-ready times, connect attempts, duplicate finals | `<probe.json> <TK epoch s>` | dev machine or lab-srv-1 |
| `hcan.py` | analysis of Traefik access log lines for the eviction test (requests per backend during a 25 s block) | `<access log> <block start ISO time>` | lab-srv-1 |
| `e4e5-hold.sh` | W8 E4/E5 hold tests, no failure: A 8 sessions new client `e4-probe-e4.mjs`, B 4 sessions old client `e4-probe-e2.mjs`; trim 0 then 30 | `<out dir>` | pve-node1 |
| `pin.json` | strategic merge patch: required node affinity {lab-cpu-2, lab-cpu-4}, required pod anti-affinity per hostname, `maxSurge 0 / maxUnavailable 1`; `APP` replaced by the app label | used by `e18-chain.sh` | pve-node1 -> 610 |
| `unpin.json` | JSON patch removing the required terms and restoring `maxSurge 1 / maxUnavailable 0` | used by `e18-chain.sh` | pve-node1 -> 610 |
| `traefik-accesslog.yaml` | HelmChartConfig: Traefik JSON access log to stdout, headers and RequestPath dropped (WS URL carries the stream ticket) | `kubectl apply -f` | lab-srv-1 |
| `hope-api-ingressroute.yaml` | OD-W7-41 prototype: IngressRoute `hope-api` with passive health check (failureWindow 10 s, maxFailedAttempts 1) for the whole API; replaces the Ingress | `kubectl apply -f` | lab-srv-1 |
| `hope-api-ingressroute-v2.yaml` | OD-W7-43: two routes, passive health check only on `/ws/stt/stream` (priority 100), plain route for the rest | `kubectl apply -f` | lab-srv-1 |
| `e18b-chain.sh` | E-18b first version (non-streaming only): hope-text x1 then x2, C = 2/4/8/16, uses `lms-textload.sh`; stopped after 3 min | `[replicas...]` (default `1 2`); env `CS`, `STEP` (120); `D=/root/e18b` | pve-node1 |
| `e18b2-chain.sh` | E-18b measured run: as above with `lms-textload2.sh` (streaming), per step pod memory, GPU framebuffer, requests per text pod; restores text replicas and LM Studio 0 | `e18b2-chain.sh 1 2`; env `CS` (`2 4 8 16`), `STEP` (120); `D=/root/e18b2` | pve-node1 |
| `lms-textload2.sh` | text load driver through Traefik: C workers, every `STREAM_EVERY`-th streams (follows `stream_url`, parses SSE, ttft, terminal event, truncated flag) | `<out.jsonl> <concurrency> <duration-s> [max-tokens=160]`; env `API_BASE`, `API_HOST`, `BACKOFF_S` (5), `STREAM_EVERY` (2; 0 = none), `AGENT_SLUG`; secrets `/root/lab-secrets/values.env` | lab-srv-1 |

## How to run
Disk gate before each run: `pvesm status` local-lvm < 86.5 % (lab: `lvmguard.sh` fstrim at >= 87 %); stop at >= 88 %.
**Placement** (orchestrator-confirmed 2026-11-22, lab-only, applied with `kubectl patch`, reverted after): the gateway (`hope-api`) and STT (`hope-stt`) run x2, one pod each on lab-cpu-2 and lab-cpu-4. The node kill (`qm stop 623`, lab-cpu-4) then takes one gateway and one STT pod together, never lab-cpu-2 (Valkey, Traefik, Vault). `pin.json` and `unpin.json` do this; HPA `hope-api` 1/1 -> 2/2 for the run, back to 1/1; `hope-stt` is 2/2 for the run. `e18-chain.sh` applies and reverts them and logs each change with a timestamp.

1. **E-18 b1757** (approval: orchestrator, 2026-11-22; Valkey and trim settings via the chain): push `pin.json`, `unpin.json` to `/root/e18/` on pve-node1, `e18-watch.sh` to 611, `lms-textload.sh` and helpers to 610; `bash /root/e18-chain.sh gw stt node`.
2. **Node repeats b1760 / b1763 / b1766 / b1767** (approval: orchestrator, W8 fix builds, deployed by digest with `deploy-build.sh sha-<id>`; SDK probes from `e4-probe/build.sh`): b1760 `PROBE=e4-probe-e1.mjs e18-chain.sh node`; later builds `TAG=-b17xx PROBE=e4-probe-e<n>.mjs /root/e18n2-chain.sh node` (b1767 `e18n1767` unit; the doc records `systemd-run --unit=e18n1767 --setenv=TAG=-b1767 --setenv=PROBE=e4-probe-e6.mjs /root/e18n2-chain.sh node`).
3. **Hold tests** (b1766): `bash e4e5-hold.sh <out dir>`.
4. **b1767h** (OD-W7-41 amended by the owner, 2026-11-23): `kubectl apply -f traefik-accesslog.yaml`, then `kubectl apply -f hope-api-ingressroute.yaml && kubectl -n hope-v2 delete ingress hope-api`; eviction test with `hcan.py`; `systemd-run --unit=e18n1767h --setenv=TAG=-b1767h --setenv=PROBE=e4-probe-e6.mjs /root/e18n3-chain.sh node`.
5. **b1767s** (OD-W7-43, owner "Scope it to STT reconnect paths"): `kubectl apply -f hope-api-ingressroute-v2.yaml && kubectl -n hope-v2 delete ingress hope-api`; tests (i)-(iv) as in doc §17.2; `systemd-run --unit=e18n1767s --setenv=TAG=-b1767s --setenv=PROBE=e4-probe-e6.mjs --setenv=LMS=0 --setenv=TEXT_BACKOFF=1 /root/e18n4-chain.sh node`.
6. **E-18b** (approval: orchestrator, 2026-11-22/23; Ingress restored first): `systemd-run --unit=lvmguard /root/lvmguard.sh 5400`, `systemd-run --unit=e18b2 /root/e18b2-chain.sh 1 2`; analysis `e18b_an.py` in the hope-v2 raw dir.
7. Analysis: `python3 e18n_an.py <run>/probe.json <kill-1 epoch>`; SILO cleanup `silo-clean.sh` on the run prefixes only with the owner's word (standing rule: after each experiment, once evidence is committed, delete that run's recordings and report the size freed).

## Outputs and where results land
- Host (pve-node1): `/root/e4/e18-<run><TAG>/` (events.log, setup.txt, probe.json, verify.json, resume-report.md, watch.txt, sampler.log, redis-mem.txt, prom.txt, text.jsonl, text.txt, stt-counts.txt, latency-latest.txt, pods-after.txt, traefik-access.log.gz, gwscrape.tsv.gz); `/root/e18-changes.log`; `/root/e18b2/` (events.log, setup.txt, `<step>.jsonl`, `<step>-prom.txt`, `<step>-textpods.txt`); logs on lab-srv-1 `/root/w8-logs/e18-*/`.
- hope-v2: `docs/implementation/TASK-1184-Realtime-Scale-Out-And-Redis-Topology/results/E-18-inference-serving-failover.md`, `E-18b-text-per-replica-capacity.md`; raw `E-18-raw/` (`e18-gw`, `e18-stt`, `e18-node`, `e18-node-b1760`, `-b1763`, `-b1766`, `-b1767`, `-b1767h`, `-b1767s`, `odw741-healthcheck`, `odw743-ws-only-hc`, `silo-clean`) and `E-18b-raw/` (`e18b-analysis.txt`, `e18b_an.py`, `r<R>-c<C>.jsonl`, `-prom.txt`, `-textpods.txt`, `setup.txt`).

## Cleanup and restore
- `e18-chain.sh` and its derivatives end with `trim 30`, `lms 0`, `unpin` (HPA hope-api 1/1; hope-stt stays 2/2 as before E-18). Each run's `trim` is gated on STT's `applied` line. No EXIT trap: an aborted chain needs these done by hand.
- b1767h / b1767s: the hope-api IngressRoute replaced the Ingress; a copy of the Ingress is at lab-srv-1 `/root/lab-ingress-hope-api.pre-odw741.yaml`; the Ingress was restored 2026-11-23 06:21:47Z after caveat #94 (any 5xx ejects the gateway) for E-18b and re-scoped by `hope-api-ingressroute-v2.yaml`. Traefik access-log HelmChartConfig stays (moved Traefik to lab-srv-3).
- `e18b2-chain.sh` restores hope-text to its saved replicas and LM Studio to 0.
- SILO test data deleted with the owner's word: 2026-11-22 14:18:50Z (33 GB: `2026/11/22` 25 GiB, `2026/11/21` 5.6 GiB, hope-audio 966 + 328 MiB) and 2026-11-23 06:12:59Z (276 sessions, 2.7 GiB); hope-models, hope-backups, hope-loki-logs and `/mnt/medish` untouched; `fstrim -a` on lab-cpu-2 afterwards.

## Runs
| run id | date (UTC) | verdict | note |
|---|---|---|---|
| e18-gw (b1757) | 2026-11-22 13:23-13:31 | PASS (pod kill) | 28 x 1012 all resumed, 0 acked lost, 4 duplicate audio frames; back 2/2 in 13 s; text 63/64 |
| e18-stt (b1757) | 2026-11-22 13:34-13:43 | PASS | 24/24 claimed on the survivor; 0 inference failures; back 2/2 in 30 s |
| e18-node (b1757) | 2026-11-22 13:44-13:53 | FAIL | 23 sessions frozen at +92 s, acked_missing 12 399 / 82 486 |
| b1760 | 2026-11-22 18:13-18:24 | FAIL | 4504 at +10.6 s works; 22 sessions refused 1013 for ~64 s; acked_missing 11 636 |
| b1763 | 2026-11-22 22:40-22:57 | FAIL | 1013 storm gone; acked_missing 2 509 / 108 051; 15 sessions resumed at +32..+48 s; false 4504 on idle sockets found (§12.7) |
| hold tests (b1766) | 2026-11-23 03:38-03:41 | PASS | 8 + 4 sessions, 0 false 4504 |
| b1766 | 2026-11-23 03:53-04:01 | FAIL (resume time) | acked_missing 0; resume p95 35.3 s, max 45.0 s; 12 x 4408 |
| b1767 | 2026-11-23 | FAIL (resume time) | acked_missing 0; p95 31.5 s, max 39.2 s; 0 x 4408 |
| b1767h | 2026-11-23 | PASS | passive health check on the whole API; p95 14.6 s; 11/11 frozen resumed; later found to black-hole the API on any 5xx (caveat #94) |
| b1767s | 2026-11-23 | PASS | WS-only passive health check; p95 22.1 s, max 28.1 s; 24/24 on first attempt; 0 "no available server" |
| E-18b first start | 2026-11-23 06:14:51 | aborted | non-streaming only; nothing measured |
| E-18b run v2 | 2026-11-23 06:23-06:50 | INVALID | driver did not GET `stream_url` |
| E-18b measured | 2026-11-23 07:01:27-07:26:03 | engine-limited; spread FAIL at C = 2 | 483 requests, 0 errors; knee C = 4 (x1), C = 2 (x2) |

Exact start/stop times of b1767, b1767h and b1767s runs: not recorded in the result doc sections read; the doc gives only the date. E-18 changes are not in LAB-DRIFT.log (older log entries do not list them); `/root/e18-changes.log` on pve-node1 holds the timestamps (copy in the raw dir `E-18-raw/e18-changes.log`).

## Known script bugs and deviations
- D-1: `e18b-chain.sh` was stopped after 3 min: it measures non-streaming only, but the 2026-11-23 bars need streamed TTFT and the done-event check. Replaced by `e18b2-chain.sh`.
- D-2: E-18b run v2 was invalid: `lms-textload2.sh` first version never made the SSE GET on `stream_url`, so half the workers created tasks nobody read. Fixed 06:56Z; run repeated.
- D-3: the first node-run reading of the "second wave" (b1760) was a false 4504 after the last frame (gateway advances the ack for the last frame), not a node effect; reproduced without a failure (§12.7).
- D-4: `lms-textload.sh` (used by `e18-chain.sh`, `e18n3`, `e18n4`) is in `w7/lms/`, not here; E-18b uses `lms-textload2.sh` from this folder. The header of `e18b2-chain.sh` still says "usage: e18b-chain.sh" (copy).
- D-5: pre-stop logs of lab-cpu-4 pods were lost with the VM (NOT CAPTURED); nlp#2 and tts#2 recovery NOT CAPTURED (not in the watcher list).
- D-6: traefik active health check is not possible for a ClusterIP backend on Traefik 3.6.9 (OD-W7-41), so the passive check was used; keep-alive hang is an accepted caveat.
- D-7: `e18-watch.sh` does not list nlp or tts.
- D-8: E-18b doc caveat: LM Studio queue depth, per-request guardrail time and a second DCGM series were NOT CAPTURED.
