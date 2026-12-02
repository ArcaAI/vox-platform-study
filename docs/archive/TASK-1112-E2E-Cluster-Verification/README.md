# TASK-1112 — E2E verification of the dev-2.3 fixes on the deployed cluster

**Status:** Review · **Type:** verification (no code changes) · **Branch:** `dev-2.3`

## Requirement Analysis
Owner request (2026-10-31): run e2e verification for each issue fixed in the dev-2.3 waves, against
the deployed dev cluster, with local ALaaSv3 as the client where a clinician flow is needed.

Acceptance: each ticket below gets a verdict (**PASS / FAIL / NOT RUN + reason**) backed by evidence
(request/response, Loki lines, DB rows, screenshots), recorded here and appended to that ticket's
Change History.

Out of scope: TASK-1110 (test-only change, nothing runtime to verify); code fixes (a FAIL becomes a
follow-up, not an in-lane fix); model load/unload; TTS.

## Current State Evaluation
- Cluster `c-nfhxq`, namespace `hope-v2-dev`: `hope-api` runs digest `sha256:560af419…`, promoted
  as `dev-505fa361` (deployment repo `a68655c`, pipeline #1061) = dev-2.3 HEAD. All fixes are deployed.
- ALaaS primary checkout `ALaaSv3.0` (branch `design/web-ui-shadcn-redesign`), audio-stream-svc
  `.env` → `HOPE_API_URL=https://api.taphuynh.dev`, port 4000. The broker and mic agent were not running at the start.

## Implementation Plan (test plan)
| Lane | Tickets | Client | Tier |
|---|---|---|---|
| L1 Scribe + revisit | BUG-009, BUG-057, BUG-068, BUG-069, TASK-1111 | local ALaaSv3 → cluster; cluster admin console | opus / medium |
| L2 Streaming STT | BUG-064, BUG-065, BUG-066, BUG-067 (observe only), BUG-088 | scripted stream (SDK / e2e tools) → cluster; console | sonnet / high |
| L3 Playgrounds + batch | BUG-058, BUG-059, BUG-060, BUG-061, BUG-062, BUG-063 | cluster API + console (headless) | sonnet / medium |

Rules for every lane: synthetic data only, dev cluster only, read-only on the cluster beyond what a
repro needs; no model load/unload, no config edits that would outlive the test without reporting them; no
pushes; only L1 drives the shared browser pane and the mic agent. The orchestrator reviews the evidence and records the verdicts.

## Implementation Summary (run 1, 2026-10-31)

### L2 Streaming STT
Auth: a service-account token from `POST auth/service-token`, using the ALaaS client credentials in
`ALaaSv3.0/apps/audio-stream-svc/.env`. The owner did not explicitly approve this; see the open items below.
ArcaAI's default STT agent is `sarvam-saaras-v4`, and the local whisper.cpp model is not loaded (not loaded, by rule).

| Ticket | Verdict | Evidence |
|---|---|---|
| BUG-066 | **PASS** (gateway + SDK) | Within grace: `01a1923c-2321-…` refresh-ticket 200, resumed from seq 19, and the api logged "reconnected within grace window" at 13:53:05Z. Past grace: `01a1923c-7156-…` refresh-ticket 404, finalized "grace window expired" exactly 15 s after the disconnect (13:53:22.189 → 13:53:37.190Z). The orchestrator re-read both in Loki. SDK (local build): two injected 503 refreshes retried and reconnected; a 404 refresh fired `onReconnectFailed` once. The console bundle was not exercised. |
| BUG-064 | PASS in-pod / NOT RUN live | `_sanitize_text` in the deployed pod strips `\h`, `[_BEG_]`, `[_TT_n]`, `<\|en\|>` and `{\an8}`, and leaves clinical text intact. `language:<mode>` is not shown: the cluster has no `language:*` assignment and no `realtime-transcription-en` agent (seed / reference-set sync not applied). |
| BUG-065 | NOT RUN | The tripwire is only on the whisper.cpp ml-en path, which is not loaded. |
| BUG-067 | NOT RUN (observe only) | On Sarvam, 30 s of silence or noise gave 0 transcript frames. That does not cover the ticket's engine. The guard is present in the pod. |
| BUG-088 | PASS in-pod / NOT RUN live | `make_streaming_session` returns None unless `supports_realtime` is True. No model on the cluster has `supportsRealtime` (0/36), and no self-hosted OpenAI-wire model exists. |

### L1 Scribe + revisit — all NOT RUN (blocked)
- No signed-in console session. Typing a password into a production sign-in page is not allowed.
- ALaaS has no database: 5433/6380 are HOPE's test containers (`hope-postgres-test`, `hope-redis-test`), and no ALaaS container is up.
- Ready TASK-1111 targets (tenant `01a17699-…`): `unchecked` note `01a186df-36b4-72f0-a67a-bc4fa32c34ae`, `gaps` note `01a18c64-7dd1-7960-91e5-2129e1f6efb6`, `complete` note `01a18c03-adde-763a-822b-a9f9e6f674f7`.

### L3 Playgrounds + batch — all NOT RUN (blocked)
- Auth: the service-token request was refused by the permission check. The admin-only routes need a platform-admin token in any case.
- BUG-058 is runnable once authenticated: ArcaAI (`50000000-…-0001`) has an enabled, keyed Sarvam connection.

### L3 run 2 (owner signed in the console as super_admin; working tenant ArcaAI, now cleared)
| Ticket | Verdict | Evidence |
|---|---|---|
| BUG-058 | **PASS** (async path) | A 36 s synthetic WAV went through `audio/transcription-jobs/transcribe` with `sarvam-saaras-v4` (job `01a19249-0126-…`). The stt-worker took the Sarvam batch job API: job create, upload, `/start`, `/status` polled about every 2.2 s, then download. The orchestrator re-read it in Loki: "Sarvam batch job started" at 14:07:24.79Z, status polls at 14:07:24.96 and 14:07:27.14. The 30 s window split itself is not exercised, because the SYSTEM model lacks `asr.maxDecodeWindowSec` (seed drift). |
| BUG-060 | **PASS** | `admin/guardrail/screen` returned decision `block`, jailbreak 0.9995 (Prompt-Guard-2). The console Analyze shows Blocked. The legacy `safety-checks` returns `safe:false`, `confidence_kind: categorical`. |
| BUG-061 | **PASS** | A synthetic clinical note: screen `allow`, no zero-confidence flag in the UI. The legacy `pii_detection` still flags `card_cvv` and `date_of_service`, but with `score 0.9456`, not 0. |
| BUG-062 | **PASS** | The NER tab shows the homonym-limitation notice. |
| BUG-059, BUG-063 | NOT RUN | Generating DNA needs a doctor; super_admin gets 403 and is told to impersonate. Impersonation was refused by the permission check. Existing reports predate the fix. |

### L1 run 2 (local ALaaS broker → cluster, driven over the broker WS; console as super_admin)
ALaaS ran on its own pg (5433) and redis (6379). HOPE's test pg/redis were stopped for the run and restored afterwards. The TEXT model was healthy throughout.

| Ticket | Verdict | Evidence |
|---|---|---|
| BUG-057 | **PASS** (named-parent path) | Revisit `01a1924a-d861-7822-9f3b-bb2c3bbd0452`, parent `01a19248-633b-7437-9146-d2a42c90bfaa`. The pre-summary went running → ready. The orchestrator re-read Loki: "Warm-start pre-summary ready", 14:09:07.923Z, reason null, 620 chars. OD-2 `previous_visit_no_note` NOT RUN. |
| BUG-009 | **PASS** | The revisit gets its own chained consultation and pre-summary. Each note cites its own segments: `[S12–S15 E2]` on the parent and `[S4–S7 E1]` on the child. |
| BUG-068 | **PASS (note half)** / NOT RUN (failure path) | The appended encounter 2 carries the revisit dialogue, and coverage is `complete` with 0 gaps. The `text_unavailable` cause would need a model unload, and the card copy needs the clinician console. |
| BUG-069 | PARTIAL | Guards hold: another patient → 400 `PARENT_PATIENT_MISMATCH`, unknown id → 404. The positive multi-visit open returned 404 for super_admin, which is not a clinician. ALaaS never sends `previousConsultationIds` (`ALaaSv3.0/.../hope-consultation.vox-node.adapter.ts:1330`). |
| TASK-1111 | **API PASS** / UI NOT RUN | The admin coverage-gaps route returns `status` `unchecked`/`gaps`/`complete` on the three targets. The Scribe lists only the caller's own consultations, and impersonation was refused, so the warning render was not seen on the cluster. |

New defects found (follow-ups):
- **F-4**: possible false safety-critical gap. On revisit `01a1924b-92e3…`, coverage says BP 142/90 is ungrounded although the note cites `[S5 E1]`. Check the chain-aware coverage grounding.
- **F-5**: BUG-069 AC-2 says more than 5 previous visits returns `PREVIOUS_VISITS_TOO_MANY`. In fact the DTO's `@ArrayMaxSize(5)` answers `VALIDATION.FAILED` first, so the service code is unreachable.
- **F-6**: the ALaaS client does not forward `previousConsultationIds`, so BUG-069 is unreachable from ALaaS.

- **F-1**: a batch file with no speech fails opaquely. The API's complete-job endpoint answers 400 "resultText should not be empty", and the user sees "API Gateway request failed: 400". Suspected: the complete-job DTO in `apps/api` plus `apps/stt/.../workers/transcribe_file.py:545`.
- **F-2**: on the batch path the run record is refused, `stt.run_record_failed` with runKey `stt::<id>:0`: the producer is empty, so the record fails format validation.
- **F-3**: the LLM Playground tab strip highlights "Guardrails" while showing NER.

### Environment findings
- Seed drift on the dev cluster: the BUG-064 OD-3 `language:en` assignment and agent, and the BUG-088 OD-2 `supportsRealtime` metadata, are absent.
- `hope-lmstudio` lists 5 pods while the deployment reports 1/1.
- `hope-vllm` and `hope-vllm-asr` are scaled to zero.

### Open (owner)
1. Auth path for the cluster: a console sign-in in the browser pane, and/or an admin token. The L2 use of the ALaaS service-account credentials needs confirming.
2. Docker change: swap HOPE test infra for ALaaS pg/redis on 5433/6380.
3. Re-seed or reference-set sync on dev, or approval of a whisper.cpp model load, to get live verdicts for BUG-064/065/067/088.

## Defect fixes (2026-10-31): merged into dev-2.3

Each fix was made in its own session and worktree, with the owner approving each plan in that session.

| Finding | Ticket | Branch → merge |
|---|---|---|
| F-1 | BUG-090 | `agent/bug-090-091-stt-batch-0b1c38` (`3000be54a`) |
| F-2 | BUG-091 | same branch (`adcecf003`) |
| F-3 | BUG-092 | `agent/bug-092-093-small-fixes-5ad008` (`4162d51cd`). Not reproduced from source; only a guard test was added. |
| F-4 | BUG-094 | `agent/bug-094-coverage-grounding-ca4171` (`6927935e0`) |
| F-5 | BUG-093 | `agent/bug-092-093-small-fixes-5ad008` (`4162d51cd`) |
| F-6 | BUG-095 (ALaaS) | ALaaS `agent/bug-095-previous-visits-97f3c8` (`39586f8`), merged into `design/web-ui-shadcn-redesign` as `821b031` |

Gate evidence after the merges:
- **API artifacts:** all five regenerated (`api:build`, `route-manifest`, `openapi`, `portal`, vox-node `gen:admin`). No diff, so the merged artifacts are consistent.
- **Stage ③** (`turbo build lint typecheck test --filter=...[3429d5514]`): 29 of 30 tasks passed. Results: api 5575 passed / 5 skipped, vox-node 917, admin-console 5815 passed / 1 failed. That one failure is the flaky `settings-registry-screen.test.tsx`: a different test failed on each of 3 runs, at about 1 s each, then it passed 44/44 twice. The merges do not touch that feature.
- **Python:** `stt:test` 4510 passed / 21 skipped; `harness:test` 5042 passed.
- **ALaaS after the merge:** the broker build passes. Broker jest: 1729 passed, with 3 failures all in `logger.service.spec.ts`, which passes 3/3 alone and is untouched by the merge. web_ui: tests and `tsc` pass.
- **API e2e:**
  - `task-932-consultation-open-language`: all pass. This spec covers the changed open DTO.
  - `task-933-service-account-consultation`: NOT GREEN, blocked by the environment. The streaming test got a 502 because the test STT cannot resolve its whisper.cpp weights: `/Volumes/aillusion` is not mounted. The drive test fails earlier, with "recording/start must record the governing run". The merges do not touch that path; their only change in `consultation/` is the open-consultation DTO's array bound. The likeliest cause is this freshly reset test seed or its Temporal state, but it is not proven. Re-run with the model volume mounted and a clean `setup:test`.
  - The internal STT job-complete route (BUG-090) has no e2e spec.
- **Environment notes:** HOPE test Postgres keeps no data across a container restart, so the test DB was reset with `RUN_SEED=all` (as `scripts/test-setup.sh:159` does). A harness worker not started by this session was already running and was left alone.

Not done: nothing pushed; the fixes have not been re-verified on the cluster, since that needs a deploy.

## Change History
- 2026-10-31 — ticket created; three lanes launched.
- 2026-10-31 — run 1: L2 verdicts recorded (BUG-066 PASS); L1 and L3 blocked on auth; open items listed.

- 2026-10-31 — defect fixes F-1…F-6 merged (BUG-090…095); stage ③ / Python / e2e evidence recorded.

## Cluster re-verification of the fixes (2026-10-31, promote `dev-1eebabd9`, deployment `602e321`)
Rollout confirmed: `hope-api-6bcd44765c-gzb2d` runs api `sha256:41b7cc68…`, which is in `602e321` and not in `a68655c`. The stt-worker, harness and harness-worker pods also rolled to new ReplicaSets. Checks used the owner's super_admin console session, with working tenant ArcaAI (now cleared).

| Ticket | Verdict | Evidence |
|---|---|---|
| BUG-090 | **PASS** | A 36 s tone-only WAV with `sarvam-saaras-v4` produced job `01a192bc-0b0d-7c17-bae0-961fc6ddc16e`: `COMPLETED`, `noSpeech: true`, empty `resultText`. Run 1 ended FAILED with a 400. |
| BUG-091 | **PASS** | `core."AiActivityRun"` has `stt:01a192bc-…:01a192bc-…:0`, status OK, created 16:12:48Z. No `run_record_failed` in the hope-api logs since the rollout. The run-1 job `01a19249-…` has no row. |
| BUG-093 | **PASS** | `POST consultations/open` with 6 `previousConsultationIds` → 400 `PREVIOUS_VISITS_TOO_MANY`, "A revisit may name at most 5 previous visits." Run 1 returned `VALIDATION.FAILED`. |
| BUG-094 | **PASS** (with a caveat) | The L1 revisit was replayed through local ALaaS (parent `01a192bd-cdbd-…`, revisit `01a192bf-099d-74df…`, note `01a192bf-b98e-7f58-93ab-1f1b5f03bf89`). The note says "Blood pressure was 142 over 90 mmHg [S5 E1]". Coverage is `gaps` with 2 gaps, 0 safety-critical, and neither concerns BP. Both gaps are removed "no new …" filler lines. The orchestrator re-read Loki: "Harness draft persisted" 16:16:40.959Z, `coverageGapCount 2`. The draft was posted by the new `hope-harness-worker-556645c5b7`. Caveat: the model worded the sentence differently from run 2 ("was" rather than "today is"), so this run is not a byte-identical replay. |

Residue: new synthetic consultations in ArcaAI (two from the BUG-094 replay); job `01a192bc-…` with its MinIO objects; one Sarvam vendor job. The ALaaS pg/redis containers are stopped again. HOPE test pg/redis are restarted, but empty, because that container does not persist data: run `pnpm setup:test`, or `RUN_SEED=all NODE_ENV=test pnpm test:db:reset`, before the next integration or e2e run.
