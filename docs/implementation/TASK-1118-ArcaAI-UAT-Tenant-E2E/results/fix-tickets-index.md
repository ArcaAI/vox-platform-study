# TASK-1118 fix tickets: index

## Summary
- 20 tickets written from the TASK-1118 findings, all status Pending. Plan only: nothing is built or run. Numbers are provisional until the owner confirms them.
- All 48 findings are mapped below: 42 to tickets, 6 need no work.
- Best-practice sources for clinical, ASR and NER tickets were opened and checked (`fix-ticket-research/VERIFIED-R1-R2.md`). Tickets mark inference as inference.
- `docs/archive` could not be read (permission denied), so numbering and overlap checks rely on `docs/implementation` and git history.
- Next step: owner confirms the numbers and answers the first-round decisions below.

## First-round decisions
| Decision | Why it comes first | Recommended |
|---|---|---|
| TASK-1138: fix it, then OD-2 and AC-8 (rotate credentials, audit the dev cluster) | Confirmed locally on 2026-11-02: a service account can create a login that reads across tenants | Fix now; rotate after the deploy |
| TASK-1124 OD-1: the 2026-10-22 directive not to filter Malayalam text | It decides what the ASR fix may do. That directive is still in force, and Malayalam reaches 6 of 17 notes | Keep no silent filtering, fix through engine choice, and show a notice |
| TASK-1124 OD-2: load another Whisper build for an A/B test | Flags alone remove 0 of the 10 ASR errors; only a better engine can. Loading a model needs approval | Yes, on saved audio |
| TASK-1122 model and gate decisions | They set what "good enough" means for notes | See the ticket |
| TASK-1119 OD-1 to OD-3 | Largest code-fixable share of errors, with no model decision needed | See the ticket |

## P0 and P1 wave (built and merged 2026-11-03)
Owner go-ahead 2026-11-02; merge go-ahead 2026-11-03. HOPE: `610cc361a` on `dev-2.3`. ALaaS: `c656c22` on `design/web-ui-shadcn-redesign` (includes TASK-1136 and the TASK-1124 ALaaS work). Lane worktrees and branches removed. Nothing pushed. Not deployed, so the cluster still behaves as TASK-1118 measured.

**Gates after the merge, from the primary checkouts, local only.** The merged trees equal the gated branch tips.
- TypeScript: `turbo build lint typecheck test` over changed packages and dependents, excluding `@arcaai/ui`: 43 of 43 tasks. The first run had one console test time out under parallel load (`ai-providers-screen`, a file the wave did not touch); it passes alone and on the re-run.
- Harness: 5459 passed, 6 failed, 1 skipped with `NODE_ENV=test` forced by my gate script, which loads a claim-check store of `s3` from `.env.test`. The same 6 fail on the same code in the branch worktree under that setting. Without it the four files holding them pass, 53 of 53. The whole suite was not re-run without it.
- STT: 4631 passed, 20 skipped. NLP: 1267 passed, 6 skipped when run alone; the first run stopped with pytest exit 3 at a memory test under parallel load. Ruff clean on all three.
- API e2e, whole suite on the merged gateway: 1657 passed, 4 failed, 108 skipped. Two pass on re-run alone (`task-727` webhook count, `task-950` schema compatibility): the re-run of all four files gave 28 passed, 2 failed, 1 skipped. The 2 left need services not running here: `agentic-policy` test C gets `PROMPT_SCREENING_UNAVAILABLE` (guardrail), `task-933` gets connection refused from harness on 8966. Neither service was started, to keep to the no-model-load rule, so both are NOT RUN rather than passed.
- ALaaS, in the primary checkout, so with the owner's uncommitted work present: broker `tsc` clean; 97 related suites, 1292 tests; web 1273 passed; protocol check OK.

**ALaaS docs:** the branch edits `docs/hope-integration-deployment.md` and `docs/hope-integration/03-configuration.md`, which the owner's uncommitted work deletes. The merge restored them on disk, so I deleted them again to keep that work as it was (`git status`: same 136 entries). Committing that deletion drops the `ALAAS_HOPE_SLUG_PREFIX` rows, so they need adding wherever those docs moved.

**Gates on the integration branch before the merge, local only**
- TypeScript: `turbo build lint typecheck test` over changed packages and dependents, excluding `@arcaai/ui`: 43 of 43 tasks.
- Python: harness 5466 passed; STT 4631 passed, 20 skipped; NLP 1267 passed, 6 skipped. Ruff clean.
- API e2e on the local test gateway: 447 passed, 0 failed, 33 skipped. The skips mostly need STT or harness running; see Not run.
- Artifacts: OpenAPI coverage, portal and vox-node show no drift. gitleaks: no leaks in either repo.

**Not run**
- Anything on the dev cluster, including re-verifying with TASK-1118 scripts. So none of the note numbers below is measured on live notes.
- E2E needing STT or harness up: STT and voice-profile cross-tenant specs, workflow-run specs, harness-gate, task-1045 case 8c, task-1101 (3).
- `apps/admin-console` in a real browser (both themes, axe) for Agent Studio and flags.
- ALaaS: Playwright and the live UI script; docker compose.
- ASR A/B (no model load approved), clinician review, real audio.

**Replay of saved TASK-1118 outputs, a proxy, AI labels** (`python -m harness.eval.note_replay`)
| Measure | Live before → after | Text before → after |
|---|---|---|
| Today's vitals labelled earlier | 8 → 0 | 0 → 0 |
| Stale drug | 7 → 4 (kept history records) | 0 → 0 |
| Other person's details | 0 → 0 | 5 → 0 |
| Denied symptom as present | 7 → 0 | — |
| False allergy | 5 → 4 (kept with a gap) | — |

**Acceptance criteria not met**
- TASK-1123: LAB_VALUE precision 0.697 (held-out 0.467), recall 0.885; question-then-answer rate 0.839 against 0.90. Thresholds not lowered.
- TASK-1124: flags catch 14 of 194 off-script numbers and remove 0 of the 10 ASR errors. ALaaS does not show note flags (AC-7). A/B ACs not run. Rules are off until configured.

**Deploy order**
1. Set `ALAAS_HOPE_SLUG_PREFIX` for ALaaS: it refuses to boot without it. Confirm `HOPE_API_URL` has no `/api/v1`.
2. Publish the SDKs: the changeset is major, so the family moves to 6.0.0. Owner to confirm.
3. ALaaS image, then NLP, gateway, harness and worker, STT, admin console.
4. Edit or re-sync the `medical-ner` row and the NER agent clones (`outputSchema`). Until then the old lexicon runs. Harness guards remove nothing until the gateway ships.
5. Run `docs/implementation/TASK-1139-Role-Clone-And-Policy-Escalation/sql/audit-platform-reaching-roles.sql` read-only on the cluster. Existing roles keep their grants until reviewed.
6. Only then: SOURCE lines in templates, `criticalTermFlags` rows, laterality settings. Remove flag rules before any gateway rollback: an old gateway refuses flagged batches and segments are lost.

**Owner decisions still open:** TASK-1138 OD-2 and AC-8 (rotate credentials, audit SUPER_ADMIN on the cluster); TASK-1124 OD-2 (A/B), OD-5, OD-6; TASK-1122 OD-3 (clinician); TASK-1126 OD-2 (alert); SDK major bump; clinical sign-off for SOURCE lines. All recommended OD answers were applied as reversible defaults.

**Known follow-ups:** `federated-auth.service.ts:409` name-only check; `PolicyService` has no super-admin gate, decide before TASK-1135; `packages/workflow-contract/src/agent-schemas.ts` closed NER schema without `assertion`; ALaaS note flags; a note requested during `FINALIZING_TRANSCRIPT` can later run on empty segments if speech never lands; `_unsupported_doses_out` strips a true "650 mg" when the transcript says "six fifty"; TASK-1097 M-series.

## Tickets, by priority

| Priority | Ticket | Tier | Owner decisions | Depends on |
|---|---|---|---|---|
| P0 | [TASK-1119](../../TASK-1119-Note-Provenance-And-Stale-Plans/README.md) Note provenance: today's facts labelled as old, old plans written as current | Major | 3 | None. TASK-1122 reuses the stopped-drug register this ticket builds |
| P0 | [TASK-1124](../../TASK-1124-Live-ASR-Language-And-Critical-Term-Fidelity/README.md) Live ASR: Malayalam script in English sessions, invented names, and numbers, doses and laterality | Major | 6 | None to start. Rollout depends on OD-1 and OD-2 |
| P0 | [TASK-1139](../../TASK-1139-Role-Clone-And-Policy-Escalation/README.md) Tenant roles reaching `manage:all` through clone, policy and parent (on `wave/p0-p1`) | Major | 1 | TASK-1138 |
| P0 | [TASK-1138](../../TASK-1138-Service-Account-Role-Assignment-Guard/README.md) Service accounts skip the role-tier and tenant guards on role assignment | Major | 2 | None |
| P1 | [TASK-1121](../../TASK-1121-Other-Patient-Contamination-In-Notes/README.md) Other people's conditions and injected requests in notes | Major | 4 | TASK-1119 merges first, since both add post-pass steps. TASK-1125 improves it but does ... |
| P1 | [TASK-1122](../../TASK-1122-Note-Quality-Eval-Gate-And-Model-Decision/README.md) Note quality eval gate, abstractor guards, and the model decision | Major | 4 | TASK-1119 for the stopped-drug register. Set and scorer can start now. The model compar... |
| P1 | [TASK-1123](../../TASK-1123-Medical-NER-Assertion-And-Lab-Labels/README.md) Medical NER: assertion never computed on agent runs, and false LAB_VALUE labels | Major | 6 | None |
| P1 | [TASK-1126](../../TASK-1126-STT-Streaming-Readiness-And-Recovery/README.md) STT streaming: retry until started, typed "unavailable" error, and a readiness decision | Major | 3 | None |
| P1 | [TASK-1127](../../TASK-1127-Consultation-Summary-Contract/README.md) Consultation summary contract: stop before start, and the ignored `transcription` field | Major | 3 | None |
| P1 | [TASK-1133](../../TASK-1133-Agent-Studio-Test-Run-Result/README.md) Agent Studio test run: result must render, and a failed run must say why | Standard | 3 | none. If OD-2 is "send both slots", it should merge after TASK-1132 AC-3 so the 400 tex... |
| P1 | [TASK-1136](../../TASK-1136-ALaaS-Broker-Connection-Resilience/README.md) ALaaS broker: connection-loss resilience, visible token failure, slug-prefix safety | Major | 3 | None |
| P2 | [TASK-1120](../../TASK-1120-Patient-Demographics-In-Consultation-Prompts/README.md) Patient age and sex reach consultation prompts | Major | 5 | None |
| P2 | [TASK-1125](../../TASK-1125-Live-Transcript-Speaker-Labels/README.md) Live transcript speaker labels: time-boxed A/B before any build | Standard | 5 | Stage 2 should wait for TASK-1124's engine choice. Stage 1 can start now |
| P2 | [TASK-1128](../../TASK-1128-Review-Gate-And-Consultation-Status/README.md) Review gate and consultation status: state the design, show the review outcome | Major | 2 | None. TASK-1137 confirms the closing path at runtime |
| P2 | [TASK-1129](../../TASK-1129-Reference-Set-Consultation-Workflows/README.md) Reference-set consultation workflows: dangling schema id, the `api` trigger, and `n_presummary` | Major | 3 | None. TASK-1135's F-40 outcome follows OD-3 here |
| P2 | [TASK-1130](../../TASK-1130-Long-Generation-Channel-And-LLM-Capacity/README.md) Long generations: blocking-call 502s, long-input failures under load, and capacity baselines | Major | 4 | None for Phase 0. Phase 1 code waits for the Phase 0 verdicts |
| P2 | [TASK-1131](../../TASK-1131-Prompt-Screening-Determinism/README.md) Prompt-template approval screening: explainable, repeatable, and faster | Major | 6 | None |
| P2 | [TASK-1132](../../TASK-1132-Agent-Authoring-Contract/README.md) Agent authoring contract: variables, invocation slots, managed parameters, codegen input type | Major | 3 | none. Shares no files with 1133 or 1134 |
| P2 | [TASK-1135](../../TASK-1135-Tenant-Service-Account-Self-Service/README.md) Tenant service-account self-service, and the `n_presummary` read scope | Major | 4 | TASK-1138 merges first (F-48). OD-1. F-40's clean-up follows TASK-1129 OD-3 |
| P2 | [TASK-1137](../../TASK-1137-E2E-Coverage-Closure/README.md) E2E coverage closure: real helper, real EMR, Sign to EMR, hand review, re-test matrix | Major | 3 | TASK-1128 for AC-3 part (c) only (what status Sign to EMR must leave). AC-1, AC-2, AC-4... |
| P3 | [TASK-1134](../../TASK-1134-Console-And-Department-API-Fixes/README.md) Console and department API small fixes (six items, six commits) | Standard | 4 | none; the six items are independent |

- TASK-1139 (P0, added 2026-11-02): tenant roles reaching `manage:all` through clone, policy and parent. See its README on branch `task-1139`.

## Finding to ticket

| Finding | Ticket |
|---|---|
| F-01 | TASK-1134 |
| F-02 | TASK-1134 |
| F-03 | TASK-1134 |
| F-04 | TASK-1135 |
| F-05 | TASK-1134 |
| F-06 | TASK-1120 |
| F-07 | TASK-1134 |
| F-08 | TASK-1134 |
| F-09 | TASK-1132 |
| F-10 | TASK-1129 |
| F-11 | TASK-1131 |
| F-12 | TASK-1132 |
| F-13 | TASK-1131 |
| F-14 | TASK-1132 |
| F-15 | TASK-1133 |
| F-16 | TASK-1130 |
| F-17 | TASK-1119 (c), 1127 (a, b) |
| F-18 | TASK-1133 |
| F-19 | TASK-1130 |
| F-20 | TASK-1129 |
| F-21 | TASK-1119, 1121, 1122 |
| F-22 | TASK-1126 |
| F-23 | TASK-1124 |
| F-24 | TASK-1125 |
| F-25 | TASK-1119 (vitals), 1120 (demographics) |
| F-26 | No ticket. Design confirmed: a second open on the same day joins as encounter N+1. No work. |
| F-27 | TASK-1130 |
| F-28 | TASK-1119, 1122, 1124 |
| F-29 | TASK-1136 (residual) |
| F-30 | TASK-1132 |
| F-31 | TASK-1136 (residual) |
| F-32 | TASK-1136 (residual) |
| F-33 | No ticket. Fixed in ALaaS `46dd461`; verified in the browser in 11 departments. |
| F-34 | No ticket. Decided and fixed: button only, ALaaS `3ad32d8`. |
| F-35 | TASK-1128 |
| F-36 | TASK-1130 |
| F-37 | TASK-1128, 1137 (path) |
| F-38 | TASK-1123 |
| F-39 | TASK-1121 |
| F-40 | TASK-1135 |
| F-41 | TASK-1119, 1122, 1124 |
| F-42 | TASK-1137 |
| F-43 | No ticket. Fixed in ALaaS `f1b9279`. |
| F-44 | TASK-1129 (residual) |
| F-45 | TASK-1136 |
| F-46 | No ticket. Test harness only; fixed in `scripts/13-alaas-ui-e2e.mjs`. |
| F-47 | No ticket. Decided: reading only. No change needed. |
| F-48 | TASK-1138 |
| F-49 | TASK-1139 |

Correction rows for these findings are at the end of `findings.md`.

## Coverage rows still open

| Row | Gap | Ticket |
|---|---|---|
| 2.2 | The super admin had to create the service account | TASK-1135, TASK-1138 |
| 2.5c | Recall 22% on 30-note pre-summaries, in the 3 reviewed | TASK-1122 |
| 2.5e | Agent Studio hides the result and the reason | TASK-1133 |
| 2.5f, 2.6c | Long calls: 502s, and failures at 4x | TASK-1130 |
| 2.7 | NER assertion and lab labels | TASK-1123 |
| 2.8b | Consultation status and review timeout | TASK-1128 |
| 2.8d | Workflow on the API trigger | TASK-1129 |
| 2.9b, 3.6b, 3.8 | Reviews, real microphone helper, EMR, Sign to EMR | TASK-1137 |
| 3.5b | A connection loss can leave the screen waiting | TASK-1136 |

## Running them in parallel

Rules: one worktree per lane, branched from `dev-2.3`; the orchestrator owns merges and shared surfaces (`14-multi-agent-worktrees.md`).

| Wave | Lanes that can run at once | Tier for the deciding stage |
|---|---|---|
| 1 | TASK-1138 (security, first) · TASK-1119 · TASK-1126 · TASK-1127 · TASK-1123 · TASK-1133 · TASK-1136 | `opus` for 1138, 1119 and 1123; `sonnet` for the rest |
| 2 | TASK-1121 (after 1119) · TASK-1122 set and scorer (guards after 1119) · TASK-1124 A/B (owner approval to load a model) · TASK-1135 (after 1138 and 1136) · TASK-1128 · TASK-1129 | `opus` for 1121, 1122, 1124 and 1135; `sonnet` for the rest |
| 3 | TASK-1120 · TASK-1125 stage 1 · TASK-1130 Phase 0 · TASK-1131 Phase 0 · TASK-1132 · TASK-1134 | `sonnet`; `haiku` for 1134's mechanical items |
| Last | TASK-1137: baseline can run early; the re-test matrix follows each fix | `sonnet` |

Known shared files, also stated in the tickets: 1119 and 1121 both add post-pass steps (1119 first); 1127 and 1128 both regenerate OpenAPI; 1135 and 1136 share two ALaaS files (1136 first); 1133 follows 1132 AC-3 if its OD-2 is "send both slots".

## Sources

Research notes are in `fix-ticket-research/` (`R1` clinical, `R2` ASR and NER, `R3` platform, `VERIFIED-R1-R2` the source check, `RELATED` existing tickets). Tickets cite them as R1, R2 and R3, and list their sources with URLs in each Best Practice section. Clinical, ASR and NER sources were opened and checked: 18 confirmed, 6 corrected, 1 not opened (Joint Commission, 403). Platform sources were read by the researcher. Evidence on note-quality thresholds, wrong-patient filtering and speaker labels is weak or absent, and the tickets say so.
