# E-10 — over capacity: N+1 sessions against a lab cap (Profile S, api+text sha-3ff006ea, rest sha-b8eb99e5), 2026-11-23

## Summary
- **Fleet cap: PASS (AC-5).** With `stt.capacity.maxStreams` = 10 and 12 sessions:
  - 10 were admitted and 2 refused.
  - Each of 3 direct creates at the cap got **HTTP 429**, **`Retry-After: 5`** and the body `STT_CAPACITY_EXCEEDED`, scope `fleet`, used 10, limit 10,
    `retryAfterSeconds` 5. vox-node raised `RateLimitError` for the 2 refused probe sessions and did not retry.
  - The admitted sessions kept their latency: final lag p50 157 ms / p90 766 ms against 160 / 1 006 ms in the no-cap baseline. All finished,
    with every frame acked.
- **Per-tenant cap: PASS (AC-5).** With `stt.capacity.perTenantMaxStreams` = 6 (SYSTEM default, fleet cap 0) and 8 sessions:
  - 6 were admitted.
  - Each of 3 direct creates got **429** and `Retry-After: 5`, body `STT_CAPACITY_EXCEEDED`, scope **`tenant`**, used 6, limit 6, with the
    tenant message "Your organisation is using all of its live transcription sessions…".
  - The admitted sessions finished with every frame acked (lag p50 104 / p90 630 ms).
  - Run on 2026-11-23 17:30Z, after a hold for the GitLab pipeline. Its image scans (light) may still have been running.

## 1. Setup
- **Build:** api and text on sha-3ff006ea (W8 F5/F6), every other image on sha-b8eb99e5. hope-api ×1; hope-stt ×2 pinned to lab-cpu-2/lab-cpu-3.
- **STT:** `stt.streaming.maxConcurrent` 300 (lab override, so the local bound never binds), `max_concurrent_streams` 300 per worker.
  Production trim (30 s).
- **Caps:** governed settings written through the product API (`PUT /api/v1/admin/settings/registry/:key`, scope system, `w7/e10-setting.py`).
  - Both started with no stored row (default 0).
  - Base wrote both as 0 (versions 1/1). Cap wrote `stt.capacity.maxStreams` = 10 (version 2); the second PUT, of an unchanged 0, answered 400
    "No changes to write to" (expected).
  - After the cap run, `stt.capacity.maxStreams` was set back to 0 (version 3).
- **Probe:** `e4-probe-e9.mjs --log-all` (sha256 f01082af…), speech-0.wav, 120 s audio plus a 60 s hold, agent `lab-realtime-transcription-vllm`,
  load-generator API key (tenant 50000000-…0001).
- **Direct create checker:** `w7/e10-check.py` on lab-load. Same API key, `POST /api/v1/audio/transcription-jobs/stream/session {sampleRate, agentSlug}`,
  3 times, 1 s apart, starting 40 s into the run.
- **Chain:** `w7/e10-chain.sh`. Each cap change restarts hope-stt (it stays on lab-cpu-2/3) before the run.

## 2. Procedure
`/root/e10-chain.sh base cap tenant` on pve-node1 (16:31Z). After `e10-cap done` (16:44:39Z) the chain was stopped and the fleet cap reset to 0
by hand (`e10-setting.py stt.capacity.maxStreams 0`), to hold for the GitLab pipeline.

## 3. Process
- The read-back step in `setcap()` printed `capacity_max_streams 0` in both STT pods even after the cap was written as 10. That is an
  artefact of the check: `get_settings()` in a fresh `kubectl exec` Python process does not run the control-plane pull. The running STT
  logged `stt.control_plane.applied` for `stt.capacity.maxStreams` (source db) at 16:39:57Z and enforced 10. The chain's read-back needs
  fixing: read the applied line, or STT's effective-config endpoint.
- vox-node never retries a create (the route has no idempotency key), so a refused probe session is an error for that session and is not
  retried.

## 4. Results
| Run | Caps (fleet / tenant) | Sessions asked / admitted / refused | Direct creates at +40 s | Admitted: finished, sent = acked | Final lag p50 / p90 / p95 (ms) |
|---|---|---|---|---|---|
| base | 0 / 0 | 10 / 10 / 0 | not run | 10/10, 15 012 = 15 012 | 160 / 1 006 / 3 509 |
| cap | 10 / 0 | 12 / 10 / 2 (`RateLimitError: Live transcription is at capacity`) | 3 × **429**, `Retry-After: 5`, `STT_CAPACITY_EXCEEDED`, scope fleet, used 10, limit 10 (61–83 ms) | 10/10, 15 010 = 15 010 | 157 / 766 / 3 237 |
| tenant | 0 / 6 | 8 / 6 / 2 | 3 × **429**, `Retry-After: 5`, `STT_CAPACITY_EXCEEDED`, scope **tenant**, used 6, limit 6 (63–87 ms) | 6/6, 9 007 = 9 007 | 104 / 630 / 2 915 |

- **Final lag:** arrival of a final (ms since session start, minus the first-frame offset) minus its segment end time. One tail value per run is
  about 60 s (the finalize at the end of audio) in both runs.
- **Refusal trail:**
  - Gateway: `StreamingSessionService` "STT streaming session refused: at capacity", then `HttpExceptionEnvelopeFilter` → 429.
  - STT: `stt.streaming.admission` warn with scope fleet, used 10, limit 10, for the 2 probe sessions (16:40:43Z) and for the 3 direct creates
    (16:41:19–21Z).
- **Raw:**
  - `E-10-raw/{base,cap,tenant}/{probe.json.gz, probe.log, run.tgz}`; run.tgz holds events, check.jsonl, gateway-capacity-lines.txt,
    stt-admission-lines.txt and resources.
  - `E-10-raw/e10-changes.log`.

## 5. Analysis
- **Measured:**
  - Fleet admission refuses at exactly the configured fleet limit (used 10 = limit 10).
  - The refusal is explicit at both layers: HTTP 429 with `Retry-After` (the worker heartbeat, 5 s) and a typed body that names the scope.
  - The refusal is fast (61–83 ms).
- **Measured:** admitting up to the cap did not slow the admitted sessions. Their lag distribution matches the uncapped baseline at the same N
  (p50 157 against 160 ms).
- **Not measured here:**
  - The WS close code at capacity (1013): the cap refuses at create, so no socket opened.
  - Whether a client honouring `Retry-After` is admitted once a slot frees: vox-node does not retry creates.

## 6. Findings → guide
- Configure `stt.capacity.maxStreams` from a measured knee (70–80 %), as the descriptor says.
- Clients should treat 429 `STT_CAPACITY_EXCEEDED` as retryable after `Retry-After`; vox-node surfaces it as `RateLimitError`.

## 7. Caveats
- **Timing of the tenant run:**
  - It ran on 2026-11-23 from 17:27Z, after the GitLab dev-2.3 pipeline 1773 build stage (done 17:20:41Z); its Trivy scans may have overlapped.
  - Its first start was refused by the 88 % guard (local-lvm 88.01 %: the pipeline grew vm-402/410/411, and lab-cpu-2/3 had grown). A routine
    prune of unused images plus fstrim on the lab nodes brought it to 87.44 %. Logged in `E-10-raw/e10-changes.log`.
- Different N per run: the tenant run's lag (N=6) is not directly comparable with base and cap (N=10).
- Single repetition. N is small (10–12) next to the worker's local bound (300), so only the fleet bound was exercised.

## Scripts and how to reproduce
- Scripts and operator steps: hope-v2-deployment: `deployment/k8s/overlays/lab-multinode/w7/e10/README.md`.
- Entry script (on pve-node1): `/root/e10-chain.sh base cap tenant` (env `DUR` 120, `HOLD` 60); it calls `e10-check.py` on lab-load and `e10-setting.py` on lab-srv-1.
- Raw data: `E-10-raw/{base,cap,tenant}/`.
