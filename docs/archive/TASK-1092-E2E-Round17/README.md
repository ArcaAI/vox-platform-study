# TASK-1092 — E2E Round17

**Status:** Review (round 17 complete; follow-up defects listed) · **Type:** verification · **Branch:** `dev-2.2` (+ ALaaS `design/web-ui-shadcn-redesign`)
**Origin:** owner review of TASK-1079 / TASK-1080, 2026-10-21.

## Requirement Analysis
Run e2e round 17 for everything merged on 2026-10-21 (TASK-1079 round-17 fixes + TASK-1080 UX) and track what is still open. Owner standard: realistic two-encounter consultation, local ALaaS → local HOPE, capability matrix, logs + DB watched, no TTS, no model load/change without approval.

## Current State Evaluation
Still open going in: F13 HoI clinic history label (not reproduced); F10/F11/F12 depend on ASR (D1 now uses `realtime-transcription-en`, which needs a reseed or admin-API rollout; D2 measurement needs model approval D3b); D4 'Not discussed' marker vs frozen template; D8 regenerate sampling replay (model approval); D17 seed prompt rollout timing; D18 old branches review; open questions — does an explicit `agentSlug` win over the ArcaAI workflow's ASR node (no 409)?, does `generation.cancel` stop HOPE's post-Stop note run (A2 M10)?, does the console proxy buffer agent `?mode=stream`? (C1); F8 first utterance not re-run in the real UI; none of the TASK-1080 screens browser-verified.

## Implementation Plan
1. Stack: reseed (picks up `realtime-transcription-en`); start HOPE stack + ALaaS broker/web_ui/stand-in agent — ask for model-load approval first (stack:dev auto-loads an LM Studio model). 2. Scripted two-encounter scenario + real-UI run, ml-en run; capability matrix incl. F1–F13 re-checks, D11 close → rows completed, D12 chip, D15 first mic label, F8 opening line. 3. Console walkthrough of Agent Studio, Workflow Studio (human review, keyboard connect), Runs, Models/residency, Prompts/Documents — axe scan per screen, both themes, 320px. 4. ALaaS UI: start failure, Stop undo, reconnect banner, gap markers, Versions refresh. Report per owner standard.

## Agent assignment (rule 14 — tier per stage)
| Stage | Agent | Tier / effort |
|---|---|---|
| Stack bring-up + scripted e2e drive | orchestrator (this session) | — |
| Evidence dump analysis | `hope-scout` | haiku |
| Console/ALaaS UI walkthrough + axe | `general-purpose` with browser | sonnet |
| Findings triage (root cause) | `hope-reviewer` | opus, medium |

Lane rules: own worktree off `dev-2.2` (sibling dir, node_modules symlinked, never `pnpm install` inside), own test files only, never push, no attribution trailer, no model loads; orchestrator merges and runs `scripts/gate.sh` once after all lanes.


## Round 17 run (2026-10-21/22, local ALaaS → local HOPE, owner-approved model load: gemma-4-e2b-it-qat)

Setup: `pnpm setup:dev` (infra was down; reseed), `pnpm stack:dev` (no TTS), LM Studio base URL → localhost, Redis flushed; ALaaS broker from a detached e2e worktree (`../ALaaSv3.0-e2e-r17`, port 4100, `HOPE_STT_AGENT_SLUG_EN=realtime-transcription-en`), ALaaS pg 5433 / redis 6380 containers, broker run with `TZ=UTC` (ALaaS sends `-c timezone=Asia/Saigon`, rejected by stock postgres:15 — setup finding).
Runs: scripted two-encounter `01a15f5f-49b0-7177-9b46-03d5ccd3a78f` (full lifecycle → CLOSED_COMPLETE, reopen refused); real UI `01a15f6c-8b17-7101-aaf7-e0f5463032db` (start pending state, unplug-detection notice, Listening…, opening line complete, Stop → Undo, Writing-your-note stepper, note ready, inline Regenerate).

**Result: note-quality checks invalid — ASR starved.** `realtime-transcription-en` (faster-whisper large-v3-turbo int8) runs on CPU on Apple silicon (no CTranslate2 Metal backend): inference 75–241 s per second of audio, ~41/44 e1 and ~30/40 e2 utterances dropped, yet notes reported coverage complete.

| # | Sev | Finding | Owner |
|---|---|---|---|
| N1 | Critical | English agent unusable locally (CPU-only model); slowness never triggers fallback; dropped audio not flagged | **owner/model decision** |
| N2 | High | late segments + session aggregate stamped with the consultation's CURRENT encounter (e1 speech landed in e2; no e1 FULL_TRANSCRIPT) | HOPE fix |
| N3 | High | note finalised before the session final with coverage "complete"; late final skipped as "not the newest recording" — e1 note never re-finalised | HOPE fix |
| N4 | Medium | SECTION regenerate joining a pending stop becomes a whole-visit re-finalise (v3 lost the stress-test referral) | HOPE fix |
| N5 | Medium | OCR enrichment calls NLP `/extract` without X-Service-Token / X-Tenant-Id → attachment content never reaches the note | HOPE fix |
| N6 | Medium | live note streams template guidance as content when transcript is thin | HOPE fix |
| N7 | Medium | whole-regen cross-encounter fact with wrong citation ([S1 E1] = "Good morning.") | HOPE fix |
| N8 | Low | DELETE stream session 503 after 30 s while tail-flushing | HOPE |
| N9 | Low | guardrail outbox XAUTOCLAIM ResponseError spam | HOPE |
| N10 | Low | Temporal search attribute HarnessTenantId missing after fresh infra | setup script |
| P1 | Med | pre-summary progressive stream: appended allergy frame repeats previous SSE id | HOPE fix |
| P2 | High | ALaaS "Cancel writing" never shown (no generation.* frames) and its acks unhandled | ALaaS fix |
| P3 | Med | HOPE-started post-Stop note run not cancellable (no job id / cancel route) | ALaaS+HOPE. Lane C: ALaaS hides Cancel for the post-Stop run. HOPE-side need: expose the job id of a note run HOPE starts itself (e.g. on the consultation state or `processing` payload while SUMMARIZING) so the broker can call `jobs.cancel`; until then that run completes. |
| P4 | Med | `HOPE_STT_AGENT_SLUG_EN` not in ALaaS env; tenant-config runbook contradicts D1 | config/docs |
Passed: explicit agentSlug wins over workflow ASR node (no 409); D11 rows completed at close; D15 first segment labelled from byte 0; F13 HoI earlier-record label; F8 opening line complete (scripted + real UI); pre-summary allergy lines; lifecycle (feedback, correction, save, sign-off, reopen refused); 0 Malayalam; 0 guardrail notices.


## Round 17 rerun (2026-10-22, owner N1: English via `realtime-transcription`; HF cache offline; ArcaAI tenant)

Setup notes: STT had downloaded two models into `~/.cache/hope-hf` (the local `apps/stt/.env` sets `HUGGINGFACE_CACHE_DIR` there) — removed on owner instruction; the stack now runs with `HF_HOME`/`HUGGINGFACE_CACHE_DIR=/Volumes/aillusion/huggingface`, `HF_HUB_OFFLINE=1`. Temporal `HarnessTenantId` search attribute registered by hand (N10). Web UI JSX syntax error from lane C fixed (ALaaS `68a7537`).
Runs (all ArcaAI tenant `50000000-…0001`; workflow `arcaai-bren-consultation`): scripted `01a16126-1317-7dab-821f-74ec2d7066cd` (full lifecycle → CLOSED_COMPLETE, reopen refused; 47 + 44 segments, none dropped); real UI `01a16132-dac0-7196-b185-027661e55d44` (start → live → Stop/Undo → note ready ≈2 min → safety-check notice → Versions → copy-to-EMR confirm; sign blocked with a clear "No EMR window is connected" because the pane opened the page directly).

| Item | Result |
|---|---|
| N2 encounter stamping | FIXED (segments + transcript on the right encounter; late race not triggered) |
| N3 note before final | not exercised (final arrived first) |
| N4 section regen scope | FIXED standalone; join-a-stop case not exercised |
| N5 OCR → note | auth FIXED; **still failing**: NLP rejects `.txt` as `application/octet-stream`, no extracted text |
| N6 guidance echo | FIXED in the scripted run; **still seen in the real-UI live note** (full un-abbreviated guidance lines) |
| N7 cross-encounter citation | **still failing** |
| P1 | fixed as observed |
| F1, F2, F3, F5, F6, F8, F10 | FIXED |
| F4 doctor answer in note | **still failing** ("Yes, it is safe with Metformin and Atorvastatin") |
| F7 recap | partly (findings fixed; doctor questions under Reason, meds missing) |
| F9 live note | **still failing** (missing safety net/plan items, invented consent line, speaker mix-ups) |
| F12 | notes clean; transcript still contains Malayalam script (ml-en model on English) |
| F13 | HoI clinic line unlabelled again (regressed vs run A) |

New defects: **X1 (High)** clinician section correction lost in the signed note — save from a stale base overwrites v4 (also in round 16); X2 false "no changes to the plan" defended by the regen guard; X3 section-regen Plan turns changes into continuations; X4 e1 exam shown as today's in e2; X5 counselling recorded as symptom; X6 diagnosis wording "heart attack ruled out"; X7 STT jobs end FAILED on clean stop (double DELETE); X8 Recorded Facts cross-links; X9 pre-summary prompt record attribution; X10 stop result returns the previous encounter's transcript ref; X11 live snapshot sent as `presummary` on open; X12 wording; X13 env (orphan governing run, service-releases 400 in dev, LM Studio `/tokenize` 501, gateway probing TTS). Console walkthrough: run trace page 404 (High), `text-warning` contrast 2.96:1, Integration code blocks not keyboard-focusable, `/ai-models` inventory query error, minor UI items.
Not covered: TTS (owner rule), ml-en run, UI section regenerate, cancel flows live, tenant-admin console pass.


## Round 18 (2026-10-22, after the wave-2 fix lanes; ArcaAI tenant; `realtime-transcription`; HF offline)
Run `01a16183-30fc-7187-b802-841b7757fd0b`. Note: the laptop slept 474 s during encounter 2 (02:58:42–03:06:36 UTC), which invalidates the e2 live note and timings.

FIXED: N2, N5 (lab text reaches the note), N6, F2, F5, F6, F8, F13, X4, X6, X7, X10, X2 (final note). Still failing: F4/X8 (doctor's "safe with…" answer), F9 (live note: safety net cut, invented narration; e2 frozen — sleep + N8), N7 variant (N5 below), X5 partly, X11 (root cause N7 below), F3 partly.
X1: the copy-to-EMR `version_conflict` was CORRECT protection — but it protected a corrupted v4 (N1). The test script (T1) uses the dead `save_summary` route and stale text.

| # | Sev | Defect | Where |
|---|---|---|---|
| N1 | High | a SECTION correction replaces the whole note (v4 = 199 chars) | consultation-feedback.service.ts:204-213 |
| N2 | High | Plan section regenerate dropped all four medication orders; guard didn't flag safety-critical | harness section regen / regen_guard.py |
| N3 | High | "Atorvastatin 10 mg at night (increased from 500 mg)" — dose origin appended to the last drug in a list | postpass.py `_with_dose_origin` ~1325 |
| N4 | Med | "Troponin I (hs)" → "Troponin the patient (hses)" — pronoun rewrite applied to lab text | postpass.py ~1080-1183 |
| N5 | Med | N7 fix relabels a today's line as Encounter 1 instead of re-citing the current-encounter line | postpass.py ~4464 |
| N6 | Med | note.final.document carries provisional live rows (no final DocumentSection rows) | ALaaS buildFinalDocument / HOPE |
| N7 | Med | history items carry no metadata → ALaaS snapshot filter never matches (X11) | consultation-history.service.ts:524-552 |
| N8 | Med | stated-orders rule skips quiet turns → orders never restated | turn-contract.ts:2832 |
| N9 | Low | "come back to them today" pronoun rewrite | postpass.py ~1150 |
| N10 | Low | e2 v1 coverage compares against encounter 1's note | coverage baseline |
| N11 | Low | e2 pre-summary omits aspirin started in e1 | pre-summary input |
| T1 | Test | lifecycle.mjs save/copy/correction base texts | .e2e-tools/t1079/r14/lifecycle.mjs |


## Round 19 (2026-10-22, after wave 3; machine kept awake)
Run `01a16217-f102-7cf8-9bb5-276eddbac820`. **Environment:** the guardrail judge model (granite-guardian-4.1-8b on LM Studio) was unloaded/unavailable 05:33–06:15 UTC (LM Studio connection errors, settings rewritten ≈06:15 — likely an LM Studio restart); NLP breaker open 05:33–06:21. Live note, fact ledger and encounter-1 note never produced; e2 note produced after recovery.
FIXED: N1 splice, N4, F2, F5, F8, X7, N2 stamping, OCR. Still failing: N5 variant, N6 (HOPE side; ALaaS derives from headings), N11, F1 ("Current medications: Metformin 500 mg BD…"), F3, F12 (transcript), F13 partly, T1.
| # | Sev | Defect | Where |
|---|---|---|---|
| D1 | High | guardrail judge down after Stop → note waits up to 2 h as RUNNING/SUMMARIZING, no note.failed, never FAILED (**owner decision**: fail-closed policy vs bounded wait + visible failure) | note-input-composer.service.ts:1814; harness workflow.py:1316, caps.py:55 |
| D2 | High | X1 via copy-to-EMR: copied text matching no saved row is signed against the current version → correction overwritten | ALaaS hope-consultation-finish.service.ts:382; updated-summary.service.ts markCopiedToEmr |
| D3 | Med | section regenerate during an in-flight re-finalise is folded in, sectionKeys dropped | encounter-refinalize.service.ts:332-342 |
| D4 | Med | fact-ledger jobs exhausted during the outage are never re-run | fact-ledger.processor.ts / ledger wait |
| D5 | High | F6 regression in whole regenerate ("Metformin … for blood pressure control"), not flagged | harness post-pass / regen guard |
| D6 | Low | job/notification timing mismatch (30 min vs 540 s) — e1 got no ALaaS row | ALaaS broker |
| D7 | Low | stale failure notification after success; signed noteVersion wrong | ALaaS notifications |
| D8 | Low | SECTION correction body containing other ## headings accepted (nested note) | replaceNoteSection |
| D9 | Low | false "earlier records: episode" gap; leaked "Review of previous plan:" lead | regen_guard / postpass |


## Round 19 rerun (2026-10-22, after wave 4 + D1; both LM Studio models stayed loaded; machine awake)
Run `01a1627b-9766-7215-b294-2a75806dfaad`. Both encounters got notes; fact ledgers built. Copy-to-EMR `version_conflict` was CORRECT protection — test-script bug (T1: copied the pre-save text with base 4 after the save made v5).
FIXED: N1, N2, N4, N6, N7/X11, N9, N10, N11, D2, D5, D6, F1 (final), F2, F5, F6, F8. Not exercised: D1, D3, D4, D8, N3.
Still failing: N5 (today's lines under the Encounter 1 label), N8/F9 (live note frozen/incomplete), D9 variant ("Review of previous plan (Encounter 1, …):" lead; filler-word gaps), F3 (worse), F4 (live), F10, F12 (now in Recorded Facts), F13 partly, X8 (doctor's question as a note), F7 partly.
| # | Sev | Defect | Where |
|---|---|---|---|
| N-R19-1 | High | Malayalam-script ledger statement printed in Recorded Facts | recorded-facts.ts:384 |
| N-R19-2 | High | medicines started today/at e1 labelled as old clinic records (aspirin "2025-11-14", amlodipine "2026-06-20") | postpass.py _label_history / _framed_record / _continued_today_unlabelled |
| N-R19-3 | Med | "Medications: Metformin 500 mg BD;: Metformin 500 mg BD for diabetes." garble | postpass label merge |
| N-R19-4 | Med | live note inverts advice ("advised to stop going to the office"); "Yes!" fragments | turn-contract.ts |
| N-R19-5 | Med | existing meds written as "started" in e1 | postpass / model |
| N-R19-6 | Low | range citations [S71-S73 E2] dropped instead of expanded | coverage.py:2216 |
| N-R19-7..10 | Low | false "fruit frequency" gap; orphan "Do not wait"; coverage not rechecked after correction; toxicity false positive | coverage / postpass / guardrail |


## Review checkpoint (2026-10-22) — owner review requested; work held
Heads: HOPE `dev-2.2` (this commit), ALaaS `design/web-ui-shadcn-redesign` `99f6f50`. Nothing pushed. TASK-1090 on hold, untouched. All lane worktrees merged and removed.

**Gate after wave 5:** ruff, api typecheck, lint, 5 API artifacts, db, text-py, harness-py (4654) green; TS unit 35906 passed. Only known failures: async-contract `run-protocol.test.ts` (moved TASK-1038 doc, pre-existing) and guardrail observability (parallel-load flake, passes alone).

**Waves:** wave 2 (round 17: X1–X11, N5–N7, F4/F9/F13, console) · wave 3 (round 18: N1–N11, T1) · wave 4 + D1 (round 19: D1–D9) · wave 5 (round 19 rerun: N-R19-1..8, N5, F3, D9, X8, F7, N8/F9 live).

**Owner decisions taken:** D1 bounded fail-closed (default 300 s → FAILED `SAFETY_CHECK_UNAVAILABLE`, "Safety check unavailable — retry"); N1 English via `realtime-transcription`; HF cache offline.

**Open for owner review / next round:**
- Earlier-record rule extended to medicines only (allergies/results keep clinic-record label) — confirm or extend.
- Live note: near-duplicate safety net (model's "Come earlier…" + coverage's full net); "Drug/contrast allergies" label inside an Earlier-record block.
- Recap Findings depend on the ledger capturing vitals (extraction miss suspected in r19).
- F10/F12: `realtime-transcription` is the ml-en model — English sessions still produce Malayalam-script / garbled drug names in the transcript (notes now filter them). Long-term: a proper English ASR on Apple GPU.
- Round 20 not run yet (wave-5 fixes unverified live). e2e script T1 updated (copy = saved text).
- Env/setup: `apps/stt/.env` HUGGINGFACE_CACHE_DIR points at ~/.cache/hope-hf (overridden at launch); Temporal `HarnessTenantId` not created by setup:dev; ALaaS needs `TZ`/timezone mapping (fixed in code) and migration `add-hope-base-version.sql`.


## Round 20 (2026-10-22, after lanes NL + DT; models loaded by owner, both stayed loaded; HF_HOME only)
Run `01a16342-fae6-7e4b-851b-c46d439c2956` — full lifecycle PASSED end to end: notes for both encounters, section + whole regenerate, correction v4, save v5, signed v6 with the correction and the save text, CLOSED_COMPLETE, reopen refused. 0 errors, 0 guardrail notices.
Owner rules: (3) no HF downloads — PASS. (2) template headings — PASS on every version (14/14 new, 12/12 revisit, exact text/order); template CONTENT rules not enforced (today-only sections carry Encounter-1 blocks; metadata sections "Not discussed"; interval without date; dates on investigations). (1) no filtering — code PASS, but the ArcaAI `fact-ledger-extraction` agent prompt says "the statement is always English", so Recorded Facts/recap show English paraphrase of Malayalam lines (R20-3) — conflicts with the English-only note policy: **owner decision**.
FIXED: N5 (signed), F1, F2, F3 (signed), F5, F6, F8, N-R19-2/3/4/5/7/10. Still failing: N8/F9 (e2 live froze at 155 s), F4, F7 (ledger missed vitals), F10/F12 (ASR noise accepted by owner), F13 partly, X8 (recap/live), D9 filler gaps.
| # | Sev | Defect | Where |
|---|---|---|---|
| R20-1 | High | e1 Diagnosis inverts the doctor ("heart must be not suspected…" for "we must rule out the heart first"), plus undated meta line | harness postpass (X6 rewrite) |
| R20-2 | High | live note asserts a denied symptom (sweating) | turn-contract (no negation check) |
| R20-3 | Med | ledger agent prompt forces English statements (rule 1 conflict) | seed 25-agents.ts:929 + tenant agent |
| R20-4 | Med | whole regenerate lost today's advice (lift/stairs, work, amlodipine side effects, metformin GI, aspirin tolerance) | regen_guard / coverage |
| R20-5 | Med | e2 clinician case note never reached the AI note | composer inputs |
| R20-6 | Med | wrong citation not flagged ([S51] for breathlessness) | coverage grounding |
| R20-7 | Low | N9 regressed ("come back to them") | postpass pronoun rewrite |
| R20-8 | Low | metadata sections "Not discussed" though regNo/clinician supplied; interval without date | composer / template metadata |
| R20-9 | Low | key findings list negated items | key-findings builder |

## Implementation Summary

### Lane B (branch `task-1092-b`): N5, N6, P1

- **N5** root cause: `OcrEnrichmentProcessor.callNlpExtract` posted to NLP `/api/v1/extract` with no headers, so NLP's service-auth middleware rejected it (`nlp.auth.rejected`) and attachment text never became `extractedText`. It now uses the shared peer contract (`internalServiceHeaders` + `resolveInternalAccessToken(secrets, 'NLP_SERVICE_TOKEN')`, tenant = the event's `tenantId`); `Content-Type` is left to axios because the body is multipart.
- **N6** root cause: the template-echo guard (TASK-1066/1068/1073/1074) matched only whole guidance lines/sentences, so a guidance line the model abbreviated with an ellipsis survived; and "The consultation is still in progress." is a statement about the consultation, not guidance. `turn-contract.ts`: new `isAbbreviatedGuidance` (every piece, split on ellipsis / `;`, is a 6+ word run of one guidance line, or a 3+ word opening of one when the sentence carries an ellipsis; sentences with digits never match) and `CONSULTATION_STATE_PATTERN` in `META_NARRATION_PATTERNS`.
- **P1** root cause: `guardPreSummaryStream` re-used the completing upstream frame's `id:` for every chunk released from it, and the final allergy append re-used the last one, so an id-deduping consumer dropped the append. A synthesized frame now keeps the upstream id once; later frames, including the append, carry no `id:`.
- Tests: `ocr-enrichment.processor.test.ts` (N5), `turn-contract.guidance-echo.task1092.test.ts` (N6), `pre-summary-stream.ids.task1092.test.ts` (P1).

### Lane X1 (branch `task-1092-x1`): clinician correction lost to a stale Save

**Trace.** ALaaS Save → `POST summary/update_summary_by_session/:sessionId/:eventId`
(`updated-summary.service.ts#updateSummaryBySession`) → `HopeSummaryCacheService.pushEdit` →
`write()` → vox-node `handle.sendFeedback({ kind: 'correction', target: NOTE })` → HOPE
`POST consultations/:id/feedback` with `correction.expectedVersion = target.versionNumber`.
**Root cause:** `write()` takes `target.versionNumber` from a FRESH read of HOPE's current note
(`currentNote()`), not from the version the clinician's editor was opened on, and on
`VERSION_CONFLICT` re-reads and re-sends against the newest version. So the Save edited from v3
always arrived as "edited from v4" and HOPE's existing If-Match check could never fire: v4 (the
section correction) was overwritten by v5, and the EMR copy signed v6 without it. The Save request
from the browser carries no base version at all (`UpdateSummaryDto` = summary, updatedBy,
updatedById), so ALaaS has nothing correct to send.

**HOPE change** (`ConsultationFeedbackService.assertCorrectionBase`, `packages/applications` only):
- A correction's base is `correction.expectedVersion`, else the explicit `target.versionNumber`
  (previously the target version was only the version "rated" and did not guard the write). A base
  behind the item's current version is a 412 `PERSISTENCE.CONCURRENCY_CONFLICT` with
  `metadata: { expectedVersion, currentVersion }` raised BEFORE anything is written (no version, no
  feedback row, no mining job); the idempotency claim is released so the reloaded Save can retry.
  The same base is passed to `appendVersion`, whose own check + `_version` CAS still covers the race.
- A correction naming no base keeps working (additive) and logs `feedback.correction_unguarded`
  (consultationId, contextItemId, currentVersion, credentialClass, clientApp, clientSurface).
- No route, DTO or schema change; no generated artifact changes.
- Test: `feedback/__tests__/consultation-feedback.service.stale-correction.task1092.test.ts` (7 cases).

**ALaaS change still required** (HOPE alone cannot tell a stale Save from a fresh one while ALaaS
sends the current version): see the lane report — the browser must send the HOPE version it edited,
`pushEdit` must use it as `target.versionNumber`, and a `VERSION_CONFLICT` on a Save must surface as
a conflict (reload the latest version) instead of being re-sent against the fresh version.
### Lane NOTE (branch `task-1092-note`): N6, N7, F4, F13, X2, X4, X5

Fixtures are the rerun's own (`.e2e-tools/t1079/r14/out/{e1-R17CA,e2-R17CB}.jsonl`, `note-R17C*.md`; N6 from run A `e1-R17AA.jsonl`); templates untouched — every fix is a post-pass rewrite, re-citation, label or move between existing sections.

- **N6** (live note, `turn-contract.ts`) root cause: the echo guard matched exact guidance sentences, or `;`/ellipsis pieces that are each a 6+ word run of one guidance line. Run A streamed five full guidance lines run into one sentence, the last cut after "never derive or complete it" (5 words), so nothing matched. Now a sentence whose words (loose form, punctuation ignored, 4+ words) are 80% or more words of its OWN section's guidance is dropped. Checked against all 192 distinct live-note sentences of rounds 14–17 under the seeded BREN guidance: the 16 it flags are all guidance or meta text.
- **N7** root cause: rule 5 (`_supported_citations`) keeps a citation when ANY content word of the clause is the cited line's; the regen's encounter-1 complaint shared "little/stairs/climb" with S58 E2. New `_recited_earlier_encounter`: a cited clause whose lines state < 1/3 of its content words while an EARLIER encounter's lines state ≥ 60% is re-cited sentence by sentence to those lines and led `Encounter N (<time>): …`.
- **F4** root cause: round 17's `_without_answer_echoes` read the citation on the reply's own sentence only; "Yes, it is safe with … . Take it after breakfast [S42 E1]." carries it on the second. The utterance is now read to the citation that closes it (≤ 3 sentences of one line) and goes whole when it echoes its line; in a medications / treatment section a reply without "Yes" ("It is safe with …") goes too.
- **F13** root cause: `_label_history` skipped any sentence matching `_ALREADY_HISTORY`, and "previously" alone matches it. A "previously" sentence naming no record whose content words (≥ 2) one dated clinic entry states and no single transcript line states now gets `Earlier record (<date>): `.
- **X2** root cause: nothing checked a "no changes to the plan" claim against this visit's changes, and the regen guard's term diff counted "changes" as lost (v3 gap: "… from the earlier records: changes"). New `no_change_claims.py`: a whole-plan no-change claim is dropped by the post-pass and stripped from the previous version before the guard diffs / restores, when the current encounter changed or started a dosed drug (ledger `dose_change`, a critical dose-change fact, or a non-question transcript sentence with a dose and a change/start/stop verb).
- **X4** root cause: `_cite_named_encounters` cited/labelled uncited earlier-encounter statements only in complaints sections. Examination sections now get the same treatment (`Encounter 1 (…): Heart sounds were normal, no murmur [S34 E1]. …`, one label per block).
- **X5** root cause: no rule told counselling from a reported symptom. New `_counselling_out_of_symptoms`: a "Patient reports …" sentence worded as a side-effect warning, every cited line of which a clinician said, becomes "Patient counselled about …" in the education / consent section (else plan, else in place).
- Tests: `test_postpass_task1092_note.py`, `test_regen_guard_task1092_note.py` (fixture `r17c_fixture_task1092.py`), `turn-contract.guidance-overlap.task1092-note.test.ts`.
- Not done (not this lane's files): the code-built "Today's Recorded Facts" still prints "— note: Yes, it is safe with Metformin and Atorvastatin …" (X8, `recorded-facts.ts`); the whole-document degrade path (`wholeDocumentAsTurn`) still applies no guidance-echo filter.

### Lane W3-C (branch `task-1092-w3c`): N8, F9, X8, N11, T1 (status Review)

Fixtures are round 18's own (`.e2e-tools/t1079/r14/out/{e1-R18AA,e2-R18AB}.jsonl`: finals with speaker labels, `summary.snapshot` sections).

- **N8** (`turn-contract.ts` `withStatedOrdersInPlan`): the early return on a turn that wrote nothing is gone. The coverage still adds only the orders / advice / follow-up / safety net the plan and education do not already carry, so a turn with nothing to restate stays empty. e2 R18's note froze after utt-18 (28 quiet flushes); replayed at utt-46 the plan now gets the metformin increase, amlodipine, stress-test referral, review in 4 weeks and the emergency-department net. The r17c "quiet turn stays quiet" test now asserts it over a plan that states everything.
- **F9** (same file): (a) new last pass `withWholeSafetyNet` - a safety-net lead written without its destination clause ("Take it after breakfast Very important if the chest pain comes at rest.") is split off the sentence it was fused to and, when the transcript completes it within 3 sentences, replaced by the whole advice in the plan (shared `adviceInNoteVoice`, extracted from `statedAdvice`); nothing is guessed when the transcript has no completion. Works with and without speaker labels. (b) `speechAttributionUnsupported` in `withoutUnspokenNarration`: "The nurse suggested / advised ..." is dropped unless a line that role spoke (labelled utterances, else transcript sentences naming the role; a doctor/patient attribution is only judged with labels) states >= half of its words. (c) `withoutSupersededLabelledPlaceholders` takes the note's other sections: a labelled "Current medications: None stated." goes (stored: replaced; new: not added) when another section states the same label.
- **X8** (`harness/recorded-facts.ts`): `ANSWER_CLAIM` - a safety / permission judgement ("is safe with", "can take", "fine to") is the clinician's answer, never a note on the drug line (the round-17 rule only caught a leading "Yes").
- **N11** (`summary/summary.service.ts` `generatePreSummary`): root cause - the pre-summary prompt carried the chained same-day consultations only; the consultation's own earlier encounters (`resolveEarlierEncounters`, which the live prompt already used) were missing, so a revisit's briefing listed the clinic record and not encounter 1's Aspirin. Their recaps are appended to `sameDayPrequelSummary`. Whether the pre-summary agent then keeps the aspirin line is a model matter, not verified here.
- **T1** (`.e2e-tools/t1079/r14/lifecycle.mjs`, untracked): save posts `update_summary_by_session/:sessionId/:eventId` with `baseHopeVersion` of the note it copies; the text copied is the latest note.final after any correction (waits / resumes for a higher version); a section correction's base text is cut from the FINAL note's `summary` headings, not `document.sections` (provisional live rows).
- Tests: `turn-contract.e2e-r18.task1092-w3c.test.ts` (16), `recorded-facts.safety-answer.task1092-w3c.test.ts`, `summary.pre-summary.earlier-encounters.task1092-w3c.test.ts`; `turn-contract.e2e-r17c.task1092-n2.test.ts` quiet-turn test updated.
- Not done / unverified: the exact model turn behind F9(a) at 244.5 s is not recorded in the jsonl, so the test replays the closest turn (education = the fused sentence) and shows the fix on it; the live run has not been repeated.

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
- 2026-10-22 — lane B: N5, N6, P1 fixed (status Review for these items).
### Lane A — N2, N3, N4 (branch `task-1092-a`, `packages/applications` only)

**N2 — late STT speech lands in the encounter that owned the session.** Root cause: every write on the
session-final path (`TranscriptRecordService.ingestSegments`, the streaming aggregate and run record in
`SttInternalService`, the recording part) stamped `consultation.currentEncounterSeq`, so a slow encounter-1
session whose segments landed after the re-visit `open` filed encounter-1 speech under encounter 2. The
late final then also completed encounter 2's *pending* stop and never announced encounter 1 stopped (no
fact ledger for it). Fix: the session job is bound to its encounter — `metaData.encounterSeq`, stamped by
the lifecycle `start` beside `recordingOffsetMs`, or once at the session's first ingest when the start did
not bind it — and every write reads that binding (current encounter only when the job has none). A final
whose session belongs to an earlier encounter no longer touches the current encounter's pending stop and
emits `EncounterStopped` for ITS encounter.

**N3 — a note written before its final never claims coverage complete, and the late final re-finalises it.**
Root cause: encounter 1's stop returned `pending`; the governing run wrote the note a minute later with
coverage `complete`; when the final landed, FULL_TRANSCRIPT v1 on encounter 1 classified as `first` ("owned
by its usual writer" — who had already written), so nothing re-finalised. (In round 17 the final arrived
after encounter 2 opened: the encounter re-finalisation recorded it as an early final and encounter 2's stop
re-finalised the whole visit; the "not the newest recording" log came from the resumed-session path
comparing the FULL_TRANSCRIPT id with per-session aggregates, which is never a match — misleading, not the
cause.) Fix: `persistDraft` asks whether the encounter still waits for a final (stop `FINALIZING_TRANSCRIPT`,
or an open session job bound to the encounter without its `stt-final` marker); if so `complete` is reported
as `unchecked` and the encounter is marked `noteBeforeFinalKey` (cleared by the next note written with the
final in). A governed `first` session final on a marked encounter is re-finalised (governing run superseded,
same claim/trigger rules as every re-finalise). The event handler now logs a governed FULL_TRANSCRIPT final
as "left to the encounter re-finalisation".

**N4 — a section regenerate that joins a pending stop keeps its target.** Root cause: the join branch of
`EncounterRefinalizeService.refinalize` returned `coalesced` and dropped `sectionKeys`; only the stop's
whole-note re-finalise ran. Fix: the section request is queued (Redis, union of sections, latest job); on
`LifecycleChanged` to a written note (IDLE + NOTE_READY, or AWAITING_REVIEW outside a guardrail hold) with
the stop's final folded, it runs as a section regenerate (governed: `sectionKeys` on the supersede marker;
harness-doc: a `section_regen` plan).

**Not done (needs an owner decision):** re-writing an OLDER encounter's own note row when its late final
lands after a newer encounter opened. The governing graph runs one run per consultation and the composer
writes the note for the current encounter over the whole visit, so a targeted rewrite of encounter N < current
needs an encounter target through the supersede marker, the note plan and `persistDraft`. Today that late
speech reaches the current encounter's note (whole-visit re-finalise, now cited to the right encounter) and
encounter N's row keeps coverage `unchecked`.

Files: `consultation/lifecycle/consultation-lifecycle.service.ts`, `consultation/transcript-record/transcript-record.service.ts`,
`stt/internal/sttInternal.service.ts`, `consultation/harness/harness-internal.service.ts` (new optional trailing
`TranscriptionJobRepository`), `consultation/workflow-dispatch/encounter-refinalize{,.service}.ts`,
`consultation/events/consultation-event.handler.ts`, `common/worker-session.ts` (`note-written-event`). No schema,
route or DTO change.

## Change History
- 2026-10-21 — ticket opened from the TASK-1080 owner review.
- 2026-10-22 — lane A (N2/N3/N4) implemented on `task-1092-a`; status of those findings: Review.
- 2026-10-22 — lane X1: stale-base corrections refused with 412 in HOPE (`task-1092-x1`); ALaaS client change specified, not made (status Review).

### Lane UI (branch `task-1092-ui`)

- **N5 (2nd half)**: `OcrEnrichmentProcessor` now sends the Media row's `mimeType` as the multipart part's content type to NLP `/extract`; plain-text attachments (`text/*`, or `.txt/.md/.csv/.log` with a generic type) are read directly and skip NLP (its extractor handles PDF/images only), so the text reaches `extractedText`.
- **Run trace 404**: backend root cause — `WorkflowRunService.getRunTrace` called `listSteps`, which 404s on an empty first page ("Trajectory session not found"); a run that exists but has no recorded steps therefore 404'd instead of returning an empty / pruned trace. It now treats that 404 as zero steps. Console: when the trace read is 403/404 the page shows the run header (h1) from `GET admin/workflow-runs/:id` plus "Step details aren't available for this run"; the live trace stream is no longer opened/retried; the generic error path also carries an h1.
- **Contrast**: `--warning` is a FILL token (yellow with dark foreground); darkening it would break fills. The existing text token `--warning-strong` (5.40:1) is used on the "Unassigned"/state badges instead.
- Integration code blocks: `tabIndex=0`, `role=region`, `aria-label`. `/ai-models` inventory query resolves `null`, never `undefined`.
- Small UI: shared `formatDurationMs` (workflow runs list/trace/node drawer/badge, trajectory timeline); runs list no longer shows a second "Showing N of N" next to the header count; developer route strings removed from the prompt Test run panel and the assign-department dialogs; the document-template Preview heading is screen-reader-only beside the version picker.

Change History: 2026-10-22 — lane UI.
- 2026-10-22 — lane NOTE (N6, N7, F4, F13, X2, X4, X5) implemented on `task-1092-note`; status of those findings: Review.

### Lane B2 (branch `task-1092-b2`, `packages/applications` only): X7–X11
- **X7** — a streaming transcription job no longer ends FAILED/`STT_SESSION_GONE` on a clean, metered stop. The 204 branch of `StreamingSessionService.removeSession` (the loser of the concurrent double DELETE) no longer fails the row (a 404 still does; an unsummarised row is the reaper's). `failStreamSessionJob` also refuses a row whose status is already COMPLETED, and `completeStreamSessionJob` reopens a row an earlier STT-gone verdict failed when a real teardown summary arrives (any other terminal row stands).
- **X8** — Recorded Facts: a medication fact with no dose is a *remark*; it is listed only with the cited line(s) whose words it repeats (≥50% of its content words, inflection-tolerant) and is dropped when no cited line says it. A reply (leading yes/yeah/sure/ok/… or `No,`) is never a remark on a drug. Dosed and stopping statements are untouched. `isUndosedStatement` is now exported from `medication-currency.ts` (single source for the note predicate). The V1i fixture (stored ledger citing S9 for an adherence remark that S9 does not say) now expects the remark to be left out.
- **X9** — `SummaryService.generatePreSummary(consultationId, request, { agentSlug })`: the warm-start adapter passes the graph node's agent (`case-notes-pre-summary`), recorded on the composed-prompt record and the guardrail attribution for the primary and the fallback attempt. Caveat (unchanged seam, see `live-pre-summary.port.ts`): the model is still the tenant's finalize selection.
- **X10** — `stopResult` returns the FULL_TRANSCRIPT ref only when the item has reached the stopping encounter (`encounterSeq >= currentEncounterSeq`); otherwise `contextItemId`/`versionNumber` are `null` and `segmentCount` falls back to the encounter's `segmentSeqHead`.
- **X11** — `ContextService.getPreSummaries` (the only unfiltered pre-summary selector in HOPE; `getLatestPreSummary`, the read model, the composer and the chain already exclude it) now excludes `LIVE_SOAP_SNAPSHOT`. The `presummary` SSE event itself is only ever published by the warm start from a freshly generated pre-summary, so the snapshot-as-`presummary` seen on open of a closed consultation is most likely ALaaS reading `GET consultations/:id/context` items of type PRE_SUMMARY and taking the newest — `metadata.subType === 'LIVE_SOAP_SNAPSHOT'` marks the rows to skip.

Change History: 2026-10-22 — lane B2.
### Lane N2 (branch `task-1092-n2`): F9, X3, X6, the degrade-path guidance echo

Fixtures are the rerun's own frames (`.e2e-tools/t1079/r14/out/{e1-R17CA,e2-R17CB}.jsonl`: finals with `speaker_label`, `section.patch` turns, each turn's transcript cut at its `summary.snapshot` `lastSegmentId`) and notes (`note-R17CA-v1.md`, `note-R17CB-v1.md`, `note-R17CB-section-regen.md`). Templates untouched; no model call.

**F9 (live note, `turn-contract.ts`)**
- (a, e) Root cause, three parts: the stated-orders rule ran only on a turn that wrote the plan (e2's last turns wrote Treatment History / Education); it read the JOINED transcript, where ASR finals carry no closing stop, so "…starting amlodipine 5mg once daily Will the amlodipine make me dizzy?" was one sentence ending in "?" and skipped as a question; and an order behind a lead clause ("Because the sugars are high, I am increasing …") was filtered out. Now: every non-quiet turn; per utterance when the speakers are known; the order is put first ("Starting amlodipine 5mg once daily, for the blood pressure."). It also covers the clinician's advice ("please …" → "Advised to …"), follow-up ("Review in 4 weeks …", to the follow-up section when the template has one) and safety net ("Advised: very important if …; … go straight to the emergency department; do not wait.") — from CLINICIAN utterances only (without speaker labels nothing is guessed), when the plan / follow-up / education (stored + turn) do not already carry ≥60% of its words (a safety net: any emergency destination already written).
- (b) A consent claim stands only when a clinician line (the transcript, without labels) speaks of consent / agreement / permission.
- (c) The r15 narrated-question rule needed a subject ("the doctor asked about"); a subject-less "Asked about / whether / if …" with no answer in the sentence is a narrated question too (the family denial is then written by the r15 rule).
- (d) The complaint-repeat rule in narrative sections now ignores reporting verbs ("being" / "feeling" / "reports"), so "Patient reports feeling a bit tired." does not repeat "… being a bit tired." under History of Illness.
- (f) "The patient confirmed taking Metformin 1000mg …": a "taking" claim for a drug at a dose a non-question line changes or starts it at is not written.
- (g) A "the patient reported / said …" sentence whose words a QUESTION of the transcript carries (≥50%, more than any statement; a vocative "Doctor," is read past) is not written.
- Degrade path: `wholeDocumentAsTurn` applies `withoutTemplateEchoes` per section (by its key), with or without grounding.

**X3 (harness, section regenerate)**
- Post-pass `_continued_changes_reworded`: in a "Continue <drug list>" sentence, a drug the CURRENT encounter's clinician lines changed ("increasing Metformin to …") or started at a dose ("starting amlodipine 5mg") is written as the change ("Metformin increased to 1000 milligrams … [S79 E2, S69 E2]", "Amlodipine started at 5mg … [S79 E2, S70 E2]"); the rest keep "Continue". This also clears the guard's "increased".
- Guard: "Referral" / "referring" / "referred" share the action stem `refer` (non-content), so a present referral line is no lost "Referral". The diet advice was not written back because "minutes" (the regenerate's "Lasts more than 15 minutes") made it read as already stated: duration unit words are filler, like "milligrams"; the advice is now restored.
- The run's "Referral" was grounded by encounter 2's clinician case note ("stress test referral to cardiology; diet counselling booked", `script.json`); the test adds it as the [R2] results row.

**X6 (harness post-pass)** `_ruled_out_as_not_suspected`: a "<condition> ruled out / excluded" whose cited lines state no result that rules it out ("no signs of", "ruled out", "negative for") and either the claim says "pending" or a cited line only doubts it / defers to tests ("I do not think …", "we need tests", "must rule out") becomes "<condition> not suspected at this time; tests ordered".

Tests: `realtime/__tests__/turn-contract.e2e-r17c.task1092-n2.test.ts` (20), `harness/tests/unit/note_plan/test_postpass_task1092_n2.py` (10).

Change History: 2026-10-22 — lane N2 (F9 rerun items, X3, X6, degrade-path echo filter) implemented on `task-1092-n2`; status of those findings: Review.

### Gate-fix lane (branch `task-1092-gfix`): older tests the wave-2 merge broke

| Failing test | Verdict | Change |
|---|---|---|
| r6 `note text that restates the transcript in the third person is kept` | Code bug (N2 F9 g) | The reported-question filter judges only with utterance boundaries: a joined transcript without ASR stops ran "… The tightness is a bit better today … should I come back?" into one "question", so a plain third-person restatement was dropped. |
| r13 `a plan sentence in Presenting Complaints … moves to the plan` | Test updated (N2 F9 e deliberate) + code bug found | Every writing turn now restates the stated orders, so the plan also holds the metformin order; the moved sentence is still written once. Probing it found a real duplicate: a moved "Metformin was increased to 1000 mg" was written beside the restated "one thousand milligrams" order. `planForm` now reads "<n> thousand/hundred" as one number (new r13 case). |
| r14 `moved to the plan when the plan does not hold it` | Test updated (N2 F9 e) | The plan carries the encounter's orders before the moved safety net, which is written once. |
| r9 `the review of the PREVIOUS plan is not the current plan section` | Test updated (N2 F9 e) | The current plan holds the stated orders. The case still checks that the previous-plan negative stays in its own section and does not reach the current plan. |
| harness `test_dropping_a_greeting_keeps_the_notes_blank_lines` | Code bug (N2 X3) | "Continue amlodipine 5 mg" became "amlodipine increased to 5 mg" although the visit raised it TO 10 mg. A "Continue" item is now reworded only at the dose the change went to (or with no dose named). New N2 case added. |
| harness `test_the_executor_stores_segment_labels_only` | Test updated (N2 X3 deliberate) | S63 E3 really raised metformin to 1000mg, so "Continue Metformin 1000mg" is now the change ("increased from 500 mg to …"). The case still checks that only segment labels are stored. |

Change History: 2026-10-22: gate-fix lane on `task-1092-gfix`.

### Lane W3A (branch `task-1092-w3a`): N1, N7 (round 18)
- **N1** — a SECTION correction (`target.kind = 'SECTION'`, `sectionKey`) is now spliced into the note instead of replacing it. `ConsultationFeedbackService.correctionWrite` takes the item's content at its current version, locates the section with `replaceNoteSection` (new, `summary/final-note-sections.ts`: the same heading split and the same keys as `GET …/summary/latest` `sections` — document-section key by title, else derived from the heading; first match wins), replaces only that section's body (trimmed correction text), keeps every other character, and appends the merged note as the next version. That write is guarded by the version the merge was built from even when the caller named no base. An empty section gets its body on the line after its heading. No `sectionKey`, a note with no such section, or no headed sections → **422 `SECTION_NOT_FOUND`** (`{ code, message, sectionKey, contextItemId, currentVersion }`), nothing written. NOTE / SEGMENT / TRANSCRIPT corrections still replace the item's content. The X1 412 guard runs first, for every kind. `DocumentSectionRepository` is injected `@Optional()` (keys derive from headings without it). `finalNoteSections` now uses the shared `keyedNoteSections`; its output is unchanged.
- **N7** — history `item` entries carry `metadata: { subType }` when the item's `_metadata.subType` is a non-empty string. Only that field is served, never the whole `_metadata`. This is additive: `ActivityItemMetadata` in `@arcaai/types`, and `metaData` is read in `ConsultationHistoryReadRepository` `ITEM_COLUMNS`. ALaaS's `item.metadata?.subType === 'LIVE_SOAP_SNAPSHOT'` filter (X11) can now match.
- Docs: the feedback create route documents the 422 and the SECTION semantics. `FeedbackCorrectionRequest.content` describes the section body. The history `items` description names `metadata`. Regenerated: `openapi.json`, both portal specs, `vox-node` admin `schemas.ts`. The route manifest has no change.
- Tests: `consultation-feedback.service.section-correction.task1092.test.ts` (12), `consultation-history.metadata.task1092.test.ts` (2). `consultation-feedback.service.task1045.test.ts` "writes a correction…" pinned the N1 bug (a SECTION correction stored as the whole note). It now expects the merged note.

Change History: 2026-10-22: lane W3A (N1, N7) on `task-1092-w3a`; N1 and N7 status: Review.
- 2026-10-22 - lane W3-C: N8, F9, X8, N11 fixed, T1 script fixed (status Review for these items).
### Wave-3 lane B (branch `task-1092-w3b`, `apps/harness` note_plan only): N2, N3, N4, N5, N9, N10, F4

Status of these findings: Review. Fixture: `r18_fixture_task1092.py` (round-18 transcripts, lab report, Today rows, and the stored note texts); tests: `test_task1092_w3b.py`. No model calls.

- **N2** (`regen_guard.py`) root cause: the term diff reads the WHOLE note, and Treatment History still named all four drugs, so the plan section regenerate lost nothing except "control" (history-only). Now, for the current plan section (title "plan", not previous/follow-up), a drug the previous plan ordered with a grounded, non-superseded dose that the plan no longer names is a lost order. The "changed FROM" dose is not counted as the order's dose. It gets its own `ungrounded` gap ("… no longer states the medication orders the previous version of this note stated with a dose: Metformin, Amlodipine, Aspirin, Atorvastatin. Restore them …"). The gateway's `categorizeCoverageGap` reads "with a dose" as `medication`, so the gap is safety-critical. `restore_lost_statements` writes these order statements back as the previous version wrote them, provided every term and value is grounded and every citation known. A history-only indication word (e.g. "control") is allowed when the order cites the current encounter.
- **N10** (`regen_guard.py`) root cause: the gateway's `previousSections` is cut from the consultation's latest note, which for encounter 2's first note was encounter 1's note. If the previous version cites only encounters earlier than the plan's current one, it is treated as an earlier encounter's note: no regression gaps, no write-back.
- **N3** (`postpass._with_dose_origin`): in a clause stating more than one dosed drug, the origin goes right after the changed drug's own part (split at `;`, `, `, `, and`, ` and `). If that part cannot be placed exactly once, the origin is left out. A single-drug clause is unchanged.
- **N4** (`postpass` person rewrite): a sentence citing a report (`[R…]`) is never rewritten. A capital "I" is treated as a numeral when it follows a capitalised name and comes before a bracket, a colon or a number, and also after "troponin" / "collagen" / "complex" (added to the numeral list). A parenthesised word is never conjugated; the verb search skips it.
- **N9**: a sentence citing only clinician lines (lane NOTE's `_clinician_labels`) keeps its "me", and "back to me" becomes "back" ("Please come back today with the results"). "I"/"my" still follow the existing rewrite.
- **N5** (`_recited_earlier_encounter`): the cited encounter's other lines are searched first; a clause they support (60% or more) is re-cited to them with no lead. It is labelled "Encounter N" only when no line of its own encounter supports it.
- **F4** (`_safety_answers_to_counselling`, after `_answer_echoes_out`): in a medications / treatment section, a drug-safety statement ("safe with …", "interact…") citing a patient-side question or the line right after one moves to the education / consent section (written once), or is removed when the note has none.
- Tests updated deliberately: r13 `changed_from_dose_stated_as_current…`: the stale TH dose is still never restored, but the plan's dropped metformin order is now restored (N2). r9 `genuinely_dropped_word`: two gaps, one of them the order gap (N2). r17 `ledger_row_prefix`: the previous version now also carries an encounter-2 section, so it is encounter 2's own note (N10).

Change History: 2026-10-22: wave-3 lane B on `task-1092-w3b`.

### Gate-fix lane 2 (branch `task-1092-gfix2`): older tests the wave-3 lane C merge broke

Status: Review. Four old tests (r14 (d), r15 (c) ×2, r16 (b)) pinned the plan's safety net as the cut sentence "Very important if the chest pain comes at rest.". Since W3-C's `withWholeSafetyNet` (F9: "the safety net cut mid-sentence"), that sentence is completed from the transcript up to its emergency-department clause. That is a deliberate owner-decided change, so these expectations now assert the whole safety net. No duplicate was found: the net is still written once, Education still does not repeat it, and orders the plan already names are not added again.
- Code defect found and fixed (`withWholeSafetyNet`): when the lead was in the plan section itself, it was removed and the completion appended at the END. That left the doctor's next words ("Do not wait.") orphaned ahead of the orders. A lead the target section writes is now completed in its place; a lead in Education / another section still moves to the plan.

Change History: 2026-10-22: gate-fix lane 2 on `task-1092-gfix2`.

### Lane W4-B (branch `task-1092-w4b`): D3, D4, D8, N11 (status Review)

Round 19 defects, `packages/applications` only. Tests first, each seen RED.

- **D3** (`encounter-refinalize.service.ts` `refinalize`): the wave-2 fix queued a section regenerate that joined a stop whose final was not folded yet; a section request that arrived while a re-finalise was IN FLIGHT (claim held, `SUMMARIZING`) fell into the "coalesced" branch and its `sectionKeys` were dropped. That branch now calls the same `queueSectionRegenerate`; the note-ready handler already runs a queued request as a section regenerate once the in-flight note is written (governed: `supersedeGoverningRun` with `sectionKeys`; harness-doc: `section_regen` plan). A whole-note request that joins an in-flight run queues nothing (unchanged).
- **D4** (`fact-ledger.processor.ts`, `fact-ledger-job-probe.ts`, `note-input-composer.service.ts`): root cause is stronger than "never re-run after recovery". A job that exhausts its 3 attempts stays in the queue as FAILED (`removeOnFail: 100`) under the same id, and every later trigger for that input (`enqueue` with the digest-keyed `jobId`) collapses onto it, so the ledger could never be rebuilt. New `FactLedgerQueue.retryIfFailed`: a FAILED job is removed and enqueued afresh with `retried: true` in its data; a job already flagged is never re-run (once per encounter + input). The composer's `attachCurrentLedgers` calls it once, the first time a ledger is missing; the re-run job is live, so the existing bounded wait (and its extension while the job is live) holds the note for it. `retryIfFailed` is optional on the probe interface (older wiring behaves as before). Never throws.
- **D8** (`consultation-feedback.service.ts` `correctionWrite`, `final-note-sections.ts` `containsNoteHeading`, `feedback-policy.ts`): a SECTION correction whose body contains a `##` heading line or a line that is only a bold phrase (`**Title**` / `**Title:**`, at most 80 characters, the client's own heading rule) is 422 `SECTION_CONTENT_INVALID` (with `sectionKey`, `contextItemId`, `currentVersion`) and nothing is written. A bold word inside a sentence, bullets, numbered lists and `#12` are accepted. NOTE / SEGMENT / TRANSCRIPT corrections are unchanged. The check runs before the section lookup (a row-independent body check); the stale-base 412 still precedes both.
- **N11**: the input check. A ledger stating the aspirin renders into the encounter's recap under `Medicines` and `resolveEarlierEncounters` prints it (test pins this). The w3c fixture used a recap section key `medications` that the real renderer never writes (`medicines`); the code does not depend on the key, so wave 3's input fix stands for `SummaryService.generatePreSummary`. But the ASYNC route (`POST summary/pre-summary/async` → `PreSummaryProcessor`, what the SDK's `generatePreSummaryAsync` calls) never carried the consultation's earlier encounters at all, and no chained same-day prequel either: the processor now passes `resolveEarlierEncounters` as `sameDayPrequelSummary`. Then the deterministic post-check (both paths, after the allergy guard): `pre-summary-started-medications.ts` reads the started medicines from the earlier encounters' recaps (`Medicines` lines with a start verb, plus a start-verb line carrying a dose under `Sent for` / `Still open`; no stop verb, no allergy), and for each drug the pre-summary text never names adds `- <recap statement> (from Encounter N)` right under its "Medications Prescribed" heading, else as a final "Medications Prescribed (earlier encounters of this visit)" block.
- Tests: `encounter-refinalize.late-final.task1092.test.ts` (+3), `fact-ledger.job-live.task1079.test.ts` (+10), `note-input-composer.ledger-wait.task1079.test.ts` (+3), `consultation-feedback.service.section-correction.task1092.test.ts` (+5), new `pre-summary-started-medications.task1092-w4b.test.ts` (12).
- Not done / unverified: the controller's OpenAPI text for the feedback route still lists only `SECTION_NOT_FOUND` for 422 (editing it regenerates `openapi.json`, the route manifest and the portal; left to the orchestrator's artifact pass). The chained same-day prequel and test results still do not reach the async processor's prompt (only the earlier-encounters block was added). Nothing run live; whether the pre-summary agent keeps the aspirin line on its own is a model matter, the post-check covers it when it does not.

Change History: 2026-10-22: lane W4-B on `task-1092-w4b`.
### Wave-4 lane A (branch `task-1092-w4a`, `apps/harness` note_plan only): D5, D9, F1, F3, F13, N5 (round 19)

Status of these findings: Review. Fixture: `r19_fixture_task1092.py` (round-19 transcripts from `e2-R19AB.jsonl`, encounter 1 S1–S44 and encounter 2 S45–S84, plus the v1 / whole-regenerate v2 note texts). Tests: `test_task1092_w4a.py` (18). No model calls; templates untouched.

**Common root cause.** Round 19 ran with **no fact ledger**: the gateway logged "Fact ledger not current after the wait" and stored every version `coverageStatus=unchecked`. Every dose check (the indication guard's drug list, the stale-dose check, the regen guard's current doses) read its drugs and doses from the ledger only. With the ledger absent, all of them did nothing.

- **D5 / F1 (`coverage._current_doses`)**: when `criticalFacts` is absent and there are no ledger rows, the current doses are read from the verbatim transcripts (`_transcript_dose_statements`). For each sentence that is not a question, each drug it names gets the doses in that drug's own part of the sentence. A drug here is a word an input states right before a dose. The dose a change names as changed FROM is excluded. Statements rank by encounter, then line, then change before a plain statement, the same way ledger rows rank.
- **F1**: `stale_doses` no longer stands down without a ledger. `check_coverage`'s unchecked result now also carries the stale-dose gaps ("… as current; this visit changed it to …", which the gateway reads as a medication gap, safety-critical). Because an unchecked coverage is never re-checked, the executor settles these gaps on the stored note (`settle_unchecked_stale_doses`). The v2 list is now stored as "Medications: Metformin 500 mg BD (since increased to 1000 mg) and Atorvastatin …".
- **D5 (`indications.py`, executor, `regen_guard`)**: the guard now runs on the regenerate with the drugs taken from the transcripts. On a regenerate it also reads the previous version: a wrong indication is replaced by the one the previous version gave the same drug ("due to high sugars"), when the drug's own sources state that condition. Otherwise the old rule applies (the drug's own "for …", or drop the phrase). `indication_regressions` handles the case the guard cannot repair: a drug whose indication in this section no source of the drug states, where the previous version gave it its own. That drug becomes a regression gap carrying "with a dose" (medication, safety-critical).
- **F3 (`postpass._continued_today_unlabelled`, last post-pass step)**: this covers a sentence saying a dosed drug is continued, where the current encounter's clinician line continues that drug by name ("Continue the aspirin and the atorvastatin as before", with no dose) and the drug was not changed or started today. Such a sentence loses its "Earlier record (…)" or "Encounter N (…)" label. It cites that line first, then today's line stating its dose when one exists. A sentence with no label that already cites today is left alone (the N2 X3 case).
- **F13 (`postpass._framed_record`)**: framing words ("history", "noted", "taking") are no longer counted when deciding which earlier record restates a sentence. The v2 sentence "History of hypertension was noted, and the patient stopped taking amlodipine 5 mg once daily in 2026." now gets `Earlier record (2025-11-14): `. A sentence the transcript states is still never labelled.
- **N5 (`postpass._recited_earlier_encounter`, `_uncited_into_encounter_block`)**: for a clause citing both today's line and an earlier encounter's line, today's cited lines are read alone. When they state less than a third of the clause and the earlier encounter's lines hold at least 60%, the clause is re-cited to that encounter and labelled (v2: "[S53 E2, S9 E1]" becomes "[S5 E1, S6 E1, S9 E1]" under Encounter 1). An uncited sentence right before an `Encounter N (…):` sentence, held by that encounter's lines (at least 60%, and more than today's lines hold it), is cited and put under the label (v1's opening).
- **D9 (`regen_guard._todays_wording`, `postpass._without_heading_echo`)**: some history-only terms are no longer treated as earlier-record terms. This applies to a term the previous version states only in statements citing nothing but the current encounter, where each of those statements still survives in the note: all of its today-grounded terms are still present, and there is at least one. v1's "brief episode … [S55 E2]" is therefore no "earlier records: episode" gap. An emptied section keeps every loss. A compound heading's first part counts as a field label only up to two words ("Prepared By"). "Review of previous plan:" is a heading echo and is stripped, also when it follows a dated "Earlier record (…): " label.
- **Not done / observed**: in the v1 replay with Investigations given as "Not discussed", the first run writes "Good. The patient's ECG is normal. … [S48 E2]" (a transcript copy with "Good." included). This happens at HEAD too, outside this lane's findings. `mypy` reports one pre-existing error, `coverage.py` repair_directive `str | None` index, also present at HEAD.

Change History: 2026-10-22: wave-4 lane A on `task-1092-w4a`.

### Lane D1 (branch `task-1092-d1`): D1, the guardrail judge down after Stop (status Review)

Owner decision (2026-10-22): keep fail-closed (no note without the guardrail judge, no opt-out) but BOUND the wait.

- **Root cause.** The note composer's context judge (`note-input-composer.service.ts` `judgeContext`) answered a judge outage with the retryable 503 `GUARDRAIL_UNAVAILABLE`. On the live handoff that is "not ready yet", so the governed run's handoff poll (`workflow.py` `_poll_live_outputs`) asked again every 15 s until `LIVE_HANDOFF_MAX_WAIT_SECONDS` (7200), with the consultation SUMMARIZING and nothing failed.
- **Bound.** New setting `consultation.note.safetyCheck.unavailableMaxWaitSeconds` (global-kv, tenant → SYSTEM, open-to-default, default 300, 30–3600 so it always ends before the harness's 7200 s ceiling). The composer remembers when the judge first failed for a consultation's note (Redis `note-safety-check:outage:<tenant>:<consultation>`, epoch ms; TTL bound + 600 s, refreshed on each failure, so a quiet gap starts a new outage) and forgets it on the next verdict. Once the outage has lasted the bound, it refuses with 503 `SAFETY_CHECK_UNAVAILABLE` (retryable) instead. A preview (`cache: false`) is never bounded; an unreadable marker keeps the retryable answer (never a failure on a guess).
- **Fail closed on the new code.** `SAFETY_CHECK_UNAVAILABLE` (exported from `note-plan.types.ts`) joins `NOTE_INPUT_EXCEEDS_CONTEXT` / `NOTE_MODEL_CONTEXT_UNDECLARED` on all four note paths: the live handoff (`live-documentation.service.ts`, remembered on the record, processing FAILED with the reason, the note node handed `note_plan_error`), the loop ending (`loop-context-signal.service.ts`), the harness-doc re-finalise (`encounter-refinalize.service.ts`) and the harness-doc start (`note-generation.service.ts`). `setProcessing(FAILED, reason)` publishes the lifecycle event (`processing: FAILED`, `processingReason: SAFETY_CHECK_UNAVAILABLE`); watched note jobs settle FAILED on it (`NoteGenerationService.onLifecycleChanged`).
- **Harness: no workflow change.** The handoff now answers `ended` with `note_plan_error`, so the walk's poll loop ends there; the finalizer degrades with that code and reports the failed note (existing TASK-1045 path), the critical `core.output` fails, and the run ends FAILED rather than RUNNING. `workflow.py` / `caps.py` / `activities.py` are untouched, so no replay risk (replay-compat suites run anyway: 58 passed).
- **Retry.** The existing `POST consultations/:id/summary/async` already treats a FAILED consultation as "written" (`explicitFirstRequest`) and supersedes the governing run; a superseding run composes again (the remembered failure is per run). Pinned by tests for encounter 1, a later encounter and the harness-doc lane.
- **No schema / DTO / route change:** `processingReason` is an open string column, so no migration and no artifact regeneration.
- Tests (each seen RED first, then GREEN): `note-input-composer.safety-check-bound.task1092.test.ts` (9), `live-documentation.handoff-safety-check.task1092.test.ts` (5), `loop-note-plan.safety-check.task1092.test.ts` (1), `note-generation.safety-check.task1092.test.ts` (2), `encounter-refinalize.safety-check-retry.task1092.test.ts` (4), harness `test_safety_check_unavailable_task1092.py` (2, pins the pass-through; no harness code changed).
- **ALaaS (read-only, `design/web-ui-shadcn-redesign`).** The broker passes the reason through verbatim (`consultation-broker.service.ts:3733-3739` `note.progress` with `reason`, then `note.failed` at :3754) and the web UI already shows a failure card with a Retry button (`noteProgressModel.js:321`) that re-requests the note (`generate` → `handle.generateSummary`). But the copy is generic: `readableReason` hides a machine code, so it reads "The case note could not be written. Retry to try again.", and after a reload only `NOTE_GENERATION_FAILED` restores the failure card (`noteProgressModel.js:169-173`). Mapping proposed to the orchestrator (not applied here).
- Not done / unverified: nothing run live. The judge outage start is measured per consultation, not per encounter.

Change History: 2026-10-22: lane D1 on `task-1092-d1`.

### Lane W5-B (branch `task-1092-w5b`): N-R19-1, X8, F7 (status Review)

Frames: round 19 rerun, `.e2e-tools/t1079/r14/out/{e1-R19BA,e2-R19BB}.jsonl` (the Malayalam metformin line S16, the aspirin/question pair S55/S74, the encounter-1 recap sections).

- **N-R19-1** (`harness/recorded-facts.ts`): the block is English, so a medication / allergy statement whose letters are mostly non-Latin is never printed. The rule is the recap's, now shared (`fact-ledger/non-latin.ts` `isMostlyNonLatin`; `encounter-recap.renderer.ts` imports it). Order: another listable ledger fact that states the same substance in English (listed on its own); else an English sentence of a cited line that names the substance with a dose (no non-Latin letter in it; cited to that line); else the fact is left out and reported through the new optional out-parameter `omitted` of `renderRecordedFacts` (`harness-internal.service.ts` logs the fact ids at warn). On the R19 frame S16 has no English sentence for metformin, so the line is omitted. The block has no output-language input (its heading and subtitle are English), so the English rule is unconditional.
- **X8** (same file, `remarkCitations`): a question is never listed for a drug, dosed or not - ends with "?", opens with an interrogative word, or opens with an auxiliary followed by its subject ("Did you…", "Have you…", "Is the…"). "Did not take the aspirin" stays a note.
- **F7** (`fact-ledger/encounter-recap.renderer.ts`): Findings also takes an examination finding the extractor filed as `other` / `negation` (key `exam:`/`vital:`/`result:` or an examiner phrase: heart sounds, murmur, chest clear, swelling in legs, air entry, oedema, …; a patient-reported symptom filed as history stays under Reason). A medicine stated in another script is named in English from its key (`medication:metformin` -> "Metformin", with a dose only from the fact's own `numbers`), unless an English fact already states it; the statement is still recorded in `omitted`. An `order` fact that is an administration instruction ("Take it after breakfast") and names no test, scan, sample or referral moves to Medicines.
- Tests (each seen RED first): `recorded-facts.non-latin.task1092-w5b.test.ts` (8), `encounter-recap.renderer.task1092-w5b.test.ts` (7).
- Not done / unverified: nothing run live. R19 showed an empty Findings and a Recorded Facts block with no Vitals line for encounter 1 even though the BP/pulse were spoken (S26); if the stored ledger holds no vital/exam fact at all (extractor miss, not a kind drift) the renderer cannot recover it - the fact ledger itself was not available in the frames.

Change History: 2026-10-22: lane W5-B on `task-1092-w5b`.
### Wave-5 lane A (branch `task-1092-w5a`, `apps/harness` note_plan only): N-R19-2, F3, N5, D9, N-R19-3, -5, -6, -7, -8 (round 19 rerun)

Status of these findings: Review. Fixture: `r19b_fixture_task1092.py` (the rerun's transcripts from `e2-R19BB.jsonl`, encounter 1 S1–S40 and encounter 2 S41–S86, the clinic records, Today / previous-plan ledger rows written from the notes' Recorded Facts, and the stored note texts). Tests: `test_task1092_w5a.py` (22). No model calls; templates untouched.

- **N-R19-2, F3 (`postpass._consultation_statements_not_records`)**: run before the round-10 label check and again as the last post-pass step, so a label added by any later step (the "(from 2025-11-14 record)" form, a dropped citation's record label) is caught. Each `;`-part of an "Earlier record (…):" sentence is read alone. A MEDICINE part (it names a dosed drug) that a transcript line of this consultation states (every drug named, every number and three quarters of the words; each dosed drug's own item read alone) leaves the label. It is cited to that line, written under "Encounter N (…):" when only an earlier encounter states it, and placed before the record's own parts, which keep the label. "Earlier record (2026-06-20): Atorvastatin ten milligrams at night, and Aspirin 75mg after breakfast [S74 E2]; Type 2 diabetes on metformin 500 mg BD; Advised diet control." becomes "Atorvastatin ten milligrams at night, and Aspirin 75mg after breakfast [S74 E2, S16 E1]. Earlier record (2026-06-20): Type 2 diabetes on metformin 500 mg BD; Advised diet control."; the aspirin becomes "Encounter 1 (…): Take Aspirin 75mg once daily after food [S33 E1]". Allergies and results are not touched: round 11 / TASK-1078 r10 pin a clinic sheet's allergy or result as the record's even when the transcript repeats it (owner rule conflict, see below).
- **N5 (`postpass._todays_lines_out_of_encounter_block`, last step)**: after an "Encounter N (…):" lead, a sentence on that line whose first transcript citation is the current encounter's leaves the block and is written before the lead. A sentence that one of encounter N's own lines states whole stays and is re-cited to that line (the miscited "Very important if the chest pain comes at rest [S85 E2]" → S36 E1). Sentence level only.
- **D9**: `_without_heading_encounter_echo` also strips the bracketed form "Review of previous plan (Encounter 1, <time>):" → "Encounter 1 (<time>): ". `regen_guard._GENERIC_RECORD_STEMS` (available, control, recent, overall, general, usual): never a history-only lost term, so no "check against the earlier records: control, available, recent" gap.
- **N-R19-3 (`postpass._one_part_per_statement`, after `_record_label_once`)**: a colon right after `;` / `,` is removed. Within a sentence, a `;`-part whose every word another part states (two words at least) is removed, and the kept part takes its field label: "Earlier record (2026-06-20): Medications: Metformin 500 mg BD for diabetes."
- **N-R19-5 (`postpass._existing_medicines_not_started`)**: a "started" sentence whose dosed medicines its cited lines name, when no line of this consultation starts any of them, becomes "Already taking Metformin 500 mg BD for type 2 diabetes and Atorvastatin 10 mg at night [S16 E1]." Aspirin (S33 "I am also starting …") keeps "started". Earlier-record sentences are left as written.
- **N-R19-6 (`coverage.expand_citation_ranges`)**: "[S71-S73 E2]" (also "S71–73", "S71 E2-S73 E2") is "[S71 E2, S72 E2, S73 E2]" when every label is an input's (ascending, at most 8). Applied in the executor right after each answer is parsed (plan calls and the repair) and in `strip_unknown_citations`.
- **N-R19-7 (`coverage._advice_paraphrased`)**: a `plan` fact whose term its cited line never says (S73 "So keep them occasional", term "fruit frequency") counts as stated when the note names a word of the term AND every content word of the line, cited or not.
- **N-R19-8 (`postpass._orphan_fragments_joined`)**: a sentence of four words at most that is only a fragment of the line it cites ("Do not wait [S36 E1].") joins another regenerated section's sentence citing the same line ("… emergency department. Do not wait [S36 E1].") and leaves its own section (Not discussed when emptied).
- Tests updated deliberately (they pinned today's sentence AFTER an encounter-1 block, the N5 defect): task1076 `…reading_in_the_current_examination…`, r10 `…states_lead_in_mid_line…`, r9 `…complaint_another_section_states…`, note `n7_encounter_1s_complaint…`. r17 `f3_a_superseded_dose…`: "Metformin 500 mg BD [S76 E2]" is now "Encounter 1 (…): Metformin 500 mg BD [S19 E1]" (S19 E1 states it, so per N-R19-2 it is encounter 1's, still never today's).
- **Owner rule conflict (not resolved here)**: the brief's rule ("a statement a transcript line of THIS consultation states must never get an earlier-record label") also covers allergies / results, but round 11 / 12 / 13 and TASK-1078 tests pin "Earlier record (2025-11-14): Allergy: penicillin (rash) [S5 E1]" as the record's. This lane applies the rule to medicine statements only.
- Not done / observed: the exact raw model text behind the aspirin label is not in the evidence (only stored notes and stream frames). The "(from <date> record)" path is one confirmed way to produce it; the final guard covers any path. The Treatment History still keeps "Earlier record (2026-06-20): Medications: Metformin 500 mg BD for diabetes." The Malayalam-numeral S16 is not read as "500", so that record part stays labelled. A clause-level split of a mixed sentence inside an encounter block (N5) is not done. `mypy` still reports the pre-existing `coverage.py` repair_directive index error.

Change History: 2026-10-22: wave-5 lane A on `task-1092-w5a`.

### Lane NL (branch `task-1092-nl`): no word is filtered for its script (status Review)

Owner directive 2026-10-22: "For English transcription, we accept the Malayalam-mixed text as a model limitation. Do NOT filter any words." English sessions run the ml-en model, which writes some English words in Malayalam script (`metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ്`). Every place that dropped, omitted, replaced or translated text because of its script now lets it through unchanged. Detection, metrics and logging stay. The note's output-language policy is not touched.

| Place | What it did | Now |
|---|---|---|
| `harness/recorded-facts.ts` `renderRecordedFacts` (w5b N-R19-1) | A mostly non-Latin medication / allergy statement was left out, or replaced by another fact's / a cited line's English sentence. | Removed. Listed verbatim. `omitted` out-parameter, `OmittedRecordedFact`, `englishStatementOf`, `substanceOf`, `isListable` deleted. |
| `harness/harness-internal.service.ts` | Warn log of the omitted fact ids. | Removed (nothing is omitted). |
| `fact-ledger/encounter-recap.renderer.ts` (r17 lane R, w5b F7) | Mostly non-Latin fact dropped (`omitted: non_latin_script`), or a medicine rewritten from its key in English. | Removed. Statement shown verbatim. `omitted`, `RenderRecapOptions.outputLanguage`, `englishMedicineLine` deleted. |
| `fact-ledger/non-latin.ts` `isMostlyNonLatin` | The shared rule for the two above. | File deleted (no users left). |
| `live-documentation/realtime/entity-hygiene.ts` `latinScriptOnly` (r15 lane V f) | Live chip with a non-Latin letter dropped while the output language was English. | Removed. |
| `live-documentation.service.ts` `entityHygieneFor` | Set `latinScriptOnly` from the platform output language. | Removed. |
| `key-findings/encounter-key-findings.service.ts` + `.module.ts` + `build-key-findings.ts` (r15-k2) | Key Findings with a non-Latin letter dropped for English notes; read the output language for it. | Removed, with the `EffectiveSettingsService` injection and `EffectiveSettingsModule` import that only served it. |
| `live-documentation/realtime/script-guard.ts` `repairTurnScript` + `live-documentation.service.ts` `guardTurnScript` / `translateSectionText` (TASK-1001 wave 4) | Each live-note section write carrying Indic script got a translate-only LLM call and the translation replaced the text. | Removed. Writes stand as written. Detection kept: `countScriptWrites`, logged per flush as `turnScriptWrites` (count only; replaces `turnScriptRepairs` / `turnScriptRepairsUnresolved`). `translateOnlyInstruction` (`summary-language.ts`) and `LIVE_SECTION_TEXT_REGION_KEY` (`live-guardrail.ts`) deleted (no users left). |
| `fact-ledger/fact-ledger-medication-name.ts` `words` (r15 lane K) | Tokenised on `[^a-z0-9]`, so a medication fact whose drug name the ASR wrote only in Malayalam had no drug word and was dropped from the ledger. | Tokenises on any script (`\p{L}\p{M}\p{N}`). The drug-word check itself (a cited line says it; fragments are no drug) is unchanged. |
| `apps/harness/.../note_plan/coverage.py` `_malayalam_doses` / `_normalise` | Reads Malayalam number words before a unit as English for dose COMPARISON (r15 #4). | Kept: a comparison view, never written back. Removing it would make a correct Malayalam-stated dose look unsupported. |
| `recorded-facts.ts` `contentWords` (X8 remark support) | Latin-only words; a wholly Malayalam remark has no words, so it keeps all its citations. | Kept (drops nothing for script). |
| `turn-contract.ts` (`MATCH_TOKEN`, `LETTER`) | Script-aware tokenisers for similarity / abbreviations. | Kept (no filtering). |
| `summary-language.ts`, `pre-summary-variables.ts`, `summary.service.ts`, `platform-output-language.ts`, `defaultOutputLanguageInstruction` | Output-language policy (note written in English). | Kept (not about script). |
| `apps/stt` `inference.py` `_is_script_mismatch` / `_report_script_mismatch` / `_record_script_profile`, `language_modes.py`, `core/metrics.py`, `log_safe.py` | TASK-946 tripwire: one `status: degraded` / `script_mismatch`, a metric, a WARNING; the text still publishes. Also clears the decoder carry-forward prompt after a wrong-script final. | Kept. Detection only; the carry-forward is decoder context, not output. |
| `apps/stt` filler gate (`_MALAYALAM_FILLER_FORMS` beside `uh`/`um`), `whisper_cpp_asr.py` char-loop collapse, `local_agreement_streamer.py` no-space joining, `lexicon.py` Malayalam no-op, danda normalisation | Hallucination / formatting rules that apply to any script. | Kept (not a script filter). |
| `apps/harness` note_plan `postpass.py`, executor, composer | No script filter found. | Untouched. |

Tests (TS RED seen first: 17 failing before the change, all green after):
- Rewritten because they pinned the filter: `recorded-facts.non-latin.task1092-w5b.test.ts` (N-R19-1 block → pass-through; X8 kept), `encounter-recap.renderer.task1079-r17.test.ts` (drop/omitted case → verbatim; the `outputLanguage: 'ml'` case removed with the option), `encounter-recap.renderer.task1092-w5b.test.ts` (English-name F7 cases → verbatim), `encounter-key-findings.latin-script.task1079.test.ts`, `live-documentation.live-chips-script.r15.task1079.test.ts`, `entity-hygiene.r15.task1079.test.ts` (f), `live-documentation.ner-hygiene.task1076.test.ts` (no `latinScriptOnly` in the hygiene), `script-guard.task1001.test.ts` (`repairTurnScript` → `countScriptWrites`), `live-documentation.script-guard.task1001.test.ts` (end to end: verbatim publish/persist/snapshot, no translate call, `turnScriptWrites` count).
- Removed because the method is gone: the `translateSectionText` cases in `live-documentation.attribution.task1050.test.ts` and `live-documentation.guardrail.task1050.test.ts`.
- New: `fact-ledger.medication-name.malayalam.task1092-nl.test.ts` (3), `apps/harness/.../note_plan/test_task1092_nl_malayalam_passthrough.py` (5, post-pass keeps the words, coverage raises no gap, the dose comparison still works), `apps/stt/tests/unit/streaming/test_task1092_nl_malayalam_passthrough.py` (5, final and partial published word for word, tripwire still reports). The harness and STT files pass on the base too: nothing filtered there, so they guard against a regression.
- Not done / unverified: nothing run live. Templates and prompts (tenant content in the seed) still tell the model to write the note in English; that is output-language policy and outside this lane.

Change History: 2026-10-22: lane NL on `task-1092-nl`.
### Lane DT (branch `task-1092-dt`): the case note follows its Document template exactly (owner directive 2026-10-22)

Status of this lane: Review. Owner directive: "Make sure the summary case-note is generated following exactly and strictly the Document template, depending on context department and visit-type." Templates themselves untouched (frozen); conformance is enforced in code.

**How the template is chosen today (audit).** Consultation open stores `departmentId` (column) and the visit type (`metadata.visitType`, else the parent link, else `new-visit`; per encounter `ConsultationEncounter.visitType`). The governing workflow is the department's assignment with a `visit-type:<key>` selector (`consultation-workflow-dispatch.service.ts`). Its graph has a `n_visit` condition on `trigger.context.visit_type` and two summary nodes that each name a `documentTemplateSlug` (`arcaai-bren-soap-new-visit` / `arcaai-bren-soap-revisit`; `else` → new-visit). The LIVE session evaluates that branch once and freezes the template (`ensureTemplateResolved` → `realtimeDocumentTemplateSlug`), and the governed handoff passes the frozen slug to the note composer. The composer turns the template's compiled checklist into the plan's `headings` (`{key, title}` only; the harness `merge_sections` writes exactly those, in that order, with `Not discussed` for an empty section). `n_finalize` has no visit branch: the final note's shape is whatever the live session froze. Three gaps: (1) every plan composed WITHOUT a slug (harness-doc lane, loop, encounter re-finalize, harness `assemble`) fell back to the tenant default — ArcaAI has none — so the platform SOAP shape; (2) the live lane's cascade, when the consultation carries no governing / selection marker, resolves with `departmentId = null` (`live-documentation.service.ts` `ensureLaneResolved` → `resolveTenantLane(tenantId, null, …)`), i.e. the TENANT default workflow, not the department's; (3) nothing checked the stored note against the template, and nothing durable records which template the final note used (the slug lives only in Redis, TTL 2 h).

**Audit of the evidence notes (`.e2e-tools/t1079/r14/out`, BREN new-visit = 14 sections, revisit = 12).**

| Note | Template expected | Section set / order / exact headings | Extra blocks | Template-rule deviations |
|---|---|---|---|---|
| R19BA v1 (`e1-R19BA.jsonl` note.final, new visit) | bren new-visit | exact: 14/14, template order, exact text | `## Today's Recorded Facts` (code-built, last) | History of Illness carries prior-record text ("Previous history includes … (from previous visit record)") although its SOURCE is today's transcript only; Patient Education & Consent is a fragment ("Do not wait [S36 E1]", w5a N-R19-8); the facts block printed a Malayalam medication line (w5b / lane NL) |
| R19BB v1 + v4 + section-regen + whole-regen (`e2-R19BB.jsonl`, revisit) | bren revisit | exact: 12/12, template order, exact text incl. the en dash in "Plan of Care – Current" | `## Today's Recorded Facts` | "Encounter 1 (… UTC):" blocks inside Presenting Complaints & Updates and Clinical Examination Updates (the template says today's transcript only for both); "Review of previous plan (Encounter 1, …)" lead (w5a D9 rewrites it); Review of Previous Plan mixes today's statements (S56/S63/S64/S75 E2) into the previous-plan recap; Interval Since Last Visit "6 minutes" names no date it runs from (template: "name the date it runs from"); Prepared By & Signatories "Not discussed" although the clinician name was supplied at open (template: fill from metadata); Patient Identifiers "Not discussed" (only synthetic patient data supplied) |
| R14–R18 notes (all) | per visit | exact for every new-visit and revisit note | `Today's Recorded Facts` on all but the ml-en runs | same "Encounter N" blocks (1–4 per revisit note) |
| **R17BB section-regen** | bren revisit | **WRONG TEMPLATE**: `Subjective / Objective / Assessment / Plan` (platform SOAP) on a BREN revisit; 0/12 template sections | facts block | the whole shape — a revisit note in neither BREN template (gap 1 above: the regenerate plan had no slug) |
| R17BB whole-regen | bren revisit | empty note (0 bytes) | — | no note stored |

Template-rule conflicts (not changed, owner decision): the corpus says "omit this heading" for Plan of Care / Plan of Care – Current when no plan was made and for Review of Previous Plan & Adherence when it was not raised, while the platform contract writes every template heading with `Not discussed` (TASK-1092 D4 / w4b). This lane keeps the platform marker (owner: "missing sections get the template's empty marker").

**Changes.**
- `summary/note-template-conformance.ts` (new, pure): `conformNoteToTemplate(note, sections)` — the template's sections in its order under its exact headings (`## <title>`); a heading differing only in case/spacing/punctuation is renamed; text under a non-template heading is MOVED (by name unlabelled, by meaning labelled `Assessment: …`, else kept with the section before it, labelled, and reported); a missing section gets `Not discussed`; a bold body line the client would split on (`**General Exam:**`) is demoted to plain text; the `Today's Recorded Facts` block is kept verbatim after the template's sections; a conformant note is returned byte-identical. `templateMismatch` = fewer than half the note's headings are this template's → `templateConformanceGaps` raises one safety-critical `template_conformance` gap naming the slug, visit type and the foreign headings; unplaced text raises a non-critical one.
- `note-composition/expected-note-template.service.ts` + `.module.ts` (new): the template a consultation MUST follow, derived independently of the live session — visit type as `ensureSubstrateResolved` derives it; workflow = governing run → recorded selection → the DEPARTMENT's assignment with the visit-type selector; template = the slug on the summary node the visit branch reaches (`resolveBranchHandles` + `realtimeDocumentTemplateSlug`), resolved to its pinned version (null when nothing applies; never throws). `conformNoteForConsultation` is the one call every write path makes.
- Write paths: `HarnessInternalService.persistDraft` (first finalize, section regenerate, whole regenerate — every harness delivery) conforms before the recorded-facts block is added and merges the gaps into the coverage (→ `AWAITING_REVIEW`, `NOTE_COVERAGE_GAPS:n`; a minimal report when the run had none). `ConsultationFeedbackService` (SECTION splice and whole-NOTE correction, case-note items only — never the pre-summary) and `SummaryService.updateSummary` (clinician save, RAW/MODIFIED summary only) conform the stored text; they read the resolver lazily through `ModuleRef` (strict: false) so their modules take no new import. Each logs a PHI-free line (slug, visit type, counts, heading titles) when it changed something.
- `NoteInputComposerService.compose`: a request naming no slug plans against the consultation's own template (fixes gap 1 at the source; R17BB would have been planned with the revisit headings). A slug the caller names is still used as named; a disagreement surfaces as the persist-time mismatch gap, never masked.
- Harness `merge.split_sections` (+ `template_match.py`, the same matcher as the TS pass): text under a heading the template does not have is moved into the call's matching section (or kept with the section before it, labelled) instead of dropped; another call's heading is still not written; an echoed recorded-facts block is still left out.
- Gap kind `template_conformance` added to `NOTE_GAP_KINDS`, the Python `GapKind` and the contract fixture `conventions.gapKinds`; `note-coverage-gaps` marks the mismatch gap safety-critical.

**Open for owner decision.**
1. `## Today's Recorded Facts` is NOT part of any template: it is appended to every harness delivery by `withRecordedFacts` in `persistDraft` (TASK-1076/1079), stripped from the next draft's inputs, and not re-added on corrections or saves. Kept as a platform trailer after the template's sections and reported, not removed. Options: keep (approved addition), move it out of the note body into its own item, or drop.
2. "Encounter N (…):" blocks inside current-visit sections of a revisit note (postpass `_label_earlier_encounter`) contradict the corpus's "today's transcript only" SOURCE lines for those headings. Left as is.
3. "Omit this heading" template rules vs the platform `Not discussed` marker (above).
4. Gap 2 (live lane cascade drops the department when no marker exists) is not changed here (`live-documentation.service.ts`, parallel lanes active); the persist-time pass now catches its outcome as a mismatch gap, and the composer default fixes un-slugged plans.

Tests (each seen RED first, except the pre-summary / no-template guards added with the implementation): `note-template-conformance.task1092-dt.test.ts` (13, fixtures = the real R19BA v1, R19BB v4 and R17BB section-regen notes), `expected-note-template.task1092-dt.test.ts` (6), `persist-draft-template-conformance.task1092-dt.test.ts` (5), `consultation-feedback.service.template-conformance.task1092-dt.test.ts` (4), `summary.service.template-conformance.task1092-dt.test.ts` (3), `note-input-composer.expected-template.task1092-dt.test.ts` (3), `note-coverage-gaps.template-conformance.task1092-dt.test.ts` (2), harness `test_merge_template_conformance_task1092_dt.py` (6). Nothing run live; no model loaded; no service started.

Change History: 2026-10-22: lane DT on `task-1092-dt`.

### Wave-6 lane A (branch `task-1092-w6a`, `apps/harness` note_plan only): R20-1, R20-4, R20-6, R20-7, F4, D9, template content rules (status Review)

Fixture: `r20_fixture_task1092.py` — round 20's own finals (`e1-R20AA.jsonl` / `e2-R20AB.jsonl`, S = utterance index + 1, encounter 2 from S54, Malayalam-mixed lines kept as spoken), the stored notes (`note-R20AA-v1.md`, `note-R20AB-v1.md` / `-section-regen.md` / `-whole-regen.md`), and the BREN new-visit / revisit template heading blocks copied verbatim from `07b-arcaai-clinical-content-v3.ts` (templates untouched).

- **R20-1** root cause: X6's `_RULED_OUT` matched the "ruled out" of "heart must be ruled out" (an intent) and rewrote it "must be not suspected at this time; tests ordered". A "ruled out" after `must / should / needs to / has to / will / yet to / to be` is never rewritten, and the stored inversion is turned back into "must be ruled out; tests ordered". "Earlier record: No … stated in this encounter." (labelled or cited) is a meta remark and goes (`_META_ENCOUNTER`); unlabelled and uncited, the unsupported-negative rule still takes it and reports it.
- **R20-7** root cause: `_restore_return_with_results` (and the other transcript-line restores) converted the line with `_third_person_sentence(raw)` — no speaker known, so the doctor's "me" became "them" — and a sentence citing `[S52 E1, S53 E1]` (patient's "I will come back" beside it) did not count as the clinician's. A sentence citing a clinician line that says "come back to me" is written neutrally ("come back today"), a stored "come back to them" of such a line is undone, and every restored transcript line is converted as the speaker of the lines it cites (`_spoken_third_person`).
- **R20-6** root cause: rule 5 judged the whole clause (all sentences since the last citation); "climbing stairs" in the earlier sentences matched S51, so "Occasional breathlessness at night [S51 E1]" kept it. The sentence a citation closes, sharing no content word or number with the cited lines (no dosed drug, no clinic record covering it), is re-cited to the line(s) of the same encounter stating half its words (S35 E1); the sentences before keep the citation only if it states half of their words.
- **F4** root cause: "The patient was advised, '<answer>'" hid the answer word from `_ANSWER_LEAD`; the drug-safety reply (S47, answering S45 across the doctor's own "Yes" S46) was dropped by the echo rule or kept in Medications; the ledger row "Fine, at a vastet in ten milligrams at night" was written back by `_restore_today_lines`. Now: the advice frame round an answer quote goes and the quote is read as the answer it is; a drug-safety answer (the utterance up to its citation) moves word for word to the education section — never dropped (left in place when no education section is being written); the answer lookback reads over the clinician's lines to the question; an acknowledgement ledger row whose numbers the note states is not restored. Older tests that pinned the drop (`test_postpass_task1092_note.py` F4 ×3, `test_postpass_task1079_r17.py` F4, `test_task1092_w3b.py` "without an education section … goes") now pin the move.
- **R20-4** root cause: the guard is a term diff (words ≥ 6 letters, affirmed): "lift" is short, "no rushing" a negation, "work" short — the lost advice never showed. New statement-level check (`_lost_advice`): a statement of a plan / education / counselling / consent / advice / follow-up / adherence section citing only the current encounter's lines is lost when no sentence of the note cites any of them and the note states < 2/3 of their words; it is an `ungrounded` regression gap quoting the statement, and `restore_lost_statements` writes it back as the previous version wrote it (citations checked). Not raised for an emptied section (its own gap covers it).
- **D9** root cause: a single reworded word ("of the office") and the doctor's acknowledgement ("vastet") read as lost terms. A plain word lost only from statements that survived — every value still in the note and (an acknowledgement, or one lost word with ≥ 3/4 of its grounded terms/values kept) — is no lost term. "…; sugars are high" beside a kept "tightness … better" still is (r13 test).
- **Template content rules** (owner decision 2026-10-22; new `template_rules.py`, read from the template text the note is written with — `plan.system` / the governed lane's composed system, passed by the executor — nothing hard-coded per template; no template text ⇒ no-op):

  | Template rule (as the frozen template states it) | Sections (BREN revisit / new) | Enforced how |
  |---|---|---|
  | `SOURCE: today's transcript only.` | revisit: Presenting Complaints & Updates, Clinical Examination Updates, New Findings & Complications, Plan of Care – Current, Follow-Up & Monitoring Strategy, Patient Education & Consent; new: Risk Factors, Personal & Reproductive, Family History, Presenting Complaints, History of Illness, Physical Examination, Diagnosis, Plan of Care, Education | earlier-encounter content removed (an "Encounter N (…):" block to the next current-encounter sentence, or a sentence citing only earlier encounters); a per-encounter lead on the current encounter's own sentence removed; an "Earlier record (…)" sentence moved word for word to the first heading whose SOURCE permits the prior record (a history heading first: Treatment History & Response / Past Medical & Surgical History), kept in place if that heading is not being written; empty ⇒ "Not discussed" |
  | "State the interval only if the previous visit date is known, and name the date it runs from." | Interval Since Last Visit | "6 minutes" → "6 minutes since Encounter 1 (2026-10-22 10:58 UTC)." |
  | "Every value carries its date." / "Every result carries its date." | Investigations Compared / Investigations | an undated value sentence of this consultation gets the current encounter's date before its citations; applied after the coverage / regression checks (a dated sentence reads as an earlier record's to the coverage check) |
  | Prior-record headings ("prior record for the plan — date it", "the prior record may supply …") | Review of Previous Plan & Adherence, Treatment History & Response, Past Medical & Surgical History, Treatment History, Investigations | untouched (they may carry dated earlier content) |
  | `SOURCE: encounter metadata only` — fill only from supplied metadata | Patient Identifiers / Demographics, Prepared By & Signatories | NOT enforceable here: the note plan carries no encounter metadata (R20-8 is a composer input gap) |
  | Adherence only from what the patient said today; response only as the clinician characterised it; trend arrow only between two dated values | Review of Previous Plan, Treatment History & Response, Investigations Compared | NOT enforced deterministically (judgement) — left to the instruction and review |

  The executor applies the content rules to the stored note before the coverage check (and in `_as_stored`), the date rule last, and the content rules to the previous version before the regression guard (what a rule removes is no regression). The "Today's Recorded Facts" trailer is not touched (another lane).
- Tests: `test_task1092_w6a.py` (36), fixture `r20_fixture_task1092.py`. RED 28 failed / 6 passed → GREEN 36 passed; `tests/unit/note_plan` 1163 passed.
- Not done: R20-2, R20-3 (owner: ledger stays English), R20-5, R20-8, R20-9 (not this lane's files).
- 2026-10-22 — wave-6 lane A (R20-1, R20-4, R20-6, R20-7, F4, D9, template content rules) on `task-1092-w6a`; status Review.
### Wave-6 lane B (branch `task-1092-w6b`, `live-documentation/**`): R20-2, N8/F9, live leftovers, X8 live (status Review)

Frames: round 20, `.e2e-tools/t1079/r14/out/{e1-R20AA,e2-R20AB}.jsonl` (finals with `metadata.speaker_label`, `summary.snapshot`, `section.patch`) and `api20.log` (flush counters). Templates: the real seeded `arcaai-bren-soap-new-visit` / `-revisit` (frozen, untouched), compiled in the tests from `seed/27-document-template-library.ts`. No model calls.

- **N8/F9 root cause (live-only, not in the turn contract).** The live note's flush never received speaker labels. `LiveDocumentationService.attachSttStream` subscribes to `stt:result:<session>` WITHOUT a `sessionEcho`; the gateway echoes the client's `{mic_id, speaker_label}` timeline on the captions subscription only, and ArcaAI's ASR has diarization off, so every final reached `ingestSegment` with no `metadata` and no `speaker`. `speakerUtterances` answered `{}` and every speaker-judged rule stood down: `statedAdvice` (advice / review / safety net — the wave-5 top-up's source) returned nothing, so e2 flushes 7-10 wrote 0 (`appended=0`) and e1 never got the stairs advice or the return visit; the echoed-question (X8) and attribution (F4) guards slept too. The repetition pressure was a symptom, not the cause; the top-up ran and found nothing it was allowed to write. Replayed in unit tests: the e2 155.6 s note at utt-41 writes nothing without labels and writes the diet/lift advice, the 4-week review and the safety net with them. **Fix:** each final is stamped with its `sttSessionId`; before building the turn grounding the flush reads the gateway's Redis mirror `stream-session-marks:<sttSessionId>` (the record `TranscriptRecordService` already reads) and sets `declaredSpeaker` from the span in force over the final's audio (`declaredSpeakerLabel`). One GET per STT session that still has an unlabelled final; nothing awaited when none is pending; never throws (warn + no labels). `speakerUtterances` prefers the declared role (`metadata.speaker_label`, then `declaredSpeaker`) over an anonymous diarizer cluster.
- **R20-2 (`turn-contract.ts` `statementCorrector`).** A symptom a non-question, non-advice transcript line denies ("no X", "denies X", "without X", "X, no"; symptom-like words only: -ing/-ness/-ache or a small symptom lexicon) and no later line affirms (conditions / advice / safety nets never affirm) is not written as present: the asserting clause goes and "Denies X." follows ("No X." when only a clinician stated the negative). Negation is read across the sentence ("No sweating or fainting" is left alone); earlier-time sentences and earlier-record lines are left alone. Applied to the turn and to the stored text (a `replace`, once). Works with and without speaker labels (unlabelled transcripts are split at a capitalised word after a lower-case one).
- **Stale dose (same corrector).** After a clinician order changes a drug's dose ("Increasing Metformin to 1000mg twice daily"), a sentence that states the drug at another dose as CURRENT (is on / takes / current / continues) becomes past tense and the change follows it: "The patient was on metformin 500 milligrams twice a day … at night. Metformin increased to 1000mg twice daily." (the update sentence only when the section does not already state the new dose). Records, earlier visits, past-tense sentences and the order itself are untouched.
- **Coverage top-up:** unchanged; with the labels flowing it now has its input (the r20 test pins e1 stairs + return visit and e2 diet/lift + review + safety net on the real templates).
- **Leftovers:** "none discussed today" (visit scope added to the placeholder scope; a stored one gives way to the orders); labelled placeholders ("Name: Not stated", "Menstrual history: Not discussed.") are placeholders — never written, and a stored one is replaced by the first real statement (deliberate change of TASK-1079 r14 lane V (b), per the owner's round-20 list); meta "… not detailed beyond vitals" and "No new history recorded today." added to the meta patterns; a slashed guidance part used as a label is shortened ("- Drug/contrast allergies: Penicillin with a rash." → "- Allergies: Penicillin with a rash."; "Tobacco/alcohol use:" → the statement alone); the safety-net completion takes the utterance's closing "Do not wait" and a ≤4-word fragment that a longer safety-net sentence of the plan/follow-up/education already contains is not written anywhere (the orphan "Do not wait."); X8 live: an unclosed question ("Any tightness at all while walking from the lab to here.", no `?`) that a CLINICIAN's question carries is dropped (openers no declarative note sentence starts with only).
- **Case note → live note (report).** Case notes DO feed the live note: a CASE_NOTE context item emits `ContextAdded` with its text, the session keeps it in `contextNotes`, and it goes into the prompt and the turn grounding (`transcript + notes`). The turn contract keeps a case-note sentence (checked: "Wife reports occasional nocturnal breathlessness; patient denies orthopnoea." is written as given). The e1 note arrived at 147.7 s, after flush 6 had started; flushes 7-10 had it in the prompt and the model did not write it. Either the model skipped it or the context judge excluded it — neither is visible: the flush log carries no note count and the raw turn is not logged. Suggested follow-up (not done): log `contextNoteCount` / `excludedNoteCount` per flush; or, if the owner wants a clinician's case note guaranteed in the live note, append it deterministically to its home section.
- Tests (RED seen first: 15/22 failing in the r20 file, 5/5 in the service file): `realtime/__tests__/turn-contract.e2e-r20.task1092-w6b.test.ts` (23), `__tests__/live-documentation.declared-speakers.task1092-w6b.test.ts` (5). Deliberately updated: r13 ×3 and r14 ×2 (labelled "Not discussed" placeholders are no longer kept), r14 (d) / r15 (c) ×2 (the whole safety net now ends "; do not wait.").
- Not done / unverified: nothing run live. The graph lane (`buildGraphSegments`) still reads `segment.speaker` only (no tenant graph in this run). Owner rules kept: no script filtering, templates untouched, no model loads.

Change History: 2026-10-22: wave-6 lane B on `task-1092-w6b`.
### Lane W6-C (branch `task-1092-w6c`): R20-5, R20-8, R20-9, F7, X8 recap (status Review)

- **R20-5 (the e2 clinician case note).** Trace: ALaaS `note` → `handle.sendAttachment({kind:'case_note'})` → `CaseNoteAttachmentProcessor` → a `CASE_NOTE` context item stamped with the encounter → `HarnessInternalService.buildAssembleParams` reads `findCaseNotes` and passes it to `NoteInputComposerService` as a cited `R<n>` line of the Results block. No code drops it (the composer always carries the results block; the only silent exclusions are a guardrail `item_excluded` hold and the medical-context judge's `excludedIds`, both of which raise a clinician notice), so the encounter-2 note was in the prompt as one more Results line and the model did not use it (encounter 1's was). It is now the current encounter's fact: the case / work notes are marked `clinicianNote` with the encounter they were written in (`harness/note-inputs.ts` `clinicianNoteResults`), and the composer states the current encounter's (an unstamped note counts as current) in the Today block as `Clinician's note for this visit (Encounter N) [R<n>]: … — part of this visit's record; write it under the heading it belongs to.` The earlier encounter's note is not restated there. Could not confirm from the stored run (ciphertext only) that the model, not the judge, dropped it.
- **R20-8 (metadata sections, interval date).** The composer takes a structured `identity` (`{ patientRegNo, clinicianName }`; `harness/note-inputs.ts` `noteIdentityOf` / `clinicianNameOf`): the registration number is `consultation.metadata.patientRegNo` (what ALaaS supplies at open), the clinician is `consultation.doctorId` resolved through `UserRepository` (profile name, else username). The Today block states them — `Hospital/visit number: …; Date of review: <consultation day>` and `Prepared by: …` — and names the heading each belongs to (matched on the heading title: identifiers / demographics, prepared by / signatories). Nothing is stated that was not supplied (no name, no date of birth: HOPE does not receive them). The template rule does expect these from metadata ("SOURCE: encounter metadata only"; Prepared By "from metadata, not a signature"). The interval is now written with the date it runs from, never its clock time: `write "6 minutes since the previous visit on 2026-10-22"` in both the composer's interval line (two encounters of one consultation) and the same-day prequel's (`harness/same-day-prequel.ts`).
- **R20-9 (key findings).** `key-findings/negated-mentions.ts` + `build-key-findings.ts`: a mention whose every occurrence in the note is negated (a cue — no, not, without, denies, negative for, absent, ruled out … — within six words before it in the same clause, or "absent / ruled out / not seen …" right after it) is no finding, so `heart attack` (from "no signs of a heart attack") and `swelling in legs` (from "No swelling in legs") are gone; where a mention is also asserted ("Ankle swelling was noted") the asserted occurrence is the one located. A cue stops at a clause break (`, ; : ( )`, "but", "however", …). A lexicon (drug) term is never dropped by this rule. Context-only: with no note text nothing is judged. Built inside `key-findings/` because `live-documentation/**` belongs to parallel lanes: the LIVE chips (`groundEntitiesInNote` in `entity-hygiene.ts`) do not get the rule yet - a follow-up for that lane (`isNegatedAt` / `onlyNegatedIn` are exported and reusable).
- **F7 (vitals).** `fact-ledger/fact-ledger-stated-vitals.ts`: after the extractor's facts are mapped, any reading a CLINICIAN line states (BP `n/n` or `n over n`, pulse / HR, RR, temperature, SpO2 — the composer's `readingsStatedIn` parser) that no fact already states is added as a `vital` fact (`vital:blood_pressure` / `vital:heart_rate` …) cited to that line, in transcript order. A patient line, a family line and a question are never read. Because the reading is a ledger fact, the recap's Findings and the note's Recorded Facts Vitals line (and the Today block) all get it. Existing ledgers are not rewritten; a new build or a changed input digest picks it up. `stated-vitals.ts` `laterSentenceBp` now also reads "152 over 94" in a later sentence. **Ledger prompt:** worth adding one clause to the `fact-ledger-extraction` prompt — "a blood pressure or pulse the clinician reads out is a `vital` fact" — but the code fallback makes the vitals independent of it, and the prompt change stays with the open owner decision.
- **X8 recap (questions).** `fact-ledger/fact-statement-question.ts` (`isQuestionStatement`, the w5b predicate moved out of `recorded-facts.ts`, plus a leading connective: "And does it go anywhere?") is applied by `renderEncounterRecap` to every fact: a question is never a Reason, Finding or any line. "Did not have a cough" stays.
- Tests (each seen RED first): `build-key-findings.negated.task1092-w6c.test.ts` (4), `fact-ledger.stated-vitals.task1092-w6c.test.ts` (4), `encounter-recap.renderer.questions.task1092-w6c.test.ts` (2), `note-input-composer.clinician-notes-identity.task1092-w6c.test.ts` (7), `harness/__tests__/note-inputs.task1092-w6c.test.ts` (5). Pinned strings updated: the five `same-day-prequel.*` interval tests and `note-input-composer.interval-earlier-vitals.task1076` (the interval now names its date), `note-input-composer.task1045` (case-note results carry `clinicianNote` / `encounterSeq`).
- Not changed: the fact-ledger prompt (owner decision pending), `apps/harness` note_plan, `live-documentation/**`, templates.

Change History: 2026-10-22: lane W6-C on `task-1092-w6c`.
### Wave-6 lane D (branch `task-1092-w6d`): "Today's Recorded Facts" becomes a per-workflow add-on (status Review)

Owner decision (answers lane DT open item 1): the block is NOT a Document-template section; it is an ADD-ON a tenant admin enables or disables per workflow. Default ON when absent, so every existing workflow keeps today's note.

**Where the setting lives.** `graph.settings.noteAddons.recordedFacts` on the tenant-owned `WorkflowDefinition` — the workflow settings block that already holds connections / sources / context schema (TASK-1036 §3.5): checksummed, frozen at publish, cloned with the reference set, exported in bundles. No new column, no migration. Only an explicit `false` turns it off. The gateway accepts it through the existing `PATCH admin/workflow-definitions/:id` `graph` field (DRAFT-only, If-Match, ability-gated as before) — **no DTO change, so no API artifact regeneration**. The settings validator learned the key in both languages: `workflowSettingsProblems` (`packages/workflow-contract/src/workflow-settings.ts`, `WorkflowNoteAddons` / `WORKFLOW_NOTE_ADDONS`, not re-exported through the barrel) the Python mirror `workflow_settings_problems` (`packages/py-workflow-contract`) and the harness interpreter's own `_valid_settings` (`apps/harness/.../interpreter/data_contract.py`, which reads authored settings for `effective_settings`); before this a `noteAddons` key made the settings malformed (WF-SET shape finding) and routing fell back to the legacy derivation. Cross-language fixture `tests/contracts/workflow-settings.fixture.json`: 5 `shape` cases + 1 `effective` case.

**How it is resolved.** `ExpectedNoteTemplateService.noteAddonsForConsultation(consultation)` reads the consultation's governing workflow — the SAME derivation the note template uses (governing run → recorded selection → the department's assignment with the visit-type selector), refactored into one private `governingWorkflow` — and its published version's `graph.settings.noteAddons` (`noteAddonsOf`, `note-composition/note-addons.ts`). No workflow, an unpublished slug or a failed lookup ⇒ ON (logged). `conformNoteForConsultation` (the one call every note write makes) now returns `recordedFacts` and, when OFF, removes any recorded-facts block from the stored content (`withRecordedFacts(note, null)`).

**Sites.** `HarnessInternalService.persistDraft` (first finalize, section regenerate, whole regenerate): OFF ⇒ the block is never built (the ledger is not read for it) nor appended, and a copy the model wrote is stripped; ON ⇒ unchanged. Clinician save (`SummaryService.updateSummary`) and the correction splice (`ConsultationFeedbackService`) go through `conformNoteForConsultation`, so OFF drops a block left from a version written while it was on. Unchanged on purpose: the draft split (`draft-split.ts`) and the composer's history (`withoutRecordedFactsSection`) never keep the block in either state; the live note (`live-documentation/**`, not this lane's) never appended it; `note-template-conformance.ts` stays pure (keeps the trailer when present; the strip is applied after it). Vitals / allergies still reach the template's own sections — nothing else in the note changes.

**Console.** Workflow Studio → Workflow settings dialog: new "Case note" fieldset with a `Switch` "Add 'Today's Recorded Facts' to the case note" + helper text; on by default, read-only on a published version, saved with the graph (only OFF is written, so a default workflow's graph stays byte-identical).

Tests (RED first): `note-addons.task1092-w6d.test.ts` (10), `persist-draft-recorded-facts-addon.task1092-w6d.test.ts` (4), `summary.service.recorded-facts-addon.task1092-w6d.test.ts` (2), `settings-model.note-addons.task1092-w6d.test.ts` (3), `settings-dialog.recorded-facts.task1092-w6d.test.tsx` (5), the workflow-settings fixture via `data-contract-fixtures.task1036.test.ts`, `test_data_contract_fixtures.py` and harness `test_task1036_data_contract.py`. The console dialog test needs the rebuilt `@arcaai/workflow-contract` dist (the worktree resolves the primary checkout's dist); it passes against the worktree's contract source. Nothing run live; no model loaded.

Change History: 2026-10-22: wave-6 lane D on `task-1092-w6d`.
