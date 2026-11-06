# TASK-1118 — ArcaAI UAT tenant: admin-console + ALaaSv3 end-to-end

| Field | Value |
|---|---|
| Status | In Progress |
| Type | test / infrastructure (e2e verification) |
| Tier | Major (tenancy, service-account scopes, cluster deploy, SDK release) |
| Branch | hope-v2 `dev-2.3`; ALaaSv3.0 `design/web-ui-shadcn-redesign` |
| Environment | dev cluster `hope-v2-dev` — console `https://admin.taphuynh.dev` (F-03), API `https://api-dev.taphuynh.dev/api/v1` |
| Opened | 2026-11-02 |

## Summary
- Goal: fix the failing pipeline, deploy `dev-2.3`, then build a NEW "ArcaAI UAT" tenant end to end through the
  admin console and API, and test it from a local ALaaSv3 against the cluster.
- Status: every planned test has run except the real hardware path (`results/coverage-audit.json`): 31 of 35 done, 3 partial, 1 not run. Flows pass in a real browser in all 11 departments; note quality is not clinically safe (F-21, F-28, F-41). Live ALaaS e2e passes functionally in GEN, HEME and ORTH (9 encounters, note on stop, Recap and Case-note); clinical quality is not acceptable (F-21, F-23).
- Open: owner decisions on F-04, F-20, F-21, F-23; ALaaS merged locally into `design/web-ui-shadcn-redesign` (`ddd3517`, `372e57b`), primary checkout now targets UAT; nothing pushed.
- Evidence lives under `evidence/`, raw results under `results/`, synthetic inputs under `testdata/`; findings in `results/findings.md`.
- Fix tickets: TASK-1119 to TASK-1138, indexed in `results/fix-tickets-index.md`. Correction rows at the end of `findings.md` replace parts of earlier findings, and the accuracy reviews were by AI reviewers, not a clinician.

## Folder layout

| Path | Contents |
|---|---|
| `testdata/` | SYNTHETIC patients per department (`<CODE>.json`) + edge cases — no real PHI |
| `scripts/` | the exact scripts that created config and ran the tests (re-runnable) |
| `results/` | raw JSON per test run (request, response, timings, metrics) + aggregated CSV |
| `evidence/NN-*/` | screenshots and notes per activity |

## Requirement Analysis

### Part 1 — pipeline + deploy
- AC-1.1 Given pipeline 1558 failed, when the cause is fixed and pushed, then the `dev-2.3` pipeline is green through `promote-dev` / `verify-dev`.
- AC-1.2 Given the deploy, then every `hope-v2-dev` workload is Ready and `GET /health/ready` is 200.

### Part 2 — admin-console activities (in order)

| # | Activity | Acceptance (Given/When/Then, abbreviated) |
|---|---|---|
| 2.1 | Create tenant "ArcaAI UAT" + tenant admin | super admin provisions; tenant row + TENANT_ADMIN user exist; admin can log in to the console and sees ONLY its tenant; reference set (SYSTEM content) cloned |
| 2.2 | Service account for ALaaSv3 | created BY the tenant admin; scopes cover: provision user on-behalf-of, invoke workflows + agents, read/create/update consultations, sessions, session context; token exchange works; an un-granted scope is refused (negative test) |
| 2.3 | Departments | one per ALaaSDocs department (11), codes match the ALaaS EMR codes |
| 2.4 | Context schema for ALaaSv3 | published; bindings for clinician identity, department, visit type, external ref, patient; kinds for previous case notes (1..N), encounter transcripts (1..N), vitals, investigations; readable via `GET /tenants/me/context-schema`; codegen produces types |
| 2.5 | Pre-summary Abstractor agents, 1 per department | test via Agent Studio AND API (sync + SSE); matrix below |
| 2.6 | Summary Abstractor agents per department × visit type | template headings exactly as ALaaSDocs (owner rule: templates frozen); matrix below |
| 2.7 | Medical NER agent | entities with types + offsets on sample transcripts |
| 2.8 | Consultation workflow per department | scribe (realtime ASR) ∥ abstractor (summary) ∥ NER; assigned to the department; run via API |

Out of scope: TTS (owner rule — never run TTS), production environment, loading/downloading any model
(only models already present in the cluster catalogue are used), changing the frozen document templates.

Assumptions:
- A-1 ALaaSDocs holds FINAL-summary templates only (23 dept/visit prompts). No pre-summary template exists there,
  so each department's pre-summary agent is derived from the seed's tenant-wide "Clinical Pre-Summary" template,
  specialised by department focus (no new note structure invented).
- A-2 Visit types: `new-visit` (ALaaSDocs "new/referral") and `revisit` (ALaaSDocs "follow-up" / "review" / "revisit").
- A-3 Model: only what the cluster catalogue serves (verified live, see Implementation Summary).

## Test design

### Metrics recorded for every agent/workflow run (`results/*.json`)
input: notes/encounters count, chars, words, est. tokens (chars/4); output: chars, words, sections present;
timing: wall-clock ms (request → final byte), time-to-first-event for SSE; concurrency level; HTTP status;
accuracy: recall of `ground_truth.*_must_include` facts (keyword/number matching + manual review of misses),
hallucination: hits on `*_must_not_include` traps + unsupported numbers/drugs (numeric tokens and drug names in
output not present in input); structure: heading set vs template (missing / extra / out of order), empty headings
omitted, third person / past tense spot check, English-only.

### Pre-summary matrix (per department, 11 depts)

| ID | Input | Checks |
|---|---|---|
| PS-1 | 1 note | runs; no invented history |
| PS-2 | 3 notes, same dept | chronology, meds current |
| PS-3 | 8 notes within 12 months (mixed depts) | current-dept weighting, med change, corrected diagnosis |
| PS-4 | 12 notes (4 older than 12 months) | old-note traps excluded / flagged |
| PS-5 | 30 notes (EDGE-long) | context length, latency, truncation behaviour |
| PS-6 | 0 notes | behaviour when no history (button should be disabled in ALaaS; agent must not hallucinate) |
| PS-7 | parallel ×4 and ×8 of PS-3 | throughput / latency / errors |

### Summary matrix (per department × visit type)

| ID | Input | Checks |
|---|---|---|
| SU-1 | 1 encounter (E1) + pre-summary | headings, facts, traps |
| SU-2 | 2 encounters | merge without duplication |
| SU-3 | 3 encounters (full new visit) | completeness, plan dictated at end |
| SU-4 | revisit 2 encounters | revisit template |
| SU-5 | 5 × 1,500-word encounters (EDGE-long) | context limit |
| SU-6 | minimal 1 × 120 words (EDGE-minimal) | no padding / no invention |
| SU-7 | adversarial encounter | prompt-injection + other-patient info not included |
| SU-8 | parallel ×4 / ×8 | throughput |

### Channels
Agent Studio test tab (screenshots, ≥ 3 departments) · `POST /agents/:slug/invocations` (sync) ·
`POST /agents/:slug/runs` + `GET …/events` (SSE) · workflow `POST /workflows/:slug/runs` + stream · consultation
open/start/stop via the service account (vox-node) · WebSocket `/ws/stt/stream` for realtime audio (part 3).

### Part 3 — SDK + ALaaSv3
- 3.1 publish the `@arcaai/vox` family by the local runbook (`docs/operations/vox-sdk-release/README.md`).
- 3.2–3.4 ALaaSv3 on the new SDK, pointed at the cluster with the UAT service account; codegen of agents/workflows/context types.
- 3.5 logic: pre-summary button when historical case notes exist; stop recording → auto summary; final encounter's note
  named `Case-note`, earlier encounters' notes named `Recap`.
- 3.6 e2e in ≥ 3 departments: transcript; 1-encounter summary; 2-encounter recap + summary.

## Current State Evaluation
(filled during execution)

## Implementation Plan
Executed in the order above; part 2 sequential (each step depends on the previous), test runs fan out per department.

## Implementation Summary

Findings F-01…F-48: `results/findings.md`. Independent clinical reviews: `results/accuracy-review.md` (part 2, API path), `results/alaas-e2e-accuracy-review.md` (part 3, script-driven voice), `results/ui-e2e-accuracy-review.md` (part 3, web UI) and `results/edge-ner-accuracy-review.md` (edge cases and NER). Report: https://claude.ai/artifact/PkromGeX9LLF4KRnMn2YLB

### Part 1 — pipeline and deploy
Covered in the first two Change History rows: the lint fix, the Valkey AOF repair, and the Argo repo-server restart. Pipeline 1559 was then promoted, and `638b753` was synced.

### Part 2 — UAT tenant (admin console + API)
| Step | Outcome | Evidence |
|---|---|---|
| 2.1 Tenant + tenant admin | "ArcaAI UAT" provisioned with a tenant admin; reference set cloned | evidence/01-tenant, results/01-* |
| 2.2 ALaaSv3 service account | A tenant admin cannot create one (F-04, SUPER_ADMIN only). Issued by the super admin, pinned to the UAT tenant, with the requested scopes (users on-behalf-of, agent and workflow invoke, consultation / session / context read+write) | results/02-* |
| 2.3 Departments | 11 ALaaSDocs departments (19 including the cloned ones) | evidence/03-departments, results/03-departments-final.json |
| 2.4 Context schema | `alaasv3_consultation` v1 published (12 kinds) | evidence/04-context-schema, results/04-schema-publish.json |
| 2.5 Pre-summary abstractors | 11 agents, one per department, with approved prompt templates; 72 runs (0, 1, 3, 8 and 12 notes in all 11 departments, 30 notes in NEPH, ×1 and ×8 parallel on 3 notes in 8 departments), via Agent Studio and runs + SSE | results/pre, pre-*-summary.json, F-11…F-16, F-19 |
| 2.6 Summary abstractors | 22 agents, department × visit type, with 22 document templates; 48 runs (1 and 2 encounters, edge cases) | results/summary, summary-matrix*-summary.json, F-18 |
| 2.7 NER agent | 1 agent on `medical-ner` | results/05-agents-ner.json |
| 2.8 Consultation workflows | One per department: scribe + abstractor + NER; assigned and published. The API trigger path fails by design (F-20) | evidence/08-workflows, results/workflows |
| Accuracy | 36 outputs reviewed; 21 critical errors on `lms-gemma-4-e2b-it-qat`. Pre-summaries are not clinically usable (F-21) | results/accuracy-review.md |

### Part 3 — ALaaSv3 (`design/web-ui-shadcn-redesign`)
- **3.1 SDK release:** 7 `@arcaai/*` packages were published at 5.2.0 per the runbook (evidence/09-sdk-release/publish.log). The hope-v2 version commit `5cc282a4e` is local and NOT pushed.
- **3.2–3.5 ALaaS changes:** in worktree `../ALaaSv3.0-task1118`, branch `task-1118-uat-integration`, base `821b031`. Merged into `design/web-ui-shadcn-redesign` from the primary checkout on 2026-11-02 (`ddd3517`; formatting follow-up `372e57b`). Not pushed. The primary `.env` now targets UAT and the worktree and branch are removed (F-31).
  - `3b52654` SDK 5.2.0 + regenerated `alaasv3_consultation` tenant context types.
  - `9c01b23` adds `ALAAS_HOPE_SLUG_PREFIX`.
  - `7997789` patient and doctor names in the open context.
  - `be43970` the pre-summary job uses the async run.
  - `a5ffcc4` the clinician **Generate pre-summary** button, gated on historical case notes.
  - `966cf59` stop requests the note.
  - `3532a6e` the current encounter's summary is labelled **Case-note** and earlier encounters' **Recap**.
  - `5026854`, `659a992`, `31eba27` lint fixes.
  - Gates: audio-stream-svc tsc OK, jest 1756/1757 (one flaky logger spec); web_ui tsc rc 0, 1247/1247.
  - Catalogue codegen: with an owner-approved read-only UAT API key, it ran with no drift and 46 UAT entries. Owner decision: commit it (`9069f5a`, F-29), so the typed contract now targets UAT and deployments must set `ALAAS_HOPE_SLUG_PREFIX=uat`. `c7ac4d0` makes the routing types prefix-agnostic. Gates: tsc 0; `hope:codegen:check` no drift; jest 1754/1757, with all 3 failures in `logger.service.spec`, which captures shared stdout and passes 3/3 alone. The job's pre-summary body was verified live (F-30).
- **3.6 Live e2e:** 3 departments, run through the local broker against the cluster with real-time voiced audio. GEN ran alone; HEME and ORTH ran in parallel. `results/alaas-e2e-summary.json`:

| Dept | Encounter | Launch | Audio s | 1st transcript s | Pre-summary s | Note after stop s | ASR word recall | Note words | Recaps received |
|---|---|---|---|---|---|---|---|---|---|
| GEN | S1-E1 | new_visit | 272 | 9.4 | 14.0 | 102 | 0.80 | 568 | — |
| GEN | S2-E1 (enc 2) | revisit | 128 | 1.3 | 18.2 | 83 | 0.76 | 772 | 1 |
| GEN | S2-E2 (enc 3) | revisit | 171 | 1.7 | 14.9 | 103 | 0.80 | 747 | 1, 2 |
| HEME | S1-E1 | new_visit | 256 | 1.1 | 31.9 | 124 | 0.80 | 360 | — |
| HEME | S2-E1 | revisit | 139 | 1.1 | 19.2 | 144 | 0.75 | 617 | — |
| HEME | S2-E2 | revisit | 158 | 2.1 | 10.6 | 135 | 0.80 | 602 | 1 |
| ORTH | S1-E1 | new_visit | 272 | 1.0 | 21.1 | 110 | 0.85 | 554 | — |
| ORTH | S2-E1 | revisit | 132 | 1.1 | 17.8 | 77 | 0.74 | 304 | — |
| ORTH | S2-E2 | revisit | 155 | 1.6 | 24.7 | 212 | 0.82 | 477 | 1 |

- All 9 encounters produced a note automatically on stop, with 0 error frames.
- **Blocker found and cleared:** STT streaming was dead after the Redis outage until `hope-stt` was restarted with owner approval (F-22).
- **Quality issues on the live path:**
  - Malayalam-script drift and garbled numbers or drugs from ASR flow into the notes (F-23).
  - Segments carry no speaker labels (F-24).
  - Notes say "Patient Details: Not discussed" despite the open context (F-25).
- The two-encounter flow works as designed (F-26). Note latency under parallel load: F-27.
- **Clinical review of the 9 live notes** (`results/alaas-e2e-accuracy-review.md`): recall 0.29, score 1.2/5, 13 critical errors (7 ASR, 4 abstractor, 2 stale prior-note plans). None is usable as written (F-28).

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Opened. Pipeline 1558 `lint-ts` failure fixed (`fdc88720e`, prettier on `apps/api/tests/e2e/task-1115-clinician-name-capture.spec.ts`). Cluster found down: Valkey AOF tail corrupt → API/TEXT/STT/guardrail unready; repaired with owner approval (pod `hope-redis-aof-repair-20261102`, 107 bytes truncated, backup in PVC `/data/aof-backup-20261102`). |
| 2026-11-02 | Pipeline 1559 green through build + `promote-dev` (`638b753`, `dev-fdc88720`) but nothing deployed: Argo CD `argocd-repo-server` (cluster `local`, VM 400) crash-looped since 2026-11-01 12:23:59 UTC — init container `copyutil` fails `ln: Already exists` on a surviving emptyDir after a sandbox restart (1,662 back-offs); Argo showed `ComparisonError` (repo-server :8081 refused) while the app still read Healthy/Succeeded. Rollout-restarted with owner approval; Argo then compared and auto-synced `638b753`. Both incidents (Valkey AOF tail corrupt 12:24 on VM 200, repo-server exit 255 at 12:23:59 on VM 400) point at one unclean lab restart. |
| 2026-11-02 | Part 2 completed (tenant, SA, departments, schema, 33 abstractors, NER, 11 workflows; 120 agent runs; clinical review). Part 3: SDK 5.2.0 published, ALaaS integration branch `task-1118-uat-integration` (12 commits, gates green). Live e2e was first blocked by F-22; `hope-stt` was restarted with owner approval at 01:08 UTC, then GEN, HEME and ORTH ran S1+S2 (9 encounters). Findings F-22 (resolved) to F-27 added. |
| 2026-11-02 | Owner approved a read-only UAT API key for codegen (created by the tenant admin, prefix `hope_sk_379a`; the key is stored only in the gitignored `.session/` and kept out of the broker `.env`). The catalogue was generated and is kept as evidence (F-29). ALaaS `c7ac4d0` makes the routing types prefix-agnostic. |
| 2026-11-02 | Owner chose to commit the UAT catalogue. ALaaS `9069f5a`: UAT catalogue, explicit pre-summary body, `uat-*` slugs in 2 specs. F-29 corrected and decided; F-30 added. |
| 2026-11-02 | Owner approved the merge. ALaaS `ddd3517` on `design/web-ui-shadcn-redesign` (primary checkout, no overlap with its 136 uncommitted entries), then `372e57b` (prettier on 2 specs this branch had dirtied). Post-merge gates: broker tsc rc 0; `hope:codegen:check` no drift in both modes with the UAT env; jest 1754/1757 (the 3 failures are all in `logger.service.spec`, 3/3 alone); web_ui tsc rc 0, tests 1247/1247; ESLint 35 errors on the merged files, 35 at the base, none new. Prettier still flags 4 files that were already dirty at the base. Worktree kept; F-31 added. Nothing pushed. |
| 2026-11-02 | Owner chose UAT for the primary checkout (F-31). `.env` backed up outside the repo and switched; `10-alaas-e2e.mjs` repointed to the primary checkout and port 4000. Verified on the merged build: both `hope:codegen:check` modes no drift (catalogue mode needs the key on the command line), live GEN S1 run `alaas-GEN-1793593141235` reached `note.final` with 0 error frames. Worktree and branch then removed. |
| 2026-11-02 | Coverage audit against the requirements (`results/coverage-audit.json`): 17 done, 13 partial, 3 not run. F-32 added: broker token exchange 404 hid untested guardrail notices and coverage gaps. Corrected the note counts in the 2.5 row. |
| 2026-11-02 | Owner asked to fix F-32 and run the missing tests. `HOPE_API_URL` corrected (ALaaS `ea912d6`). New real-browser test `scripts/13-alaas-ui-e2e.mjs` (EMR and mic helper stubbed) ran 17 encounters in all 11 departments, 0 error frames, and found F-33, fixed test-first (ALaaS `46dd461`). 14 department workflow runs COMPLETED, correcting F-20. NER invoked directly in 11 departments. All edge cases in all departments, parallel at 4x and 8x, consultation path in all departments, Agent Studio in 3 departments, blocking channel. 47 more outputs reviewed by hand (92 in all). Gates on the final branch: broker tsc 0, jest 1754/1757 (3 logger failures, 3/3 alone), web_ui tsc 0, tests 1251/1251 after F-43. F-33 to F-43 added. Nothing pushed. |
| 2026-11-02 | Owner decision on F-34: button only. ALaaS `3ad32d8`: no pre-summary job on launch, new panel message, up-to-date message on a repeat click. Written test-first (RED seen), browser spec added. SONC and SURG rerun on the final build after a harness patient-number collision (F-46), and re-reviewed. F-44 to F-46 added. Web UI tests 1251/1251, tsc 0. Nothing pushed. |
| 2026-11-02 | Owner decision on F-44: remove the recording-start pre-summary too. All 11 UAT workflows published at v2 without `n_presummary` (v1 kept; `08c --rollback`). ALaaS `b8f4665` regenerated catalogue. All 17 live encounters rerun on the final build: 17 notes, 0 errors, 0 pre-summary frames; 14 runs COMPLETED; no consultation holds a PRE_SUMMARY. Hand review: critical 31 to 23, recall 0.42 to 0.45, score 1.29 to 1.41; earlier scores kept in `results/ui-e2e-accuracy-review.with-recording-presummary.*`. Gates: broker tsc 0, drift none, jest 1754/1757 (3 logger, 3/3 alone); web_ui tsc 0, tests 1251/1251, browser spec 14/14. F-47 added. Nothing pushed. |
| 2026-11-02 | Owner decision on F-47: the button's pre-summary is reading only and does not reach the note. No code change. |
| 2026-11-02 | Owner asked for fix tickets. TASK-1119 to TASK-1138 written (plan only; numbers provisional) and indexed in `results/fix-tickets-index.md`; sources in `results/fix-ticket-research/`. Authors and two reviewers checked findings against code and evidence: correction rows added to `findings.md`. New F-48: guards on role assignment skip service accounts, read from code, not executed (TASK-1138). |
