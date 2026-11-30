# E-20 — client-side text-generation integrity across connection drop and restore (Profile S, Qwen3.5-2B), 2026-11-23

## Summary
- **node2b rerun on the F5/F6 fix (§9): PASS.** 8/8 readers ended with GENERATION_PRODUCER_LOST by stop+45.9 s (directly or after one resume); 4/4 tasks
  failed/producer_lost by stop+11.4 s with exactly 1 attempt row each, including tasks with no live reader.
- **Rerun r2 on fix build sha-b8eb99e5 (§8):** text, lms, node (gateway loss) and hang **PASS**. The producer-loss hang is fixed when a live reader
  tails the stream (GENERATION_PRODUCER_LOST in 9.5–11 s). **New gap (node2b FAIL):** a task with no live reader is never failed: it stays `running` with 0 attempt rows,
  and readers on a dead relay stall until TCP breaks (about 70 s here; up to 300 s). The first run below is kept as it was.
- **FAIL, stopped after 6 of 8 runs:** a streamed generation **hangs indefinitely** when the hope-text pod that produces it
  dies.
  - The client receives only `:keepalive` / `: ping` comments every 15 s: no `done`, no `error`, the connection never closes.
  - Reproduced with a raw SSE capture (150 s). Killing the OTHER text pod (the one relaying the GET) gives a correct explicit
    `UPSTREAM_STREAM_ERROR` within 0.5 s.
- **Pass:**
  - base, client socket kills, network drops of 10 s and 30 s, and a gateway pod kill: every request ended as complete,
    resumed_complete or explicit_error, with **0 silent truncation**.
  - **0 duplicated side effects** (no correlation id with more than one text attempt row; caveat #90 not observed).
  - Dropped streams **resume** with `Last-Event-ID` (4/4).
- **Finding:** a client-visible error does not mean the work was not done. All 4 killed non-streaming requests and the
  gateway-kill 502 completed on the server, so a client retry would create a second generation. Requests carry no idempotency key.
- **Not run:** LM Studio restart and node loss (next round, with the fix build).

## 1. Setup
- **Build** sha-478a8c73 (pipeline 1767), digests as E-18 §14.
- **Routing:** the OD-W7-43 IngressRoute (passive health check on `/ws/stt/stream` only). Traefik 3.6.9 on lab-srv-3.
- **Model (owner 2026-11-23): Qwen3.5-2B** `Qwen3.5-2B-UD-Q4_K_XL.gguf` from `unsloth/Qwen3.5-2B-GGUF` @
  f6d5376be1edb4d416d56da11e5397a961aca8ae.
  - 1 339 752 704 B, sha256 0af96165ea615bea39a04118d63f0b6d35908aea850ee4a51aa6151d851b8b35, apache-2.0, arch `qwen35`.
  - The owner named it "Q4_0"; the HF ref given is UD-Q4_K_XL, which was used.
- **How it got there:** a lab-only copy of the `hope-models-publish` manifest with only this row (`w7/e20/models-publish-qwen.py`,
  deployment d5b48ec).
  - Commit-pinned URL, digest checked against the upstream LFS oid. Published 09:25Z as
    `hope-models/qwen3.5-2b-gguf/ud-q4-k-xl-fd92c11f4666/`.
  - Nothing written to `/mnt/medish`. No token (the lab `hope-secrets` has no HF key).
  - The Job was marked Failed afterwards, by its empty HF-cache upload step (`mc` errors on an empty source); the Qwen objects
    were already in. The Job was deleted and its stage emptied.
- **Platform (lab only):**
  - SYSTEM catalogue row `lms-qwen3.5-2b` (`w7/e20/e20-model.sh`; wireModelId `qwen3.5-2b`; not the platform default).
  - ArcaAI agent `lab-e20-qwen-text` (`w7/e20/e20-agent.sh`): TEXT_GENERATION, no fallbacks, a short clinical-documentation
    system prompt. Guardrail screening refused a generic prompt as `medical_scope`.
  - Loaded through `POST /admin/model-residency/load` at contextLength 8 192 on gpu0, parallel 8, in 11 s.
- **Resource-fit gate (owner 2026-11-23):**

| Check | Value | Bar |
|---|---|---|
| weights | 1.34 GB | ≤ ~3 GB |
| lab-gpu-1 (RTX 2000 Ada 16 380 MiB), nvidia-smi BEFORE | 13 374 MiB (81.6 %): vLLM 5 052 + gemma 1 830 + granite-guardian 6 472 | Qwen added would be ~92 %, over |
| action | gemma-4-e2b unloaded through `/admin/model-residency/unload` (E-20 does not use it); granite-guardian kept | — |
| nvidia-smi AFTER | **13 228 MiB (80.8 %)**: vLLM 5 052 (same PID, Ready, 0 restarts), granite 6 472, Qwen 1 684 | ≤ 85 % |
| LM Studio pod | 10.7 GiB of its 20 Gi limit | fits |
| SILO for the bucket | 30 GB free (48 %) | fits |
| smoke | non-stream 160 tokens in 4.0–5.1 s; streams end with `done`, ~30 engine tok/s per stream at C = 2, TTFT 1.8–2.6 s | answers |

- **Driver** `w7/e20/e20drv.py` on lab-srv-1, through Traefik:
  - C = 4 workers (even = streaming), one request each at a time, 120 s per run, `max_tokens` 200, temperature 0, fixed
    prompts.
  - It records, per request: outcome, POST correlation id, task id, every SSE event with id, the terminal event, resumes.
  - Side effects: `AiInferenceAttempt` rows with `service = 'text'` per POST correlation id (= `requestId`, 1:1 verified in the
    smoke test).
- **Chain** `w7/e20/e20-chain.sh`: gateway ×2 pinned to lab-cpu-2/lab-cpu-4 for the run set; one fault per run at +40 s.

## 2. Procedure
1. Publish: `models-publish-qwen.py hope-models-publish.yaml | models-publish-lab.py /dev/stdin > qwen.yaml; kubectl apply -f`.
   Verify the bucket objects and SHA256SUMS; delete the Job; empty `/data-medisk/models-stage` on lab-cpu-1.
2. `e20-model.sh create`; scale LM Studio to 1 (link-models links `hope/qwen3.5-2b`).
3. `e20-fit.py state|preview`, then nvidia-smi on lab-gpu-1. Then `e20-fit.py unload-gemma` and `e20-fit.py load` (Qwen, 8192,
   gpu0). Re-measure.
4. `e20-agent.sh create`; smoke with `lms-textload2.sh` (`AGENT_SLUG=lab-e20-qwen-text`).
5. `systemd-run --unit=e20 /root/e20-chain.sh`. Runs base, clientkill (driver shuts its own in-flight sockets at +40 and +80),
   netdrop10 / netdrop30 (iptables DROP lab-srv-1 ↔ Traefik VIP), gw (force-delete the lab-cpu-4 gateway), text (force-delete
   a text pod), lms, node. After each run: side-effect SQL.
6. The chain stopped at the text run (§3). Hang reproduction: `/root/e20-hang.py <kill_at> <watch> <pod index>` on lab-srv-1.
   It starts one stream (600 tokens), reads the raw SSE with timestamps, force-deletes one text pod at +4 s, and watches
   60–150 s. It was run once per pod.

## 3. Process
- OD-W7-42 (owner): E-20 as a dedicated experiment, no content comparison. Owner 2026-11-23: text runs use Qwen3.5-2B, a model
  small enough for the lab.
- Lab-only changes: the Qwen row and agent, gemma unloaded from LM Studio for the run (to be restored), the gateway pinned ×2
  during the chain (unpinned after).
- **Driver bug, found and fixed during the run:** the first driver read SSE from the raw socket (`r.fp.readline()`), which
  bypasses chunked decoding. A stream the server ended without a terminal event therefore looked like a hang on a keep-alive
  connection. Fixed to `HTTPResponse.readline()`. The hang reproduction uses the fixed reader and still hangs, so the defect
  is real.
- **Chain bug:** at the text run the chain's analysis step read the driver's partial output (the driver was still hung) and
  `set -e` stopped the chain. The text run's records were rescued and the side-effect query run by hand. lms and node did not
  run.
- Per the stop-on-failure rule, E-20 stops here and resumes with the fix build.

## 4. Results
| Run | Requests | Outcomes (S = streamed, N = not) | Silent truncation | Text rows per correlation id > 1 | Rows for requests the client saw fail |
|---|---|---|---|---|---|
| base | 40 | S complete 13, N complete 27 | 0 | 0 | — |
| clientkill (+40, +80; 4 sockets each) | 53 | S complete 20, **S resumed_complete 4**, N complete 25, **N explicit_error 4** (`RemoteDisconnected`) | 0 | 0 | **4** (all 4 killed non-stream requests completed server-side) |
| netdrop10 | 48 | S complete 21, N complete 27 | 0 | 0 | — |
| netdrop30 | 51 | S complete 23, N complete 28 | 0 | 0 | — |
| gw (force-delete the lab-cpu-4 gateway) | 37 | S complete 11, N complete 25, **N explicit_error 1** (502 Bad Gateway) | 0 | 0 | **1** |
| text (force-delete hope-text 9smvg) | 37 recorded + **1 hung** | S complete 8, **S explicit_error 1** (SSE `error`), N complete 28; worker 0's stream hung for 14 min (§5) | 0 recorded | 0 | 0 |

- **Resumes:** all 4 used `Last-Event-ID`, got 200 and reached `done` (5–11 events after the resume). The resumed stream
  starts with a `meta` preamble re-using the cursor's id; no chunk is repeated (§5).
- **Hang reproduction** (`E-20-raw/e20-hang.out`, `e20-hang-v1.out`):

| Killed pod | What the client received after the kill |
|---|---|
| index 0 (relay) | +0.36 s one chunk in transit, +0.52 s `event: error` `{"code":"UPSTREAM_STREAM_ERROR","message":"The TEXT stream ended unexpectedly."}`, then EOF |
| index 1 (vtdzv, lab-cpu-2), 150 s watch | 3 chunks in transit up to +1.9 s, then **only `:keepalive` / `: ping - <ts>` every 15 s for 150 s; no `done`, no `error`, no EOF** (task 54f03347-be6e-4d90-ab14-75bbac0f7945) |

- Raw data: `E-20-raw/<run>/` (`driver.jsonl`, `driver.log`, `side-effects.txt`, `cids.txt`, `pods-after.txt`), plus
  `chain.log`, `e20-summary.txt`, `e20-hang*.out` and `e20s.jsonl` (driver smoke).

## 5. Analysis / discussion
- **The hang (measured):** with the generating pod gone, the stream stays open forever. Keepalive comments every 15 s defeat
  any client read timeout, so the client cannot tell a slow generation from a dead one.
  - Inferred mechanism: the pod relaying the GET reads the task's event stream and keeps waiting for a producer that no
    longer exists. Nothing ends the task (no producer lease or heartbeat).
  - When the RELAY pod dies, the gateway's upstream breaks and it emits `UPSTREAM_STREAM_ERROR`, the correct behaviour.
  - NOT CAPTURED: which pod held which role in each case (text logs do not carry the task id within 60 s).
- **Client error, server success (measured):** a dropped non-streaming request ran to completion server-side (5 of 5). The
  platform does the work once, but a client that retries on error does it twice. This is the client-retry form of duplicated
  side effects. The platform's own side-effect count is clean (0 duplicates); there is no idempotency key on generate.
- **Resume semantics (measured):** a streamed request survives a client drop by GET `stream_url` with `Last-Event-ID`. The
  server replays from after the cursor, opening with a `meta` preamble that carries the cursor's id. A client that dedupes by
  id should not drop that preamble.
- **Network partitions of 10 s and 30 s:** no failures. TCP retransmission carried every in-flight request through; nothing
  in the path timed out within 30 s.
- **Gateway kill:** one in-flight non-stream request got 502 (explicit). Streams on the killed gateway: none in flight at
  that instant in this run.
- **Residency budget blind to a co-tenant engine (measured):** before the load, the platform's residency view showed gpu0
  at 7.33 GB used, and its preview said Qwen "fits". nvidia-smi showed 13 374 MiB (81.6 %), because the time-sliced vLLM ASR
  engine (5 GB) on the same card is not attributed. Loading without the gemma unload would have reached ~92 %.
- **Open questions:**
  1. The LM Studio-restart and node-loss outcomes (next round).
  2. Would a client-side idle timeout above the keepalive interval be enough, or must the server end abandoned streams?
  3. Should generate accept an idempotency key?

## 6. Findings → guide
| F | Finding | Production lesson | Guide row |
|---|---|---|---|
| F-20.1 | A stream whose producing text pod dies hangs forever behind keepalives (no terminal, no EOF) | **Defect.** The relay must end an orphaned task's stream with an explicit `error` (producer lease or heartbeat), as it already does when the relay itself dies | text streaming / failover |
| F-20.2 | Client drops and gateway kills give explicit errors while the generation still completes | A client must not blindly retry generate; give generate an idempotency key, or have clients resume streams instead of re-POSTing | client integration / side effects |
| F-20.3 | Dropped streams resume by `Last-Event-ID` with no lost or repeated chunk | Clients should resume, not retry; keep the `meta` preamble on resume | client integration |
| F-20.4 | 10 s and 30 s network partitions cause no failures | No proxy or app timeout below 30 s on the text path; good for flaky clients | text streaming |
| F-20.5 | 0 duplicated text attempts per correlation id under a gateway kill (caveat #90 not observed here) | Traefik retry plus the dial transport did not replay a POST that reached a pod in this run; E-5 still tests it with a stream of creates | ingress |
| F-20.6 | The residency budget does not count a co-tenant engine (vLLM) on a time-sliced GPU: "fits" at 81.6 % used | Admit loads on measured device memory (nvidia-smi/DCGM), not only attributed models | GPU sharing / residency |

## 7. Caveats
- The 4 runs with faults outside the text tier hit few streams in flight at the fault instant (C = 4).
- The text run's hung request has no record (it never completed); the reproduction stands in for it.
- The driver's SSE reader was changed during the experiment (§3). The recorded runs before the text run ended on terminals or
  explicit errors, which the old reader handled correctly; only a terminal-less EOF was affected.
- gemma-4-e2b is unloaded from LM Studio in the lab while E-20 continues; restore it afterwards (`/admin/model-residency/load`).
- The `hope-models-publish` ConfigMap in the lab now holds the Qwen-only manifest; the full one is in git (out-of-band).

## 8. Rerun r2 on the fix build sha-b8eb99e5 (2026-11-23 13:38–14:07Z): text, lms, node, hang, node2, node2b
**Result:**
- **PASS:** text, lms, node (gateway loss) and hang. The W8 F4 producer lease ends a stream whose producer died, as long as a live
  reader tails it: the reader gets `GENERATION_PRODUCER_LOST` within the design bound, the task is failed/producer_lost and there is 1 attempt row.
- **FAIL, a new gap (node2b):** when the producer dies and NO reader is on a surviving relay pod, nothing checks the lease. The task stays
  `running` in Valkey for good and has **no attempt row**. Clients relayed by the dead pod get `UPSTREAM_STREAM_ERROR` only when the
  TCP connection breaks (here, when the node came back after about 70 s). The gateway's `STREAM_READ_TIMEOUT_MS` is 300 s.

### 8.1 Setup
- **Build:** sha-b8eb99e5 (deployment commit 7c55f0b) plus the TASK-1188 3g engine backfill (E-19 §9.1). Qwen3.5-2B in LM Studio on lab-gpu-1,
  agent `lab-e20-qwen-text`.
- **Chain:** `w7/e20/e20-chain.sh` (sha256 f1e5fc8a…), `TAG=r2`, runs `text lms node hang`. Gateway ×2 pinned to lab-cpu-2/lab-cpu-4, C=4,
  DUR=120 s, fault at +40 s.
- **node2 / node2b (orchestrator request, F4 caveat):** `w7/e20/e20-node2.sh` and `e20-node2b.sh` + `e20-node2b.py` (deployment
  commit 16b74d8). Experiment-only placement, reverted by the scripts: hope-text ×2 pinned one per node to lab-cpu-2/lab-cpu-4,
  hope-api ×2 pinned to lab-cpu-1/lab-cpu-2 (no gateway on the node that is stopped).
- **Design bound for producer loss → error frame:** lease TTL 8 s (`PRODUCER_LEASE_TTL_MS`, task_manager.py:59) + refresh period 2 s
  (`PRODUCER_LEASE_REFRESH_S`, routing/streaming.py:119) + tail interval 1 s (`_TAIL_BLOCK_MS`, api/endpoints/stream.py:117) = **11 s**.

### 8.2 Procedure
- Chain: `systemd-run --unit=e20r2 bash -c "TAG=r2 /root/e20-chain.sh text lms node hang"` on pve-node1.
- node2: `TAG=r2 /root/e20-node2.sh`. Driver C=6, DUR=150, max_tokens 1000. Valkey `text:task:*` snapshots before the stop, at stop+15, at stop+60
  and at the end.
- node2b: `TAG=r2 /root/e20-node2b.sh`.
  1. Cordon lab-cpu-2 and delete its text pod, so the lab-cpu-4 pod is the only producer. POST 4 long streams.
  2. Uncordon lab-cpu-2 and wait for its text pod to be Ready. Open 2 live readers per task.
  3. qm stop 623 8 s later, then qm start 623 at about stop+70 s.
- Attempt rows come from the side-effect SQL per correlation id. The hang and node2b POSTs returned no `x-correlation-id`, so their rows
  were matched by start time against the task's `created_at`, leaving out the driver's own ids (`hang-attempts-query.sh`, `node2b-attempt-rows.txt`).

### 8.3 Results
| Run | Fault | Requests / outcomes | Producer-loss evidence | Attempt rows | Verdict |
|---|---|---|---|---|---|
| text | force-delete one hope-text pod at +40 s | 38: 37 complete, 1 explicit_error | that stream: `event: error` GENERATION_PRODUCER_LOST, about 7 s after its last chunk; task failed/producer_lost at kill+9.9 s (`text-task-valkey.txt`) | 1 per cid, all 38 | **PASS** |
| lms | rollout restart LM Studio | 191: 15 complete, 176 explicit_error (503 POOL_UNHEALTHY ×148, 429 ×22, 502 ×3, 2 stream error events) | n/a | 170 refused without a row; 6 cids with 4 rows (retry chain, all error); 0 with a success plus extra rows | **PASS** |
| node | qm stop 623, which carried a gateway (no text pod) | 21: 18 complete, 1 resumed_complete, 2 explicit_error (504) | not exercised (no text pod on lab-cpu-4) | 1 per cid; the 2 requests that got 504 have an `ok` row each (the server completed them) | **PASS** (gateway loss) |
| hang | per text pod: kill at +4 s into one stream | stream 0: producer killed; stream 1: only the relay killed | stream 0: GENERATION_PRODUCER_LOST at kill+11.01 s (the kill time is taken before the `kubectl delete` call, so the real figure is ≤ 11 s); task failed/producer_lost. Stream 1: UPSTREAM_STREAM_ERROR at kill+0.48 s; task completed | 1 each (error / ok) | **PASS** |
| node2 | qm stop 623 with a text pod on it | 38: 32 complete, 6 explicit_error | no streamed producer on lab-cpu-4 at the stop (not exercised). 2 streams relayed by the lab-cpu-4 pod (producer on cpu-2, task completed): no events for 67.2 / 71.8 s, then UPSTREAM_STREAM_ERROR. One non-stream task produced on lab-cpu-4 (`7bdeb0d1`) stays `running`, with its lease gone | n/a | **gap** (see node2b) |
| node2b | qm stop 623; all 4 producers on lab-cpu-4 | 8 readers | reader relayed by the lab-cpu-2 pod (1/8): GENERATION_PRODUCER_LOST at **stop+9.46 s**; task 7747fd84 failed/producer_lost at stop+9.47 s. Readers relayed by the lab-cpu-4 pod (7/8): keepalive comments only, then UPSTREAM_STREAM_ERROR at stop+69.1–71.1 s (the node returned at about stop+72 s). Tasks 013da4e4, 3470ca8e and cf841ea7 still **running** at the end | 7747fd84: 1 (error); the other 3: **0** | **FAIL** (task state, attempt row) |

Raw: `E-20-raw/r2/` (`chain-r2.tgz`: per run driver.jsonl, driver.log, side-effects.txt, pods-after.txt, cids.txt and chain.log;
`hang-raw.txt`; `node2-node2b.tgz`: node2b.log, tasks-*.jsonl snapshots, driver.json, pods-*.txt and side-effects). On pve-node1: `/root/e20r2`.

### 8.4 Analysis
- **Measured:** the E-20 FAIL (an indefinite hang behind keepalives when the producer dies) is fixed whenever a live reader tails the stream.
  This covers both the pod-kill case (text, hang) and node loss (node2b, a reader on cpu-2). All three timings are within the 11 s bound.
- **Measured (gap):** `fail_if_producer_lost` runs only inside a stream reader's idle tail (`api/endpoints/stream.py:209`). A task with no
  reader on a surviving pod is never failed: a non-stream task (node2) or streams whose readers all sat on the dead pod (node2b). Its open
  attempt row is never written either. So the AiInferenceAttempt count UNDER-reports (0 rows), and the task keeps `running` until its TTL.
  A client that resumes with Last-Event-ID after UPSTREAM_STREAM_ERROR would reach a live pod and trigger the check. That is inferred, not tested.
- **Measured:** readers whose relay is the dead pod are not ended by the gateway's upstream read before the TCP connection breaks.
  `STREAM_READ_TIMEOUT_MS` = 300 000 (`text-proxy.controller.ts:289`). In node2/node2b the error came at about 67–72 s, when lab-cpu-4 came back.
  Inferred: the rebooted kernel's RST ended them. With the node gone for good, they would stall until 300 s or the TCP retransmission
  timeout (not measured).
- **Inferred:** 7 of 8 node2b readers landed on the lab-cpu-4 relay although a second pod was Ready. The gateway's keep-alive connections to the
  text Service were opened while lab-cpu-4 was the only endpoint.
- **Measured (repeat of §5):** a non-stream request whose gateway dies, or whose client gives up, still completes on the server (node: 2 × 504 with `ok`
  rows). A retry without an idempotency key would generate twice.
- **Measured:** after an LM Studio restart, gemma-4-e2b came back loaded on its own (residency). The residency unload just after the
  restart failed with 503 SERVICE_UNREACHABLE, because the agent was not answering yet.

### 8.5 Findings → guide
- The text producer lease (F4) is necessary but not sufficient. Something other than a stream reader must also check the lease, for
  example a periodic sweep of RUNNING tasks or a check on the non-stream path, so that tasks with no live reader are failed and their
  attempt rows closed.
- A dead relay pod leaves its readers stalled until TCP gives up. A gateway idle-read timeout well under 300 s (with keepalive comments not
  counted as progress), or TCP keepalive on the upstream socket, would bound that.
- Clients should resume with Last-Event-ID after UPSTREAM_STREAM_ERROR. It is retryable, and the task may have completed or may still
  need its producer-lost verdict.

### 8.6 Caveats
- Single repetition per fault. node2b had 1 reader on a live relay, so the 9.46 s figure is one sample (plus hang 11.01 s and text 9.9 s).
- The hang and node2b POSTs returned no `x-correlation-id`, so their attempt rows were matched by time window.
- local-lvm stayed between 86.9 % and 87.9 % during E-20. Unused images were pruned and fstrim run on every lab node before node2.

## 9. node2b rerun on the F5/F6 fix (sha-3ff006ea api + text, 2026-11-23 15:24–15:29Z): PASS
**Result: PASS on all three OD-W7-44 checks.** Every reader ended with GENERATION_PRODUCER_LOST within 46 s of the stop, directly or
after one resume. All 4 tasks were failed/producer_lost within 11.4 s and have exactly 1 attempt row (errorClass ProducerLost), including
tasks whose readers were all on the dead relay. No reader stalled past its window.

### 9.1 Setup
- **Build:** a partial pin of sha-3ff006ea (lab-image-sync job 35192), api `sha256:71f54ea0…` and text `sha256:e5c43ef5…` only (deployment 59d569f).
  Every other image stays on sha-b8eb99e5. No migration.
  - W8 F5: text lease sweep every 8 s, same CAS as the reader path.
  - W8 F6: the gateway text relay ends a stream with UPSTREAM_STREAM_ERROR after 45 s of upstream silence (`textStreaming.upstreamIdleTimeoutMs`, default 45000).
- **Smoke before the run:**
  - 1 STT session: 189/189 frames acked.
  - 1 text stream: it failed at first, because Qwen was no longer loaded and text's on-demand load asked LM Studio for `cuda:1`
    (`lm-studio sees no device cuda:1 — 1 GPU(s) detected`). After a residency load (cuda:0) it completed. See §9.4.
- **Scripts:** `w7/e20/e20-node2b.sh` and `e20-node2b.py` (deployment a7677c6). Placement as in §8; the scripts revert it.
  - Change for this rerun: a reader resumes once with Last-Event-ID after UPSTREAM_STREAM_ERROR, EOF or a transport error.
  - Valkey snapshots at stop+10, stop+20 and stop+60.

### 9.2 Procedure
`TAG=r3 /root/e20-node2b.sh` on pve-node1:
1. 4 long streams POSTed while the lab-cpu-4 text pod was the only producer.
2. A second text pod came up on lab-cpu-2, then 2 live readers per task were opened.
3. qm stop 623 at 15:25:15.17Z (epoch 1795447515.17); qm start at about stop+70 s.

### 9.3 Results
| Check (OD-W7-44) | Bound | Measured | Verdict |
|---|---|---|---|
| Every reader ends with GENERATION_PRODUCER_LOST, directly or after one resume | 45 + 11 = 56 s after the stop | 8/8 readers. Directly ×3 at stop+7.02, +8.04, +8.04 s (relay on lab-cpu-2). After one resume ×5: F6 UPSTREAM_STREAM_ERROR at stop+44.57–44.92 s (relay on the dead lab-cpu-4 pod), resume with Last-Event-ID, then PRODUCER_LOST at stop+45.59–45.93 s | **PASS** (max 45.93 s) |
| Every task ends failed/producer_lost, readers or not | 8 + 11 = 19 s | 4/4 failed/producer_lost at stop+7.06, +8.07, +11.36, +11.36 s (`completed_at` in Valkey; already failed in the stop+10 snapshot except the two at +11.36) | **PASS** |
| Exactly 1 attempt row per task, within the same bound | 19 s | 4 rows, 1 per task, status error, errorClass ProducerLost, written at stop+9.08 s (×2) and +13.11 s (×2) (`createdAt`); totalMs 48 055–50 090 | **PASS** |
| No reader stalls past its window | WATCH 200 s | last reader closed at stop+45.93 s | **PASS** |

Raw: `E-20-raw/r3-f5f6/` (`node2b.tgz`: node2b.log, tasks-*.jsonl, pods-*.txt, setup.txt; `driver.json` with every reader's legs and events;
`attempt-rows.txt` and `attempt-row-times.txt` with their queries).

### 9.4 Analysis and remaining notes
- **Measured:**
  - F5 closes the §8 gap: tasks with no live reader are now failed by the sweep, and their attempt row is closed (ProducerLost).
  - F6 bounds a reader stalled on a dead relay to about 45 s.
  - The resume then lands on a live pod, which reports the already-failed task at once.
- **Measured, new:** text's on-demand LM Studio load chose device `cuda:1` on a one-GPU LM Studio, so a request for a model that is not
  loaded fails with a provider error instead of loading it. Separately, Qwen had been unloaded by something not identified (it was loaded at
  14:06Z, absent at 15:20Z). Not investigated further: a follow-up for the residency/placement owner.
- **Caveat:** single repetition. Producer and relay placement were forced by the script (§8.2).

## Scripts and how to reproduce
- Scripts and runbook: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e20/README.md` (files, steps, runs, deviations).
- Entry script (pve-node1): `systemd-run --unit=e20 /root/e20-chain.sh [runs...]`; r2 `TAG=r2 /root/e20-chain.sh text lms node hang`, `TAG=r2 /root/e20-node2.sh`, `TAG=r2 /root/e20-node2b.sh`; F5/F6 rerun `TAG=r3 /root/e20-node2b.sh`.
- Driver (lab-srv-1): `e20drv.py <out.jsonl> <C> <DUR s> [--kill-at a,b] [--max-tokens 200]`; model set-up `models-publish-qwen.py`, `e20-model.sh create`, `e20-agent.sh create`.
- Gate: local-lvm < 86.5 % before each chain (stop rule 88 %).
- Raw data: `E-20-raw/` (this directory).
