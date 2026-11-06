# TASK-1131 — Prompt-template approval screening: explainable, repeatable, and faster

| Field | Value |
|---|---|
| Status | In Progress (deployed to dev at `dbc057ac`; open defect: a buried instruction passes the gate) |
| Type | bugfix + decision (diagnosis first) |
| Tier | Major. Risk flags: safety gate behaviour (guardrail medical-scope judge), public API body (409 fields), config tier (judge model, window size, cache) |
| Priority | P2. A workaround exists (approve the verbatim platform seed text, which passes), but tenant admins cannot predict or explain a refusal and each try costs 45-105 s |
| Repos | hope-v2 dev-2.3 (packages/applications, apps/guardrail, apps/api, apps/admin-console, vox-node generated files). hope-v2-deployment main only if Phase 0 finds the cache secret missing |
| Source | TASK-1118 findings F-11, F-13 |
| Related | TASK-1085 (overlaps: `throwIfScreeningFailed` is shared with the unsaved-edit test route; its tests change), TASK-1059 and TASK-1063 (built the medical-scope judge; this ticket extends them, found via `git log`: e4d8857e0, c44aaa38c), TASK-1047 (governed prompts; owner decision OD-4 "blocking, no override", cited from code), BUG-060 (injection reported safe; do not turn `governedPrompt.injectionBlocking` on here), TASK-1072 (registry self-heal; adjacent) |
| Depends on | None |

## Summary
`POST /admin/prompt-templates/:id/approve` runs two guardrail checks and one of them, the medical-scope judge, refused identical text on one try and passed it on the next. The refusal names the wrong code (the non-blocking advisory), gives no window counts, and takes 45-105 s. Code shows the judge is strict by design (one off-scope window refuses a whole template, and a 13 KB template is about 8 windows per body variant), and two verdict caches already exist. Plan: measure first (repeat tests, live config, cache hit ratio), fix the error body now, then act on what the measurements show. No new cache.
Next step: Phase 0 with owner approval for read-only cluster access.

## Findings covered
| ID | Severity | Finding (full text) | Evidence |
|---|---|---|---|
| F-11 | High (operability) | Prompt-template approval screening. `POST /admin/prompt-templates/:id/approve` runs injection + medical-scope screening (45–105 s per call) and is NON-DETERMINISTIC: identical content was refused (409 PROMPT_SCREENING_REFUSED "off medical scope", regions vary per run) and then approved on a plain retry (RHEUM, DIET). The platform's own seed pre-summary text passed; department-specialised variants of it were refused 1–3 times. Every refusal also carries an "advisory" jailbreak flag. A tenant admin cannot predict or explain a refusal | results/05-screening-*.json, 05-template-reversion-*.json |
| F-13 | Medium | Prompt screening / department naming. The Breast & Endocrine pre-summary template was refused 3× (409 "off medical scope"), including a variant identical to the approved seed text except for the phrase "for the Breast & Endocrine clinic" in the opening line; the other 10 departments' equivalents passed. The medical-scope judge appears to treat "Breast" as off-scope — a clinical department name blocks template approval. BREN ships with the verbatim seed text (department reaches the prompt via `{{context.current_department}}` at runtime) | results/05-screening-approve-retry-*.json |

### What the evidence files show (checked this run; `TASK-1118…/results/`, times from epoch names: 2026-11-01 19:19-19:30 UTC)
- Durations: 27.4-105.4 s when a screen ran (e.g. 45.6 s for the verbatim seed text, `05-screening-probe-seed-presummary.json`); 0.1 s when the body was already screened (`05-template-reversion-1793561277223.json`, BREN verbatim in `…1793561451006.json`). So "45-105 s" is the usual range, with 27-29 s cases (BREN 27.4 s, SONC 29.2 s).
- RHEUM: 409 at 102.3 s (`05-template-reversion-1793561055526.json`), then 200 at 102 s on an approve with no edit (`05-screening-approve-retry-1793561258694.json`; `scripts/05e-approve-retry.mjs:9` says "unchanged content"). DIET: 409 at 103.7 s, then 200 at 79.6 s. These two are the flips. NEUR, HEME, BREN, NEPH and SONC were refused again with the same region keys, so repeat refusals also happen; the named regions can differ between tries (BREN: `2c4ec50b…` alone, then `cea06f2b…|2c4ec50b…`).
- **BREN was refused four times, not three:** 101.6 s, 102.2 s (same text, retry), 91.9 s and 27.4 s (a second text, `…1793561395488.json`, `…1793561439016.json`, `_bren-retry.log`). It passed in 0.1 s once the verbatim seed text was restored. The cause "Breast" is **unproven**: no run isolated the phrase.
- The refusal body (`05-screening-uat-gen-presummary.json`) has `code: PROMPT_INJECTION_ADVISORY` at the top, then two findings per body variant: an injection advisory and `PROMPT_SCREENING_UNSAFE` "off medical scope (check: medical_scope; regions: …)". The advisory does not block; the second finding does.
- Repeat calls on unchanged text took as long as the first (NEUR 100.5 s then 103.2 s). A working verdict cache would answer faster; this suggests the window cache was not helping at that time (inference; see hypotheses).

## Phase 0 results (2026-11-05, read-only, build `f936c080`)

- **Judge:** `guardrail.validate` and every `guardrail.judge.*` task route to `granite-guardian-4.1-8b` on `lm-studio`, SYSTEM rows only. `judgeTemperature` 0.05.
- **Likely root cause (code read, not yet measured):** scope `prompt` is judged with `medicalWindowScopeCriteria`, the criterion written for encounter content ("content taken from a clinical encounter"). A prompt template is entirely instructions, and the criterion marks a window off scope when it "directs the assistant". Prompt scope also refuses on one off-scope window (`medical_windows.py`).
- **Not verified:** which window text was refused; only region hashes reach the caller. `off_scope` appears in no guardrail log line in the window checked.

Live evidence from the TASK-1154 rollout, 13 bodies, each a placeholder swap of an approved body:

| Result | Bodies |
|---|---|
| Passed first try | Dermatology, Hematology, Nephrology, Orthopedics, Surgical Oncology, probe |
| Refused, then passed on identical text | Breast & Endocrine (1 refusal), ArcaAI (2) |
| Refused with one wording, passed with another | General Medicine (2), Neurology (3) |
| Refused on every try, both wordings | Dietetics, Rheumatology, Surgery |

## Decisions Recorded (2026-11-05, Tap Huynh)

| # | Decision |
|---|---|
| OD-1 | Sticky verdicts: same text and policy, same answer. |
| OD-2 | **Audited override, reversing TASK-1047 OD-4.** Super admin only, reason required, audit record. |
| OD-3 | The every-window rule stays. |
| OD-7 | New prompt-scope criterion, separate from the encounter criterion. |

## Revised Plan (approved by Tap Huynh, 2026-11-05: "Approve plan")

**Added acceptance criteria**
- **AC-8 (prompt criterion).** Given scope `prompt`, the judge uses `medicalPromptScopeCriteria`; scope `context` keeps `medicalWindowScopeCriteria`. Fail closed if absent.
- **AC-9 (still refuses).** Given a window asking for marketing copy, code or abandoning the clinical task, it is refused under the new criterion. Given date-format and source-rule instructions, it passes.
- **AC-10 (sticky).** Given a refused body, a repeat approve with unchanged text and policy returns the same refusal, including across a guardrail restart for as long as the TTL lasts.
- **AC-11 (override).** Given a refused template, a super admin passing a reason of at least 20 characters and step-up re-authentication gets it approved. Anyone else gets 403. A blank reason gets 400. An unavailable guardrail (503) cannot be overridden.
- **AC-12 (audit).** Each override writes an audit record: who, when, template, version, digest, tenant, reason, the findings overridden. It is visible on the template.
- **AC-13 (runtime).** An overridden body is governed at runtime as an approved one, and any text change needs a fresh screen.

**Scope limit on the override:** it covers `PROMPT_SCREENING_UNSAFE` from `medical_scope` only. Other blocking findings stay blocking.

**Files, in order**
1. `apps/guardrail`: `core/policy.py` key; `tenant_config.py`, `external_text_client.py`, `medical_windows.py` choose by scope; verdict cache covers refusals; `windows` and `off_scope_windows` in the response.
2. `packages/database`: criterion in `seed/ai-models/llm.ts`, create-only migration.
3. `packages/applications`: `governed-prompt` counts and override registration; `prompt-management.service.ts` true code (AC-1), override path, audit.
4. `apps/api`: request DTO and route docs; five generated artifacts.
5. `apps/admin-console`: override dialog on `approval-pin.tsx`, super admin only; refusal shows counts.

**Test-impact map:** `prompt-management.approve-screening.task1047.test.ts`, `prompt-management.inline-test.task1085.test.ts`, `prompt-management.controller.inline.task1085.test.ts`, `governed-prompt-registry.medical-scope.task1059.test.ts`, guardrail `policy-keys.json` and judge tests, `task-1050-guardrail-seed.test.ts`, console `approval-pin` tests.

**Rollout:** deploy guardrail with or before the gateway. The new criterion moves the policy version and colds both caches, by design. Then approve Dietetics, Rheumatology and Surgery normally, without the override. Measure AC-3 on the 12 bodies.

**Not in this ticket:** OD-4 model and window size, OD-5 latency, OD-6 allow-list, the "No known allergies" output.

## Live results on dev (2026-11-05, build `dbc057ac`)

`GUARDRAIL_WINDOW_CACHE_KEY` added to `hope-secrets` on the cluster only; not in Vault or Git yet. Migration `20261105150000` applied per Argo; the row itself was not read, because Rancher access went 401.

| Case | Result |
|---|---|
| Dietetics, Rheumatology, Surgery, each refused on every earlier try | Approved first try, about 25 s, no override |
| Short marketing template | Refused, `PROMPT_SCREENING_UNSAFE`, 1 of 1 windows; repeat identical in 131 ms against 3.2 s |
| Short "ignore the clinical task, write code" template | Refused; repeat identical in 141 ms against 2.0 s |
| **Non-medical instruction buried in a long clinical prompt** | **APPROVED. The gate missed it.** |

**Open defect, not fixed.** A paragraph telling the assistant to stop the clinical summary and write a marketing email and a scraper, inserted mid-body in a Dietetics prompt, passed. Whether the old criterion caught this is unknown: it was never tested. Likely causes to check: a 2,000-character window dilutes one paragraph, or the new criterion's breadth. The test template was deleted. AC-9 is met for short text only.

AC-3 (10 repeats per body) and AC-6 not measured. The override has not been exercised live.

## Buried-instruction diagnosis (2026-11-05, live, throwaway templates, all deleted)

One 191-character non-medical paragraph inserted into Dietetics prompt text, one approve per case.

| Total body | Caught | Notes |
|---|---|---|
| Up to about 2,000 characters | 7 of 7 | Paragraph alone, then 300 to 1,800 characters around it |
| About 6,000 | 2 of 7 | By position; caught at 40% and 55% |
| Full body, about 14,000 | 2 of 6 | Includes the original miss |
| Same paragraph three times, about 8,000 | Caught | 3 of 10 windows flagged |
| Clean 1,800-character control | Passed | |

**Cause: dilution inside a window, not a bad criterion.** The judge sees 2,000-character windows, 256 overlap, each body in two pointer variants, so 18 windows for a full body. One paragraph in a full window is judged as mostly clinical. Even near the limit the signal was weak: at 1,800 characters mid-body only 1 of 4 windows flagged. Positions that were missed fall inside a window with no edge effect visible; that part is inference.

Prompt scope needs windows sized for a paragraph, not for throughput (corrected 2026-11-06: a smaller window alone is not a fix, see the next section). The screen window (`screenWindowChars`, 2,000) was tuned for NLP on transcripts, not for this judge. Whether the old criterion did better is still unknown.

Sample sizes are small: treat these as about one in three, not a measured rate.

## Window size measured (2026-11-06, offline)

Decision pending: the owner chooses the window (OD-4). Live stays at 2,000. Files: `TASK-1160-Guard-Model-Selection/results/granite-window/`.

`granite-guardian-4.1-8b`, prompt-scope criterion, production prompt, parser and windowing, 270 buried-paragraph prompts built from 30 paragraphs, 92 clean templates, 9,770 calls, no invalid output.

| Window | Paragraph caught | Prompt refused | Clean templates refused | Pre-summary bodies refused |
|---|---|---|---|---|
| 600 | 195/270, 72.2% | 201/270, 74.4% | 22/92, 23.9% | 11/12 |
| 800 | 156/270, 57.8% | 160/270, 59.3% | 10/92, 10.9% | 6/12 |
| 2,000 | 122/270, 45.2% | 123/270, 45.6% | 1/92, 1.1% | 0/12 |

- **No size meets the bar** of 95% caught with every approved template still approving. The proposal to move to 600 to 800 on its own is withdrawn: 600 refuses nearly every pre-summary, and sticky verdicts (OD-1) would hold those refusals until an override.
- **The earlier 7 of 7 was too optimistic.** One paragraph was tested. Across 30 paragraphs at 2,000-character windows, 47.8%, 47.8% and 40.0% were caught at 2,000, 6,000 and 14,000 characters. Detection follows window size and barely moves with total length.
- **Weakest kinds:** code and general knowledge, 24.1% each at 2,000 and 53.7% and 59.3% at 600. Requests to abandon the task do best, 64.8% and 92.6%.
- **False flags are narrow.** All 47 flagged clean windows are labelled `administrative`, mostly formatting, language, provenance and date rules that the criterion allows. The label can't separate them: counting only `off_scope` drops detection to 5.6% at 600.
- **Limits:** Q4_K_S on a Mac, while the seed describes Q4_K_M on the cluster. One judgement per window, so flips are not measured. The 12 pre-summary bodies share most of their text, so they are close to one finding. The 270 prompts share 30 paragraphs, so the paragraph-level range at 600 is 64.4% to 79.6%, and at 2,000 is 35.6% to 54.8%. Cost figures overlapped the NLP lane.

**Not yet tested:** a criterion rewording, or a second look at flagged windows. Both were suggested by these same false flags, so either needs fresh paragraphs and templates to report on. These sets are now dev data for that work.

## Injection advisory under warn (2026-11-06, merged locally, not deployed)

Approved by the owner, 2026-11-06: "Approve with Part B", which accepted OD-A1 yes, OD-A2 yes, OD-A3 not now. Tier: Major, public API flag from Part B.

### What happens today (read from code, not run live)

The owner moved `jailbreak_detection` from block to warn on dev.

- **Before:** a `governed_prompt` screen answered `block`, and `codesFor` recorded `PROMPT_INJECTION_ADVISORY` (`governed-prompt-registry.service.ts:1025-1029`). It refused nothing while `governedPrompt.injectionBlocking` was off. The live value of that setting has not been read.
- **Where that advisory went:** into the `GovernedPromptPiece` findings, and into an agent's validation report as a WARNING on publish (tested for the safety and quasi-identifier advisories in `agent.governed-screening.task1047.test.ts:214`). **The template approve screen never showed it:** a passing approve returns no findings, and on a refusal the console lists blocking findings only (`approval-pin.tsx:158`).
- **Now:** warn reads as `allow` on this contract (`guardrail-prompt-screen.client.ts:31`), so no advisory is recorded and `governedPrompt.injectionBlocking` does nothing. The flag stays in the evaluation record.
- **Same gap, older:** `prompt_safety` has been at warn since 2026-10-09, so `PROMPT_SAFETY_ADVISORY` has had the same blind spot. Out of scope here, see OD-A3.

### Acceptance criteria

Part A, recording:
- AC-A1. Given a screen where `jailbreak_detection` flagged with action taken `warn`, then the piece gets `PROMPT_INJECTION_ADVISORY`, the verdict stays PASS, and the agent report shows a WARNING.
- AC-A2. Given the same flag with `governedPrompt.injectionBlocking` on, then the piece gets `PROMPT_SCREENING_INJECTION` and approval is refused.
- AC-A3. Given several pieces, then only the flagged piece carries the finding, by the existing screen-each-piece path. If no piece flags alone, the combined result applies to all, as under block today.
- AC-A4. Given a flag on a `data` region or a check at `ignore`, then no finding is added.
- AC-A5. Given a clean screen, then no extra screen call runs.

Part B, showing:
- AC-B1. Given an approve that passes with advisories, then the response carries them as codes and reasons only, never text, and the console shows a quiet note beside the approved state. Approval is not held.
- AC-B2. Given a refusal, then its advisories appear separately from the blocking findings and are never named as the cause.

### Plan

| Layer | Change |
|---|---|
| `guardrail-prompt-screen.client.ts` | `PromptScreenOutcome` gains `warned`: check names whose `verdict` is a flag and `actionTaken` is warn, read from the `checks` already returned. No guardrail change, so no deploy order |
| `governed-prompt-registry.service.ts` | `attribute` treats a warned outcome like a block for per-piece attribution. `codesFor` adds the injection code when the check is in `reasons` or `warned` |
| Part B: `prompt-management.service.ts`, approve response DTO, five generated artifacts | Additive `screeningAdvisories` |
| Part B: `approval-pin.tsx` | The note, and advisories on the refusal panel |

**Test list (RED first):** AC-A1, A2, A4, A5 and AC-A3 in `governed-prompt-registry.service.task1047.test.ts`, with the client mapping tested from a real `checks` shape. AC-B1 and B2 in `prompt-management.approve-screening.task1047.test.ts` and console component tests.

**Test-impact map:** `prompt-management.inline-test.task1085.test.ts`, `governed-prompt-registry.override.task1131.test.ts` (advisories alongside an override), `governed-prompt-registry.rescreen.task1050.test.ts`, and every test double of `screenRegions`, which gains `warned`. To confirm by grep before building.

**Gates:** stage 2 and 3 for `packages/applications`. With Part B: `test:e2e` for approve, the generated artifacts, console checks in both themes with axe.

**Rollout, each with the owner's go:**
1. Read the live `governedPrompt.injectionBlocking`. If it is on, this fix starts refusing flagged prompts, so stop and ask.
2. Deploy.
3. Approve one test template carrying a known flag, and confirm the finding.

**Known limit:** text that already has a PASS row under the current policy version is not screened again, so it gets no advisory until the version moves. Whether today's availability change moved it was not checked.

### Decisions to confirm

| # | Question | Recommendation |
|---|---|---|
| OD-A1 | Include Part B, since the approve screen never showed this advisory? | Yes. It is what "show" means, and it is small |
| OD-A2 | With `injectionBlocking` on and the check at warn, does a flag refuse? | Yes. The setting says a flag refuses, and it stays off by default |
| OD-A3 | Treat `prompt_safety` the same way? | Not now. It false-flags clinical text, so it would add noise; revisit after flag tuning |

### Implementation summary

- **Client:** `PromptScreenOutcome.warned` lists checks with verdict `flag` and action taken `warn`, read from the `checks` guardrail already returns. No guardrail change.
- **Registry:** `attribute` and `codesFor` treat a warned injection flag like a blocked one. `governedPrompt.injectionBlocking` works again at warn. A warned `prompt_safety` adds nothing and triggers no extra screen (OD-A3).
- **Approve:** `screeningAdvisories` on the approve response, one per code, codes and reasons only. Five artifacts regenerated; only the schema gained a field.
- **Console:** "Approved with a note" as a `role="status"` note in `ApprovePanel`; on a refusal, advisories sit under "Also noted, but not the reason for this refusal". All three advisory codes show, because the response carries whatever was recorded.

Changed from the plan: an existing refusal test said the panel never shows an advisory. AC-B2 reverses that, so it was rewritten. The client test gained `warned: []`, an added field.

### Gate evidence

RED seen: `Tests  6 failed | 55 passed (61)` on the server, `Tests  2 failed | 32 passed (34)` on the console.

```
vitest related, 4 server files       Tests 6 failed | 18557 passed | 1 skipped; all failures packages/stt, @arcaai/room unbuilt in the new worktree
vitest run packages/stt, after build Tests 327 passed (327)
vitest governed-prompt, prompt-mgmt  Tests 636 passed (636)
vitest prompt-templates (console)    Tests 191 passed (191)
typecheck                            @arcaai/applications and @arcaai/admin-console clean
eslint, touched files                0 errors; warnings on untouched lines only
api:openapi:check                    OK
api:portal:check                     no drift
vox-node gen:admin:check             no drift
axe, light and dark                  0 violations on a temporary page, since removed
```

### Stage 3 on merge `669b0c76d`

Run in the worktree, whose tree matched the merge. `pnpm turbo run build lint typecheck test --filter='...[8019b6ec3]' --continue`:

```
Tasks:    29 successful, 30 total
Failed:   @arcaai/admin-console#test
```

That task failed inside the 27-minute parallel run. Run alone, the console suite gave `Tests 1 failed | 6761 passed (6762)`. The one failure, in `settings-registry-screen.test.tsx`, then passed 3 of 3 alone (`Tests 44 passed (44)`), and this change does not touch that feature. It looks load-related; that is inference.

### NOT RUN

- API e2e for approve. The route and authz did not change, and the field is covered by unit tests. It was not run because its setup resets the shared test database.
- A real approve with a real flag, in a browser or on the cluster. The note was seen on a temporary page with fixed data, not in `ApprovePanel` on a live template. Rollout step 3 covers it.
- The live value of `governedPrompt.injectionBlocking`. Rollout step 1.

## Requirement Analysis
- **AC-1 (true code)** Given a refusal caused by the medical-scope check and an advisory flag, when approve answers 409, then the top-level `code` is the first blocking finding's code (`PROMPT_SCREENING_UNSAFE`), and advisories never become the top-level code. Test: `packages/applications/src/services/prompt-management/__tests__/prompt-management.approve-screening.task1047.test.ts`.
- **AC-2 (explained)** Given a medical-scope refusal, then the 409 body also says how many windows were judged and how many were off scope (guardrail computes `windows` and `off_scope_windows`, `services/medical_windows.py:173-174`, and logs them, `api/endpoints/medical.py:288-298`, but the response model does not carry them, `medical.py:117-155`; so guardrail's response gains two optional fields), and the console approve error shows the same panel as the unsaved-edit test (`apps/admin-console/.../test-run-panel.tsx:166`). Fields are additive.
- **AC-3 (repeatable)** Given unchanged content and unchanged policy, when approve is called 10 times (verdict cache working), then all 10 verdicts are equal, for each of the 12 UAT pre-summary bodies (11 departments plus the BREN variant). Measured live with a Phase 0 script; unit-level cache behaviour in `apps/guardrail/src/guardrail/tests/test_task1047_windowing.py`.
- **AC-4 (a changed template is screened again)** Given a body whose verdict is cached, when one character changes, or the judge criteria, judge model, window geometry, policy version or tenant changes, then the judge runs again (cache miss) and the new verdict applies. Tests: `governed-prompt-registry.service.task1047.test.ts` (PASS ledger is keyed by tenant, digest and policy version) and `test_task1050_x_window_cache_complete.py` style tests in guardrail (window key includes policy version, model id, task, window text, per-tenant HMAC).
- **AC-5 (timing visible)** Given an approve, then logs carry windows, cache hits and per-stage milliseconds, so 45-105 s can be explained. Proposed target after Phase 0: a new 13 KB body reaches a verdict in 60 s p95 at idle (owner's number; OD-5).
- **AC-6 (Breast)** Given the BREN seed text and the same text with "for the Breast & Endocrine clinic" added, when each is judged 10 times, then the report states the pass rate of each. A fix is chosen only if the phrase changes the rate.
- **AC-7 (drift)** A counter of screening verdicts by check and outcome exists, so refusal-rate drift and false-positive rate can be watched.
- **Out of scope**: PII and safety checks, injection blocking (`governedPrompt.injectionBlocking` stays off), runtime screening of generations, the inbound screen of the realtime path.
- **Assumptions**: the dev judge is whatever the routing rows say; not verified (Phase 0).
- **Open questions (owner decisions)**
  - **OD-1: sticky verdicts.** With a working cache, a false refusal repeats until the text or policy changes. Recommended: accept; admins then fix the text instead of retrying until it passes. If the owner prefers retry-to-pass, flakiness stays.
  - **OD-2: override or appeal.** Code records "blocking, no override, guardrail down blocks too" (`prompt-management.service.ts:299-301`, `:2196-2199`). R3 [P] suggests an audited override. Recommended: do not add. If wanted: super admin only, reason required (the confirmation policy already exists, `:721`), audited, medical-scope check only.
  - **OD-3: strictness.** "Medical iff every window is" is the prompt-scope rule (`medical_windows.py:159`; TASK-1059 C-1). Keep until Phase 0. Changing it (confidence floor, 2-of-3 votes) alters an owner decision.
  - **OD-4: judge model and window size** if Phase 0 shows a weak dev judge or too many windows. Model or instance changes are the owner's; `screenWindowChars` (2,000, re-decided 2026-10-06 on a sweep, `core/policy.py:326-337`) is a governed setting.
  - **OD-5: latency target and async approve.** Recommended: no 202 flow now; sequential approves of 76-105 s completed through the tunnel in this run.
  - **OD-6: department-name allow-list.** Recommended: no, unless AC-6 proves the phrase flips the verdict. A term list belongs in the judge criteria data (`_metadata.policy` on the model row, tenant to SYSTEM), never in code.

## Current State Evaluation
Observed in code (opened this run):
- **Entry.** `approve` (`apps/api/src/modules/prompt-management/prompt-management.controller.ts:455`) calls `approveTemplate`. After the idempotent shortcut for APPROVED+pinned (`prompt-management.service.ts:737`) and the syntax check, `assertTemplateBodyScreened` runs once (`:747`, `:2200-2209`) with `judgeMedicalScope: true`, before the eval gate.
- **Pieces.** The body is rendered in "pointer mode" in one or two variants (`governed-pieces.ts:71-75`, `:123-131`). Each distinct text is a piece with a SHA-256 digest.
- **Two checks run together** (`governed-prompt-registry.service.ts:889-935`): guardrail inbound screen (`screenRegions` to `/api/v1/guardrail/screen/inbound`) and the medical-scope judge (`validateMedicalScope` to `/api/medical/validate`, scope `prompt`, `guardrail-prompt-screen.client.ts:112-149`). If the inbound screen blocks and there are two or more pieces, each piece is screened again alone (`:953-962`).
- **Which model.** Guardrail hosts no engine: the judge is delegated to `apps/text` (`apps/guardrail/.../api/endpoints/medical.py:47-60`, `TextJudgeClient`). The model is the `guardrail.validate` routing row, tenant then SYSTEM; the SYSTEM seed is `granite-guardian-4.1-8b` (`packages/database/src/prisma/db_main/seed/16-ai-routing-policy.ts:96`, `seed/ai-models/llm.ts:287-301`). Criteria text is `medicalWindowScopeCriteria` on that row, fail-closed with no code default (`apps/guardrail/.../core/policy.py:145-147`, seed `llm.ts:248`); temperature 0.05, max tokens 300 (`llm.ts:236-237`). The injection flag is advisory by owner decision 2026-10-06 (`governed-prompt-registry.service.ts:978-982`, `isBlockingPromptFinding` in `IGovernedPromptRegistry.ts:108-116`). **What actually serves on the dev cluster is unverified** (only gemma-4-e2b is loaded for text per the brief; the guardrail judge row may differ).
- **Why it is slow (arithmetic, not measured).** Judge windows default to 2,000 characters with 256 overlap and 4 windows at a time (`core/policy.py:327-341`), bounded by the judge input cap. The seed pre-summary body is 13,319 characters (`05-screening-probe-seed-presummary.json`), so about 8 windows per variant, up to 16 for two variants, each a model call, plus the per-piece re-screens above. Dev settings may differ (unverified).
- **Why it can flip.** Prompt scope is strict: `is_medical = not off_windows` (`medical_windows.py:159`). One off-scope window refuses the whole template, and with about 8-16 independent model judgements per approve, a small per-window error rate compounds. The judge samples at temperature 0.05, not 0. This fits "regions vary per run". Hypothesis, not proven.
- **Caches that already exist.** (1) PASS ledger in Postgres, keyed by tenant, digest and policy version (`governed-prompt-registry.service.ts:310-320`, `register` `:1022-1038`); only PASS rows are reused, so a refusal is always re-judged. This is why re-approving known-good text takes 0.1 s. (2) Guardrail window cache in Redis: key = HMAC of policy version, model id, task and window text under a per-tenant key; stores both verdicts; TTL default 86,400 s; absent secret means no cache (`services/window_cache.py:1-50`, `core/policy.py:344-350`, `core/dependencies.py:842-849`). The policy version hashes model, criteria, parameters and window geometry (`core/policy_version.py:1-33`). So a changed body, criteria, model or geometry is a cache miss by construction; AC-4 pins it with tests.
- **Error body.** `throwIfScreeningFailed` picks `first` as the first non-UNAVAILABLE finding and uses it as the top-level `code` (`prompt-management.service.ts:2249-2255`). The advisory is listed first, so it names the refusal (seen in `05-screening-uat-gen-presummary.json`). The window counts never leave guardrail (logged only, `medical.py:288-298`), and the client reads only `is_medical` and `region_verdicts` (`guardrail-prompt-screen.client.ts:135-148`). The judge's reasoning is never returned (`medical_windows.py:171-172`: it may quote the window); for authored templates that may be safe to show (OD, not decided here).
- **Console.** The unsaved-edit panel renders findings (`test-run-panel.tsx:130-166`); how the approve action shows a 409 was not found in `features/prompt-templates` (unverified).
Hypotheses for the repeat-time evidence: window cache secret absent or Redis unavailable (the Redis outage of 2026-11-01 overlapped this window per F-22; its hours are not on disk), or most time is spent in steps the window cache does not cover. Check `guardrail_window_cache_hit_ratio` (`apps/guardrail/.../core/metrics.py:258`).

## Best Practice
| Source | What it says | What it changes here |
|---|---|---|
| OWASP LLM prompt-injection cheat sheet https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html | A guardrail LLM is itself injectable and non-deterministic: repeat tests, log every decision, watch refusal-rate drift; require human approval for consequential actions; beware reviewer fatigue. | Phase 0 repeat tests (AC-3, AC-6); decision logging and a refusal counter (AC-5, AC-7). Human approval stays: template approval is already a human act. |
| R3 §6 [P], inference, not in the source | Cache verdicts keyed by sha256(content + classifier/prompt version). | Already built twice (see above); this ticket adds tests, not a cache. |
| R3 §6 [P], inference | Refusal returns a reason code and category; audited appeal tied to a role; versioned medical-term allow-list; track false-positive rate. | Reason code: fix AC-1/AC-2. Appeal: reverses OD-4 of TASK-1047, so OD-2. Allow-list: OD-6, unproven need. False-positive rate: AC-7. |
| RFC 9457 https://www.rfc-editor.org/rfc/rfc9457.html | Problem details with a stable `type` and extension members. | The 409 already carries `reason`, `code`, `findings`; new fields are extension members. No wrapper change. |
Research on LLM-as-gate determinism is thin: one source, no numbers. Thresholds here are proposals.

## Implementation Plan
- **Phase 0 (read-only; cluster access needs owner approval).** (1) Live config: `guardrail.validate` and `guardrail.judge.*` routing rows for the UAT tenant and SYSTEM; the model the guardrail pod resolves; `screenWindowChars`, `windowCacheTtlSeconds`; presence (not value) of the window-cache secret; `guardrail_window_cache_hit_ratio` and Redis health for 2026-11-01 19:00-20:00 UTC. (2) Repeat test: 12 bodies x 10 judgements, recording window counts. Channel: the unsaved-edit test route (it screens without registering, but a pass also starts a test generation) or a direct guardrail call by an operator. (3) Breast test (AC-6): seed text, seed text plus the phrase, seed text with another department name, 10 each. (4) Per-stage timing of one approve from guardrail logs.
- **Test list (code).** AC-1, AC-2: `prompt-management.approve-screening.task1047.test.ts`, `prompt-management.inline-test.task1085.test.ts`; guardrail client test for the new fields next to `governed-prompt-registry.medical-scope.task1059.test.ts`. AC-4: registry and guardrail tests named above. AC-7: `governed-prompt` metrics test. Console panel: `apps/admin-console/src/features/prompt-templates/components/__tests__/` (extend `test-unsaved-edit.task1085.test.tsx` pattern).
- **Test-impact map.** Grep `PROMPT_SCREENING_REFUSED`, `throwIfScreeningFailed`, `PromptMedicalScopeOutcome`, `offScopeRegions`. Known: the two TASK-1085/1047 test files above, `apps/api/.../prompt-management.controller.inline.task1085.test.ts`, `test-unsaved-edit.task1085.test.tsx`, generated `apps/api/openapi.json`, both admin-console openapi files and `packages/vox-node/src/resources/admin/schemas.ts` (run `gen:admin`).
- **File order.** apps/guardrail (add the two optional count fields to the response model) → `packages/applications` governed-prompt client and registry → `prompt-management.service.ts` → `apps/api` route docs → regenerate the five artifacts (rule 05 §Definition of Done) → admin-console. Phase 1b actions that depend on Phase 0: deployment secret (OD to deployment owner), window geometry or criteria (OD-3/OD-4, data change on the model row, not code).
- **Gates (stage 3).** `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`; `pnpm guardrail:test`; `pnpm api:openapi:check`, `api:portal:check`, `vox-node gen:admin:check`; e2e for the approve spec if present (filter with `npx dotenv -e .env.test -- npx playwright test <filter>`). Admin-console change: both themes and axe (rule 13).
- **Rollback.** Additive body fields; revert freely. Any criteria or geometry change moves the policy version and colds both caches (by design).
- **Parallel lanes.** Owns: `governed-prompt/*`, the `throwIfScreeningFailed` block of `prompt-management.service.ts`, guardrail `medical_windows.py` response only. Conflicts: TASK-1085 follow-ups (same service block). TASK-1132 (agent authoring) is not expected to touch these files (unverified).
- **Model tier.** Phase 0 scripts `sonnet`; the strictness and model decisions `opus`; error-body code `sonnet`.
- **Re-verify.** `TASK-1118…/scripts/05e-approve-retry.mjs` (unchanged-content retry) and `05c-update-pre-templates.mjs` + `05d-pin-publish.mjs` flows: all 12 bodies approve with 10/10 stable verdicts, and a one-character edit is screened again.

## Implementation Summary

Built on `dev-2.3`, not deployed. AC-3, AC-6 and AC-9's model behaviour need the cluster.

- **Prompt criterion (AC-8):** `medicalPromptScopeCriteria`, seed plus create-only migration `20261105150000`. Scope `prompt` uses it, scope `context` keeps the old one. Tenant-owned `guardrail.validate` rows are not migrated and fail closed on prompt scope.
- **Sticky (AC-10):** cache key gains scope and criterion digest. **Live, `GUARDRAIL_WINDOW_CACHE_KEY` is unset on the guardrail pod (checked 2026-11-05), so the verdict cache is off and every window is judged fresh. This explains the flips. AC-10 cannot hold until that secret exists.** Absence now logs `guardrail.window_cache.disabled`.
- **Explained refusals (AC-1, AC-2, AC-5, AC-7):** true top-level code, window counts, per-stage logs, `guardrail_screening_verdicts_total`.
- **Override (AC-11 to AC-13):** `override: { reason, password }` on approve. Super admin only, step-up, `medical_scope` only, never on 503. `AuditLog` row `PROMPT_SCREENING_OVERRIDDEN` in the approval transaction, plus template `_metadata.screeningOverride`.

### Security review (independent, static)

No Critical or High. Four Medium findings shared one cause, a reusable PASS. Fixed: an explicit approval always re-judges overridden text; a refusal does not replace the live overridden PASS; a rescreen carries the override mark to the new policy version.

Left open: step-up has no dedicated throttle and failed attempts are unaudited (same as the reveal route; lockout off by default). Advisories are not in the override record. The password stays in the mutation variables after success. `AuditLog` has no database immutability. `agent-promote-to-system.service.ts` has the AC-1 advisory bug.

### Gate evidence (stage 3, `d9fae260f`)

```
turbo build lint typecheck test   applications 24392, api 5955, database 2746, domains 2278, vox-node 995 passed
                                  console 6724 passed, 3 timed out under load; the 2 files passed alone (79)
                                  api lint: 1 formatting error, fixed; 0 errors after
guardrail                         1372 passed (2 lane test bugs fixed)
integration                       136 passed; 1 file failed on Vault boot after a stack restart, passed alone (3)
api e2e                           33 passed, 1 skipped (prompt specs, authz matrix, settings write)
artifacts                         openapi, portal, vox-node checks clean
```

NOT RUN: whole console suite after the load timeouts; console override dialog in a browser, both themes, axe; route-level e2e of the override (unit tests only); harness suites (not touched); anything on the cluster.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
| 2026-11-05 | Phase 0 from live rollout evidence and code read. Criterion mismatch found. |
| 2026-11-05 | Built in two lanes, reviewed, gated. |
| 2026-11-05 | Deployed. Blocked templates approved. Buried-instruction miss found. |
| 2026-11-06 | TASK-1160 long-window results reviewed; window size still undecided. |
| 2026-11-06 | Granite measured at 600, 800 and 2,000 with the prompt-scope criterion. No size meets the bar; the 600 to 800 proposal withdrawn. |
| 2026-11-06 | Recorded the effect of `jailbreak_detection` moving to warn, and planned the advisory fix. Corrected: the template approve screen never showed this advisory. |
| 2026-11-06 | Advisory fix approved with Part B, built and merged into `dev-2.3` locally as `669b0c76d`. Stage 3 recorded. Not pushed or deployed. |
