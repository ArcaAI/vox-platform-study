# E-18: inference serving scale-out and failover on Profile S, build 1757 (lab, 2026-11-22)

## Summary
- **Pod failures are handled. A node failure behind Traefik silently drops the sessions on that node's gateway.**
- **Gateway pod force-killed:** 28 sessions got close 1012 and all 28 resumed. 0 acked lost, 0 duplicate finals, **4 duplicate audio frames** in Redis. Back 2/2 in 13 s. Text 63/64 (one 502).
- **STT pod force-killed:** 24 sessions claimed and recovered on the survivor. 0 acked lost, 0 duplicate finals, 0 inference failures (D3 and W8 hold under mixed load). Back in 30 s. Text 80/80.
- **lab-cpu-4 stopped** (gateway#2, STT#2, qdrant-0, mlflow, nlp#2, tts#2):
  - The 25 sessions on the lab-cpu-2 gateway are complete, including the 13 whose STT died; the survivor claimed them.
  - **All 23 sessions on the stopped gateway froze at +92 s.** No close, no error, no resume reached the client; the SDK finished them as normal.
  - All their audio after the stop is gone, and their acked audio expired with the stream TTL before verify read it: **acked_missing 12 399 / 82 486.**
  - Cause: the client's TCP connection is to Traefik (alive). Traefik's upstream to a powered-off VM hangs without a reset, and the realtime STT socket has no liveness check.
- Fleet cap held (vLLM running ≤ 13 per GPU). Valkey peak 346 / 346 / 272 MB of 512. Spread ±0 % before the failures.
- **New side findings:**
  - 7 finals failed in the node run with `vllm 503 serving_spec_unavailable: serving-spec lookup failed: ConnectTimeout`. vLLM reaches the dead gateway endpoint through its ClusterIP, the same stale-endpoint class as E-7.
  - SILO is full again (`XMinioStorageFull`): recordings fail to upload, which is non-fatal.

## 1. Setup
| Item | Value |
|---|---|
| Build | 1757 `sha-625f77eb` (W8 D3; SDK seq dedup), all 13 services incl. stt-worker; deployment `cd79261` |
| Topology (orchestrator-confirmed) | hope-api ×2 and hope-stt ×2, one each on lab-cpu-2 and lab-cpu-4 (`w7/e18/pin.json`: required node affinity + anti-affinity, maxSurge 0); vLLM ×2 (gpu0 on lab-gpu-1, gpu1 on lab-gpu-2), connection cap 32 fleet-wide; text ×2; LM Studio ×1 on lab-gpu-1 (beside vLLM gpu0); guardrail ×2 and harness ×2 as deployed; Traefik ×1 and Valkey ×1 on lab-cpu-2 (Profile-S single points of failure, not tested) |
| GPU units | lab-gpu-1 kept at `ts-4`. vLLM requests 0 `nvidia.com/gpu` and LM Studio 4, so `ts-8` (OD-W7-11b) was not needed; recorded, not applied |
| Trim | `stt.streaming.audioTrimIntervalS` 0 for the verifier: gateway served 0 after 30 s, and both STT pods logged `applied` (13:20). Restored to 30 at 13:54 (served after 45 s) |
| Load | probe `e4-probe-edc.mjs --log-finals` (vox-node 5.2.0 @ edc119391), N = 48, 180 s of `speech/speech-0.wav`, hold 240 s, real engine `lab-realtime-transcription-vllm`. Text load `lms-textload.sh` C = 2 through Traefik (`http://10.10.1.65/api/v1`, Host `api.hope.invalid`) → hope-api → text → LM Studio `gemma-4-e2b-it-qat` |
| Failure | at +90 s: `gw` force-delete of the hope-api pod with the most live sessions (Prometheus); `stt` force-delete of the busiest STT pod; `node` `qm stop 623`, then `qm start` 60 s later |
| Scripts (sha256) | `e18-chain.sh` `39ea2db4…`, `e4-run.sh` `a1943a2d…`, `e18-watch.sh` `b542e2e8…`, `lms-textload.sh` `4b2e5bb2…`, `e18/pin.json` `a6d8250a…`, `e18/unpin.json` `1fe26e7d…` (deployment `5c62cde`, `c9b72dc`) |
| Host | local-lvm 86.6–86.8 % at the gates (`lvmguard.sh` running); Valkey 512 MB noeviction; latency monitor 10 ms |

## 2. Method and timeline (UTC)
| Step | Time |
|---|---|
| Pin (api and stt ×2 on lab-cpu-2/-4), LM Studio ×1, trim 0 gate | 13:14–13:22 |
| `e18-gw`: probe 13:23:50, kill at 13:25:24 (`hope-api-…-w5kx7` on lab-cpu-4), back 2/2 13:25:37 | 13:22–13:31 |
| `e18-stt`: probe 13:34:52, kill at 13:36:24 (`hope-stt-…-chqds`), back 2/2 13:36:55 | 13:31–13:43 |
| `e18-node`: probe 13:44:53, `qm stop 623` 13:46:26, `qm start` 13:47:29, node Ready 13:47:49 | 13:43–13:53 |
| Trim 30, LM Studio 0, unpin (hope-api HPA 1/1), placement back to the base | 13:53–13:59 |

Each run had:
- a watcher on lab-srv-2 (every 5 s: ready/desired per service, endpoints, nodes);
- the W8 spread sampler;
- Valkey `used_memory` every ~5 s;
- Prometheus windows (pre = probe start → kill, post = kill → verify);
- the verifier, and STT, gateway and text logs.

Every change is logged with a timestamp in `E-18-raw/e18-changes.log`.

## 3. Raw data
- `E-18-raw/e18-{gw,stt,node}/`: `events.log`, `setup.txt`, `probe.json` (complete, after the probe unit ended), `verify.json`, `resume-report.md`, `watch.txt`, `sampler.log`, `redis-mem.txt`, `prom.txt`, `text.jsonl`, `text.txt`, `stt-counts.txt`, `latency-latest.txt`, `pods-after.txt`, `resources/`.
- Also `e18-chain.log`, `e18-changes.log`, and `e18-node/stt-claimed-sessions.json`.
- Logs: `lab-srv-1:/root/w8-logs/e18-*/`. The pre-stop logs of the lab-cpu-4 pods were lost with the VM, NOT CAPTURED.

## 4. Metrics
| | gw | stt | node |
|---|---|---|---|
| sessions / lost | 48 / 0 | 48 / 0 | 48 / **23 frozen** (no close, no resume) |
| resumes (closes) | 28 (1012 ×28) | 0 (STT failover is server-side) | 0 (no close) |
| STT session claims / recovered | 0 | 24 / 24 | 24 / 24 |
| verify acked / missing / duplicates | 108 037 / 0 / **4** | 108 012 / 0 / 0 | 82 486 / **12 399** / 0 |
| finals / duplicate / same-seq (wire, after SDK) | 2065 / 0 / 0, 0 | 2115 / 0 / 0, 0 | 1580 / 0 / 0, 0 |
| EOU lag p50 / p95 (probe) | 2.0 / 6.2 s | 2.0 / 21.4 s | 1.8 / 18.4 s |
| `Background inference failed` | 0 | 0 | 7 (vLLM 503 `serving_spec_unavailable`, ConnectTimeout to the dead gateway) |
| vLLM requests before the failure, gpu0 / gpu1 (req/s) | 705 / 835 (7.5 / 8.9) | 742 / 931 (8.1 / 10.1) | 725 / 918 (7.8 / 9.9) |
| vLLM running max per GPU | 12 / 13 | 11 / 11 | 11 / 12 |
| text requests ok / total; p50 / p95 | 63 / 64 (1 × 502 at the kill); 7.1 / 14.4 s | 80 / 80; 5.4 / 12.7 s | 52 / 53 (1 × 504 after 168 s, in flight to the dead gateway); 6.7 / 13.7 s |
| service back to ready | api 2/2 at +13 s | stt 2/2 at +30 s | see the next table |
| Valkey used_memory peak | 346 MB | 346 MB | 272 MB |
| GPU util avg (gpu-1, gpu-2); temperature max | 44 / 38 %; 90 °C | 54 / 40 %; 91 °C | 34 / 19 %; 85 °C |

**Node run, per service** (watcher, t = 0 at `qm stop`):

| Service | Not full | Full again | Note |
|---|---|---|---|
| hope-api endpoints | +46 s | +99 s | the dead pod's endpoint stays `ready` for 46 s (NodeNotReady) |
| hope-stt | +46 s | +105 s | sessions claimed by the survivor long before that (STT claim) |
| hope-qdrant | +46 s | +99 s | single replica: Qdrant unavailable ~99 s |
| hope-mlflow | +46 s | +134 s | single replica |
| hope-nlp #2, hope-tts #2 | NOT CAPTURED | | not in the watcher's list |
| text, harness, harness-worker, guardrail, vLLM | never below full | | no replica on lab-cpu-4 in this run |
| node lab-cpu-4 NotReady | +46 s | +81 s | `qm start` at +62 s |

**Node run, sessions by placement** (gateway from the gateway's `WebSocket client connected` log; STT from the survivor's claims):

| Gateway | STT | n | Result |
|---|---|---|---|
| lab-cpu-2 (alive) | lab-cpu-2 | 12 | complete |
| lab-cpu-2 | lab-cpu-4 (dead) → claimed | 13 | complete |
| lab-cpu-4 (dead) | either | 23 | acks stop at frame ~1150 (+92 s); nothing after that reaches Redis. In 12 the stream was still present at verify; in 11 it had expired, read later in the 72 s verify pass |

## 5. Results against the plan's pass criteria
| Criterion | gw | stt | node |
|---|---|---|---|
| spread even | pass (24 / 24) | pass before the kill | pass before the stop |
| sessions resumed, not dropped | **pass** (28 / 28) | **pass** (24 / 24 claimed) | **fail**: 23 / 48 silently dropped |
| 0 acked audio lost | pass | pass | **fail** (12 399: TTL expiry of the abandoned sessions) |
| no duplicate or missing finals | 0 duplicates; 4 duplicate audio frames | pass | no duplicates; finals missing for 23 sessions after +92 s |
| errors and latency recorded | yes | yes | yes |
| fleet caps hold | pass | pass | pass |
| text 5xx / timeouts | 1 × 502 | 0 | 1 × 504 (168 s) |

## 6. Findings (F-table ready)
| ID | Finding | Cause | Production lesson |
|---|---|---|---|
| F-E18-1 | A node loss under a gateway silently drops every live session on it: no close, no error, no resume. The SDK finalizes "normally" and the transcript just stops | the client's connection terminates at Traefik, which stays up; Traefik's upstream to a powered-off VM hangs (no RST); the realtime STT socket has no client-side liveness (no ping/pong, no ack-stall timer: none in vox-node `realtime-stt-socket`) | **blocking for clinical use**: the SDK must treat "frames sent, no ack for N s" as a dead connection and reconnect/resume (the resume path already works, as gw shows). Gateway-side WS ping is not enough, because the gateway is the dead side. Traefik upstream health checks or timeouts are a second line |
| F-E18-2 | The abandoned sessions' acked audio expires before anyone can resume (stream TTL ~2 min after the last write) | the TTL is sized for finished sessions (caveat #76) | the audio TTL must outlive the client's worst-case reconnect, or a resume can never recover acked audio |
| F-E18-3 | A gateway pod kill is clean: 1012 → resume for all 28 sessions; 4 duplicate audio frames | resume replay writes a few frames twice (not decoded twice: 0 duplicate finals) | low: the dedup by seq on the STT read side would remove them; record only |
| F-E18-4 | STT failover (claim on the survivor) works under mixed load and on node loss: 24 / 24 recovered in both runs | W8 | — |
| F-E18-5 | 7 finals fail on node loss with `serving_spec_unavailable`: vLLM's serving-spec lookup times out on connect to the dead gateway endpoint | vLLM → hope-api via ClusterIP; the dead endpoint is `ready` for 46 s (the E-7 class, on another hop) | the vLLM serving-spec lookup needs the same connect retry / cache-on-failure as the STT client |
| F-E18-6 | single-replica qdrant and mlflow are out 99 s and 134 s with their node | single replica on Profile S | Profile M or anti-affinity plus replicas for the stateful pieces that matter |

## 7. Caveats
- One run per failure. 48 streams × 180 s with trimming off (sizing: ~320 MB of 512 MB).
- The pre-stop logs of the lab-cpu-4 pods are lost. Gateway placement per session is taken from the surviving gateway's connect log; its complement is the dead one.
- "expired vs present" among the 23 depends on when the 72 s verify pass reached each stream. Both groups lost everything after +92 s.
- STT error lines (54 / 57 in `stt`, 196 in `node`) are SILO upload failures (`XMinioStorageFull`, non-fatal) plus the 7 inference failures. SILO needs space again; deleting recordings needs the owner's per-item word.
- The gw victim was chosen by Prometheus (busiest pod, on lab-cpu-4). The stt victim was the busiest by worker hash (chqds, lab-cpu-2).
- nlp#2 and tts#2 recovery is NOT CAPTURED (not in the watcher list).
- vLLM gpu0 ran at ~7.8 req/s beside LM Studio (13.5 GB of 16 GB used on lab-gpu-1), against gpu1 at ~9.9 req/s.

## 8. Implication for the guide
- **Scale-out works for pod failures**, through the gateway's resume path and STT's claim path.
- **Node failures need client liveness.** A realtime client must detect a dead path on its own: an ack-stall timeout of a few seconds, then reconnect and resume. Otherwise every L7 proxy in front of the gateway hides the failure, and a clinician's transcript stops without an error.
- Pair the client fix with an audio TTL longer than the worst-case reconnect.
- Stale endpoints after a node loss (~45 s) hit every ClusterIP client: STT → vLLM (E-7) and vLLM → hope-api (here). Each hop needs connect-timeout retries, or endpoint awareness.

## 9. Inputs for the guide (orchestrator request, 2026-11-22)
**The audio stream TTL that the acked audio expired under:**
- The TTL is not its own setting. It is derived in `apps/api/src/modules/streaming/stt-ws.gateway.ts:3017-3028` @ 625f77ebb:
  - `stateTtlMs` = `sttStreaming.resumeGraceMs` + 2 × `sttStreaming.wsPingIntervalMs` + 60 s;
  - `audioStreamTtlMs` = `stateTtlMs` + `sttStreaming.resumeMaxReplayAgeMs`.
- The lab has no `GlobalSetting` rows for these keys (checked 2026-11-22), so the code defaults apply: 60 000 + 2 × 20 000 + 60 000 + 10 000 = **170 000 ms**. This matches caveat #76's "≤ ~170 s".
- It is armed at the session's first audio write. After that, only the **owning gateway's keepalive tick** refreshes it (`renewSessionState`, every `wsPingIntervalMs` = 20 s); there is no refresh per XADD.

**Freeze to expiry:** once the owning gateway dies, nobody refreshes the TTL. The stream therefore expires **150–170 s after the freeze**: 170 s after the last refresh, which was up to 20 s before the stop.
- In the node run the verify pass ran from +121 s to +193 s after the stop.
- The streams it reached before about +150 s were still present (12). Those it reached later had expired (11).

**Sizing (OD-W7-34):**
- Worst case with the ack-stall fix: stall 10 s, plus reconnect backoff (`clientReconnectMaxAttempts` 5, base 1 s, cap 15 s: up to ~31 s over 5 attempts), plus resume.
- That is about 45 s, well inside 150 s, provided the resuming gateway takes ownership, and with it the TTL refresh, at resume.
- A stall timeout of 60 s (the bound) plus the full backoff (~91 s) is still under 150 s.

**nlp#2 / tts#2 recovery:** remains NOT CAPTURED. The D3b E-7 repeat stops a GPU VM, which holds no nlp or tts pod, so it cannot capture it. It needs another node stop with the watcher's list extended.

## 10. SILO cleanup and capacity (OD-W7-35, owner 2026-11-22; confirmed by the owner in this session)
- **Deleted** with `w7/silo-clean.sh`. It uses MinIO's API inside `hope-silo-0` with the pod's own credentials (`mc rm --recursive --force`), and its allow-list accepts only `hope-recordings-arcaai/` or `hope-audio/` + `YYYY/MM/DD/streams/`. It runs on pve-node1, 14:18:50–14:19:43 UTC. Objects removed:

| Prefix | Size | Objects |
|---|---|---|
| `hope-recordings-arcaai/2026/11/22/streams/` | 25 GiB | 18 743 |
| `hope-recordings-arcaai/2026/11/21/streams/` | 5.6 GiB | 3 082 |
| `hope-audio/2026/11/21/streams/` | 966 MiB | 1 475 |
| `hope-audio/2026/11/22/streams/` | 328 MiB | 624 |

  - Both buckets are unversioned, so nothing is retained.
  - MinIO purged its `.minio.sys/tmp/.trash` within about 70 s.
- **Freed: ~33 GB.** `/data` went from 59 G size, 56 G used, 514 M free (100 %) to 23 G used, **34 G free (41 %)**. `mc admin info`: 1 drive online, 40.7 % used. That is well under MinIO's free-drive threshold, so `XMinioStorageFull` is cleared (the next run's uploads confirm it).
- Untouched: `hope-models` (22.6 GB), `hope-backups` (0.43 GB, for E-11), `hope-loki-logs`, and anything on pve-node1's `/mnt/medish`.
- **Standing rule (owner):** after each experiment, once its evidence is committed, delete that run's lab-run recording and audio prefixes, and report the size freed in its write-up.
- Raw: `E-18-raw/silo-clean/` (the listing before, and the deletion log).

**Why the PVC says 300Gi when `/data` is 59 GB:**
- `data-hope-silo-0` is bound to the static local PV `medisk-silo-s` (StorageClass `local-medisk`, `kubernetes.io/no-provisioner`, `local.path /data-medisk/silo-s` on lab-cpu-2; `storage/local-medisk.yaml`).
- A local PV's `capacity` is nominal. Kubernetes uses it only to match the claim, and nothing enforces or measures it. Here it was set equal to the base claim (300Gi) so the claim binds.
- The real filesystem is VM 621's `virtio2`, a 60 GB raw image on the Proxmox `medisk` dir storage (`/mnt/medish`, exFAT), seen in the guest as `/dev/vdc`.
- So PVC and PV report 300Gi while the volume fills at 59 GB. Kubernetes gives no warning; MinIO's `XMinioStorageFull` is the first signal.
- **Guide lesson:** with static local PVs, size alerts on the filesystem (`kubelet_volume_stats_*` is not reported for local PVs either; use node-exporter `df` on the mount), never on the PVC.

## 11. E-18 node repeat on build 1760 with the W8 E1 ack-stall close (OD-W7-34), 2026-11-22 18:13–18:24 UTC — DEFECT, queue stopped

### 11.0 Summary
- **Fails acceptance: acked_missing 11 636 (must be 0), in 22 sessions (~550 frames each, ≈ 11 s of audio).** Duplicate finals 0. vLLM→API `serving_spec_unavailable` finals 0 (`Background inference failed` 0 on both STT pods).
- **4504 works:** 30 sessions get `4504` at **+10.6 s** (10.6–10.7 s, i.e. the 10 s ack-stall timeout plus jitter) and all 30 reconnect with `resuming: true`. Confirmed in the probe's `sdkCloses` (vox-node 5.2.0 @ dev-2.3 435e11026, contains d704563de).
- **But 22 of those 30 do not resume on the surviving gateway for ~64 s:** the resume is refused with **1013** repeatedly; it is first accepted at **+74.2..+75.3 s** and the sessions keep getting 1013 until +83 s (150 × 1013 in all, 7 at +10 s, 6 at +40 s, 137 at +70..+84 s). The other 8 resume at +11.2..+11.7 s.
- **These 22 are exactly the sessions with acked_missing.** The ~550 frames are audio the dead gateway had acknowledged, not present in the stream.
- **Second wave:** 16 other sessions (not in the first wave) get 4504 at **+95..+103 s**, around lab-cpu-4 coming back Ready (+89 s), and resume within 0.6–1.0 s.
- Text load: 47 / 49 ok (one 503 "TEXT service unavailable", one 504). Valkey peak 290 MB.

### 11.1 Setup
As §1–7 node run, except: build 1760 `sha-c1a0c3b0` (deployment `b731832`), probe `e4-probe-e1.mjs` (sha256 `ed3be62a…`, records every SDK close with `code` and `resuming`), `w7/e18-chain.sh node` sha256 `b390fa26…`, trimming off (applied 1 on both STT pods), LM Studio × 1, gateway × 2 + STT × 2 pinned to lab-cpu-2 / lab-cpu-4. local-lvm 86.80 % at the start gate; Valkey 17 MB.

### 11.2 Timeline (t = 0 at `qm stop 623`, 18:16:29.364 UTC)
| t | Event |
|---|---|
| −92 s | probe start (48 × 180 s) |
| 0 | `qm stop 623` (lab-cpu-4: gateway #2, STT #2) |
| +10.6 s | 30 × 4504; 8 resume at +11.2..+11.7 s |
| +55 s | watcher: api 1/2, stt 1/2 |
| +63 s | `qm start 623`; node Ready +89 s |
| +74..+83 s | 22 sessions: resume accepted, then 1013 loops, last resume ≈ +83 s |
| +95..+103 s | 16 sessions on the survivor: 4504, resumed within 1 s |
| +121..+207 s | verify window (sessions holding) |

### 11.3 Raw data
`E-18-raw/e18-node-b1760/`: `probe.json`, `verify.json`, `resume-report.md`, `events.log` (appended across runs), `watch.txt`, `stt-counts.txt`, `text.txt` / `text.jsonl`, `redis-mem.txt`, `prom.txt`, `etcd.txt`, `latency-latest.txt`, `resources/`; analysis `e18n-closes.txt` (`e18n_an.py probe.json 1795371389.364`).

### 11.4 Metrics
| Metric | Value |
|---|---|
| sessions | 48 started, 48 finished in the probe |
| verifier | sent 102 183, acked 101 369, present 90 245, **acked_missing 11 636**, duplicates 16 (audio frames), gaps 11 938 |
| SDK closes after the stop | 4504 × 46 (30 at +10.6 s, 16 at +95..+103 s), 1013 × 150 |
| stop → 4504 (wave 1) | 10.6 / 10.6 / 10.7 s min / p50 / max |
| stop → first resume, wave 1 | 8 sessions +11.2..+11.7 s; 22 sessions +74.2..+75.3 s |
| 4504 → resume-ready, all 46 | p50 1.0 s, p95 64.6 s, max 64.6 s |
| duplicate finals | 0 |
| `serving_spec_unavailable` finals | 0 (0 `Background inference failed`) |
| STT | survivor `z92kp` claimed 24 sessions, 24 recovered, 0 unrecoverable; 11 connect retries |
| text (C = 2, via Traefik) | 47 / 49 ok, p50 / p95 4.9 / 24.3 s; 503 × 1, 504 × 1 |
| Valkey | peak 290 MB (73 samples), 266 MB at the end |

### 11.5 Results against acceptance
| Check | Result |
|---|---|
| sessions behind the dead gateway close 4504 within ~10 s + jitter | **Pass**: 30 at +10.6 s |
| …then resume on the surviving gateway | **Fail for 22 of 30**: refused with 1013 until +74..+83 s |
| acked_missing 0 | **Fail**: 11 636 in those 22 sessions |
| 0 duplicate finals | **Pass**: 0 |
| freeze → resume-ready per session | reported in `e18n-closes.txt`: two modes, ≈ 11 s (8) and ≈ 75 s (22) |
| vLLM→API 503 `serving_spec_unavailable` | 0 |

### 11.6 Caveats
- The 1013 refusal reason is not logged by the probe (`reason` empty) and the gateway resume trail was not captured, so **why** the survivor refuses for ~64 s is NOT CAPTURED here. The timing (first accepted ≈ +75 s) is consistent with waiting out the dead owner's lease or resume grace (`resumeGraceMs` 60 s), not measured.
- The ~550 missing frames per session are consistent with the window between the dead gateway's last stream write and the stop, not measured.
- The second 4504 wave on sessions of the surviving gateway around the node's return is unexplained.
- SILO recordings of this run are kept as evidence (not cleaned) until the orchestrator decides.

### 11.7 Diagnosis from the logs (read-only, orchestrator request; Loki `{service_name=~"hope-api|hope-stt|hope-redis"}` +−10..+140 s, saved in `E-18-raw/e18-node-b1760/loki/`)
- **Every 1013 is the AUDIO_BACKPRESSURE shed, not capacity.** 150 × `Shedding an STT socket — audio writes backed up` on the survivor `ds94x` (lab-cpu-2), each `reason AUDIO_BACKPRESSURE`, `inFlightBytes 163840` (= `sttStreaming.audioInFlightMaxBytes` 160 KiB, code default), first +11.2 s, last +83.1 s (7 at +10 s, 6 at +40 s, 137 at +70..+84 s). `STT at capacity` 0, `WS handshake deferred` 0, no 429 / STT_CAPACITY_EXCEEDED from STT.
- **The shed is immediate on every resume:** connect → `Continuing a streaming session held before` (priorOwner `bw5dn:7`) → shed 20–120 ms later. The client replays its whole ring at once; the per-session in-flight cap is 160 KiB while the SDK replay ring is 960 000 B (`DEFAULT_REPLAY_RING_MAX_BYTES`), so any backlog over ~5 s of audio sheds. Each cycle writes ≤ 160 KiB and acks it, so a big backlog needs several 1013 cycles (≈ 1.2–1.5 s each, `audioShedRetryAfterMs` 1 s): +74.6 → +83 s for the 22.
- **Why the 22 reached the survivor only at +74 s: they never arrived before.** The survivor logs NO connect for them between +11 and +74 s. The 30 `Continuing` lines come in three clusters, +11.2 (8), +40..+45 (5), +70..+76 (17), i.e. 30 s apart. That spacing matches a WebSocket upgrade proxied by Traefik to the dead pod's endpoint and failing only at Traefik's dial timeout (30 s default), with the dead gateway endpoint still in Traefik's backend set until its reload at 18:17:19 (+50 s; next reloads +101 s, +136 s); each attempt is again a coin flip while the endpoint is listed. The SDK has no WS connect timeout of its own. Traefik access logs are off, so the per-attempt routing is NOT CAPTURED; inference from the 30 s spacing.
- **The acked_missing is the SDK replay ring overflowing, recorded as acked by `resumeFrom`.** The 22 were offline ≈ 64 s (+10.6 → +74.6 s). At 80 ms / 2 560 B frames the 960 000 B ring holds 375 frames = 30 s; audio from the last ack (~+0 s) to +74.6 s is ≈ 930 frames, so ≈ 555 frames fall out of the ring — measured 547–556 per session. On the second resume the client declares `audioFromSeq` past the hole and the gateway's `resumeFrom` (`audio-ack-tracker.ts`) moves `writtenSeq`/`ackedSeq` over it by design ("the client holds NOTHING below it"); e.g. session e85b: shed 1 `ackedSeq 1163`, shed 2 `ackedSeq 1797`, missing 1166..1720. So the loss is real audio the client dropped, not a gateway write lost after an ack. The +40 s group (≈ 30 s offline, at the ring limit) lost nothing.
- **STT side is fast and clean:** the survivor `z92kp` claimed all 24 of the dead STT pod's sessions at +13.7..+15.7 s (`epoch 2`), 24 `Session recovered`, 24 `audio_replayed` (21–92 frames), 9 XAUTOCLAIM, 8 `audio_frame_redelivered`. STT worker lease TTL `stt.streaming.workerHeartbeatTtlS` default 15 s (no lab row) — consistent with the claim at +14 s.
- **TTLs as served in the lab** (no GlobalSetting rows for these keys → code defaults): `resumeGraceMs` 60 000; session-store TTL = grace + 2 × ping 20 000 + 60 000 = 160 s; audio stream TTL 170 s; STT worker/session lease 15 s; client reconnect 5 attempts, 1 s base, 15 s max; SDK resume attempts 3 × 500 ms; ack-stall 10 s. **A dead owner's state does NOT gate the resume at +60–75 s:** the survivor accepts the resume at +11 s for any session whose upgrade reaches it. 6 sessions were finalized at +71.3..+72.4 s with `grace window expired` (shed at +11 s and never reconnected within 60 s).
- **Second wave:** before the stop the dead gateway held 30 sessions, the survivor 18 (`hope_gateway_sessions_active`); 16 of the survivor's own 18 got 4504 at +98.2..+102.7 s, i.e. acks stopped at ~+88..+93 s, while lab-cpu-4 came back (Ready +89 s; new gateway `bw5dn` initialising +84..+103 s; 4 of the 16 then resumed ON the new pod at +101.9..+103.3 s and the survivor logged `fenced out` for them at +117.7 s). The survivor logged no error, no Redis reconnect and no event-loop warning in +84..+104 s; its CPU was 0.34 cores, lab-cpu-2 13–19 %, PSI ≈ 0; Valkey's only event in the window is the AOF rewrite at +41 s. The cause of the 10 s ack gap is NOT CAPTURED (no per-session ack-lag or writer-backlog metric, no WAITAOF timing); a writer backlog from the +74..+83 s replay storm under `audioDurabilityLevel local` is the open hypothesis.


## 12. E-18 node repeat on build 1763 (W8 E2 connect timeout + ack-paced replay, W8 E3 gateway metrics, OD-W7-37 Traefik 3 s dial), 2026-11-22 22:40–22:57 UTC — DEFECT, queue stopped

### 12.0 Summary
- **Fails acceptance: acked_missing 2 509 / 108 051** (build 1760: 12 399). 0 duplicate finals. **The 1013 shed storm is gone** (0 × 1013; build 1760: 150).
- **31 sessions behind the stopped gateway** (all of its sessions) closed 4504 at +10.6..+10.8 s. 16 resumed by +25.7 s (1–3 attempts) with 0 lost. **15 needed 3–7 connect attempts and resumed only at +32..+48 s**: each failed attempt is an upgrade error ~3 s after open (Traefik's new 3 s dial to the dead pod, then 502). They reached the survivor about when the dead endpoint left the Service. Past the SDK's 30 s ring, those 15 lost 18–216 frames each: the whole 2 509 (resume at +46 s → ~15 s × 12.5 frames/s ≈ 190, measured 181–216).
- **No 4408 fired**: every failed attempt failed at the upgrade (61 pre-open errors) before the 5 s connect timeout could.
- **The second wave is explained, and it is a separate defect: a false 4504 on idle sockets.** All 17 sessions that never left the surviving gateway closed 4504 at +98..+103 s, 10 s after the probe's audio ended (+88 s). The cause is the gateway's last `audio_ack` of a session, not the node stop. It is reproduced with no failure injected (§12.7): **after the last frame, the gateway marks it acked but in most sessions never sends that ack**, so the SDK's ack-stall window fires 10 s later and resumes. Harmless in this run (0 lost, <1 s), but every quiet socket (pause, end of dictation) gets a needless resume.
- Gateway metrics (W8 E3) captured per pod every 2 s and from Prometheus. The 'Audio ack lag is high' WARN: 0 — consistent with §12.7 (the gateway believes it has acked).

### 12.1 Setup
Build sha-4b887b54 (pipeline 1763, cicd 4b887b545; lab-image-sync job 34703), deployed by digest 22:29 UTC and pinned (deployment 52b194c); Traefik ServersTransport `hope-api-dial` 3 s dial (OD-W7-37, applied 2026-11-22T21:04:30Z). Probe `e4-probe-e2.mjs` = vox-node 5.2.0 @ dev-2.3 99a32863a (≥ eab4759a0), sha256 1131e6b3…; it also logs connect attempts, client-started closes and pre-open upgrade errors (deployment 73a8471). Chain `/root/e18n2-chain.sh` (sha256 fc687af4…) = e18-chain.sh b390fa26 + per-pod `/metrics` scrape every 2 s (`gwscrape.sh`, caveat #88), Prometheus range export, WARN count. Same shape as §11: N=48, 180 s audio, hold 240 s, trim 0, gateway ×2 + STT ×2 on lab-cpu-2/lab-cpu-4, vLLM ×2, text C=2 via Traefik, `qm stop 623` at +90 s, `qm start` 60 s later. local-lvm 86.95 % at start (lvmguard on).

### 12.2 Timeline (t = 0 at `qm stop 623`, 22:43:25.477 UTC)
| t (s) | Event |
|---|---|
| −93.5 | probe started, 48 sessions (17 on lab-cpu-2 gateway 8dk26, 31 on lab-cpu-4 gateway 8vhxz) |
| 0 / +2.2 | `qm stop 623` / stopped |
| +10.6..+10.8 | all 31 sessions of 8vhxz: local 4504 (ack stall), resume loop starts |
| +11.1..+25.7 | 16 of them resume-ready on 8dk26 (1–3 attempts), 0 lost |
| +14..+42 | 61 upgrade attempts fail ~3 s after open (Traefik dial bound → 502 from the dead endpoint) |
| +32.2..+48.0 | the other 15 resume-ready (3–7 attempts); 8dk26 live sessions 33 → 48 by +48 |
| +62 / +64.4 / +82.4 | `qm start 623` / started / lab-cpu-4 Ready |
| +88..+92.5 | probe audio ends (180 s); every session's last pre-idle ack |
| +98.0..+102.5 | all 17 survivor sessions: false 4504 (§12.7), resume-ready within 0.6–0.8 s each |
| +122.4 / +221.3 | verify start / end |

### 12.3 Raw data
`E-18-raw/e18-node-b1763/`: probe.json, probe-pre.json, verify.json, events.log, setup.txt, watch.txt, sampler.log, prom.txt, redis-mem.txt, stt-counts.txt, text.jsonl, resume-report.md, resources/, `gwscrape.tsv.gz` (per pod, 2 s), `gwprom.json.gz` (Prometheus range, 326 stt_gateway_audio_* series), acklag-warn.txt, `e18n-closes.txt` (per session: `e18n_an.py probe.json 1795387405.477`), `gwan.txt` (per-pod time series: `gwan.py gwscrape.tsv.gz 1795387405.477 -6 112`), `holdtest-gwscrape.tsv.gz` + `holdtest-gwan.txt` (§12.7). Gateway and STT pod logs: `/root/w8-logs/e18-node-b1763/` on lab-srv-1 (not copied: no WARN to show). Loki for the window: NOT CAPTURED (not needed for §12.7; the logs are still in Loki).

### 12.4 Metrics
| Metric | Value |
|---|---|
| verify TOTAL | sessions 48, sent 108 051, acked 108 051, **acked_missing 2 509**, present 105 542, gaps 2 509, Redis duplicates 38 |
| Redis duplicates | 38, all in the 16 fast-resume sessions (2–3 each): frames the dead gateway wrote but had not acked, replayed by design |
| duplicate finals | 0 |
| 1013 (AUDIO_BACKPRESSURE) | 0 |
| 4504 / 4408 | 48 (31 first wave, 17 false) / 0 |
| connect attempts after stop | 109; 18 sessions > 1 (15 slow + 3 fast); max 7; upgrade errors before open 61 |
| stop → 4504 | p50 10.6 s, max 10.8 s (first wave) |
| stop → resume-ready, frozen 31 | min 11.1, p50 25.7, p95 46.9, max 48.0 s |
| 4504 → resume-ready, false wave 17 | 0.6–0.8 s |
| STT | survivor claimed 24, recovered 24, 0 unrecoverable, 0 inference failures, 4 vLLM connect retries |
| survivor gateway (8dk26), 2 s scrape | writes in flight ≤ 18 (peak +80.1 s, 45 KiB), ack tick 0.1–0.3 ms, ack lag mean 0.16 s, 0 observations > 5 s, unacked mean ≤ 9.9 frames (+48 s) |
| WARN 'Audio ack lag is high' | 0 / 0 (both api pods) |
| Valkey peak | 335 MB of 512 |
| text | 49 / 53 ok, 4 × 504, p95 28.2 s |

### 12.5 Results against acceptance
| Criterion | Result |
|---|---|
| acked_missing 0 | **FAIL** 2 509 (ring overflow in the 15 slow resumes) |
| each frozen session resumes within ~10 s + ≤ 15 s | **FAIL** 15 / 31 by +25 s (16 by +25.7 s); 15 at +32..+48 s |
| no AUDIO_BACKPRESSURE storm on resume | **PASS** 0 × 1013 |
| 0 duplicate finals | **PASS** |
| second wave absent or explained | **EXPLAINED** — false 4504 after the last frame (§12.7), not the node stop |
| probe on vox-node ≥ eab4759a0, 4504/4408 logged | PASS (4504 logged; 4408 did not occur) |

### 12.6 Caveats
- The slow 15 are a stale-endpoint problem, as in E-7 (#67): Traefik keeps sending upgrades to the dead pod until its endpoint goes not-ready (~+45 s). 15 of 31 sessions needing ≥ 3 failed attempts in a row is far above an even ½ split per attempt (expected ~4); Traefik's choice of server is not independent per attempt here. NOT CAPTURED: Traefik's per-attempt server choice (access logs off).
- With the 3 s dial bound, the failure is an upgrade error, so the 5 s client connect timeout (4408) was never exercised in this run.
- Prometheus samples hope-api one pod at a time (caveat #88); the per-pod numbers above are from the direct scrape.

### 12.7 The false 4504 after the last frame (reproduced without a failure, 2026-11-22 23:00–23:25 UTC)
- **1 session, 20 s audio + 25 s hold, no failure**: 4504 at +30.1 s (10 s after the last frame), resume +30.7 s, and only the resume's ack covered frame 251. Repeated: 1 of 2 single-session runs whose outcome was recorded; **8 of 8** and **5 of 8** sessions in two 8-session runs (diagnostic probe, not committed: logs every `audio_ack` with its time).
- Per session in the 8-session runs: the last frame (251) is sent at +20.0..+20.7 s; the last ack on the wire is 250 (or 248–250), at +20.1..+20.9 s; ack 251 only comes after the 4504 resume. The sessions whose final ack DID arrive are the first ones whose last frame landed before the following ack tick.
- The gateway's view (1 s scrape, `holdtest-gwan.txt`): from +21.8 s unacked frames = 0 and ack lag = 0 for all 8 sessions, i.e. `ackedSeq` reached `highestForwardedSeq` everywhere. But only 1 tick ack was sent in that second, and no WARN. So **the gateway advances the ack for the last frame without sending it** to most sessions (or sends it where the client never receives it). In a single-session run, Redis held seq 251 about 6 s after the last frame, i.e. it was written; that session's 4504 outcome was not recorded.
- Code paths, for the fix lane (not changed here): `apps/api/src/modules/streaming/stt-ws.gateway.ts` `audioAckTick` / `runDurabilityWait` / `sendAudioAck` (level `local` in the lab: `sttStreaming.audioDurabilityLevel=local`), `audio-ack-tracker.ts` `confirmDurable` / `takeAck`; SDK `packages/vox-node/src/core/realtime-stt-socket.ts` `restartAckStallTimer` (armed while `unacked.length > 0`).
- Effect: every session that stays connected > 10 s after its last frame gets a needless 4504 + resume (here 0 lost, < 1 s). Under a node failure it is indistinguishable from a real stall in the counts, which is why §11 read it as a "second wave".

### 12.8 Implication for the guide
Paced replay removes the shed storm. Bounding Traefik's dial is not enough: a frozen session can still take ~45 s to reach a live gateway while the dead endpoint stays ready, which overflows the 30 s ring. Endpoint-aware routing or a faster endpoint removal is needed, or a ring sized to the endpoint-removal time. The gateway's final ack after the last frame must be sent, or the SDK's ack-stall close fires on every quiet socket.

## 13. Node repeat on build 1766 (W8 E4 ready-gate + 60 s ring, W8 E5 pre-handshake buffer, Traefik retry), 2026-11-23

**Verdict: FAIL on one criterion (resume time), every other criterion PASS.** acked_missing 0 (was 2509 on b1763), 0 duplicate
finals, no shed storm, no second wave, both hold tests clean. 5 of the 31 frozen sessions resumed later than 25 s after the stop
(27.2, 30.7, 35.3, 42.5, 45.0 s): the dead gateway's endpoint stayed in Traefik's backends until +45..+51 s and those sessions
kept drawing it. The 60 s ring absorbed the delay, so nothing was lost. Queue stopped per the run order; SILO evidence kept.

### 13.1 Setup
- Build sha-17c2273b (pipeline 1766, lab-image-sync job 34866, cicd 17c2273b2 = dev-2.3 d10ddf00f): W8 E4 (both SDKs hold audio
  until `ready`; 60 s replay ring), W8 E5 (gateway buffers frames that arrive before its handler and replays them after `ready`,
  capped at audioInFlightMaxBytes; `stt_gateway_prehandshake_*`; packages/stt ring 60 s), TASK-1188 Phase 1 with the
  boot-audit guard fix. All 13 services pinned by digest (deployment ae7258d), all 20 app pods Ready on the new imageIDs,
  0 `refused to start` lines. The 9275e7dc attempt before it is caveat #93.
- Migration `20261123120000_task_1188_notification_category_platform_alert` applied 02:35:11Z by the hand-applied db-migrate Job
  (caveat #92); the re-run on 17c2273b at 03:29Z: "No pending migrations to apply".
- Traefik: ServersTransport `hope-api-dial` (dial 3 s, OD-W7-37) + Middleware `hope-api-retry` (3 attempts, 100 ms, OD-W7-39).
- Probe e4-probe-e4.mjs = vox-node 5.2.0 source at dev-2.3 3b35a9546 (sha256 9b53159c…); old-client probe e4-probe-e2.mjs =
  vox-node 99a32863a (sha256 1131e6b3…: `connect()` resolves on WS open and the probe sends at once).
- Node run: `TAG=-b1766 PROBE=e4-probe-e4.mjs /root/e18n2-chain.sh node` with lvmguard; same shape as §12 (48 sessions × 180 s
  audio + 240 s hold through Traefik, gateway ×2 + STT ×2 pinned to lab-cpu-2/lab-cpu-4, trim off, text load C=2, `qm stop 623`
  at +90 s, start 60 s later).
- Hold tests: `w7/e18/e4e5-hold.sh` (deployment ae7258d), trim off, unpinned layout (gateway ×1, STT ×2), no failure.

### 13.2 Method / UTC timeline
| UTC | Event |
|---|---|
| 03:38:47–03:39:47 | Hold A: 8 sessions, e4-probe-e4, 20 s audio + 25 s hold; verify inside the hold at 03:39:24 |
| 03:40:14–03:41:12 | Hold B: 4 sessions, e4-probe-e2 (old client); verify at 03:40:51 |
| 03:46:00 | gateway ×2 + STT ×2 pinned |
| 03:53:57 | probe started (48 sessions) |
| 03:55:31.6 | `qm stop 623` (lab-cpu-4: gateway#2, STT#2) = TK |
| +51 s (03:56:23) | first watch sample with the hope-api endpoint count at 1 (previous sample, +45 s, still 2; 6 s sampling) |
| 03:56:34 / 03:56:54 | node started / Ready |
| 03:57:33–03:59:16 | verify (sessions holding) |
| 04:01:11 | probe done |

### 13.3 Raw data
`E-18-raw/e18-node-b1766/`: events.log, setup.txt, verify.err, verify.json.gz, probe.json.gz, e18n-closes.txt (per session),
gwscrape.tsv.gz (per pod, 2 s), watch.txt.gz, stt-counts.txt, acklag-warn.txt, text.txt, prom.txt, pods-after.txt; hold tests in
`hold/` (hold.log, A-/B- verify.err, probe.json.gz, gw-before/after.txt).

### 13.4 Metrics
| Metric | b1763 (§12) | b1766 |
|---|---|---|
| verify sent / present / acked_missing | 108051 / 105542 / 2509 | 108050 / 108050 / **0** |
| sent_missing / sessions not starting at seq 1 | not counted | **0 / 0** |
| Redis duplicate seqs (replay overlap, by design) | 38 | 45 |
| duplicate finals | 0 | **0** |
| sessions frozen (stopped gateway) / survivor | 31 / 17 | 31 / 17 |
| stop → 4504 close | 10.6–10.8 s | 10.8 s (all 31) |
| stop → resume-ready p50 / p95 / max | — / — / 48 s | 17.5 / 35.3 / 45.0 s |
| frozen sessions resumed ≤ 25 s after the stop | 16 / 31 | **26 / 31** |
| connect attempts after the stop / sessions with > 1 | 109 / — | 43 / 8 (max 4 per session) |
| upgrades failed before open | 61 | 24 |
| local closes | 4504 ×48 | 4504 ×31, 4408 ×12 (all in the 8 multi-attempt sessions) |
| 1013 AUDIO_BACKPRESSURE closes | 0 | 0 |
| survivor sessions closed (second wave) | 17 × 4504 at +98..+103 s | **0** |
| `stt_gateway_prehandshake_frames_total` (both pods, end) | — | 0 |
| `stt_gateway_audio_ingest_dropped_total` | — | 0 |
| `Audio ack lag is high` WARN | — | 0 / 0 |
| STT claimed / recovered | 24 / 24 | 24 / 24 (surviving STT), 0 unrecoverable |
| Valkey peak | 335 MB | 341 MB |
| text load | 49/53 ok | 53/54 ok (1 × 504), p95 14.0 s |

Hold tests (no failure injected):
| | Hold A (e4-probe-e4, 8) | Hold B (e4-probe-e2 = old client, 4) |
|---|---|---|
| sent / present / sent_missing / acked_missing | 2009 / 2009 / 0 / 0 | 1004 / 1004 / 0 / 0 |
| sessions starting at seq 1 | 8/8 | 4/4 |
| maxAck == framesSent | 8/8 | 4/4 |
| local closes (4504) / resumes / errors | 0 / 0 / 0 | 0 / 0 / 0 |
| `stt_gateway_prehandshake_frames_total` delta | 0 | **+2** (5120 B, two observations ≤ 3200 B: 1 frame each, probably 2 of the 4 sessions) |
| `ingest_dropped_total` delta | 0 | 0 |

### 13.5 Results against acceptance
| Criterion (orchestrator, 2026-11-23) | Result |
|---|---|
| Hold test: 0 false 4504, Redis holds every frame sent from seq 1 | **PASS** (A and B) |
| Old client: every frame from seq 1, 0 false 4504, prehandshake_frames_total > 0 | **PASS** (+2) |
| Node: acked_missing 0 | **PASS** |
| Node: every frozen session resumes within ~25 s | **FAIL**: 26/31; 5 at 27.2–45.0 s |
| Node: 0 duplicate finals | **PASS** |
| Node: no shed storm | **PASS** (0 × 1013, ingest_dropped 0) |
| Node: Traefik retry visible (fewer or no 502 upgrade failures) | **PASS, partly**: 24 pre-open failures (was 61), 43 attempts (was 109); not zero |

### 13.6 Findings
| F | Finding | Evidence |
|---|---|---|
| F-13.1 | The pre-ready drop and the false 4504 are fixed: no session lost its first frames, and no idle socket closed | hold A/B; node run sent_missing 0, survivors 0 closes |
| F-13.2 | E5 buffers an old client's early frames and they reach Redis | hold B: prehandshake +2, all 1004 frames present from seq 1 |
| F-13.3 | The 60 s ring covers the remaining resume delay: 0 acked frames lost although 5 sessions were offline 27–45 s | verify, e18n-closes.txt |
| F-13.4 | Resume time is still bounded by the dead endpoint, not by the clients: the slow sessions are exactly the 8 with several connect attempts, each failed attempt a 4408 (the SDK's 5 s connect timeout) or a pre-open upgrade failure, until Traefik stopped choosing the dead pod at ~+45..+51 s | e18n-closes.txt, watch.txt.gz |
| F-13.5 | With 2 backends, a 3-attempt retry with 3 s dials can need up to ~9 s before it answers, longer than the SDK's 5 s connect timeout; a client then gives up on an attempt Traefik might still have completed | arithmetic from the settings; Traefik's per-attempt backend choice NOT CAPTURED (no access log) |

### 13.7 Caveats
- Traefik's per-attempt server choice and retry count are NOT CAPTURED (no access log, API not enabled); F-13.4/13.5 are inferred
  from client-side attempts and the endpoint timeline.
- The endpoint removal time is bounded by 6 s watch samples (+45.4 s still 2, +51.4 s 1).
- Caveat #90 (retry of a request already forwarded) is not exercised by this run; it is folded into E-5.

### 13.8 Implication for the guide
Data safety on a node loss now holds end to end (ready-gate, pre-handshake buffer, 60 s ring, paced replay). The remaining gap
is time to recover: while a dead gateway stays in the endpoints, some reconnects keep landing on it. Options for the owner
(not decided here): a shorter not-ready detection for hope-api (node-loss endpoint removal, e.g. tolerationSeconds /
node-monitor settings), a Traefik health check on the hope-api backend so it stops picking the dead pod, or aligning the SDK's
connect timeout with Traefik's retry budget (connect timeout > attempts × dial) so one attempt can ride Traefik's retries.

## 14. Node repeat on build 1767 (OD-W7-40 connect timeout 10 s), 2026-11-23

**Verdict: FAIL on resume p95 (31.5 s, bar ≤ 25 s); every other criterion PASS.** acked_missing 0, 0 duplicate finals,
0 × 1013, all 24 frozen sessions resumed, 0 × 4408. The 10 s connect timeout removed every client-side abandon (12 × 4408 on
b1766 → 0), but 4 of 24 frozen sessions still took 25.2–39.2 s. The remaining time is Traefik picking the dead gateway, once
per 3 s dial, on BOTH legs of a reconnect: the REST ticket refresh and the WS upgrade. Queue stopped; SILO kept.

### 14.1 Setup
- **Build** sha-478a8c73 (pipeline 1767, lab-image-sync job 34920, cicd 478a8c73a = dev-2.3 fe8ecaebc). Digests for all 13
  images: `E-18-raw/e18-node-b1767/digests.txt`, pinned in deployment 7c0782b. All 20 app pods Ready on those imageIDs;
  0 `refused to start`.
- **Topology** (as §12/§13, `w7/e18/pin.json`): gateway ×2 (lab-cpu-2, lab-cpu-4), STT ×2 (same nodes), vLLM ASR ×2 (gpu0/gpu1),
  text ×2 (one on lab-cpu-4), LM Studio ×1, Valkey 1 (lab-cpu-2), Traefik 3.6.9 ×1 (lab-cpu-2). Full image and placement record:
  `setup.txt`.
- **Non-default settings during the run:**
  - SYSTEM GlobalSetting `sttStreaming.audioDurabilityLevel=local`, `sttStreaming.audioWriter.mode=single`,
    `sttStreaming.audioWriter.poolSize=4`, `stt.streaming.audioTrimIntervalS=0` (run only; 30 before and after).
  - No `sttStreaming.clientConnectTimeoutMs` row in any tenant (checked 2026-11-23), so the code default applies.
  - Traefik: ServersTransport `hope-api-dial` (dialTimeout 3 s, OD-W7-37) and Middleware `hope-api-retry` (attempts 3,
    initialInterval 100 ms, OD-W7-39).
  - HPA hope-api and hope-stt pinned 2/2. Valkey maxmemory 512 MB.
- **Client:** `e4-probe-e6.mjs` = vox-node 5.2.0 source at fe8ecaebc. The bundle has `DEFAULT_STT_CONNECT_TIMEOUT_MS = 1e4`
  and `DEFAULT_REPLAY_RING_MAX_BYTES = 192e4` (60 s). 48 sessions × 180 s audio (speech-0.wav, 80 ms frames) + 240 s hold,
  through Traefik (`api.hope.invalid`), agent `lab-realtime-transcription-vllm`.
- **Script hashes:** `script-hashes.txt` (chain fc687af4, e4-run 352f1b37, verify 6dc958e9, gwscrape 724c7769, e18n_an
  87622dbc, deploy-build 37230e46, lvmguard de864c5b, probe f02db397).

### 14.2 Procedure (reproducible, in order; all on pve-node1 unless noted)
1. Resolve digests: `DRY=1 /root/deploy-build.sh sha-478a8c73` → `/root/deploy-sha-478a8c73/digests.txt`.
2. Migrate: apply `db-migrate-job.yaml` (base `db-migrate.yaml` with the database digest, the hashed `hope-platform-config-*`
   ConfigMap name and the `app.kubernetes.io/part-of: project-hope` pod label, caveat #92):
   `kubectl -n hope-v2 delete job hope-db-migrate --ignore-not-found && kubectl -n hope-v2 apply -f db-migrate-job.yaml &&
   kubectl -n hope-v2 wait --for=condition=complete job/hope-db-migrate`. Result: "No pending migrations to apply".
3. Deploy: `/root/deploy-build.sh sha-478a8c73`. It prunes images and fstrims every node, runs `kubectl set image` by digest,
   waits for every rollout, then prunes again. Then check every pod's imageID, and that the gateway has 0 `refused to start` lines.
4. Pin: write the 13 digests into `lab-app/kustomization.yaml` + `vllm-lab/kustomization.yaml`, then commit (7c0782b).
5. Probe: `build.sh <hope-v2> e4-probe-e6.mjs fe8ecaebc` (w7/e4-probe), then `push.sh 630 /opt/loadgen/e4-probe-e6.mjs`.
   Check the sha256 and `grep "DEFAULT_STT_CONNECT_TIMEOUT_MS = 1e4"`.
6. Disk guard: `systemd-run --unit=lvmguard /root/lvmguard.sh 3600` (fstrim every lab VM at ≥ 87 %).
7. Run: `systemd-run --unit=e18n1767 --setenv=TAG=-b1767 --setenv=PROBE=e4-probe-e6.mjs /root/e18n2-chain.sh node`. The chain:
   - pins gateway and STT;
   - LM Studio 1;
   - trim gating: write `stt.streaming.audioTrimIntervalS=0`, wait until the gateway serves it, restart STT, require
     `stt.control_plane.applied` on both STT pods;
   - waits for Redis < 200 MB, then starts the per-pod gateway scraper (2 s), the watch, the sampler and the text load (C=2);
   - `e4-run.sh node force 48 180 1 90 120`: `qm stop 623` at +90 s, `qm start` 60 s later;
   - runs verify inside the hold;
   - collects Prometheus, the range export, logs and counts;
   - restores trim 30 (same gating), LM Studio 0, then unpins.
8. Analysis: `python3 /root/e18n_an.py <run>/probe.json <kill-1 epoch>` → `e18n-closes.txt`; then the per-session attempt
   timing and the 3.1 s step count (§14.5).
9. SILO cleanup (only on a pass, not run here): `silo-clean.sh` on the run prefixes (e18-node-b1760, -b1763, -b1766, -b1767).

### 14.3 Process (what changed since §13, and why)
- **§13 (b1766):** 0 loss, but resume p95 35.3 s. The 5 slow sessions each logged 4408s. Diagnosis: the SDK's 5 s connect
  timeout is shorter than Traefik's retry budget (up to 3 attempts × 3 s dial), so the client abandoned attempts Traefik would
  have completed.
- **OD-W7-40** (owner, 2026-11-23, "Connect timeout 10 s (Recommended)"): `DEFAULT_STT_CONNECT_TIMEOUT_MS` and the
  `sttStreaming.clientConnectTimeoutMs` code default go from 5 000 to 10 000 ms, still tenant-settable 1–30 s (fe8ecaebc).
  Options offered and NOT chosen, as listed in §13.8: faster endpoint removal on node loss; a Traefik health check on the
  hope-api backend.
- The hold tests were not repeated (orchestrator: a single default changed).

### 14.4 Results (against acceptance)
| Criterion | b1766 (§13) | b1767 | Verdict |
|---|---|---|---|
| acked_missing | 0 | **0** (108052 sent = present; sent_missing 0; all from seq 1) | PASS |
| duplicate finals | 0 | **0** | PASS |
| 1013 storm / ingest_dropped | 0 / 0 | **0 / 0** | PASS |
| every frozen session resumed | 31/31 | **24/24** | PASS |
| resume (stop → ready) p50 / p95 / max | 17.5 / 35.3 / 45.0 s | 17.8 / **31.5** / 39.2 s | **FAIL** (p95 > 25 s) |
| frozen sessions resumed ≤ 25 s | 26/31 | 20/24 | — |
| 4408 CONNECT_TIMEOUT | 12 | **0** | (report) |
| connect attempts after the stop / sessions with > 1 / max | 43 / 8 / 4 | 28 / 3 / 3 | (report) |
| upgrades failed before open | 24 | 4 | (report) |
| survivor closes (second wave) | 0 | 0 | PASS |

Other metrics:
- Redis duplicate seqs 13 (replay overlap). Valkey peak 341 MB. `Audio ack lag is high` WARN 0 / 0.
- `stt_gateway_prehandshake_frames_total` 0 on both pods.
- `ack_sent_total{kind="ready"}` 24 (restarted gateway) / 48 (survivor).
- Surviving STT claimed and recovered 24 / 24, 0 unrecoverable, 4 vLLM connect retries.
- Text load 46/48 ok: 1 × 503 "TEXT service unavailable" and 1 × 504, while the lab-cpu-4 text replica was down.
- Endpoint: hope-api endpoint count 2 until the +48 s sample, 1 from +60 s; node NotReady from +54 s.
- NOT CAPTURED: Traefik's per-attempt server choice and retry count (no access log), the gateway-side rebind time per session.
- Raw data: `E-18-raw/e18-node-b1767/`: events.log, setup.txt, digests.txt, script-hashes.txt, db-migrate-job.yaml,
  verify.err, verify.json.gz, probe.json.gz, e18n-closes.txt, gwscrape.tsv.gz, watch.txt.gz, stt-counts.txt, acklag-warn.txt,
  text.txt, text.jsonl.gz, prom.txt, pods-after.txt.

### 14.5 Analysis / discussion
- **Measured:** the 20 single-attempt frozen sessions resumed on a 3.1 s grid after +11.5 s. Counted in 3.1 s steps: 7 at 0,
  4 at 1, 5 at 2, 2 at 3, 3 at 4. b1766 shows the same grid: 9 / 6 / 5 / 1 / 2.
- **Measured:** for the slow single-attempt sessions the SDK created its socket late, then the upgrade was slow:
  - `147b`: 4504 at +10.9 s, socket at +17.8 s, ready at +24.0 s;
  - `1e60`: socket at +22.1 s, ready at +25.2 s.
- **Measured:** the 3-attempt session `0fdc` saw two upgrade failures, each ~9.3 s after its open (+11.5 → +20.8 s,
  +22.2 → +31.4 s), then ready at +39.2 s.
- **Code (vox-node `realtime-stt-socket.ts:23-36`):** every reconnect first mints a single-use ticket through the session REST
  route (`refreshTicket`), and only then opens the WS. Both requests go through Traefik.
- **Inferred causal chain:**
  - The dead pod stays in Traefik's backends until ~+48..+60 s.
  - Every request Traefik sends to it costs one 3 s dial before the retry.
  - A reconnect makes two requests (ticket POST, then upgrade), and the delay before the socket is the ticket request's dial
    failures. That gives 0–4 steps of ~3.1 s.
  - When all 3 attempts of one request pick the dead pod (~9.3 s, still under the 10 s connect timeout), Traefik returns 502
    and the SDK backs off and retries. Hence 4 upgrade failures and 0 × 4408.
  - With 2 backends and random choice, 3 dead picks in a row would be 1/8. The grid shows retries landing on the dead pod far
    more often than independent 50 % draws would. NOT CAPTURED: whether Traefik's retry re-selects the same server.
- **Open questions:**
  1. Does Traefik 3.6.9's retry exclude the server that just failed?
  2. Would an active health check on the hope-api backend (or faster endpoint removal) cap resume at ~+12 s?
  3. Should the ticket refresh be cached or done ahead of time, so a reconnect needs one request, not two?

### 14.6 Findings → guide
| F | Finding | Production lesson | Guide row |
|---|---|---|---|
| F-14.1 | Connect timeout 10 s ≥ Traefik retry budget (~9.3 s) removes client-side abandons (4408 12 → 0) | Client connect timeout must exceed the proxy's attempts × dial timeout | realtime reconnect / client timeouts |
| F-14.2 | Resume time on node loss is set by the proxy still routing to the dead pod, per request, on both reconnect legs | Proxy retry alone does not bound recovery; the dead backend must leave the pool fast (health check or endpoint removal) | ingress / failover |
| F-14.3 | Data safety holds across builds 1766 and 1767: 0 acked loss with up to 45 s offline | 60 s client ring + paced replay + ready-gate + pre-handshake buffer is the durable set | realtime durability |
| F-14.4 | Each reconnect costs 2 proxied requests (ticket + upgrade) | Count every request on the reconnect path when sizing proxy retry and timeouts | realtime reconnect |

### 14.7 Caveats
- 24 sessions were frozen this time (31 on b1766): session placement across the two gateways differs per run, so the counts
  are not directly comparable.
- Traefik decisions are inferred from client-side times: no access log, API not enabled.
- Endpoint removal is bounded by 6 s watch samples.
- Text 503/504 are collateral from the lab-cpu-4 text replica, not part of the STT acceptance.

## 15. Node repeat b1767h: same build 1767, Traefik IngressRoute with passive health check (OD-W7-41 amended), 2026-11-23

**Verdict: PASS.** acked_missing 0, 0 duplicate finals, 0 × 1013, 11/11 frozen sessions resumed, all on the first connect
attempt; resume (stop → ready) p95 **14.6 s** (bar ≤ 25 s), max 14.6 s. Traefik's access log shows the dead gateway taken out
after the first wave of failed dials: 7 ticket requests at +11.3 s each paid one ~3.1 s dial, then went to the survivor, and no
request was routed to the dead pod after that.

### 15.1 Setup
- Build sha-478a8c73 (pipeline 1767), unchanged from §14: same digests (`E-18-raw/e18-node-b1767/digests.txt`, deployment
  7c0782b), same probe `e4-probe-e6.mjs` (sha256 f02db397…, connect timeout 1e4, ring 192e4).
- **Changed since §14 (lab only):**
  - hope-api is routed by IngressRoute `hope-api`: `passiveHealthCheck` failureWindow 10s, maxFailedAttempts 1, middleware
    `hope-api-retry`, serversTransport `hope-api-dial` (deployment 73629ea `w7/e18/hope-api-ingressroute.yaml`, live
    05:28:51Z). The hope-api Ingress is deleted; a copy is at lab-srv-1 `/root/lab-ingress-hope-api.pre-odw741.yaml`.
  - Traefik JSON access log via HelmChartConfig (`w7/e18/traefik-accesslog.yaml`, 05:26:49Z). RequestPath and headers are
    dropped, because the WS URL carries the stream ticket: 0 `ticket=` in the captured log.
  - **Traefik placement:** the access-log rollout moved the Traefik pod from lab-cpu-2 to lab-srv-3. Before this, Traefik
    shared lab-cpu-2 with the surviving gateway, Valkey and SILO.
- Topology otherwise as §14: gateway ×2 + STT ×2 pinned to lab-cpu-2 / lab-cpu-4 (`setup.txt`). The stop hit `gdj8n` (lab-cpu-4,
  10.42.7.219); the survivor was `4p4kt` (lab-cpu-2, 10.42.6.26). Only 11 of 48 sessions were on the stopped gateway (37 on the
  survivor): placement differs per run.
- Non-default settings: as §14.1 (durability `local`, writer single/4, trim 0 during the run, 30 after; no connect-timeout row).
- Scripts: `e18n3-chain.sh` (sha f5aa0453 = e18n2 + a per-run Traefik log capture, deployment 7c87c53) and `e18_tal.py` (access-log
  analysis); hashes in `E-18-raw/e18-node-b1767h/script-hashes.txt`. Others as §14.

### 15.2 Procedure
1. OD-W7-41 prototype (as recorded in W7-lab-plan OD-W7-41):
   - `kubectl apply -f traefik-accesslog.yaml`, then wait for the helm-install job and the Traefik rollout;
   - test the active check on a throwaway host (rejected, see §15.3);
   - `kubectl apply -f hope-api-ingressroute.yaml && kubectl -n hope-v2 delete ingress hope-api`.
   - Verify through it: Traefik ERR/WRN count, 1-session WS probe, login, one create + row count + API delete, SSE held 60 s.
2. Eviction test (raw data in `E-18-raw/odw741-healthcheck/`):
   - hope-api scaled to 2;
   - a 30 s and then a 45 s loop of `GET /api/v1/health/live` every 0.2 s through Traefik;
   - first `crictl stop -t 0` of one gateway container (not a valid test, §15.5);
   - then on lab-cpu-2 a self-removing `iptables -I FORWARD 1 -s <traefik pod IP> -d <gateway pod IP> -p tcp --dport 8868 -j DROP`
     for 25 s;
   - analysed with `hcan.py`; hope-api then restored to 1/1.
3. Disk guard `lvmguard.sh 3600`, then `systemd-run --unit=e18n1767h --setenv=TAG=-b1767h --setenv=PROBE=e4-probe-e6.mjs
   /root/e18n3-chain.sh node`. Same steps as §14.2 (pin, LM Studio, trim gating, scrapers, e4-run node force 48 180 1 90 120,
   verify, collection, restore, unpin), plus `traefik-access.log.gz`.
4. Analysis:
   - `e18n_an.py probe.json <kill-1>` → `e18n-closes.txt`;
   - `e18_tal.py traefik-access.log.gz <kill-1> 10.42.7.219 120` → `traefik-attempts.txt`;
   - finals per session, frozen vs not;
   - the STT error classes from `/root/w8-logs/e18-node-b1767h/` on lab-srv-1.
5. SILO cleanup (§15.8): `silo-clean.sh hope-recordings-arcaai/2026/11/22/streams/ hope-recordings-arcaai/2026/11/23/streams/`,
   run on the owner's approval, then `fstrim -a` on lab-cpu-2.

### 15.3 Process (what changed since §14, and why)
- **§14:** resume p95 31.5 s. Every reconnect makes two requests through Traefik (ticket POST, WS upgrade), and Traefik kept
  choosing the dead pod, at a 3 s dial each, until the endpoint went at ~+48..+60 s.
- **OD-W7-41** (owner): an active Traefik health check. **Not possible on 3.6.9 for a ClusterIP Service backend:**
  - `pkg/provider/kubernetes/crd/kubernetes_http.go` `loadServers` returns "healthCheck allowed only for ExternalName
    services", and the provider then skips the whole route.
  - Reproduced: an IngressRoute on hc-active.hope.invalid logged that ERR and the host returned 404.
  - Neither a TraefikService (it only propagates the children's health) nor an ExternalName indirection (it would check the
    ClusterIP, not each pod) gives a per-pod check.
- **OD-W7-41 amended** (owner, 2026-11-23): use the passive health check (failureWindow 10s, maxFailedAttempts 1), exactly as
  prototyped.
- **No responseHeaderTimeout** (owner): the keep-alive hang stays a documented caveat (§15.7).
- Same build and probe, so the change under test is the routing layer only.

### 15.4 Results (against acceptance)
| Criterion | §14 b1767 | §15 b1767h | Verdict |
|---|---|---|---|
| resume (stop → ready) p50 / p95 / max | 17.8 / 31.5 / 39.2 s | 14.5 / **14.6** / 14.6 s | **PASS** (≤ 25 s) |
| frozen sessions resumed | 24/24 | 11/11 | PASS |
| acked_missing | 0 | **0** (108052 sent = present, sent_missing 0, all from seq 1) | PASS |
| duplicate finals | 0 | **0** | PASS |
| 1013 / ingest_dropped | 0 / 0 | 0 / 0 | PASS |
| connect attempts after the stop / sessions with > 1 | 28 / 3 | 11 / 0 | — |
| 4408 / pre-open upgrade failures | 0 / 4 | 0 / 0 | — |
| access log: requests whose final backend was the dead pod after the stop | NOT CAPTURED (no log) | **0** | PASS |
| access log: requests that paid a dial to the dead pod | inferred | 7 ticket POSTs at +11.3..+11.5 s, each 3.07–3.19 s, served by the survivor | — |

Per-attempt access log (`traefik-attempts.txt`, window −10..+120 s):
- 33 requests. After the stop: 11 GET (WS upgrades, all to the survivor, at +11.3..+14.6 s) and 20 POST (0 to the dead pod,
  0 non-2xx).
- Logged `RetryAttempts` is 0 on every line, even for the 7 requests that took ~3.1 s and ended on the survivor (the same in the
  iptables test). Traefik re-dispatches a dial failure without counting it as a retry, so the server-per-attempt is inferred from
  the duration, not read from a field: NOT CAPTURED as a field.
- The 4 sessions whose ticket POST went straight to the survivor upgraded at +11.3..+11.4 s. The 7 that paid one dial upgraded at
  +14.4..+14.6 s. That is the whole resume distribution: two modes, 0 or 1 dial step.
- Later slow POSTs (+75..+118 s, 3.6–11.8 s) are the text load (LM Studio generations), not reconnects. The restarted gateway
  (new IP 10.42.7.230) served requests from +101.9 s.
- The 11 original WS of the dead gateway never appear in the log: a WS line is written at its close, and Traefik's upstream
  connection to the powered-off pod had not closed by the capture. NOT CAPTURED.

Other metrics:
- Endpoint count 2 until the +40 s sample, 1 from +46 s (6 s sampling); node NotReady from +46 s.
- Valkey peak 343 MB. Redis duplicate seqs 8. `Audio ack lag is high` WARN 0 / 0. `prehandshake_frames_total` 0.
- Surviving STT claimed and recovered 24 / 24, 0 unrecoverable, 4 vLLM connect retries.
- 21 × `Background inference failed`, all at 05:52:01.57–.66Z (+38.7 s): `vllm transcription error (HTTP 503):
  serving_spec_unavailable: serving-spec lookup failed: ConnectTimeout`. STT treats that code as transient
  (`apps/stt/src/stt/streaming/vllm_asr.py:82-86`).
  - Finals per session are unaffected: frozen mean 42.0 (min 35), others 43.0 (min 36).
  - b1766 had 18 such lines and b1767 had 0.
- Text load 54/56 ok (1 × 503, 1 × 504, lab-cpu-4 text replica).
- Raw data: `E-18-raw/e18-node-b1767h/` (events.log, setup.txt, verify.err, verify.json.gz, probe.json.gz, e18n-closes.txt,
  traefik-access.log.gz, traefik-attempts.txt, traefik-fetch.txt, e18_tal.py, gwscrape.tsv.gz, watch.txt.gz, stt-counts.txt,
  acklag-warn.txt, text.txt, text.jsonl.gz, prom.txt, pods-after.txt, script-hashes.txt).

### 15.5 Analysis / discussion
- **Causal chain (measured, then the mechanism inferred):**
  - The first requests of the reconnect wave that pick the dead pod each fail one 3 s dial.
  - The passive check then marks that server down for the 10 s failure window, and Traefik serves the request from the healthy
    server.
  - Requests that start after the first failure never see the dead pod. With every reconnect inside one 3.3 s wave, at most one
    dial step is paid (+11.3 → +14.6 s), instead of up to four steps per request (§14).
  - The re-probe at the end of each 10 s window (seen in the iptables test, §15.2) did not show here: no reconnect request fell
    in a re-probe window.
- **Eviction tests:**
  - A container kill or pod delete is not a valid test of the check. The kubelet marks the pod not-ready at once and the
    endpoint goes before any request fails (0 retries, 0 errors, hc-evict-traefik.log.gz).
  - The silent iptables DROP reproduces a dead node: the pod stays Ready.
  - In that test: about 8 requests in flight in the first ~3.4 s paid one dial; then the pod was excluded for 10 s; a re-probe at
    +13.6 s cost about 8 more slow requests; then it was excluded again. One request on an open keep-alive connection to the
    blocked pod hung to the client's 15 s timeout.
- **Open questions:**
  1. Fewer sessions were frozen here (11) than in §13/§14 (31/24). Does the one-dial-step bound hold for a larger wave? The
     mechanism says yes: only requests started before the first failure pay it. Confirm with an even placement in a later run.
  2. The vLLM serving-spec lookup has a ConnectTimeout burst at ~+39 s on two of three node runs. Which component and route does
     it call, and does it reach the dead node through a ClusterIP? Finals were unaffected here.
  3. A WS line is written only at close, so a hung upstream to a dead pod stays invisible in the access log.

### 15.6 Findings → guide
| F | Finding | Production lesson | Guide row |
|---|---|---|---|
| F-15.1 | Passive health check (1 failure, 10 s window) + 3 s dial + retry bounds a node-loss reconnect to one dial step: p95 14.6 s, 0 loss | Route the realtime gateway through an IngressRoute with `passiveHealthCheck`, a short dial timeout and a retry middleware | ingress / failover (realtime gateway) |
| F-15.2 | Active `healthCheck` is not available for ClusterIP backends on Traefik 3.6.9 (route dropped) | Don't configure it; use passive, or a different proxy, if active per-pod checks are required | ingress |
| F-15.3 | Testing eviction by killing a container proves nothing (the endpoint goes at once); a silent drop or a node stop is required | Failover tests for proxy health must black-hole traffic, not kill processes | test method |
| F-15.4 | Traefik logs `RetryAttempts` 0 for a dial failure re-dispatched by the load balancer | Read the backend and Duration, not RetryAttempts, when auditing failover in Traefik logs | observability |
| F-15.5 | A request on an open keep-alive connection to a dead pod hangs until the client times out | Keep client timeouts and the SDK ack-stall reconnect; a proxy responseHeaderTimeout would cut long responses (owner: none) | realtime reconnect / caveat |
| F-15.6 | Data safety held on all three node runs since E4/E5 (0 acked loss) | E4/E5 + 60 s ring is the durable baseline | realtime durability |

### 15.7 Caveats
- 11 frozen sessions only: an uneven placement (37/11). The p95 is over 11 values.
- Traefik is on lab-srv-3 from this run on; earlier runs had it on lab-cpu-2 with the survivor.
- The keep-alive hang (F-15.5) is accepted by the owner and not mitigated in the proxy.
- The server per attempt is inferred from Duration (F-15.4).
- Endpoint timing comes from 6 s samples.

### 15.8 SILO cleanup (done 2026-11-23)
- **Inventory:** the lab SILO holds `hope-recordings-arcaai/2026/11/22/streams/` (118 sessions, 1 061 MiB, 18:15–23:09Z) and
  `hope-recordings-arcaai/2026/11/23/streams/` (158 sessions, 1 759 MiB, 01:08–05:56Z). hope-audio and hope-audio-chunks are
  empty. /data is at 46 %.
- **Session mapping, all 276:**
  - 240 are the five node runs: e18-node (b1760) 48, b1763 48, b1766 48, b1767 48, b1767h 48.
  - 12 are the b1766 hold tests (8 + 4).
  - 24 are this lane's own one-session smoke, diagnostic and hold checks, all with committed evidence: 11/22 21:06, 21:54,
    23:00–23:09 and 11/23 01:08, 05:29.
- **The delete** (`silo-clean.sh` on the two day prefixes) was first refused by this session's permission check. **Done on the
  owner's approval in this session, 2026-11-23 06:12:59–06:13:15Z** (`/root/silo-clean-e18-final.log` on pve-node1):
  - 11/22: 1.0 GiB, 1 122 objects removed, 0 left.
  - 11/23: 1.7 GiB, 1 510 objects removed, 0 left.
  - SILO `/data` stays at 26 G used / 46 %: the rest is hope-models, hope-backups and hope-loki-logs, which were not touched.
  - `fstrim -a` on lab-cpu-2 took local-lvm from 87.63 % to 86.91 %. /mnt/medish was not touched.

### 15.9 Transcript integrity re-check from the logged results (orchestrator request with OD-W7-42, 2026-11-23)
`seq` is the gateway's monotonic sequence over ALL transcript results, partials included (vox-node `src/types/stt.ts:368`, the
value `SttResumeRequest.lastSeq` is built from). With `--log-finals` the probe records two views per session:
- `finals`: the SDK's final events, after the SDK's own seq dedup.
- `raw`: every `transcript` message on the wire, partial or final, as `[seq, ms since the first frame, final 0/1]`, before
  dedup, plus `rawDupSeq` / `rawDupFinalSeq` re-send counters.

| Run | Sessions with a wire view | Missing seqs (first..last on the wire) | First seq | Re-sent seqs (finals) | Duplicate final seqs (SDK view) | Finals out of order | Finals after finish |
|---|---|---|---|---|---|---|---|
| b1766 | 48/48 (31 frozen) | **0** | 1 in all 48 | 0 (0) | 0 | 0 | 0 |
| b1767 | 48/48 (24 frozen) | **0** | 1 in all 48 | 0 (0) | 0 | 0 | 0 |
| b1767h | 48/48 (11 frozen) | **0** | 1 in all 48 | 0 (0) | 0 | 0 | 0 |

- The client saw a contiguous result sequence from seq 1 in every session, including every session that lost its gateway and
  resumed. The SDK's final view had no duplicates.
- The gaps between FINAL seqs alone (766 / 885 / 844) are the partials in between, as the wire view shows.
- NOT CAPTURED here: `utteranceIndex` (not logged), a baseline run of the same audio to compare final counts, and anything
  received after the socket's last message. E-19 adds those.

## 16. E-18 node-failover summary across builds 1760 → 1767 (2026-11-22..23)

One failure is repeated in every run: `qm stop` of lab-cpu-4 (one gateway and one STT of two each) at +90 s, under 48 live
sessions × 180 s through Traefik, and started again 60 s later. Each repeat changed one layer.

| Run (§) | Build / change | What it fixed | acked_missing | 1013 | resume (stop → ready) | dup finals | Other |
|---|---|---|---|---|---|---|---|
| e18-node (§11) | b1760: W8 E1 SDK ack-stall close (4504, 10 s) | frozen sockets are detected (4504 at +10.6 s) | **11 636** (22 sessions) | 150 | two modes: ≈ 11 s (8) and ≈ 75 s (22) | 0 | second 4504 wave on the survivor (16) |
| b1763 (§12) | b1763: W8 E2 5 s connect timeout + ack-paced replay; W8 E3 gateway metrics; OD-W7-37 Traefik 3 s dial | the 1013 shed storm (paced replay) | **2 509** (15 sessions) | 0 | 16 by +25.7 s; 15 at +32..+48 s | 0 | second wave explained: the pre-ready drop leaves the last frame unacked → false 4504 (caveat #89) |
| b1766 (§13) | b1766: W8 E4 SDK ready-gate + 60 s ring; W8 E5 gateway pre-handshake buffer; OD-W7-39 Traefik retry | data loss (0), the false 4504 and the second wave | **0** | 0 | p95 35.3 s, max 45.0 s | 0 | 12 × 4408 (5 s connect timeout < Traefik retry budget) |
| b1767 (§14) | b1767: OD-W7-40 connect timeout 10 s | client-side abandons (4408 12 → 0) | **0** | 0 | p95 31.5 s, max 39.2 s | 0 | dead pod still picked per request until the endpoint goes (~+48..+60 s) |
| b1767h (§15) | b1767 + OD-W7-41 (amended): IngressRoute with passive health check | dead pod leaves the proxy pool after the first failed dial | **0** | 0 | **p95 14.6 s**, max 14.6 s | 0 | at most one 3 s dial step per reconnect |

Notes:
- The b1760 figure is 11 636 as recorded in §11; the orchestrator's 12 399 is not in §11 and is not used here.
- Frozen sessions per run were 30, 31, 31, 24 and 11 (§11–§15). Placement differs per run, so the resume percentiles are over
  different counts.
- Hold tests on b1766 (§13): new SDK 8 sessions and old client 4 sessions; 0 false 4504; every frame from seq 1; the
  pre-handshake buffer caught 2 frames of the old client.

**The production set** that came out of E-18:
- SDK: ack-stall close (10 s), ack-paced replay, audio held until `ready`, a 60 s replay ring, connect timeout 10 s.
- Gateway: pre-handshake frame buffer.
- Proxy: a 3 s dial timeout, retry ×3, and a passive health check (1 failure, 10 s window) on an IngressRoute.

**Still open** (§15.5, §15.7):
- a larger frozen wave under an even placement;
- the vLLM serving-spec ConnectTimeout burst at ~+39 s;
- the keep-alive hang (accepted caveat).

## 17. OD-W7-41 → OD-W7-43: passive health check scoped to the STT WS upgrade path, and node repeat b1767s, 2026-11-23

**Verdict: PASS.**
- Node repeat b1767s: resume p95 **22.1 s** (bar ≤ 25 s), max 28.1 s; 24/24 frozen sessions on the first connect attempt;
  acked_missing 0; 0 duplicate finals; 0 × 1013; transcript wire view contiguous from seq 1 in all 48 sessions.
- 0 "no available server" (no gateway black-holing) while the REST route took 345 × 503, 1 × 504 and 1 timeout from the text
  load running alongside.
- Prototype tests (i)–(iv) pass. (ii) did not reproduce the documented 503 with Retry-After (§17.4).

### 17.1 Setup
- Build sha-478a8c73 (1767) and probe `e4-probe-e6.mjs`, unchanged from §14/§15. Traefik 3.6.9 on lab-srv-3, JSON access log
  as in §15.1.
- **Routing:** IngressRoute `hope-api` with two routes (`E-18-raw/odw743-ws-only-hc/hope-api-ingressroute-v2.yaml`, deployment
  ebe6307), live since 07:29:55Z; the hope-api Ingress deleted.
  1. `Host(api.hope.invalid) && PathPrefix(/ws/stt/stream)`, priority 100: retry, dial transport,
     `passiveHealthCheck {failureWindow 10s, maxFailedAttempts 1}`.
  2. `Host(api.hope.invalid)`, priority 10: retry and dial transport, **no** health check. All REST, refresh-ticket included.
- The two routes get **separate Traefik services**, so separate load balancers and health state, although they target the same
  Kubernetes Service. Access-log RouterName/ServiceName: REST `hope-v2-hope-api-46ae8a78090fb51fe180@kubernetescrd`, WS
  `hope-v2-hope-api-3c0b487667377839cb86@kubernetescrd`. A second Kubernetes Service is not needed.
- **Node run** `e18n4-chain.sh` (sha 2bec0212 = e18n3 + `LMS` and `TEXT_BACKOFF`), `TAG=-b1767s PROBE=e4-probe-e6.mjs LMS=0
  TEXT_BACKOFF=1`. LM Studio was kept at 0 replicas, so every text request is a `503 POOL_UNHEALTHY` storm on the REST route,
  with a 1 s backoff, C = 2. Topology otherwise as §15 (stopped gateway `q4ncd` 10.42.7.239 on lab-cpu-4; survivor `9d666`
  10.42.6.34).

### 17.2 Procedure
1. `kubectl apply -f hope-api-ingressroute-v2.yaml && kubectl -n hope-v2 delete ingress hope-api`.
2. **Test (i):** with LM Studio at 0 and hope-api ×1, run `lms-textload2.sh` C = 2, 20 s, backoff 0.2 s (171 requests: 150 × 503,
   21 × 429). Alongside, every 0.5 s: `GET /api/v1/health/live` and a WS upgrade to `/ws/stt/stream`. Then read the access log
   by route.
3. **Test (ii):** `refresh-ii.py` on lab-load creates a stream session (API key) and calls refresh-ticket every 0.5 s.
   - First `CLIENT PAUSE 10000 ALL` on Valkey (`DEBUG` is disabled in the lab).
   - Then `kubectl delete pod hope-redis-0 --grace-period=0 --force`, with no live sessions.
4. **Test (iii):** hope-api ×2. A 45 s loop of a WS upgrade plus a REST health GET every 0.2 s. A self-removing 25 s
   `iptables -I FORWARD 1 -s <traefik 10.42.3.3> -d <pod 10.42.6.33> -p tcp --dport 8868 -j DROP` on lab-cpu-2. Read the access
   log by route; then hope-api back to 1/1.
5. **Test (iv):** a 2-session WS probe run (20 s), login, one create plus a row count plus an API delete, SSE held 60 s.
6. **Test (v):** `systemd-run --unit=e18n1767s --setenv=TAG=-b1767s --setenv=PROBE=e4-probe-e6.mjs --setenv=LMS=0
   --setenv=TEXT_BACKOFF=1 /root/e18n4-chain.sh node`, then `e18n_an.py`, the access-log split by route, and the wire view.

### 17.3 Process
- §15 passed, but caveat #94 (found at 06:18Z) showed that Traefik's passive check counts any status ≥ 500 and ejects the
  server. With the check on the whole hope-api route, one downstream 503 black-holed the API for 10 s.
- Options (a) to (d) went to the owner. **OD-W7-43** (owner): "Scope it to STT reconnect paths (Recommended)".
- Orchestrator, within that scope: **WS upgrade path only**, because refresh-ticket documents a retryable 503 when the ticket store
  is down. Options (a′) (a higher maxFailedAttempts on a refresh router) and (a″) (ticket in the WS handshake) are kept for later,
  if the refresh leg's dial step breaks the p95.
- E-18b ran on the restored Ingress in between (`E-18b-text-per-replica-capacity.md`).

### 17.4 Results
| Test | Result |
|---|---|
| (i) REST 5xx storm, hope-api ×1 | REST route: 150 × 503 + 21 × 429 + 8 × 200, all to the one gateway; **0 "no available server"**. REST health 200 and WS upgrade 101 on every probe. PASS |
| (ii) ticket store unavailable | `CLIENT PAUSE 10 s`: one refresh blocked **9.88 s, then 200**. Valkey force-delete at 07:33:20Z: one refresh blocked **12.33 s, then `404 Resource not found`** twice (07:33:33Z), then 200 again. **No 5xx and no Retry-After** in either case; the documented 503 path was not reproduced. Refresh is on the REST route, so no ejection is possible. PASS for "no ejection, WS unaffected"; the transient 404 is a finding (F-17.3) |
| (iii) dead pod (silent DROP 25 s) | WS route: 122 upgrades during the block, **all on the live pod, 0 on the blocked pod**, 0 non-101. REST route (no check, by design): 103 on the live pod, 19 on the blocked pod; ~60 requests > 1 s spread over the whole block (it keeps choosing the dead pod, one 3 s dial each), 4 × 504, 1 × 499. PASS for the WS route |
| (iv) WS / SSE / login / create | 2 WS sessions 251/251 acked, 6 finals each; login 200; create 201 → 1 row (deleted); SSE 200 held 60 s, 6 lines; 0 Traefik ERR/WRN since 07:29:50Z. PASS |
| (v) node repeat b1767s | see below. PASS |

**Node repeat b1767s, against acceptance:**

| Criterion | Result |
|---|---|
| resume (stop → ready) p50 / p95 / max | 14.6 / **22.1** / 28.1 s; 24/24 frozen sessions, each with 1 connect attempt; 0 × 4408; 0 pre-open failures |
| acked_missing / sent_missing | **0 / 0** (108051 sent = present, all from seq 1); Redis duplicate seqs 12 (replay overlap) |
| duplicate finals | **0**; wire view: 0 missing seqs, first seq 1, 0 re-sends in all 48 sessions |
| 1013 storm | 0 |
| no gateway black-holing under REST 5xx | **0** `ServiceAddr`-less (Traefik "no available server") lines in 471 requests. REST: 345 × 503 (POOL_UNHEALTHY) + 1 × 504 + 1 timeout from the text load; all session creates 201 |
| access log by route | WS route: 48 initial upgrades on the survivor (the dead gateway's 24 original WS never closed in the log, as §15) + 24 reconnect upgrades after the stop, **all on the survivor 10.42.6.34**, at +11.3..11.6 (12), +14.4..14.7 (6), +17.6..17.8 (3), +21.7, +22.1, +24.9 s. REST route: dead pod `.239` 1 × 200 + 24 × 201 + 94 × 503 + 4 × 504 + 1 × 499; survivor 24 × 200 + 24 × 201 + 201 × 503; restarted pod `.247` 50 × 503 |
| other | Valkey peak 350 MB; surviving STT claimed and recovered 25/25, 0 unrecoverable, 0 `Background inference failed`; ack-lag WARN 0/0; endpoint 2 until the +45 s sample, 1 from +52 s; 0 Traefik ERR/WRN |

Raw data:
- `E-18-raw/odw743-ws-only-hc/`: YAML, test-i-rest-ws-probe.txt, test-i-storm.jsonl.gz, test-ii-valkey-kill-refresh.txt,
  refresh-ii.py, test-iii-block-traefik.log.gz.
- `E-18-raw/e18-node-b1767s/`: events.log, setup.txt, verify.err, verify.json.gz, probe.json.gz, e18n-closes.txt,
  traefik-access.log.gz, gwscrape.tsv.gz, watch.txt.gz, stt-counts.txt, acklag-warn.txt, text.txt, text.jsonl.gz, prom.txt,
  pods-after.txt, script-hashes.txt.
- 0 `ticket=` in any captured log.

### 17.5 Analysis / discussion
- **Measured:** the WS route never sent an upgrade to the dead pod after the stop. The upgrade leg is bounded by the health check.
- **Measured:** the reconnect upgrades sit on the 3.1 s grid (0–4 steps after +11.3 s), the same pattern §14 traced to dial steps.
- **Inferred:**
  - Because the upgrades all landed on the survivor, the steps here come from the **refresh-ticket POST**, which is on the plain
    REST route and pays one 3 s dial each time it picks the dead pod.
  - That is the cost of keeping refresh off the health check. With the dead endpoint present until ~+45..+52 s it allows up to
    ~4 steps; here p95 was 22.1 s and max 28.1 s, so the p95 bar holds with ~3 s margin.
  - With more frozen sessions per run, the tail may cross 25 s. That is when (a′) or (a″) would be worth taking to the owner.
  - NOT CAPTURED: Duration per refresh POST is not attributable, because RequestPath is dropped from the log (it carries the
    WS ticket).
- **Measured, test (ii):** the ticket store failing makes refresh block (9.9 s / 12.3 s), not return 503. After a Valkey
  restart, refresh returned 404 twice before recovering.
  - Inferred: the session's tenant binding (read by `@TenantOwnedResource` from Redis) was briefly missing while Valkey
    reloaded. NOT CAPTURED: why, and whether it was lost (AOF everysec window) or not yet loaded.
  - A client that treats 404 on refresh as "session gone" would give up. E-19's Redis-kill run will show what the SDK does.
- **Open questions:**
  1. Does the refresh leg's tail cross 25 s with a larger frozen wave?
  2. Why refresh 404s after a Valkey restart, and how the SDKs react.
  3. Can the documented 503 + Retry-After path be reached at all with ioredis's offline queue?

### 17.6 Findings → guide
| F | Finding | Production lesson | Guide row |
|---|---|---|---|
| F-17.1 | Passive HC on the WS upgrade route only, plus dial + retry everywhere, gives p95 22.1 s on node loss with 0 loss, and no black-holing under a REST 5xx storm | Ingress for hope-api: IngressRoute with two routes, `/ws/stt/stream` with `passiveHealthCheck` (1 failure, 10 s) and everything else without; both with the dial transport and retry | ingress / failover (realtime gateway) |
| F-17.2 | Two routes to one Kubernetes Service get separate Traefik load balancers and health state | No second Kubernetes Service is needed to scope a health check per path | ingress |
| F-17.3 | A ticket-store outage makes refresh-ticket block (≤ ~12 s) and, after a Valkey restart, return 404 briefly; no 503 observed | Clients should retry refresh-ticket on 404 for a short window after a connection drop, not abandon the session; check the SDKs (E-19) | realtime reconnect |
| F-17.4 | The refresh leg still pays one 3 s dial per dead-pod pick until the endpoint goes | If the tail matters, move the ticket into the WS handshake (one request) or give refresh its own router with a higher failure threshold | realtime reconnect |

### 17.7 Caveats
- Fewer frozen sessions than §13 (24 vs 31); placement differs per run.
- The REST storm in (v) came from text with LM Studio at 0, so the text results are all errors by design; that is not a text
  result.
- Test (ii) used a pause and a pod kill, not a network partition of Valkey.
- The hope-api Ingress stays deleted in the lab; the copy is at `/root/lab-ingress-hope-api.pre-odw741.yaml` on lab-srv-1.

## Scripts and how to reproduce
- Scripts and runbook: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e18/README.md` (files, steps, all runs, deviations).
- Entry script (pve-node1): `bash /root/e18-chain.sh gw stt node` (b1757); node repeats `TAG=-b17xx PROBE=e4-probe-e<n>.mjs /root/e18n2-chain.sh node` (b1767h `e18n3-chain.sh`, b1767s `e18n4-chain.sh` with `LMS=0 TEXT_BACKOFF=1`); analysis `python3 e18n_an.py <run>/probe.json <kill-1 epoch>`.
- Gate: local-lvm < 86.5 % before each run; placement by `pin.json` / `unpin.json`.
- Raw data: `E-18-raw/` (this directory).
