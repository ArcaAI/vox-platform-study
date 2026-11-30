# E-19 — client-side transcript integrity across connection drop and restore (Profile S, build 1767), 2026-11-23

## Summary
- **Rerun r2 on fix build sha-b8eb99e5 (§9): PASS.** base, node, redis, drop2 and drop10 had 0 utteranceIndex holes, finalize resolved after the last
  result, and audio was intact. The first run below is kept as it was.
- **FAIL: finals are lost, while the audio is not.**
  - Every run kept every acked audio frame (acked_missing 0, sent_missing 0, all from seq 1).
  - But the client never received the final for whole utterances: **node loss: 17 utterances in 14 of 16 sessions (~90 s of
    audio), including 7 sessions whose WebSocket never dropped; Redis kill: 24 utterances in 9 sessions (~289 s); drop2: 6
    first utterances (utterance 0–2) at session start, unrelated to its fault.**
- **Pass:** client network drops of 10 s and 30 s, a drop during finalize, client socket kills, a gateway pod kill and an STT
  pod kill lost no final. No duplicate finals anywhere.
- **Smaller findings:**
  - A resume does not replay a missed PARTIAL, so the wire seq has a 1-message gap (9 sessions).
  - `finalize()` returns at 10 s with results still arriving.
  - In the no-fault baseline, one gateway's 8 sessions all hit 4504 at the same instant.
  - F-17.3: refresh-ticket returned 500 / 503 / 504 (no 404) during the Redis kill, and vox-node retried and resumed every
    session.
- **Next:** queue stopped per the run rule; E-20 not started. SILO for E-19 kept pending the owner's word (§8).

## 1. Setup
- **Build** sha-478a8c73 (pipeline 1767), digests `E-18-raw/e18-node-b1767/digests.txt`.
- **Routing:** the OD-W7-43 IngressRoute (passive health check on `/ws/stt/stream` only), Traefik on lab-srv-3.
- **Topology** as E-18: gateway ×2 + STT ×2 pinned to lab-cpu-2/lab-cpu-4 (`w7/e18/pin.json`), vLLM ASR ×2, Valkey ×1 on
  lab-cpu-2, LM Studio 0 (no text load).
- **Non-default settings:** durability `local`, writer single/4, `stt.streaming.audioTrimIntervalS=0` for the chain (30 after).
- **Probe:** `e4-probe-e7.mjs` on lab-load, sha256 5fecca7c, built from `w7/e19/probe-e7.ts` against vox-node fe8ecaebc
  (connect timeout 1e4, ring 60 s). It records the wire view of every transcript message
  (`[seq, ms, final, utteranceIndex, resultType, start, end]`), client control messages (`resume` with `lastSeq`, `stop`),
  finalize start and end, the session index, `--kill-at-s`, and (F-17.3) every refresh-ticket response.
  - This build replaced the first E-19 build (78e961f5, kept as `e4-probe-e7-nofetchtap.mjs`) at 08:09:56Z, before any run.
  - Agent `lab-realtime-transcription-vllm`. Audio `speech/speech-0.wav` at a fixed per-session offset (same audio per index in
    every run).
- **Runs** (`w7/e19/e19-chain.sh` b6db18a6 → `e4-run-e19.sh` a335722d; analysis `e19_an.py` 09a48d0c and
  `E-19-raw/e19_an2.py`): 16 sessions × 120 s audio + 90 s hold (verify inside the hold), one fault per run at +40 s unless
  noted.

| Run | Fault |
|---|---|
| base | none |
| drop2 / drop10 / drop30 | iptables DROP lab-load ↔ Traefik VIP (both directions) for 2 / 10 / 30 s |
| dropfin | DROP 12 s from +208 s, i.e. just before finalize |
| sockkill | probe closes its own socket (code 4000) at +37 s and +73 s |
| gw | gateway pod force-delete (most live sessions) |
| stt | STT pod force-delete (most active sessions) |
| node | `qm stop 623` (lab-cpu-4), `qm start` 60 s later |
| redis | `kill -9` valkey-server from its node |

- Gateway logs kept by `w7/e19/apilogs.sh` (every 60 s per pod) in `/root/e19-apilogs/` on lab-srv-1.

## 2. Procedure (reproducible)
1. Build the probe: `w7/e19/build.sh <hope-v2> e4-probe-e7.mjs fe8ecaebc`, then `push.sh 630 /opt/loadgen/e4-probe-e7.mjs`.
2. Smoke test: 2 sessions × 20 s, once with no kill and once with `--kill-at-s 8`, then `e19_an.py` (0 failures).
3. `systemd-run --unit=e19api /root/apilogs.sh 5400` on lab-srv-1.
4. `systemd-run --unit=e19 /root/e19-chain.sh`. It pins the gateway and STT, gates trim 0, then for each run waits for Redis
   < 150 MB, runs `e4-run-e19.sh <run> …` (probe, fault, verify inside the hold, `probe.json`), runs `e19_an.py` against the
   baseline, and collects STT counts. At the end it gates trim back to 30 and unpins.
5. Second-pass analysis (§5): `python3 E-19-raw/e19_an2.py E-19-raw`, plus the lost-finals, closes and timing tables
   (`E-19-raw/e19-lost-finals.txt`, `e19-closes.txt`, `e19-an2.txt`).

## 3. Process
- OD-W7-42 (owner): E-19 and E-20 as dedicated experiments, no content or WER comparison; fail on any gap, duplicate, silent
  truncation or duplicated side effect.
- The orchestrator added F-17.3 to E-19: record refresh-ticket responses during the Redis kill, after E-18 §17 test (ii) saw
  404s.
- E-18 §15.9 had shown, from the E-18 probe's raw wire view, a contiguous seq in all 144 node-run sessions. This experiment adds
  utteranceIndex, a baseline and more fault types.

## 4. Results
| Run | Sessions | Finals | **Lost finals (utterance-index holes)** | Audio they span | acked_missing / sent_missing | Closes (server) / local | Resumes | Missing wire seqs | Duplicate finals |
|---|---|---|---|---|---|---|---|---|---|
| base | 16 | 490 | **0** | — | 0 / 0 | 1013 ×8 / 4504 ×8 | 8 | 0 | 0 |
| drop2 | **14** (2 never created) | 409 | **6 in 6 sessions** (utterance 0–2, at session start) | ~24 s | 0 / 0 | — / — | 0 | 0 | 0 |
| drop10 | 16 | 491 | 0 | — | 0 / 0 | 4409 ×15, 1013 ×1 / 4504 ×16 | 16 | 3 (partials) | 0 |
| drop30 | 16 | 479 | 0 | — | 0 / 0 | 4409 ×16 / 4504 ×16 | 16 | 6 (partials) | 0 |
| dropfin | 16 | 477 | 0 | — | 0 / 0 | 1013 ×8 / 4504 ×8 | 8 | 0 | 0 |
| sockkill | 16 | 481 | 0 | — | 0 / 0 | 4000 ×32 / — | 32 | 0 | 0 |
| gw | 16 | 481 | 0 | — | 0 / 0 | 1012 ×8 / — | 8 | 0 | 0 |
| stt | 16 | 473 | 0 | — | 0 / 0 | — / — | 0 | 0 | 0 |
| node | 16 | 470 | **17 in 14 sessions** (7 of them never lost their WS) | ~90 s | 0 / 0 | — / 4504 ×8 | 8 | 0 | 0 |
| redis | 16 | 456 | **24 in 9 sessions** (runs of 1–5 utterances) | ~289 s | 0 / 0 | 1013 ×47, 4504 ×3 / 4504 ×21 | 44 | 0 | 0 |

- **"Lost final":** an utteranceIndex below the session's highest final index that never got a final. The gateway numbers
  utterances 0, 1, 2…, so a hole is a segment of audio for which the client received nothing. The base run has none.
  - Example, node run, session 2: utterance 12's final ends at 60.16 s of audio, the next final is utterance 14 from 66.9 s.
    Utterance 13 (~6.7 s of speech) never reached the client; the session had no close and no resume.
- **W4 (final count and index set equal to the baseline) is NOT a usable check:** untouched sessions of the same audio match the
  baseline in only 0–8 of 8 per run, because segmentation varies run to run. It is replaced by the utterance-index-hole check
  above.
- **W1 seq gaps:** 9 sessions (drop10 3, drop30 6) miss exactly ONE wire seq right after a resume. For example, `resume`
  `lastSeq` 27 is followed by seq 29. In each case every utterance still got its final, so the missing message is a PARTIAL that
  the resume replay did not resend.
- **W5 after finalize:** in all 16 dropfin sessions and 2 base sessions, `finalize()` returned after exactly 10.0 s (the SDK's
  finalize wait) and 1–3 messages (in 9 dropfin sessions a transcript) still arrived after it. Every other session finalized in
  5–6 s.
- **Baseline anomaly:** in base, all 8 sessions on one gateway closed 4504 at the same instant (+33 s, 118 s before verify), got
  1013 on the first resume and then resumed. dropfin shows the same pattern early in the run. No fault was injected. NOT
  CAPTURED: the cause (E-19 did not run the per-pod gateway scraper).
- **drop2:** only 14 of 16 sessions were created. NOT CAPTURED: why (the probe log was not kept).
- **F-17.3 (refresh-ticket during the Redis kill):**
  - 13 non-200 responses in the redis run, all 500, 503 or 504; no 404. drop30: status 0 (network) while partitioned.
  - vox-node retried each one and resumed every session: 44 resumes, 0 SDK errors.
  - The 404 seen in E-18 §17 test (ii) did not recur here.
  - Code: vox-node retries any refresh error within `maxResumeAttempts` (default 3, probe 30); vox (browser) treats a 404 as
    fatal (BUG-066), per the orchestrator.
- **STT:** in the node run the surviving STT claimed and recovered 33 sessions (`stt-counts.txt`).
- Raw data: `E-19-raw/<run>/` (`probe.json.gz`, `events.log`, `verify.err`, `e19-an.txt`, `stt-counts.txt`), plus
  `e19-an2.txt`, `e19-lost-finals.txt`, `e19-closes.txt`, `e19-changes.log` and `e19_an2.py`.

## 5. Analysis / discussion
- **Measured:** the audio path is intact under every fault (0 acked or sent frames missing). The losses are in the
  transcript path, after the audio is durable.
- **Measured, node run:** 7 of the 14 sessions with lost finals were on the SURVIVING gateway and never reconnected. Their
  only failure was STT: the STT pod on lab-cpu-4 died and the survivor claimed the sessions.
  - Inferred: the utterance in flight on the dead STT (audio received, segment open or being decoded) is not re-decoded after
    the claim. The survivor resumes from the next segment, and the client gets a hole.
  - The stt run (STT pod force-delete) lost no finals, so a pod delete (graceful drain of the gRPC/stream state?) and a hard
    node loss differ. NOT CAPTURED: STT per-session logs for the lost utterances.
- **Measured, redis run:** runs of 1–5 consecutive utterances lost, with 47 × 1013 sheds and 44 resumes.
  - Inferred: results produced while Valkey was down or reloading (the result stream / relay goes through Redis) were not
    delivered and not replayed.
- **Measured, drop2:** the first utterance(s) missing in 6 sessions, at session start, far from the 2 s drop at +40 s.
  - Inferred: a start-of-session race (the first segment's final emitted before the client's subscription or `ready`, or lost
    in STT warm-up). The E4 ready-gate fixed the AUDIO side of the pre-ready window (E-18 §13); this would be its transcript
    counterpart. NOT CAPTURED: the probe log, and why 2 sessions were not created.
- **Partials not replayed:** a 1-message seq gap, harmless for content (its final arrives), but it breaks "seq is contiguous"
  for a client that checks it.
- **finalize at 10 s:** a client that treats `finalize()` returning as "the transcript is complete" can miss late finals.
- **Open questions:**
  1. Where exactly is the final lost on STT node loss and on a Redis kill: STT decode, result publish, or gateway relay/replay?
  2. Is the drop2 start loss reproducible without a fault (it did not happen in base)?
  3. What made one gateway stall acks for 10 s in a no-fault run?

### 5.1 Addendum (2026-11-23, from Loki): what lost the finals
STT, gateway and Redis logs for the node, redis and drop2 windows were exported from the lab Loki (`E-19-raw/loki/<run>-{stt,api,redis}.jsonl.gz`; labels `pod`, `node`, `session_id`, `scope`). The lost finals are listed with timestamps in `E-19-raw/e19-holes.tsv`.
- **node: 12 of the 17 lost finals coincide with an STT inference failure on that session.**
  - Each is an `ASR inference failed — propagating for engine-switch evaluation` + `Background inference failed` pair on the claiming pod `hope-stt-978ff889-7q9fx` (lab-cpu-2), for example 08:51:52.003 and 08:51:57.127.
  - 10 of the 14 sessions with holes have one; no session without a hole has one.
  - Session 2, which never reconnected:
    - The claim at 08:51:37.859 was clean: `session_claimed`, `Session recovered`, `audio_replayed`, `Reclaimed pending audio via XAUTOCLAIM`, then 4 utterances transcribed.
    - At 08:51:57.127 the inference failed, and that utterance never got a final. The final before it was received at 08:51:47.664, the next at 08:52:04.351.
  - So the loss is **a failed vLLM call whose utterance is dropped instead of retried**, not the claim itself. In E-18 §15 the same failure read `vllm transcription error (HTTP 503): serving_spec_unavailable: serving-spec lookup failed: ConnectTimeout` (classified transient, `apps/stt/src/stt/streaming/vllm_asr.py:82-86`).
  - The remaining 5 node holes (4 sessions) have no inference-failure line. NOT CAPTURED: their cause.
- **drop2: 5 of the 6 session-start losses are the same inference failure,** at 08:16:29.847 (`hope-stt-978ff889-frmzs`), right at session start. Not a start-of-session race.
- **redis: 0 inference failures.** The 24 losses are a different mechanism, on the result path through Redis (gateway `api` and Redis logs exported for the lanes).
- F-19.1 is therefore restated as: **an STT inference failure, transient by its own classification, drops the utterance's final instead of retrying or re-queueing it.**

### 5.2 Base rerun with per-pod gateway metrics (orchestrator request, 2026-11-23 09:19–09:24Z)
- `e19-chain.sh base` with `TAG=-gw`, plus `gwscrape.sh` every 2 s on both gateways (started 8 s into the run).
  Raw data: `E-19-raw/base-gw/` (`probe.json.gz`, `verify.err`, `events.log`, `gwscrape.tsv.gz`, `gwscrape-peaks.txt`).
- **The no-fault ack stall did not reproduce:** 0 server closes, 0 local closes (no 4504), 0 resumes, 0 lost finals,
  finalize 5 s in all 16 sessions, acked_missing 0, Redis duplicate seqs 0 (515 in the first base run).
- Per gateway (8 sessions each), the peaks over the run: writes in flight 1 / 2, in-flight bytes 2 560 / 5 120, ingest dropped
  0, prehandshake frames 0, 1 055 ack ticks, ~4 795 tick acks.
- The first base run's one-gateway 4504 burst stays unexplained (NOT CAPTURED); it is not a steady-state behaviour of this build.

### 5.3 drop2: why 2 sessions were never created (orchestrator, from the lanes, 2026-11-23)
Gateway pod `hope-api-59d4c56b68-5fbdj` lost its network from 08:16:16 to ~08:16:58Z but stayed Ready, so session creates
routed to it failed. This is a readiness finding: a pod that cannot reach its dependencies kept receiving traffic. It goes to
E-8 (partition) as a check.

## 6. Findings → guide
| F | Finding | Production lesson | Guide row |
|---|---|---|---|
| F-19.1 | A transient STT inference failure (vLLM 503 `serving_spec_unavailable`, here after a node loss and at session start) drops that utterance's final; 12 of 17 node-run and 5 of 6 drop2 losses | Audio durability is not transcript durability: a transient inference error must retry or re-queue the segment, never drop it. **Defect, needs a fix before the guide can claim "no lost transcript"** | STT inference / failover |
| F-19.2 | A Redis kill loses runs of finals (24 in 9 sessions) although all audio survives | Results must be durable or replayable across a Redis restart; the 1013 shed storm reappears on Redis loss | Redis HA / transcript delivery |
| F-19.3 | First utterance(s) can be lost at session start (drop2, 6 sessions) | Check the start-of-session transcript path the way E4 fixed the audio path | session start |
| F-19.4 | Client network drops up to 30 s, socket kills, gateway and STT pod kills lose no final; only a partial can be skipped on resume | Client-side reconnect (vox-node) is sound for these faults | realtime reconnect |
| F-19.5 | `finalize()` can return at its 10 s wait with results still arriving | Clients must not treat `finalize()` as end-of-transcript; wait for the server's terminal status | client integration |
| F-19.6 | Refresh-ticket returns 500/503/504 during a Redis kill (404 in E-18 §17); vox-node rides it out; vox treats 404 as fatal | The gateway should answer 503 + Retry-After on store unavailability (fail-soft `get` → 404 is a defect); vox should not treat a transient 404 as fatal | realtime reconnect |
| F-19.7 | W4 (final count equal to a baseline) is not a valid integrity check: segmentation varies run to run | Check utteranceIndex continuity and seq continuity, not counts | test method |

## 7. Caveats
- 16 sessions per run, one fault each; percentages are over small numbers.
- The baseline itself had a one-gateway ack stall (§4). Utterance-index holes were 0 in base, so the loss comparison stands.
- The probe build changed once before the first run (fetch tap only).
- "Audio span" of a lost final is estimated from the neighbouring finals' start/end times.
- STT logs per session and the gateway per-pod metrics were not captured; causes in §5 are inferred.

## 8. SILO cleanup
**Done on the owner's approval in this session, 2026-11-23 10:28:18–10:28:27Z** (`/root/silo-clean-e19.log` on pve-node1):
`hope-recordings-arcaai/2026/11/23/streams/`, 2.1 GiB, 2 017 objects, 229 sessions (07:37–09:23Z), 0 left.
- That covers the OD-W7-43 checks, the b1767s node run (E-18 §17), the E-19 runs, the base-gw rerun and the probe smoke
  tests, all with committed evidence.
- hope-models, hope-backups and hope-loki-logs were not touched, nor /mnt/medish.
- `fstrim -a` on lab-cpu-2 took local-lvm from 86.53 % to 85.51 %.

## 9. Rerun r2 on the fix build sha-b8eb99e5 (2026-11-23 12:58–13:29Z)
**Result: PASS against the rerun acceptance criterion. All 5 runs (base, node, redis, drop2, drop10) had 0 utteranceIndex holes, so no
hole needed an `utterance_failed` status, and no inbound message arrived after `finalize()` resolved.** Lost finals went from 17 (node) and 24 (redis) to 0.

### 9.1 Setup
- **Build:** sha-b8eb99e5 (cicd b8eb99e5d = dev-2.3 dd97e64f6+: E-19 F1–F3, E6, E7, E-20 F4, TASK-1188 Phase 3).
  Pinned digests: deployment commit 7c55f0b. Migrate Job (database 426e596f) applied `20261123180000_task_1188_inference_engine`
  and `20261123200000_task_1188_publish_scope_spend_caps`.
- **Upgrade step (needed):** the TASK-1188 3g engine backfill, `E-19-raw/r2-upgrade-b8eb99e5/README.md`. Without it every
  self-hosted model was refused with ENGINE_NOT_REGISTERED (attempt 1: 0 of 16 sessions).
- **Topology, settings and fault times:** as §1 (gateway ×2 + STT ×2 pinned to lab-cpu-2/4, trim 0 during the chain, N 16, DUR 120 s, HOLD 90 s, fault at +40 s).
- **Probe:** `e4-probe-e9.mjs`, sha256 f01082af…, vox-node from dev-2.3 99abcb13c, which also logs the `status` messages.
- **Chain:** `w7/e19/e19-chain.sh` (sha256 671b462f) with `PR=e4-probe-e9.mjs TAG=r2`, run as `e19-chain.sh base node redis drop2 drop10`.

### 9.2 Procedure
On pve-node1: `systemd-run --unit=e19r2 bash -c "PR=e4-probe-e9.mjs TAG=r2 /root/e19-chain.sh base node redis drop2 drop10"`.
Analysis (local): `python3 E-19-raw/e19_an2.py E-19-raw/r2 base node redis drop2 drop10` → `E-19-raw/r2/e19-an2.txt`.

### 9.3 Results
| Run | Fault | verify (acked_missing / sent_missing / dup) | Sessions touched | Resumes | utteranceIndex holes | utterance_failed | Missing wire seqs | After finalize | Refresh non-200 |
|---|---|---|---|---|---|---|---|---|---|
| base | none | 0 / 0 / 0 | 0 | 0 | **0** | 0 | 0 | 0 | 0 |
| node | qm stop 623 at +40 s, 60 s down | 0 / 0 / 18 | 8 | 8 | **0** | 0 | 0 | 0 | 2 (one 30 s timeout, one 504) |
| redis | kill -9 valkey | 0 / 0 / 336 | 16 | 19 | **0** | 0 | 0 | 0 | 41 (500 ×16 `INTERNAL.UNEXPECTED`, 503 ×25) |
| drop2 | 2 s DROP lab-load↔VIP | 0 / 0 / 0 | 0 | 0 | **0** | 0 | 0 | 0 | 0 |
| drop10 | 10 s DROP lab-load↔VIP | 0 / 0 / 334 | 16 | 16 | **0** | 0 | 2 (seq 28 in sessions 9 and 11: partials) | 0 | 0 |

- `finalize()` took 5.0–5.8 s (median about 5.2 s). The cap was 10 s before E7.
- STT log lines matching `Session recovered|STT_SESSION_UNRECOVERABLE|Background inference failed` (per run, `stt-counts.txt`): node 8, redis 8, drop10 0.
- Raw: `E-19-raw/r2/<run>/{probe.json.gz, run.tgz}` (events, verify, e19-an, stt-counts, resources).
- On pve-node1: `/root/e4/e19-*r2` and `/root/e19r2.out`. NOT CAPTURED: Loki exports for r2. They are not needed because no final was lost.

### 9.4 Analysis
- **The F1–F3 fix (retry a transient vLLM 503 rather than drop it) closed the node and drop2 losses.** In the first run they coincided with
  "Background inference failed". This time drop2 lost nothing, and node lost nothing even though one STT pod logged 8 matching lines.
- **The redis losses are gone too.** In the first run they had no inference failure (result path). We measured that they no longer happen.
  We did not trace which change closed them.
- **Measured:** the redis refresh-ticket failures are now 500/503. In the first run they were a 404 (fail-soft cache read), which the browser
  SDK treats as fatal (BUG-066). vox-node retried and resumed all 16 sessions. The 16 × 500 `INTERNAL.UNEXPECTED` should be a 503 (a
  dependency outage, not an internal error).
- **Still open:** a resume does not replay a missed PARTIAL (drop10: 2 seqs). Each final arrived, so the transcript is complete.
  The base, node, redis and drop2 runs had no wire gap this time.
- `same-as-base` mismatches (W4) are segmentation differences: the final count differs but there are no holes. W4 stays retired as a check (§5).

### 9.5 Findings → guide
- An upgrade to a TASK-1188 Phase 3 build needs the 3g engine backfill after migrate. If it is missing, every self-hosted model is refused.
- With F1–F3 and E6/E7, a node loss, a Redis kill or a client drop of up to 10 s loses no final transcript segment.
- Refresh-ticket during a Redis outage should return 503, not 500. This has been filed with the orchestrator.

### 9.6 Caveats
- Single repetition per fault. drop30, dropfin, sockkill, gw and stt were not rerun on this build; they passed on 1767.
- **Disk:** local-lvm rose from 87.71 % to 88.53 % at the end of the chain (13:29Z), above the 88 % stop rule. The unpin put an STT pod on
  lab-cpu-1, which pulled the new stt-ml-runtime image (vm-620-disk-1 went from 17.7 to 34.4 GB). Lab work stopped until the owner decided.

### 9.7 Cleanup (owner: "Yes, both", 2026-11-23 13:36Z)
- **Disk:** cordoned lab-cpu-1 and lab-cpu-4, deleted the STT pod on lab-cpu-1 (it rescheduled to lab-cpu-2, which holds the image),
  uncordoned both, then ran `crictl rmi --prune` and `fstrim` on lab-cpu-1 (17 GiB trimmed). local-lvm fell from 88.53 % to **87.71 %**
  (`E-19-raw/r2/disk-reclaim.out`).
- **SILO:** `silo-clean.sh hope-recordings-arcaai/2026/11/23/streams/` removed 725 objects (755 MiB: 80 r2 sessions + 1 post-backfill
  check session), leaving 0 (`E-19-raw/r2/silo-clean.out`). SILO's /data sits on the medisk image, so local-lvm did not change.
  `hope-audio/2026/11/23/streams/` (8 sessions, 51 MiB, origin not verified) was kept.
- **Lesson for the chain:** unpin lets the scheduler place STT on a node without the image, which pulls about 16 GB. Before a run near the
  stop line, check which nodes hold the image.

## Scripts and how to reproduce
- Scripts and runbook: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e19/README.md` (files, steps, runs, deviations).
- Entry script (pve-node1): `systemd-run --unit=e19 /root/e19-chain.sh [runs...]`; r2: `PR=e4-probe-e9.mjs TAG=r2 /root/e19-chain.sh base node redis drop2 drop10`.
- Probe: `build.sh <hope-v2> e4-probe-e7.mjs fe8ecaebc` then `push.sh 630 /opt/loadgen/e4-probe-e7.mjs`; analysis `python3 E-19-raw/e19_an2.py E-19-raw`.
- Gate: local-lvm < 86.5 % before each chain (stop rule 88 %).
- Raw data: `E-19-raw/` (this directory).
