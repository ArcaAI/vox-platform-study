# TASK-1079 — Open owner decisions and e2e findings (as of 2026-10-19, after round 16)

State: HOPE `dev-2.2` @ `d0fc0b41f`, ALaaS `design/web-ui-shadcn-redesign` @ `23e476d`. Nothing pushed. All finished
worktrees/branches removed; only `task-1079-r11-w` (lane W) remains, held for decision D3.
Local stack: HOPE stack + ALaaS broker/web_ui/stand-in agent were running at the end of round 16 (TTS never started).

---

## Part 1 — Open decisions (owner)

### A. Speech recognition (block note quality; need a model/agent decision)


| #   | Decision                                      | Context / evidence                                                                                                                                                                                                                                                                                                                                                           | Options                                                                                                                                                                                                                                                                                                                                                                        | Recommendation   |
| --- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| D1  | **How English consultations are transcribed** | The tenant's ASR agent runs the ml-en fine-tune (`arcaai-whisper-large-ml-en-gguf`). Declared `en` reaches the decoder (`language=en` on every decode), but the model still writes Malayalam script — e.g. "metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ്…" (rounds 14–16). Causes false "500 mg not supported" safety gaps, Malayalam in Recorded Facts and in the UI revisit recap.  | (a) ALaaS passes `agentSlug` for the stock English model (faster-whisper large-v3-turbo, already the agent's fallback) when `languageMode='en'`; (b) HOPE assigns ASR per language mode (reverses TASK-1003 OD-6 "language never chooses the engine"); (c) trial whisper.cpp `suppress_regex` Latin-only decode (needs a model load to measure; per-step vocabulary scan cost) | (b)              |
| D2  | **ml-en agent segmentation**                  | Agent has VAD off; the energy endpointer finds almost no pauses on a loud two-speaker recording, so 12 of 19 segments hit the 60 s `maxUtteranceSec`. Offline replay reproduced the exact 19 cuts. Result: sparse, hallucinated transcript ("kerala"×6, "jesus"×3) → incoherent ml-en note ("250 bpm", "taking oil", unverifiable "Warfarin 5 mg"), fact ledger unavailable. | (a) measurement pass first (VAD on/off × max 60/20 s on the TASK-994 ml-en sets; loads the ml-en model); (b) enable Silero VAD now; (c) lower `streaming.maxUtteranceSec` 60 → 15–20; (d) leave                                                                                                                                                                                | (a), then decide |
| D3b | **Model load approval for D1(c)/D2(a)**       | Owner rule: no model load without approval.                                                                                                                                                                                                                                                                                                                                  | approve / decline                                                                                                                                                                                                                                                                                                                                                              | approved         |




### B. Governance / guardrail


| #   | Decision                                                                                                                                                 | Context                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Options                                                                                                                                  | Recommendation                                                                                                                                                                                                                                                                                            |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D3  | **Lane W** (`task-1079-r11-w`, commit `4df067af4`) — unscreened published prompts                                                                        | After a reseed the screened-prompt store is empty; a background backfill screens agents one by one, so early calls (warm-start pre-summary) go out ungoverned and PG2 screens the authored prompt (round 11 hold; now WARN only). The backfill also saturated guardrail/NLP ~5 min after the round-12 reseed (empty live note). Lane W treats an in-flight screen of a published agent/template as governed — extends rule R1 from platform pieces to tenant content. | (a) merge W; (b) keep R1, instead warm the store at boot (run the backfill before traffic / throttle it off the request path); (c) leave | (b); then delete branch W                                                                                                                                                                                                                                                                                 |
| D4  | **P4** — ArcaAI frozen document template says "never write not discussed" but platform rule 4 (P1) now names "Not discussed" as the empty-section marker | Conflict between frozen template and platform rule.                                                                                                                                                                                                                                                                                                                                                                                                                   | keep template wording authoritative for ArcaAI / align template / per-tenant marker                                                      | Transform platform rules to platform global-wide rules what can be managed and controlled by platform admin. Tenant frozen templates have higher priority and can override the platfrom rules.                                                                                                            |
| D5  | **pii_leak "Surname, Given" inversion**                                                                                                                  | Accepts "MENON, RAHUL" (clinic records) but also a recombined "Mary Doe" from "John Doe, Mary Smith".                                                                                                                                                                                                                                                                                                                                                                 | keep / drop                                                                                                                              | Guardrails and PII/PHI masking ONLY applied/work for when there is any external LLM provider enabled and used in specific workflow/agent. For self-host/built-in solution: LLM served by lm-studio, vllm, ollama, etc., Guardrails should skip unless the platfrom admin set it for strictly restriction. |
| D6  | **Identifier exactness**                                                                                                                                 | "98470 12345" vs "9847012345" now flags as a leak.                                                                                                                                                                                                                                                                                                                                                                                                                    | accept / normalise digits for phone only                                                                                                 | accept                                                                                                                                                                                                                                                                                                    |
| D7  | **Fact-id citation gap**                                                                                                                                 | A garbled tag next to a valid label is cleaned silently; a lone invented id ("[E1-F19]") still raises an `unresolved_citation` gap (pinned by TASK-1066 tests).                                                                                                                                                                                                                                                                                                       | keep gap / strip silently (update TASK-1066 tests)                                                                                       | strip silently                                                                                                                                                                                                                                                                                            |




### C. Configuration / product behaviour


| #   | Decision                                                                                                      | Context                                                                                                                                                                                                                     | Options                                                          | Recommendation                                   |
| --- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------ |
| D8  | Regenerate sampling R1/R2                                                                                     | Defaults now temperature floor 0.15, top-p 0.8 (approved as defaults); replay measurement was never run (needs model approval).                                                                                             | run replay / accept                                              | run replay when models allowed                   |
| D9  | Platform-only settings                                                                                        | `notePlan.regenerate.topP`, `notePlan.regenerate.regressionGuard` are SYSTEM-only (like `temperatureFloor`) — documented super-admin-only exception to rule 2.                                                              | record exception / allow tenant tier                             | record exception                                 |
| D10 | Hard-coded lexicons/thresholds                                                                                | Regen-guard lexicons, near-repeat filler list, stop-NER budget (10 s), live dedupe thresholds are code constants. Owner rule "no hardcoded config".                                                                         | move to settings / accept as check lexicons                      | move stop-NER budget to a setting; keep lexicons |
| D11 | ALaaS rows on manual/auto close                                                                               | Only sign-off marks `generated_summary` completed; manual/auto close leaves `pending`.                                                                                                                                      | mark completed on close / leave                                  | mark completed                                   |
| D12 | Governing-run "waiting on review"                                                                             | A NOTE_READY consultation whose run waits on the 3600 s doctor-review node shows bare RUNNING (looked "stuck" in round 9).                                                                                                  | show "waiting on review" / leave                                 | show it                                          |
| D13 | Live near-repeat filler set                                                                                   | Synonym swaps ("start"/"begin") are kept as new text.                                                                                                                                                                       | widen / keep                                                     | keep                                             |
| D14 | Stale "come back with results"                                                                                | Restored only when no later encounter resulted the tests (the ED safety-net in the same line is then flagged, not restored).                                                                                                | restore the safety-net clause separately / keep                  | restore safety-net separately                    |
| D15 | ALaaS first-segment mic backfill                                                                              | Unlabelled first segments take the declared first-frame mic; with real hardware streaming both mics this may mislabel the first line. Cleaner fix: HOPE applies the mic declaration from byte 0.                            | keep ALaaS backfill / fix in HOPE STT                            | fix in HOPE STT                                  |
| D16 | Pre-summary guard coverage                                                                                    | Guard covers `case-notes-pre-summary` only (slug allow-list); department-specific pre-summary slugs and `?mode=stream` are not covered.                                                                                     | add slugs / carry `capability:pre-summary` tags on ResolvedAgent | carry tags                                       |
| D17 | Seed prompt rollout                                                                                           | Seed prompt changes (finalizer, fact-ledger dose/referral rules, platform rules v2) only reach tenants after reseed / per-tenant republish of `casenote-finalization` and `fact-ledger-extraction`. Cluster rollout timing. | schedule                                                         | —                                                |
| D18 | Old unmerged branches (~110) and 6 dirty ALaaS worktrees (`uxui-L1..L3`, `verify-L1..L3`) from other sessions | Owner rule: no trash; deleting unmerged work is irreversible.                                                                                                                                                               | review list / delete all / keep                                  | review list first                                |


---



## Part 2 — What was built (TASK-1079, all merged)

Rounds of lanes (each TDD, merged into `dev-2.2` / ALaaS design branch, gates green before each e2e):

- **Step 1 (N1, N2, N3, G1, A1, D1)**: final-note post-pass (model notes, meta sentences, LaTeX, greetings, label-once,
clinic labels, typos), regenerate regression guard + prompt review + sampling settings, live-note fixes, guardrail
pii_leak spelling variants + warning dedupe, ALaaS Versions tab/notifications/encounter numbers/push SW, console design.
- **Review fixes (R, P, G2, L)**: false gaps, superseded doses never restored, clinical "Note:" kept, notice key per finding
  - re-stamp, Malayalam-safe/contiguous name matching, one-word-change near-repeats kept, interval formatter.
- **Step 2 (S, B, C)**: R1/R2 defaults, P1–P3 prompt contract, console redesign (row-select timeline, five-tab session page,
item drawer, previews), history backend (AI-only runs, synthesized current version, change source, author names, v1 rows).
- **Round 9–15 waves**: transcript per encounter with change notes, earlier-record labelling/homes, revisit vitals marker,
number words, live turn retry, PG2 warn-only + short-field skip, governed section regenerate, dose-confirmation ≠ change,
repair-residue strip, current-visit BP parsing, family-history attribution, chip hygiene, history page batching, medication
facts must name a drug, referrals as order facts, pre-summary allergy guard (HOPE + ALaaS), PHI-free STT logs.
- **E2E tooling** (`.e2e-tools/t1079/r14/`, gitignored): realistic two-encounter scripted scenario (say-voices), ml-en
recording driver, attachment client, lifecycle (section/whole regenerate, feedback, correction, save, sign-off, reopen),
evidence dump, stand-in mmr agent, EMR stand-in + iframe host for real-UI sign-off.

---



## Part 3 — Round 16 findings (latest; consultations `01a15485-…` scripted, `01a15491-…` ml-en, `01a154a6-…` real UI)



### PASSED


| Area                                                    | Evidence                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Before this visit" allergy (SAFETY)                    | UI panel: "Penicillin (rash) (recorded 14-Nov-2025)" (round 15 said "No known allergies documented")                                                                                                                                                                                                                                  |
| Pre-summary allergy lines                               | both encounters: "Allergies & Contraindications: - Penicillin (rash)"                                                                                                                                                                                                                                                                 |
| First transcript line label                             | "Doctor" (round 15 "Speaker") — scripted and real UI                                                                                                                                                                                                                                                                                  |
| Attachment                                              | intent → presigned PUT → complete READY, checksum matched; also during the live UI revisit                                                                                                                                                                                                                                            |
| Spoken dose correction                                  | "Atorvastatin ten milligrams at night" (no "increased")                                                                                                                                                                                                                                                                               |
| Family-history negation                                 | final "No family history of heart disease. Mother had diabetes"; live "No family history reported"                                                                                                                                                                                                                                    |
| Encounter-1 pulse in today's exam                       | gone                                                                                                                                                                                                                                                                                                                                  |
| Stress-test referral                                    | in v1/v2/v3 Plan; in the UI revisit note                                                                                                                                                                                                                                                                                              |
| Section regenerate scope                                | only Plan changes                                                                                                                                                                                                                                                                                                                     |
| Safety net                                              | e1 Plan, e2 Follow-Up ("go to the emergency department if it comes at rest")                                                                                                                                                                                                                                                          |
| Feedback / correction / save / sign-off / reopen policy | all as expected; scripted sign-off first try                                                                                                                                                                                                                                                                                          |
| Full transcript per encounter                           | on latest encounter; change notes "Encounter 1 transcript" / "Append 2nd encounter transcript"                                                                                                                                                                                                                                        |
| Guardrail                                               | 0 notices (English); ml-en warnings 11 → 2; no holds                                                                                                                                                                                                                                                                                  |
| ALaaS rows                                              | summaries pending → completed at sign-off, version follows regenerates; one notification per encounter                                                                                                                                                                                                                                |
| Real ALaaS UI                                           | start, live transcript/note, pause/resume (r15), stop → "Writing your note" → note ready, regenerate (queued → v2, r15), feedback (r15), Versions tab local time, revisit chained ("attached to an existing consultation from earlier today"), sign through EMR frame with flagged-item warning → signed/read-only; EMR post accepted |
| Console                                                 | session page renders (tabs, stats, versions with authors/change notes)                                                                                                                                                                                                                                                                |




### FAILED / open defects


| #   | Area                                 | Evidence                                                                                                                                                                                                                                                                                  | Likely owner            |
| --- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| F1  | Whole regenerate safety              | v3 "Current medications include Metformin 500 mg BD…" (safety-critical gap raised)                                                                                                                                                                                                        | harness/composer        |
| F2  | Ledger-id leakage                    | v1 "E1-F24 plan: …"; v3 four unresolved ledger-id citations                                                                                                                                                                                                                               | post-pass + composer    |
| F3  | Earlier-record label on today's fact | section-regen Plan: "Earlier record (2026-06-20): Atorvastatin 10 mg at night" although continued today (also in the UI revisit Plan)                                                                                                                                                     | post-pass               |
| F4  | Patient answers/ASR in note          | e1 Medications "Fine. At a vastet in ten milligrams…", "Yes, it is safe with Metformin and Atorvastatin"                                                                                                                                                                                  | post-pass + ledger      |
| F5  | Revisit exam duplicate               | scripted v1 "HR 82, BP 146/90 [S67 E2]. BP 146/90, HR 82 [R3]"                                                                                                                                                                                                                            | post-pass               |
| F6  | Indication mix-up                    | scripted v1/v3 "Increasing Metformin to 1000 mg … for the blood pressure"                                                                                                                                                                                                                 | model / post-pass guard |
| F7  | UI revisit "Encounter 1 recap"       | lists 16 raw transcript fragments; Findings "—" despite BP 152/94; Medicines line in Malayalam script                                                                                                                                                                                     | recap generator (HOPE)  |
| F8  | First utterance clipped              | UI encounter 1 opening line reduced to "today."                                                                                                                                                                                                                                           | STT start / ALaaS lane  |
| F9  | Live note                            | e1 Plan missing ECG/troponin/HbA1c (aspirin + safety net only); safety net duplicated in Education; e2 restates encounter 1's complaint as today's; Treatment History "Metformin 500 mg … current"; amlodipine advice in Plan and Education; "The patient asked how long…" (doctor asked) | live-documentation      |
| F10 | False safety flag at sign-off        | "S76 does not name atorvastatin" (ASR "at a vastet")                                                                                                                                                                                                                                      | coverage vs ASR (D1)    |
| F11 | ml-en                                | incoherent note, 0 chips, ledger unavailable                                                                                                                                                                                                                                              | ASR (D2)                |
| F12 | Recorded Facts Malayalam / ASR noise | "metformin ഫിവ് ഹൺഡ്രഡ്…"                                                                                                                                                                                                                                                                 | ASR (D1)                |
| F13 | Minor                                | education fragment "and tell us if it continues"; "North stairs" (ASR); e1 HoI clinic history unlabelled                                                                                                                                                                                  | post-pass / ASR         |




### Not covered

TTS (owner: never run); EMR-reject path through the UI (stand-in supports `emrFails=1`, not exercised in r16);
UI section-level regenerate (UI exposes whole-note regenerate only); ALaaS logger-spec order flake (pre-existing).

---



## Part 4 — Round history (pass/fail trend)


| Round | Key outcome                                                                                                                    |
| ----- | ------------------------------------------------------------------------------------------------------------------------------ |
| 9     | first local ALaaS→HOPE run; ledger ids, regen false gaps, missing earlier records, revisit vitals, stuck-run (not a bug)       |
| 10    | regen false gaps fixed; earlier-record mislabels; revisit vitals missing; BP ×4; v3 Plan lost orders                           |
| 11    | PG2 enabled → false jailbreak hold (fixed: PG2 warn-only); clinic BP mis-citation                                              |
| 12    | no hold, vitals in exam; live note empty (environmental: post-reseed backfill saturation)                                      |
| 13    | live note back; allergy repetition + lost records (write-back regression, fixed)                                               |
| 14    | realistic scenario + real UI introduced; Malayalam in English ASR; correction as dose change; section regen rewrote 6 sections |
| 15    | attachment/section-regen/correction fixed; "No known allergies" panel (SAFETY, fixed r16)                                      |
| 16    | allergy panel fixed; full real-UI two-encounter sign-off; remaining F1–F13 above                                               |


Detailed per-round evidence: `README.md` in this folder and `.e2e-tools/t1079/r14/out/` (gitignored).
---

## Part 5 — Owner decisions 2026-10-21 ("approve as recommended")

| # | Decision taken | Work |
|---|---|---|
| D1 | (a) ALaaS requests the stock English ASR agent when `languageMode='en'` | ALaaS lane |
| D2 | (a) measurement pass first — **deferred**: needs a model load | none until D3b |
| D3 | (b) keep R1; warm the screened-prompt store at boot / off the request path; then delete branch W | HOPE lane; W removed after the replacement merges |
| D3b | no recommendation → **not approved**; no model loads | — |
| D4 | owner call, no recommendation → **still open** | — |
| D5 / D6 | keep inversion / accept identifier exactness | none |
| D7 | strip a lone invented fact id silently (update TASK-1066 tests) | post-pass lane |
| D8 | replay when models allowed → **deferred** | — |
| D9 | record the SYSTEM-only exception for `notePlan.regenerate.topP` / `.regressionGuard` | docs |
| D10 | stop-NER budget becomes a setting; lexicons stay | HOPE lane |
| D11 | mark ALaaS summary rows completed on manual/auto close | ALaaS lane |
| D12 | show "waiting on review" for a NOTE_READY run on the review node | console lane |
| D13 | keep | none |
| D14 | restore the ED safety-net clause separately | post-pass lane |
| D15 | HOPE STT applies the mic declaration from byte 0 | HOPE STT lane |
| D16 | carry `capability:pre-summary` tags on ResolvedAgent | HOPE lane |
| D17 | schedule — no recommendation → **still open** | — |
| D18 | review list first (no deletions) | list only |

UX/UI enhancement goal (ALaaS web-ui, admin-console Agent/Workflow Studio, models/residency, prompt/document templates) → **TASK-1080**.
