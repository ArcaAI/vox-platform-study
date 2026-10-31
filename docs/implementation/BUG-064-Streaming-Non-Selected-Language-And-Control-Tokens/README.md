# BUG-064: Real-time engine streams non-selected language (Malayalam) and unparsed control tokens (`\h`) into an English transcript

| Field | Value |
|---|---|
| Status | Review — item 2 fixed; item 1 closed as known limitation (OD-1); OD-2 fixed via the `language:<mode>` cascade selector (OD-3) |
| Type | bugfix |
| Source | https://github.com/ArcaAI/project-hope/issues/64 (NeenaPanicker, 2026-10-13, labels `bug`, `Playground`; assignee listed as karanarca in the body, dohuta on the issue; board status Backlog) |
| Severity | Medium to High. Clinicians see wrong-script and garbage rows in a live English transcript; the final note source is affected |
| Related | BUG-065 (the warning banner this same decode triggers), BUG-067 (hallucination on silence, same engine), TASK-1092 (owner directive on Malayalam-mixed English), TASK-946 / TASK-985 / TASK-998 / TASK-935 (streaming quality) |

## Requirement Analysis
Reported steps: Admin Console, Playground > Live Transcription > **Streaming session** tab; Transcription agent = **Tenant default**; Language = **English**; start the session and speak English audio; watch the transcript pane. Environment: HOPE Admin Console, Windows 11, web client; agent shown as "Tenant default / Realtime Transcription Agent". Reproducibility: deterministic during English streaming sessions.

Expected: only English text in the selected language, and all internal acoustic/control tokens removed by post-processing. Actual: Malayalam script appears in the English pane, and raw tokens such as `\h` appear inline.

Transcript excerpts from the issue (all marked `final`):
```
11:36:59 final :ു പെയിൻ ഐ ആപ് ടിക്കൺ
11:37:00 final diclofenic
11:37:04 final Okay. Who prescribed you the Spain killers?
11:37:19 final \h this thing.\h
11:37:30 final n() 5;
```
Screenshot: https://github.com/user-attachments/assets/d80584c0-ec8c-414d-ad12-df8bb761daf6

Comments on the issue: none at the time of reading. The report does not give the resolved agent slug, model, session id or tenant.

## Current State Evaluation
- English sessions on the seeded ArcaAI model run the code-switch fine-tune (`ml-en`, a whisper.cpp GGUF), not a monolingual English model: `apps/stt/src/stt/pipeline/language_modes.py:151-161` (`ml-en`, `kind="code_switch"`) and the streaming adapter `apps/stt/src/stt/streaming/whisper_cpp_asr.py`. Unverified for the reporter's tenant: that "Tenant default" resolves to this model (the issue does not name it, but the Malayalam output is consistent with it).
- The wrong-script output is a KNOWN, DOCUMENTED, ACCEPTED behaviour. The owner directive of 2026-10-22 in `apps/stt/tests/unit/streaming/test_task1092_nl_malayalam_passthrough.py:1-10` says: "For English transcription, we accept the Malayalam-mixed text as a model limitation. Do NOT filter any words." The worker publishes the text unchanged; only detection remains (the script tripwire, see BUG-065). `apps/stt/tests/unit/streaming/test_task946_script_guard.py:12-17` states the same design: "the tripwire reports, it does not censor".
- Script detection is in `apps/stt/src/stt/streaming/inference.py:592-609` (`_is_script_mismatch`, requires a Latin-script pin and at least 12 letters, Latin ratio below 0.5) and `pipeline/language_modes.py:296-345`. It does not alter the published text.
- The only text sanitation in the whisper.cpp adapter is `_polish` (`whisper_cpp_asr.py:376-387`): drops U+FFFD, collapses repetition loops (`_collapse_repeats`, `:341`), strips edge punctuation (`_EDGE_JUNK_RE`). There is no stripping of backslash escapes or bracket/control sequences. A search of `apps/stt/src/stt` for a handler of the literal `\h` token, `<|...|>` special tokens or similar found none (the only `<|startoftranscript|>` references are in `streaming/faster_whisper_batch_decoder.py`, a different engine).
- Hallucination gates (`inference.py:1849-1896`, `_is_hallucination`) drop only filler-only text, short low-RMS text and (opt-in) words-per-second outliers. A line like `n() 5;` or `\h this thing.\h` passes all three.
- Origin of `\h` is unverified: candidates are the fine-tuned model emitting it, the lexicon corrector (`LexiconCorrector`, referenced `inference.py:452-474`), or text passed through the punctuation stage (`_apply_punctuation`, `inference.py:1899+`). Needs a reproduction with the raw decode logged.
- Display side: the admin console renders final text as received (`apps/admin-console/src/features/playground-live-transcription/api/use-live-stt-session.ts`, `handleTranscript`); no sanitation there either.

## Root Cause
Two separate things in one report.
1. Wrong script in an English session: the engine (code-switch fine-tune) decodes some English-session audio in Malayalam script, and the pipeline deliberately does not filter it (TASK-1092 directive). Confidence: high that this is current designed behaviour; the open question is whether the owner still accepts it now that testers report it as a bug.
2. Control tokens (`\h`, `n() 5;`): no code path strips non-linguistic output, and the origin of the token is not yet known. Confidence: low on origin, medium that it is model output (the lines look like decoder garbage on noisy or non-speech audio, similar to BUG-067).

## Implementation Plan
Blocked on OD-1 for item 1. Item 2 can proceed.

TDD tests first (apps/stt, pytest, colocated with `tests/unit/streaming/`):
1. Reproduce `\h this thing.\h` and `n() 5;` through `StreamingInferenceWorker` with a stub engine that returns them; assert they are NOT published as finals (new text-sanity gate) while legitimate clinical text with digits or punctuation ("BP 120/80", "metformin 500 mg.") is untouched.
2. If OD-1 reverses TASK-1092: with `language=en`, a final whose Latin ratio is below the threshold is not published (or is re-decoded pinned to English). Counter-test: mixed lines keep passing.
3. Property test: no published final contains an unpaired backslash escape of the form `\\[a-z]`.

File order:
1. `apps/stt/src/stt/streaming/inference.py`: a text-sanity gate beside `_is_hallucination` (config via governed setting, not a literal list, per rule 09).
2. If chosen: language-enforcement path for single-language pins (decoder language token, or `language_modes.py` mapping English to a monolingual decode).
3. Reconcile `test_task1092_nl_malayalam_passthrough.py` with whatever OD-1 decides (it currently pins the opposite behaviour).

Verification: `pnpm stt:test:unit`, `pnpm stt:lint`, `pnpm stt:typecheck`; live English session in Playground with the tenant default agent, then inspect 5 minutes of finals.

## Risks / Open Questions (owner)
- OD-1: does the 2026-10-22 directive (accept Malayalam-mixed English as a model limitation, no word filtering) still stand? If yes, #64 item 1 should be closed as known limitation and the Playground UX should say so; if no, the fix needs an owner-approved filter or a monolingual English decode path.
- OD-2: should an "English" agent ever route to the code-switch fine-tune? That is an agent/model configuration choice (tenant default), not a code fix.
- Need the resolved agent slug, model and session id for the reporter's run to confirm the engine.
- Filtering control-token garbage must not remove legitimate clinical punctuation or numerals.

## Decisions (orchestrator under owner delegation, 2026-10-31)
- **OD-1:** the 2026-10-22 TASK-1092 directive STANDS. No word or script filtering. Malayalam-script words in an English session are a documented known limitation, so issue #64 item 1 is closed as such (BUG-065 now presents it as an informational notice). Item 2 is fixed: decoder control / special-token garbage is stripped server-side in the streaming path, never legitimate punctuation or numerals. Tests prove both halves.
- **OD-2:** an English selection should not route to the code-switch fine-tune where an English agent exists (`realtime-transcription-en` is seeded). Fix it in config (`25-agents.ts` or a language-mode table) if the choice lives there; if it needs a new setting, STOP and report.

- **OD-3 (orchestrator under owner delegation, 2026-10-31, answering the OD-2 stop):** option (a). `AsrAgentResolverService` tier 3 passes a `language:<mode>` selector tag for the REQUESTED language and falls back to the untagged assignment when no tagged row exists, so tenants with no tagged row see no change. Seed `{ task: SPEECH_TO_TEXT, agentSlug: 'realtime-transcription-en', selectorKey: 'language:en' }` for SYSTEM and the seeded tenants. **This explicitly reverses TASK-1002 OD-3 = 3a** ("the tier-3 cascade carries NO selector tags"). Reason: the requested language is exactly the opinion an English agent row exists to answer; 3a left an English selection on the code-switch fine-tune even where an English agent was seeded, and TASK-884's untagged-last ordering means the reversal changes nothing for a tenant that has no `language:*` row.

## OD-2 outcome: stopped, reported (2026-10-31) — superseded by OD-3
Where the choice is made, traced end to end:
1. Playground "Tenant default" sends NO `agentSlug`, only `language` (`apps/admin-console/src/features/playground-live-transcription/components/live-transcription-screen.tsx:124`, `api/use-live-stt-session.ts:434`).
2. The gateway then takes tier 3 of `AsrAgentResolverService.resolve`: the `SPEECH_TO_TEXT` assignment cascade "with NO selector tags (OD-3 = 3a)" (`packages/applications/src/services/stt/agent-resolver/asr-agent-resolver.service.ts:183-192`, `:372-383`). The seeded assignment is `realtime-transcription` (`25-agents.ts:1283`), whose model is the ml-en code-switch GGUF. The language only overrides `decoding.languageMode` on that same agent.
3. `realtime-transcription-en` is seeded but "Selected by name (`agentSlug`), never by default assignment" (`25-agents.ts:516-522`, TASK-1079 D1(a)); only ALaaS passes it.

So the choice is not data the seed can change: re-pointing the default assignment to `-en` would remove Malayalam code-switching for every tenant's unspecified sessions, and an assignment qualified by a `language:en` selector would be inert because the resolver passes no selector tags. `language_modes.py` runs inside `apps/stt` after the gateway has already chosen the agent and model, so it cannot re-route. Every option is code (outside this lane):
- (a) the resolver adds a `language:<mode>` selector tag on tier 3 (reverses TASK-1002 OD-3 = 3a), after which a seeded `SPEECH_TO_TEXT` assignment `{ agentSlug: 'realtime-transcription-en', selectorKey: 'language:en' }` is pure config; or
- (b) the Playground maps "English + Tenant default" to `agentSlug: 'realtime-transcription-en'` (lane C's / the playground screen's files), which is a client-side policy and does not help ALaaS-less API callers.
Recommendation: (a), since it keeps the rule in config and applies to every caller.

## Implementation Summary
### OD-3 (language selector on the ASR cascade)
- `packages/applications/src/services/stt/agent-resolver/asr-agent-resolver.service.ts`: new `ResolveAsrSpecInput.languageMode`; `languageSelectorTags()` turns a concrete normalised mode into `['language:<mode>']` (`auto`, absent or unknown → none). Only the assignment cascade is tagged (never an explicit `agentSlug`, never a workflow-named agent); when untagged the `agents.resolve` call is byte-identical to before (no `selectorTags` key), so the existing precedence tests are unchanged. The fallback is the existing TASK-884 ordering in `AgentAssignmentService.resolve`: within a tier, tagged rows first and the untagged row last, department tier before tenant tier, no SYSTEM tier.
- `apps/api/src/modules/streaming/transcription-job.controller.ts` (`resolveAsrAgent`): passes the request's `requestedMode` as `languageMode` when no `agentSlug` was given (stream sessions and batch jobs), so explicit-slug call shapes are unchanged. Outside the original file list, flagged to the orchestrator. `transcription-job.language-mode.task1004.test.ts` "the language never changes the agent" pinned the reversed TASK-1004/TASK-1002 rule; it is replaced by two tests: no agent → the mode is forwarded; explicit agent → identical call shape, no mode.
- `packages/database/src/prisma/db_main/seed/25-agents.ts`: `assignmentsFor` gains `assignmentId(offset + 6)` → `realtime-transcription-en` under `language:en` (SYSTEM ids 1-6, Global 11-16). Customer tenants receive it through the reference-set clone, which already copies selector-qualified rows (`tenant-reference-set.service.ts:409-458`); an ALREADY-provisioned tenant needs `POST /admin/tenants/:id/reference-set/sync` (it adds missing rows, skips existing). The `-en` agent's description and the `EN_ASR_AGENT_SLUG` doc now say it is reachable by the selector.
- Not tagged, deliberately: the CONSULTATION's declared spoken language (`ConsultationAsrContext.spokenLanguageMode`) — the decision names the requested language only. A consultation-bound session that sends no `language` still resolves the untagged default.
- Tests: `asr-agent-resolver.language-selector.bug064.test.ts` (15): `en`/`ml`/`ml-en`/`en-US` tag; `auto`/absent/unknown do not; explicit slug wins untagged; over the real `AgentAssignmentService`: English + tagged row → `-en`, English + no tagged row → untagged default, `ml`/`ml-en` unchanged, retired `-en` agent → untagged default, department beats tenant tag, SYSTEM never read. RED `4 failed | 11 passed (15)`, GREEN `15 passed`. Seed tests updated in the same change because the behaviour they pinned was reversed: `task-1079-en-asr-agent.test.ts` ("never assigned" → never the DEFAULT, assigned under `language:en`), `task-930-agents.test.ts` (qualified rows = warm start + English ASR; 12 assignments, 6 per tenant), `managed-asr-addon-posture.test.ts` (the platform default is the UNQUALIFIED STT row). RED `2 failed | 37 passed`, GREEN seed suite `1463 passed`.

### OD-1 (control tokens)
- `apps/stt/src/stt/streaming/inference.py`: `_CONTROL_TOKEN_RE`, applied first in `StreamingInferenceWorker._sanitize_text`, which both `process_utterance` (finals) and `process_partial` call, so every engine behind the worker is covered. It replaces with a space: Whisper special tokens `<|…|>`, whisper.cpp token names `[_BEG_]` / `[_TT_n]` / `[_LANG_xx]`, `[BLANK_AUDIO]`, ASS/SSA override blocks `{\…}` and the `\h` / `\N` / `\n` escapes. `\h` is the ASS hard-space escape, which is why it appears in a model trained on subtitle text. A decode made only of markers publishes nothing.
- Deliberately NOT stripped: `n() 5;` (ordinary punctuation and a numeral; removing it would be content filtering, so it is BUG-067's decode-on-non-speech territory), and every word in any script.
- Tests: `apps/stt/tests/unit/streaming/test_bug064_control_tokens.py` (25 cases: finals, partials, marker-only decodes, clinical numerals/punctuation untouched, Malayalam kept). RED before the change: `19 failed, 6 passed` (e.g. `AssertionError: assert '[_BEG_] any cough [_TT_150]' == 'any cough'`); GREEN after: `25 passed`. `test_task1092_nl_malayalam_passthrough.py` is unchanged and still green, which is the proof that no word is filtered.
- Origin of `\h` (model vs lexicon vs punctuation) is still unverified; the strip runs on the decoder output, BEFORE the lexicon and punctuation stages, so it covers the token only if the decoder emitted it. If the live check still shows `\\h`, a later stage is the source. Live check owed: an English Playground session on the tenant default, 5 minutes of finals inspected for markers.

## Change History

- 2026-10-30: created from GitHub issue #64 (read-only investigation).
- 2026-10-31: OD-3 recorded (reverses TASK-1002 OD-3 = 3a); resolver tags the tier-3 cascade with `language:<mode>`, seed adds the `language:en` ASR assignment.
- 2026-10-31: OD-1/OD-2 recorded. Item 2 fixed (control-token strip in the streaming worker); item 1 closed as known limitation; OD-2 traced and stopped (needs a resolver or console code change).
- 2026-10-31: stage ③ on `dev-2.3` @ `d24620ad0` (orchestrator, wave 2 + review fixes, artifacts regenerated in `b5c1cfa95`, no drift after the fix round): `turbo build lint typecheck` 34/34; `turbo test` (ui excluded) — api 477, applications 1678, database 140, domains 206, types 17, utils 6, vox-node 66, vox 248 files green; admin-console 666/667, the one failure (`settings-registry-screen`) is a load flake that passes 44/44 alone, twice; `pytest apps/stt/tests` 4473 passed. e2e (live test gateway :8968 + STT :8961 + harness :8966, full suite): 1520 passed, 67 skipped, 4 failed, all unrelated to this ticket: two need the text/LLM service the test stack does not run (503 `GATEWAY.DOWNSTREAM_UNAVAILABLE`), and two are stale specs (`task-635` sends a random `sttSessionId`, refused since TASK-1045 with 409 `STT_SESSION_NOT_ACTIVE`; `workflow-run-live-audio-cross-tenant` compares 404 messages that embed different ids). All 16 streaming tests passed, including `streaming-resume-after-drop`, now unskipped. Opus correctness + security review findings fixed in the wave-2 review-fix merges.

- 2026-10-31 — TASK-1112 cluster e2e (dev-505fa361): control-token strip PASS in-pod; language:<mode> NOT RUN (no language:* assignment on dev, seed drift).
