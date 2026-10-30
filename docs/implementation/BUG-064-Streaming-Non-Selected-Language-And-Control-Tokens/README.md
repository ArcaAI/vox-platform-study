# BUG-064: Real-time engine streams non-selected language (Malayalam) and unparsed control tokens (`\h`) into an English transcript

| Field | Value |
|---|---|
| Status | Pending |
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

## Implementation Summary
Not started.

## Change History

- 2026-10-30: created from GitHub issue #64 (read-only investigation).
