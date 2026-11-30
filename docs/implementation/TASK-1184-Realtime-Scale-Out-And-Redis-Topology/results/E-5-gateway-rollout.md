# E-5 — rolling gateway deploy under live sessions + caveat #90 duplicate-POST check (Profile S, sha-b8eb99e5), 2026-11-23

## Summary
- **E-5 v3 (§9): n50 rollouts with production trim PASS** (412 555 frames all acked, 7 862 finals, 0 holes, 331 closes all resumed, Valkey peak 87 MB).
  **#90 PASS:** a gateway SIGKILLed mid-POST gave the client 502, with RetryAttempts 0 in Traefik and no row; 0 duplicates in 476 rows. The lost-ack window (kill after the
  insert) is not reachable with a 15 ms create; that is a guide item. v2 below is kept as it was.
- **Rollouts: PASS where measured.** 10 rolling restarts of hope-api ×2 under 20 and 50 live real-ASR sessions.
  - n20 (5 rollouts) lost no audio and no final: 165 025 / 165 025 frames, 0 utteranceIndex holes, 153 closes, all resumed.
  - n50: rollouts 1–3 ran clean. Rollouts 4–5 overlapped a Valkey out-of-memory window that this test's own settings caused (below).
- **Valkey OOM (test-caused, recorded as a finding).**
  - Cause: trimming off (`audioTrimIntervalS=0`, so the verifier sees every frame) with 20–50 sessions × 11 min of audio filled Valkey's
    512 MB `noeviction` limit (n20 at 14:40:44, after its rollouts; n50 at 14:55:02).
  - Effect: every Redis write failed. The gateway shed STT sockets with 1013, and creating POSTs got **500 INTERNAL.UNEXPECTED** (the
    rate-limiter script got `OOM command not allowed`); 503 would be right. n50 lost 8 finals in 4 sessions in that window.
- **Caveat #90: NOT EXERCISED (open).** 0 slugs with more than 1 row, 0 POSTs that failed and still created a row, and 0 POSTs with
  Traefik `RetryAttempts > 0` in the access log captured.
  - The kill phase failed as a test: the gateway's rate limiter answered every POST spanning each kill with 429, so no create was
    in flight. The POST driver also ran out of client ports.
  - The slug is unique per tenant in the database, so a replay could never add a row; it would show as a 409. There were none.
- **Next:** redo the #90 kill check with a paced driver below the rate limit; rerun n50 with trimming on or with less audio.

## 1. Setup
- **Build** sha-b8eb99e5 (deployment 7c55f0b) + the TASK-1188 3g engine backfill.
- **Routing:** OD-W7-43 IngressRoute; `hope-api-retry` = retry attempts 3, initialInterval 100 ms; Traefik 3.6.9 on lab-srv-3.
- **Gateway:** hope-api ×2 (hpa 2/2 for the chain, E-16), strategy maxSurge 1 / maxUnavailable 0, terminationGracePeriodSeconds 90, not pinned.
- **STT:** ×2 pinned to lab-cpu-2/lab-cpu-3, the nodes that hold the stt-ml-runtime image (owner's word, after the first E-5 start pushed
  local-lvm to 88.04 % by pulling the image onto lab-cpu-1/4). This pin stays in place for now; reverting it restarts STT.
- **Valkey:** ×1, maxmemory 512 MB, policy `noeviction`. Trim 0 for the chain, restored to 30 after.
- **Probe:** `e4-probe-e9.mjs` (sha256 f01082af…) `--log-all`, speech-0.wav, agent `lab-realtime-transcription-vllm`.
- **POST driver:** `w7/e5-posts.py`. It sends `POST admin/consultation-context-schemas {slug, name}` as the bootstrap super admin in the Global
  playground tenant, one unique slug and a fresh TCP connection per request.
- **Chain:** `w7/e5-chain2.sh` (deployment c1ca3b0).

## 2. Procedure
1. `/root/e5-chain2.sh n20 n50 kill` on pve-node1.
   - First start 14:14Z: stopped by the disk watchdog (88.01 %). Reclaimed space and pinned STT, then restarted at 14:26Z.
2. Runs:
   - n20 / n50: N sessions × 660 s audio, hold 240 s, `rollout restart deploy/hope-api` at +90 s and right after each finishes, 5 in all.
     POSTs: 2 workers, 0.5 s apart.
   - kill: N 20 × 300 s, gateway force-delete ×3 (e4-run KILL_TARGET=gateway), POSTs from 8 workers with no pause.
3. The chain died after the kill run's POSTs: the slug list (85 554) was too long for the row query. Restored by hand with
   `/root/e5r-restore.sh` (trim 30, hpa hope-api 1/1, 15:15Z).
4. Analysis (local):
   - lost finals: the e19_an2 hole rule on `probe.json.gz`;
   - POST outcomes over time from `posts.jsonl`;
   - Traefik POST lines with `RetryAttempts`;
   - rows per run from `ConsultationContextSchema` (read-only).

## 3. Process
- Rollout timing in e4-run: each rollout starts as soon as the previous one is done (the 120 s spacing is not applied to rollouts). Each took 51–92 s.
- Traefik sees every client as `10.42.0.0` (SNAT), so the client-port match planned in e5-posts.py does not work.
- kubectl's log rotation lost Traefik's n20 window (that capture is empty). For the kill run, Traefik was streamed live (`/root/e5-tlog.sh`).
- e4-run's gateway kill picks its victim from Prometheus. Kill 3 picked a pod that kill 2 had already deleted, `kubectl delete` failed, and e4-run exited.

## 4. Results
| Run | Sessions | Audio verify (acked_missing / sent_missing / dup) | Finals / holes | Closes (codes) / resumes | SDK errors | POSTs (201 / 429 / 500 / transport) | Rows per slug |
|---|---|---|---|---|---|---|---|
| n20 | 20 | 0 / 0 / 46 | 3170 / **0** | 153 (1012 ×121, 1013 ×32) / 153 | 52, all after 14:40:44 (OOM) | 1927 / 922 / 859 / 0 | 1927 rows, max 1 per slug |
| n50 | 50 | **invalid** (153 241 / 165 783; 44 sessions not starting at seq 1) | 3492 / **8 in 4 sessions** (utterances 54–74, in the OOM window) | 469 (1012 ×141, 1013 ×328) / 410 | 417 ("Failed to forward audio frame", from 14:55:02) | 2161 / 1013 / 527 / 0 | 2161, max 1 |
| kill | 20 (stopped) | not run | not run | — | — | 300 / 56 163 / 0 / 29 091 (Errno 99: client ports exhausted) | 300, max 1 |

- **Rollout times (n20):** 91.7, 61.9, 51.3, 51.2, 52.7 s. n50 rollouts were done by 14:56:59.
- **OOM onset:** n20 at 14:40:44 (all rollouts done at 14:36:43). n50 at 14:55:02 (rollout 5 done at 14:56:59).
  At both onsets the first POST 500, the first SDK error and the first 1013 close coincide to the second.
- **Gateway log under OOM:** `Shedding an STT socket — audio writes backed up; the client replays from its last ack` and
  `Request failed … ReplyError: OOM command not allowed when used memory > 'maxmemory'` (AllExceptionsFilter → 500).
- **#90:**
  - In ±0.5 s around each kill, every client POST got a 429.
  - 0 Traefik POST lines with RetryAttempts > 0 out of 2 933 (n50, 14:55:58–15:06:36) and 14 072 (kill run, live capture).
  - 0 × 409 in 92 963 POSTs (3 708 + 3 701 + 85 554).
  - Rows equal the client 201s exactly in every run: n20 1927, n50 2161, kill 300, smoke 6. No failed POST created a row.
- **Raw:** `E-5-raw/{n20,n50}/{probe.json.gz, run.tgz}` (events, verify, posts.jsonl, traefik-post-access, resources);
  `E-5-raw/kill/{run.tgz, e5r-kill-posts.jsonl.gz, e5r-kill-traefik-live.jsonl.gz}`.
- **On pve-node1:** `/root/e4/e5r-*`, `/root/e5r-changes.log`.
- **NOT CAPTURED:** STT logs for the runs (the STT pods restarted when trim was restored); Traefik for n20 (rotated).

## 5. Analysis
- **Measured:** a rolling gateway restart under 20 live sessions loses no audio and no final. Each 1012 close resumed on the new pod.
  For n50 that holds for rollouts 1–3; 4–5 are confounded by the OOM.
- **Measured:** when Valkey refuses writes (OOM, noeviction):
  - the gateway sheds STT sockets with 1013 and the client replays from its last ack;
  - finals can be lost (8 in n50);
  - any request that touches Redis fails with **500 INTERNAL.UNEXPECTED**, including the rate limiter on an unrelated create.
  A dependency outage should be 503.
- **Open question (n50 verify):**
  - The verifier found frames acked but not in Valkey.
  - Valkey also fell from 512 to 142 MB during the hold, so entries were removed before verify ran.
  - From the captured evidence I cannot tell whether frames were acked without a durable write or deleted after the fact.
    Needs a rerun with the OOM reproduced on purpose and verify run before session end.
- **#90:**
  - Nothing here shows Traefik replaying a POST. But no create was ever in flight at a gateway kill: everything near the kills was a 429.
  - Rollouts are graceful (SIGTERM, 90 s grace), so they don't break a request mid-flight either. The case stays untested.

## 6. Findings → guide
- Size Valkey for the worst case of audio retained between trims. With trim off (a verification-only setting), 20 sessions × 11 min fill 512 MB.
  Never run production with trim 0.
- A Redis OOM must surface as 503 from the gateway (and the rate limiter should fail open or 503), not as 500.
- The #90 test needs a POST rate under the gateway throttle (about 150/min here) and a create that is still in flight at the kill.

## 7. Caveats
- n50 verify is invalid, and n50 rollouts 4–5 overlap the OOM. One repetition per N.
- e4-run gateway-kill victim selection from Prometheus can pick an already-deleted pod (kill 3).
- STT stays pinned to lab-cpu-2/lab-cpu-3 (experiment-only, logged). Revert it when the disk allows.

## 8. Test data / cleanup
- 4 394 test rows of `ConsultationContextSchema` exist in the Global playground tenant (`e5_n20_*` 1927, `e5_n50_*` 2161,
  `e5_kill_*` 300, `e5_smoke_*` 6), none deleted yet. The plan says to delete them through the API after counting; waiting for the owner's word.
- SILO recordings of E-5 (`hope-recordings-arcaai/2026/11/23/streams/`, 90 sessions, 1 506 objects, 2.3 GiB, created 14:29Z onwards — all E-5 v2): waiting for the owner’s word.

## 9. E-5 v3 (2026-11-23 15:30–15:59Z): n50 with production trim PASS; caveat #90 PASS
**Lab state:** api and text on sha-3ff006ea, every other image on sha-b8eb99e5. STT pinned to lab-cpu-2/lab-cpu-3; hope-api ×2 during each run.
Scripts are in deployment commit 884fb8e: `w7/e4-run.sh` (gateway victim now picked only among existing pods), `e5-dup.py`, `e5v3-dup.sh`,
`e5v3-dup-k9.sh` and `e5v3-n50.sh`.

### 9.1 n50, 5 rollouts, trim as deployed (30 s), Valkey 512 MB noeviction: **PASS**
- **Procedure:** `/root/e5v3-n50.sh`. 50 sessions × 660 s of speech-0.wav (probe e9 `--log-all`), `rollout restart deploy/hope-api` ×5
  (rollouts done at 15:47:11, 15:48:07, 15:49:04, 15:50:00 and 15:50:58Z, about 57 s apart), hold 240 s. Valkey used_memory sampled every 5 s.
- **Verdict basis: client-side, as E-19.** With trim on, the server read-back (`verify.py`) cannot see trimmed entries. e4-run stopped at
  verify-start (exit 1) after every rollout was done; the probe kept running to the end.
- **Results:**
  - 50/50 sessions finished; framesSent 412 555 = maxAck 412 555 in every session; unackedAtEnd 0.
  - **7 862 finals, 0 utteranceIndex holes**, 0 utterance_failed, 0 inbound after finalize.
  - 331 closes, all 1012 (the rollouts), and 331 resumes; 0 SDK errors.
  - **Valkey peak 87 MB** of 512 MB. v2 hit 512 MB with trim 0.
- **Raw:** `E-5-raw/v3/n50/{probe.json.gz, run.tgz}`, `E-5-raw/v3/e5v3-changes.log`.

### 9.2 Caveat #90, duplicate POST on a gateway kill: **PASS (no duplicate; the lost-ack window not reached)**
- **Driver** (`e5-dup.py`):
  - 1 paced worker, keep-alive, 1 POST every 0.8 s (75/min, under the throttle).
  - Per kill round, 4 **slow** POSTs, each on its own connection: headers and the first half of the JSON body, then a hold. Traefik has
    already forwarded each one to a gateway pod.
  - Then a kill, then the rest of the body.
  - 3 rounds per variant. Traefik's POST access log was streamed live.
- **v3a, pod force-delete** (`kubectl delete --force --grace-period=0`): all 12 slow POSTs answered 201. The 2 per round on the deleted pod
  were answered by that pod 1.2 s after the delete: the container still got SIGTERM and NestJS drained the request.
  **A force pod delete does not break an in-flight request**, so it is not a #90 test. 188 paced POSTs, all 201.
- **v3b, SIGKILL of the api process from its node** (crictl inspect → host pid → `kill -9`; victims lvgks/lab-cpu-2, vmmls/lab-cpu-1,
  lvgks/lab-cpu-2 at 15:39:34.955, 15:40:27.713 and 15:41:20.942Z):

| Check | Result |
|---|---|
| 6 slow POSTs on the victim (2 per round) | client **502**, then Traefik `DownstreamStatus 502`, `OriginStatus 502`, **`RetryAttempts 0`** (6 lines, `dup90-sigkill-traefik-502-lines.txt`) |
| Row created for a 502'd slug? | **no**, for all 6: e5d_a7c278_r1_s1, r1_s2, r2_s1, r2_s2, r3_s0, r3_s2 |
| Traefik retries of any POST | 0 of 489 POST lines had RetryAttempts > 0 |
| Rows vs client 201s | 240 client 201s (234 paced + 6 slow) → 240 slugs with exactly 1 row; 0 slugs with more than 1 row in all 476 `e5d_*` rows (v3a + v3b) |
| "Row created but client got 502" (lost ack) | **not observed**: in all 6 the pod died before the body was complete, so no insert ran |

- **Analysis:**
  - **Measured:** Traefik's `hope-api-retry` (attempts 3) did **not** replay a POST whose backend died after the request was forwarded.
    The client got 502 and nothing was created.
  - **Measured:** the 502 reached the client only when it sent the rest of its body (7.3–9.4 s after the half-send). Traefik noticed the
    dead upstream on the write.
  - **Not covered:** a kill after the gateway has inserted the row and before it answers. With a 15 ms create there is no window to aim
    at. That is the lost-ack case: a client retry would collide on the unique slug (409); a create with no business key would duplicate.
    The guide should require idempotency keys (or a business key) on creating POSTs.
- **Traefik log lines:** 4 more 502 lines at 15:38:36Z (14 s long) come from an aborted first start of v3b. Its driver was stopped
  while 4 slow POSTs were half-sent; they created no row.
- **Raw:** `E-5-raw/v3/dup90-graceful-delete.tgz`, `dup90-sigkill.tgz` (posts.jsonl, traefik-post-access.jsonl.gz, rows-per-slug.txt, dup.log).

### 9.3 Cleanup (owner: "Yes, delete both", 2026-11-23)
- **SILO:** the 90 E-5 v2 sessions only (listed by first-object time 14:29–15:16Z, which matches the 70 n20/n50 probe session ids plus 20 kill-run
  sessions), one session prefix at a time with `silo-clean.sh`. 1 506 objects (2.26 GiB) removed, 0 left in each (`E-5-raw/v3/e5v2-silo-clean.out`).
  The 50 n50 v3 sessions and one 15:21Z smoke session were not touched.
- **Rows:** the 4 394 `e5_*` rows (n20 1927, n50 2161, kill 300, smoke 6) soft-deleted through `DELETE admin/consultation-context-schemas/:id`
  (`w7/e5-rows-delete.py`, paced, 16:00–16:34Z): **4 394 of 4 394 answered 200**; the database shows 4 394 `e5_*` rows with resourceStatus DELETED
  (soft delete: the rows and their slugs remain). The 476 `e5d_*` rows from v3 were kept here and soft-deleted on 2026-11-24 (E-8-partition.md §8).

## Scripts and how to reproduce
- Deployment folder: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e5/README.md` (files, steps, runs, deviations).
- v2 chain (pve-node1): `/root/e5-chain2.sh n20 n50 kill` (env `DUR` 660, `HOLD` 240).
- v3 n50 (production trim): `/root/e5v3-n50.sh`.
- #90 checks: `/root/e5v3-dup.sh` (pod force-delete) and `/root/e5v3-dup-k9.sh` (SIGKILL from the node); drivers `e5-posts.py`, `e5-dup.py` run on lab-srv-1.
- Test-row cleanup: `e5-rows-delete.py <ids.txt> <out.jsonl>` (owner's word needed).
- Raw data: `E-5-raw/` (v2 `n20`, `n50`, `kill`; v3 under `E-5-raw/v3/`).
