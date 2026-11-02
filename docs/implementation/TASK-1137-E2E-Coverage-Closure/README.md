# TASK-1137 — E2E coverage closure: real helper, real EMR, Sign to EMR, hand review, re-test matrix

| Field | Value |
|---|---|
| Status | Pending (draft) |
| Type | verification (docs plus one test-script change; no product code) |
| Tier | Major by rule: the PHI and secrets risk flag applies because the real EMR holds patient data and needs credentials. The work itself is running and recording tests |
| Priority | P2. Nothing is broken by this ticket; it closes what TASK-1118 could not test and re-proves each fix. The Sign to EMR part (AC-3) is the only path that closes a consultation and is still unproven |
| Repos | hope-v2 `dev-2.3` (script `docs/implementation/TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/13-alaas-ui-e2e.mjs`, evidence). ALaaSv3.0 `design/web-ui-shadcn-redesign`: read-only here |
| Source | TASK-1118 findings F-42, F-37 (path verification only); coverage rows 3.8, 3.6b, 2.9b |
| Related | TASK-1128 (Sign to EMR and consultation status), TASK-1136 (F-45 harness wait), TASK-1068 (ALaaS Sign to EMR scenario, Review), TASK-1118 (source), TASK-1119 to TASK-1135 (fixes this ticket re-tests) |
| Depends on | TASK-1128 for AC-3 part (c) only (what status Sign to EMR must leave). AC-1, AC-2, AC-4, AC-6 can run now as a baseline. AC-5 and the matrix wait for each fix ticket |

## Summary
TASK-1118 ran the ALaaS web UI in a real browser with the hospital EMR and the local microphone helper stubbed, and never ran Sign to EMR. Hand review covered 109 outputs, not every run. This ticket lists what the owner must provide, what to run on a workstation with the helper and EMR access, how to finish the hand review, and which script re-proves which finding when its fix lands.
One finding text is partly wrong: lab facts are N/A in the UI path because the web client never sends investigations, not only because the stub omits them (see F-42 below).
Status: nothing run. Next step: owner provides the prerequisites and answers OD-1 to OD-3.

## Findings covered
| ID | Severity | Text (as recorded in TASK-1118) | Evidence |
|---|---|---|---|
| F-42 | Low (test limit) | The test stubs the hospital EMR and the local microphone helper, because neither exists on this machine. It sends vitals and notes but no investigations, so lab facts are mostly marked N/A in the live review. | `scripts/13-alaas-ui-e2e.mjs` |
| F-37 (path verification only) | Medium (integration) | After the review gate was approved through the run API, the workflow reached COMPLETED but all 17 consultations stayed PENDING_REVIEW. Sign to EMR was not tested, so the path that closes a consultation is unverified. The fix is TASK-1128; this ticket only verifies the Sign to EMR path. | `results/14-workflow-runs.json` |
| Row 3.8 | Not run | Real microphone helper, hospital EMR and Sign to EMR. Result: "Not available on this machine". Gap: "Needs a workstation with the helper and EMR access". | `results/coverage-audit.json` |
| Row 3.6b | Done, with gap | The same flows in the ALaaS web UI: real browser, broker, HOPE, ASR and model. Gap: "Hospital EMR and microphone helper are stubbed (F-42)". | same |
| Row 2.9b | Partial | Accuracy and hallucination: "109 outputs reviewed by hand, covering every test type". Gap: "Other runs of the same types have keyword checks only, which are unreliable". | same; `results/accuracy-review.md:21` |

**Evidence contradicts the F-42 wording.** `apps/web_ui/hooks/useClinicalLogic.js:2032-2035` says the investigations kind "is NOT sent: the EMR payload this screen receives carries no lab results", and that `buildOpen` accepts `investigations: { results }` for when it does. So on a real EMR the UI path will also carry no labs unless the EMR payload changes and the client forwards them. The script-driven path does send them (`scripts/10-alaas-e2e.mjs:30`; the broker accepts them, `protocol.ts:204-226`). The test data has labs (`testdata/GEN.json` key `investigations`). Unverified: whether the real EMR payload contains labs at all.

## Requirement Analysis
Acceptance criteria. Each ends with the evidence to record. Real-EMR evidence must hold no patient data: store field names, counts and statuses, never values.
- **AC-1 (real helper, no EMR).** Given the real `mmr_agent` running and a microphone source playing the voiced test WAV, When `13-alaas-ui-e2e.mjs` runs with the helper stub removed (EMR still stubbed), Then the helper's audio WebSocket feeds the broker, a transcript appears, a note arrives, 0 `error` frames. Record: frames file, helper log, transcript fidelity against the stub run for the same department. Proposed pass: fidelity no lower than the stub run minus 0.05 (OD-2).
- **AC-2 (real EMR payload).** Given a real EMR host page and a designated test patient, When the consultation opens, Then patient, consultant, previous notes and vitals load from the real payload and `isNewVisit` is right. Record: the list of top-level payload fields, how many previous notes, whether any lab results are present, and the difference from the stub's shape (`13-alaas-ui-e2e.mjs:34-39`).
- **AC-3 (Sign to EMR).** Given a note in review for a test patient inside the EMR host window, When the clinician clicks Sign to EMR, Then: (a) the note text is in the EMR record; (b) the broker's finish outcome says `finished`, `updated`, `approved` and `closed` true (`hope-consultation-finish.service.ts:121-127`); (c) the HOPE consultation status is the one TASK-1128 describes (its draft: approve signs, close then closes; before the click lifecycle `STOPPED` with `NOTE_READY` and no `ATTEST` WORM row, after it signed and closed with the row present), read through the API after the click; (d) a second click is safe and reports done (`:28-34`, the 409 re-read rule); (e) with an open guardrail hold the click is refused with the hold message (`:135-139`), if a hold can be produced.
- **AC-4 (stub parity).** Given AC-1 and AC-2 pass, When GEN, HEME and ORTH (the departments that also ran two encounters) run once more with real helper and real EMR, Then 0 error frames and the note arrives after Stop within the range of the stub runs (`noteAfterStopS` in `results/ui-e2e/*.json`).
- **AC-5 (hand review closure).** Given the run types below, When a reviewer scores a sample with the same method as `results/ui-e2e-accuracy-review.md` (recall 1 / 0.5 / 0 per must-include fact, CRITICAL or MINOR, cause a to d, N/A rule, score 1 to 5), Then every type has hand-scored outputs and the keyword score is not used as a measure. Proposed sample: at least 3 outputs per type, spread over 3 departments (OD-3).
- **AC-6 (labs, F-42).** Given investigations are not sent by the web client, When lab facts are reviewed, Then lab recall is reported only for the script-driven path, and the UI path lists labs as "not supplied" with the reason. If the owner wants labs on the UI path (OD-1), that is a new feature ticket, not this one.
- **AC-7 (harness).** Given a UI run, When the note has not arrived, Then `13-alaas-ui-e2e.mjs` records whether the broker is still inside its wait or has given a verdict (F-45: the 480 s timer at `:158` ends before the broker's 540 s ceiling), and logs a connectivity probe every 30 s next to the run.

**Out of scope:** fixing any defect found (each becomes a finding and a ticket); changing the EMR; accuracy fixes (TASK-1119 to 1125); the Sign to EMR status rule itself (TASK-1128); real patient data in the hub.

**Prerequisites the owner must provide (plain list).**
1. A workstation with the ALaaS audio helper (`mmr_agent`, Windows build) installed and running, and a microphone. A virtual microphone that plays the test WAV is acceptable for AC-1 and AC-4.
2. Access to the hospital EMR (a test or training instance if one exists) with a clinician login, and an EMR page that embeds the ALaaS window. TASK-1068 recorded that Sign to EMR is silent outside an EMR host window (`TASK-1068-ALaaS-Redesign-E2E-Fixes/README.md:28,44`).
3. Test patients in that EMR whose records are designated for testing, with no real patient identity, matching the synthetic data in `testdata/`. If only real patients exist, stop and ask: this ticket does not cover it.
4. The credentials the web build and helper need, supplied by the owner on the workstation and never written into the hub or evidence. Names only: `VITE_EMR_BEARER_TOKEN`, `VITE_AUDIO_AGENT_USERNAME`, `VITE_AUDIO_AGENT_PASSWORD`, `VITE_AUDIO_AGENT_BASE_URL`, `AUDIO_AGENT_SECRET_KEY`, `ADMIN_PASSWORD`. TASK-1090 (on hold) plans to change how the EMR token is supplied; this ticket uses the current build.
5. The local ALaaS stack on that workstation pointed at the UAT tenant: broker on port 4000, web UI on 5173, `alaas-uat-pg` (5434), `alaas-uat-redis` (6381) (from F-31 decided).
6. Owner approval to use the dev cluster for the runs; no model load or unload.
7. A named reviewer for AC-5, ideally a clinician; the files read do not say who scored the earlier 109.

**Open questions**
- **OD-1 (owner).** Should the UI path send investigations? Recommended: decide after AC-2 shows whether the real payload has labs. If it does not, labs stay out of the UI path and AC-6 stands as written. If the owner wants them, open a feature ticket in ALaaS (client forward plus EMR payload).
- **OD-2 (owner).** The AC-1 fidelity tolerance of 0.05 is my proposal. If stricter, a physical room microphone will fail it; use the virtual source for the gate and a physical microphone only as an observation.
- **OD-3 (owner).** Sample size for AC-5: 3 per type is my proposal, small but enough to expose a type-wide defect. Full review of 208 result files is not affordable by hand; if the owner wants it, say so and the cost is days, not hours.
- **Lane question:** can the real helper run on macOS with a virtual microphone? The README says Windows is the build target and filters `GET /list_mics` by the Windows driver name by default (`apps/mmr_agent/README.md`, Configuration). Unverified; if it cannot, AC-1 moves to the Windows workstation.

## Current State Evaluation
**What the UI test stubs (`13-alaas-ui-e2e.mjs`).** The EMR routes `**/__emr/**` and `**/api/v1/patient/context/**` return one synthetic encounter (`:41`, `:50`); the helper routes and WebSocket `**/__audioagent/**` are replaced and the test pushes the WAV frames itself (`:40-49`, `:140-143`). It sends vitals and previous notes only (`:34-39`). Stop is clicked, then the test waits 8 minutes for the review phase (`:158`). It never clicks Sign to EMR.

**What a real run adds.** The helper's own capture, resampling and WebSocket chunking; the EMR payload shape and timing; the EMR-host embedding that Sign to EMR needs; the sign path `summaries.update` then `summaries.approve` then `consultations.close` (`hope-consultation-finish.service.ts:1-41`).

**Sign to EMR versus the workflow gate.** TASK-1118 approved the review gate through the run API (`scripts/14-workflow-runs.mjs --approve`) and the consultations stayed PENDING_REVIEW (F-37). The ALaaS finish service closes the consultation by a different route (approve then close). TASK-1128's draft concludes F-37 is by design: deciding the review node releases the graph and writes nothing on the consultation, and only `POST /consultations/:id/approve` (what Sign to EMR calls) signs. AC-3(c) therefore checks that expectation on the cluster, and still waits for 1128 to be accepted.

**Hand review coverage (counts from `results/*.json`, not re-derived).** Reviewed: `accuracy-review.json` 36 (PS-3 x11, SU-3 x11, SU-4 x11, one each of SU-5 long, SU-6 minimal, SU-7 adversarial); `edge-ner-accuracy-review.json` 30 (SU-7 x10, SU-6 x10, PS-5 x3, SU-5 x3, two each of consultation-path cases cpC, cpD); `alaas-e2e-accuracy-review.json` 9; `ui-e2e-accuracy-review.json` 17, plus the 17 earlier ones (`...with-recording-presummary.json`). Total 109, as in the audit. Result files without a hand score: `results/pre` has 108 files and `results/summary` has 100. The groups with no hand score in the lists above are PS-1, PS-2, PS-4, PS-6, the PS-5 runs beyond 3, SU-1, SU-2, SU-5 to SU-7 beyond those named, and every parallel group (`PS-2-par*`, `PS-3-par4/par8`, `SU-2-par4/par8`, `PS-4-par0-blocking-long`). The mapping of case ids to note counts is not restated here (unverified); read the case table in `accuracy-review.md` first. The keyword matcher disagrees with the hand score in both directions (`accuracy-review.md:21`).

**What existing tickets did.** TASK-1068 ran a Sign to EMR scenario and recorded PASS only inside an EMR-host iframe (`README.md:28`) and a silent failure outside one (`:44`). TASK-1118 made the EMR and helper stubs and the 17-encounter run. No ticket has run the real helper with the UAT tenant.

## Best Practice
No research source in R3 changes this ticket's plan except one [P] (inference, not a source claim). R3 topic 5 says the parent entity status should be derived from, or written with, the workflow's terminal outcome, and a reconciler should repair drift. That belongs to TASK-1128; here it only shapes AC-3(c): read the status from the API, do not infer it from the screen. R3 topic 4 (visible degraded state) supports AC-7 only loosely. Research on testing against real EMR integrations was not collected; I did not invent any.

## Implementation Plan
**Test list.** This ticket produces evidence, not unit tests. One script change has a test-like check.
| AC | How it is proven | Where the evidence goes |
|---|---|---|
| AC-1, AC-2, AC-4 | `13-alaas-ui-e2e.mjs` with a flag to skip the helper stub (`--real-helper`) and one to skip the EMR stub (`--real-emr`); run per department | `evidence/13-ui-e2e/<runTag>/`, `results/ui-e2e/<runTag>.json` |
| AC-3 | Manual click inside the EMR host, then `scripts/14-workflow-runs.mjs` style read of the consultation (status, workflow run state) via the service-account API; broker log lines for the finish outcome | new `results/sign-to-emr/<date>.json` (statuses and flags only) |
| AC-5 | Reviewer scores a sample; new rows appended with the same columns as `ui-e2e-accuracy-review.json` | `results/hand-review-closure.md` and `.json` |
| AC-6 | Section in the AC-5 report | same |
| AC-7 | Dry run of the harness against a paused broker proxy (see TASK-1136); the report must show "broker still waiting" at 480 s | `results/_ui-*.log` |

**Test-impact map.** Only `scripts/13-alaas-ui-e2e.mjs` changes (flags, wait logic, probe). Grep before editing: `maxSeconds`, `8 * 60_000`, `installStubs`. Other TASK-1118 scripts are read-only. `results/coverage-audit.json` rows 3.8, 3.6b, 2.9b are updated at close, not before.

**File order.** (1) Harness flags and wait logic. (2) Baseline runs AC-1, AC-2 (no dependency). (3) AC-3 once TASK-1128 is decided. (4) AC-5 sample after the fix tickets land, so reviewed notes are from the fixed build; a baseline sample of the unreviewed types can be scored now. (5) Update the audit rows and the TASK-1118 README change history.

**Stage-3 gates.** No product code. Gates: the script lints as Node (`node --check`); every run's output is pasted; a run that could not execute is marked NOT RUN with the reason. PHI check before commit: grep the evidence folder for the test patients' real names and ids from the owner (never stored in the hub).

**Parallel lanes.** One lane owns `13-alaas-ui-e2e.mjs` and new `results/` files for this ticket. Conflicts: TASK-1128 AC-6 edits `14-workflow-runs.mjs` (re-read the consultation after the decision) and says TASK-1137 owns it if it edits first; whichever lands first, the other rebases. TASK-1136 also wants the UI script's wait logic (its re-verify step uses it); do (1) once, here, and let 1136 consume it. No ALaaS files are written.
**Model tier.** Harness edit: `sonnet`, low. Running scripts and collecting evidence: `haiku` or `sonnet`, low. The hand scoring in AC-5 is the stage whose verdict the owner will act on: `opus`, high, with a clinician reviewer if OD allows. No cluster model load by any agent.
**Rollback.** Revert the script change; evidence files are additive.

**Re-test matrix.** After a fix ticket lands, re-run its script on the cluster and compare to the stated baseline. All scripts are in `docs/implementation/TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/`; hand review by AC-5 method where noted. Mapping of findings to tickets is from the batch table; script choice is mine from each script's header and what it saves.
| Finding(s) | Ticket | Re-verify by | Pass signal |
|---|---|---|---|
| F-01, F-02, F-03, F-05, F-07, F-08 | 1134 | console by hand with screenshots (as `evidence/01-tenant`); `03-departments.mjs` for the PATCH (F-05) | no "No results" while loading; Description kept; PATCH works with If-Match |
| F-04, F-40 | 1135 | `verify-admin.mjs` (tenant-admin create attempt), `verify-sa.mjs` (scope probe) | tenant admin can create within the allowed scopes, per TASK-1135 OD-1; no new `n_presummary` scope is granted (TASK-1135's recommendation), and the broker no longer logs the 403 as a WARN |
| F-06, F-25 (demographics) | 1120 | `06-abstractor-tests.mts` direct; `10-alaas-e2e.mjs` notes | demographics not "Unknown"; note does not open with "Not discussed" |
| F-17(a), F-17(b) | 1127 | `07-consultation-path.mjs` (compare `GEN-cp-smoke4` vs `GEN-cp-smoke6`) | stop before start gives the typed 409 with a usable next step; `transcription` is refused with the typed 400 and the note comes from the `TRANSCRIPT` context item |
| F-17(c), F-25 (vitals) | 1119 | `07-consultation-path.mjs`, `10-alaas-e2e.mjs` | today's vitals are not labelled "Earlier record" |
| F-48 | 1138 | `verify-sa.mjs` plus a new negative case (owner approval: it writes if the fix is missing) | a service account cannot assign SUPER_ADMIN; assigning DOCTOR in its own tenant still works |
| F-21, F-28, F-41, F-39 | 1119, 1121, 1122 | `06-abstractor-tests.mts`, `13-alaas-ui-e2e.mjs`, AC-5 method | baseline: recall 0.45, score 1.41, 23 critical in 14 of 17; threshold set by TASK-1122 |
| F-23, F-24 | 1124, 1125 | `10-alaas-e2e.mjs` (frames, transcripts), `09-make-audio.py` audio | no wrong-script text in `en` mode; speaker labels present |
| F-22 | 1126 | STT readiness probe by hand during a Redis fault (owner approval) then `10-alaas-e2e.mjs` | readiness follows TASK-1126 OD-1 (recommended option C: fail only until the first successful start); streaming recovers with no restart; a not-started session gets the typed 503, not "at capacity" |
| F-37, F-35 | 1128 | `14-workflow-runs.mjs --approve` then AC-3 | consultation status follows the approval; timeout shown as such |
| F-10, F-20, F-44 | 1129 | `08-workflows.mjs`, `08b-workflow-api-run.mjs`, `14-workflow-runs.mjs` | `api` trigger path as decided; reference set matches decision |
| F-16, F-19, F-27, F-36 | 1130 | `06-abstractor-tests.mts` with the `par4`, `par8` and blocking tags; `10-alaas-e2e.mjs` latency | 0 failures at 4x for long input; blocking call returns or is async |
| F-11, F-13 | 1131 | `05e-approve-retry.mjs` repeated | same verdict on repeat; "Breast" not refused |
| F-09, F-12, F-14, F-30 | 1132 | `05-create-agents.mjs`, `11-codegen-api-key.mjs`, `hope:codegen:check` in ALaaS | seed agents pass publish validation; Input type known |
| F-15, F-18 | 1133 | Agent Studio by hand (no script covers it) | result renders after a lost trace; refusal reason shown |
| F-38 | 1123 | `15-ner-direct.mjs` | assertion not always PRESENT; lab precision above the 0.43 baseline |
| F-45, F-32, F-29, F-31 | 1136 | `13-alaas-ui-e2e.mjs` (SONC, SURG) with a paused broker proxy; `10-alaas-e2e.mjs`; `12-pre-summary-text-body.mjs`; `hope:codegen:check` | note delivered after the proxy resumes; typed error on forced token failure |

## Implementation Summary
Not started.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
