# BUG-067: Live transcription engine outputs hallucinated text and repetitive loops during silence or background noise

| Field | Value |
|---|---|
| Status | In Progress — repeat-loop defect fixed (OD-2); measurement owed before any threshold or VAD change |
| Type | bugfix |
| Source | https://github.com/ArcaAI/project-hope/issues/67 (NeenaPanicker, 2026-10-13, labels `bug`, `Playground`; assignee dohuta; board status Backlog) |
| Severity | Medium to High. Phantom phrases enter the clinical transcript and later the note; reporter says deterministic on any pause or ambient room noise |
| Related | BUG-064 (same engine, wrong-script garbage), BUG-065 (the banner is not shown for this session mode, see below), TASK-985 (hallucination gate, noise-floor veto, repeat guard), TASK-935 (commit continuity), TASK-998, TASK-934 (hyperparameters) |

## Requirement Analysis
Reported steps: Admin Console, Playground > Live Transcription > **Streaming session**; Transcription agent = **Tenant default**; Language = **Not declared · code-switch**; start the session, speak a few English phrases, then pause to introduce silence and ambient background noise; read the transcript pane. Environment: Windows 11, web client. Reproducibility: deterministic during pauses and ambient room noise.

Expected: no text during silence or noise; the voice activity detector pauses transcription generation when no speech is detected. Actual: phantom phrases and repeated text loops, notably Malayalam fragments with no speech, for example "എന്ന് വെച്ചാൽ നിന്ന് വെച്ചാൽ നിന്ന് വെച്ചാൽ".

Transcript excerpt from the issue (all `final`):
```
12:00:01 I caught fever
12:00:06 it was 104 degree
12:00:09 എന്ന് വെച്ചാൽ
12:00:11 ഇത് കാലിക്കുന്നത്
12:00:13 you look at the same ആയി
12:00:18 did you take any medicine
12:00:20 എന്ന് വെച്ചാൽ നിന്ന് വെച്ചാൽ നിന്ന് വെച്ചാൽ നിന്ന് വെച്ച
12:00:32 ഒസ് ഐ ടുപ്പ് പാരസിറ്റാമോൾ
12:00:36 you have a really good job
12:00:37 ആരെങ്കിലും?
12:00:39 on ഹായ് പിന്തൻ
```
Screenshot: https://github.com/user-attachments/assets/2a42c008-e31f-412f-b5d9-cdd9a9220e0a

Comments on the issue: none at the time of reading. Caveat for triage: the excerpt interleaves English and Malayalam lines with plausible clinical English between them (`did you take any medicine`), so some "hallucinated" lines may be real background or second-speaker speech decoded in the wrong language. The report cannot distinguish the two; it needs the recorded audio.

## Current State Evaluation
- Streaming ASR for the seeded code-switch model is whisper.cpp (`apps/stt/src/stt/streaming/whisper_cpp_asr.py`); a pinned-language session uses the same engine (BUG-064). Segmentation is Silero VAD v5 per 32 ms frame (`apps/stt/src/stt/streaming/preprocessor.py:1-12`), with a noise-floor veto that is OFF by default (`_ENERGY_VETO_PROB`, `preprocessor.py:104-113`, "Off by default (`energy_veto_enabled`)"). Unverified: the resolved VAD threshold and `energy_veto_enabled` for the tenant default agent in the cluster.
- Existing anti-hallucination layers, all in the stt service:
  - `_is_hallucination` (`apps/stt/src/stt/streaming/inference.py:1849-1896`): drops filler-only text and text of at most 3 words with raw RMS below 0.01. Text longer than 3 words is never RMS-gated, so a 7-token Malayalam loop passes. The words-per-second gate is effectively off (default 1000 wps).
  - Repeat guard `collapse_repeats` (`inference.py:560-590`, report counters `repeat_guard_drop_count`) and the whisper.cpp adapter's own `_collapse_repeats` / `_collapse_phrase_loops` (`whisper_cpp_asr.py:285-387`, applied through `_polish` at `:1135`, `:1161`, `:1371`). By their own docstrings these collapse a phrase repeated back-to-back (2+ copies) to one. The issue's line `എന്ന് വെച്ചാൽ നിന്ന് വെച്ചാൽ നിന്ന് വെച്ചാൽ നിന്ന് വെച്ച` still shows 2+ repeats of `നിന്ന് വെച്ചാൽ` plus a truncated third, so either the guard does not run on the path this session used, the tokenisation differs (the final token is `വെച്ച`, not `വെച്ചാൽ`), or the loop was produced by a different engine. Unverified.
  - Decode thresholds `logprob_thold = -1.0`, `no_speech_thold = 0.6` (`whisper_cpp_asr.py:440-448`, the neutral decode parameters at `:395-` onward; a row/agent value overrides them). The comment near `:451` says entropy and logprob checks behave differently on this code-switch fine-tune. Unverified: whether these are active for the reporter's agent, and the fine-tune's `no_speech_prob` calibration (not verified by reading).
- The reported mode is "Not declared · code-switch", so `_expects_latin_script` is false (`inference.py:339`, `:605`) and no script-mismatch warning can fire. That explains why this report has no banner, unlike BUG-065.
- Per the TASK-1092 owner directive (`apps/stt/tests/unit/streaming/test_task1092_nl_malayalam_passthrough.py:1-10`), no word-level filtering of Malayalam-mixed output is applied; this report asks for a behaviour (no text on silence) that is compatible with that directive, because the issue is output with no speech at all.
- Stage-off reasons for VAD exist (`asr-degradation.ts:51-57`, `vad_unavailable`, `VAD_MODEL_MISSING`); if VAD were missing the banner would show it. The report shows no banner, which weakly suggests VAD is loaded. Unverified.
- Client side: the admin console does not filter anything (`use-live-stt-session.ts`, `handleTranscript`).

## Root Cause
Hypothesis: whisper.cpp with the code-switch fine-tune, decoding VAD-passed low-energy or non-speech audio (room noise, a second faint speaker), emits fluent-looking Indic or English text. Existing gates miss it because (a) the RMS gate only covers 3 words or fewer, (b) the VAD threshold lets ambient noise through as speech (energy veto off by default), and (c) the no-speech and logprob thresholds are not rejecting these decodes. Confidence: medium. The loop line surviving the repeat guard is unexplained and may be a separate bug (confidence low).

## Implementation Plan
Step 0 (diagnosis): obtain the session id and recording from the reporter (or reproduce with a replay of a room-noise WAV); capture per-final `no_speech_prob`, avg logprob, RMS, and VAD probabilities; confirm which agent/model and decode parameters were resolved. Use the existing streaming eval harness (TASK-455 / TASK-470 / TASK-985) for the replay.

TDD tests first (apps/stt, pytest under `tests/unit/streaming/`):
1. Replay of 10 s of synthetic room noise through `StreamingInferenceWorker` with a stub engine returning a 7-token Malayalam sentence: expect no final published (new energy/duration gate). Fails today if the text is longer than 3 words.
2. `collapse_repeats` / `_polish` on the exact reported line: assert `നിന്ന് വെച്ചാൽ` repeats collapse (documents whether the guard misses it today).
3. Counter-tests: a real quiet utterance (low RMS, more than 3 words, clinical vocabulary) is still published; genuine short repetitions ("no no no") survive.
4. If a new gate is added: per-session counter metric increments and a debug log carries no PHI.

File order:
1. `apps/stt/src/stt/streaming/inference.py`: extend `_is_hallucination` to an RMS / `no_speech_prob` gate that is not limited to 3 words (thresholds from the agent spec, not literals, rule 09).
2. `apps/stt/src/stt/streaming/preprocessor.py` / agent defaults: evaluate enabling the noise-floor veto or raising the Silero threshold for the tenant default agent (this is a configuration change on the agent row, so it is an owner/ops action, not a code literal).
3. `apps/stt/src/stt/streaming/whisper_cpp_asr.py`: fix the phrase-loop gap if test 2 shows one.

Verification: `pnpm stt:test:unit`, `pnpm stt:lint`, `pnpm stt:typecheck`, then the streaming scorecard harness on a noise-in-the-room corpus, then a live 3 min session with pauses.

## Risks / Open Questions (owner)
- OD-1: tune the tenant default agent (VAD threshold, `energy_veto_enabled`, `no_speech_thold`, `logprob_thold`) versus add a code gate. The first is an agent-row change in the Global playground then promote-to-system; the second is code.
- Tightening gates can drop genuine quiet speech (hush, soft-spoken patient). The TASK-985 scorecard thresholds (TASK-487) decide acceptable word loss.
- Need to know if the audio contained a real second voice; "hallucination" versus "correct decode in the wrong language" changes the fix (BUG-064).
- The VAD may run in the browser or on the server depending on capture settings; rule 08 says the browser runs no model, so this is server-side.

## Decisions
- **OD-1 (orchestrator under owner delegation, 2026-10-31):** tune the agent defaults in `packages/database/src/prisma/db_main/seed/25-agents.ts` (`no_speech_thold` / `logprob_thold` / `energy_veto_enabled` / VAD threshold) instead of adding a code gate; if tuning cannot address it without a code gate, STOP and report with evidence.

- **OD-2 (orchestrator under owner delegation, 2026-10-31, answering the OD-1 stop):** no platform-wide Silero flip without measurement (it would reverse TASK-977 D-1 unmeasured) and no new code gate. Fix the characterised defect instead: the worker-level `collapse_repeats` with the default `RepeatGuardConfig()` must collapse the reported repeat-loop shape that the adapter's `_polish` already collapses. Keep the ticket open as "measurement owed".

## OD-1 outcome: stopped, reported with evidence (2026-10-31)
No seed value was changed. Each of the four named knobs, checked against the code on `dev-2.3`:

| Knob | Reachable from the agent row? | Can it stop silence hallucinations here? |
|---|---|---|
| `energy_veto_enabled` | **No.** Not an agent field: `apps/stt/src/stt/streaming/preprocessor.py:296-301` says it is deliberately unwired until MR-2 arm 3 measures it. Wiring it needs `streaming/session_manager.py`, `pipeline/spec.py` and `packages/types/src/asr-spec.ts` (lane D's files, plus a contract change). | **No, even if wired.** `_apply_energy_veto` (`preprocessor.py:1094-1097`) returns the probability unchanged when Silero is not loaded, and the seeded agents run with `audioFrontEnd.vad.enabled: false` (TASK-977 owner decision D-1, `25-agents.ts:591`). |
| `audioFrontEnd.vad.threshold` | Yes (TASK-985 M-13: read whether or not Silero is on). | **Weak.** With Silero off it gates the ENERGY segmenter: probability = `rms / (2 × 2.5 × adaptive_floor)` (`preprocessor.py:1143-1145`), so 0.5 opens at 2.5× the adapted room floor, 0.6 at 3×, which is +1.6 dB. The floor already adapts to steady room tone; the reported noise (pauses with ambient sound, a possible second voice) is non-stationary and crosses either value, while every step up costs quiet-speech recall. No measurement backs a value. |
| `decoding.noSpeechThreshold` (whisper.cpp `no_speech_thold`) | Yes (`build-resolved-asr-spec.ts:352`, `spec.py:650-652`, `whisper_cpp_asr.py:729-731`). | **Not calibratable.** whisper.cpp skips a segment as no-speech only when `no_speech_prob > no_speech_thold` AND `avg_logprob < logprob_thold` (upstream since v1.7.5; the bundled lib is 1.8.4; not verified against this binary). pywhispercpp 1.5.0 binds no getter for either quantity (`whisper_cpp_asr.py:442-447`), so the runtime can neither log nor calibrate them, and the ml-en GGUF is not on this machine to measure. |
| `decoding.logprobThreshold` (`logprob_thold`) | Yes. | **Same.** It only matters as the second half of the joint gate above (with `temperature_inc: 0` there is no fallback re-decode for it to trigger); the adapter notes logprob behaves differently on this code-switch fine-tune. |

Not tunable at all from an agent row: the worker's hallucination gate (`inference.py:73-74`, `_HALLUCINATION_SHORT_WORD_COUNT = 3`, which is why a 7-token loop is never RMS-gated) lives only on `InferenceConfig` defaults.

Characterisation of the reported loop line (`എന്ന് വെച്ചാൽ നിന്ന് വെച്ചാൽ നിന്ന് വെച്ചാൽ നിന്ന് വെച്ച`): the whisper.cpp adapter's `_polish` collapses it to `എന്ന് വെച്ചാൽ നിന്ന് വെച്ച`, while the worker-level `collapse_repeats` at default `RepeatGuardConfig()` returns it unchanged. So the published line most likely came from a path that skips `_polish` (the CTranslate2 fallback, entry 2 of the chain). Not verified against the reporter's session.

### What would address it (needs a decision; not taken here)
1. **Config, needs an owner decision:** enable Silero (`audioFrontEnd.vad.enabled: true`) on the realtime agents. That reverses TASK-977 D-1 for the platform default, changes segmentation for every tenant, and was not measured by TASK-985/TASK-994 (both measured with VAD off). It is the only config lever that is an actual speech detector.
2. **Code (lane D files + contract):** wire `audioFrontEnd.vad.energyVeto` through `asr-spec.ts` → `spec.py` → `session_manager.py`; only useful after (1).
3. **Code gate (the alternative OD-1 rejected):** an RMS / duration gate in `_is_hallucination` not limited to 3 words, with its thresholds on the spec.
4. **Measurement owed before any value:** the scorecard harness on a noise-in-the-room corpus (ST-4 clips are not committed), plus a live 3-minute Playground session with pauses.

## Implementation Summary
- OD-1: no seed change (stopped, see above).
- OD-2: `apps/stt/src/stt/postprocessing/repeat_guard.py` — `_truncated_tail_loop`, run inside `collapse_repeats` before the allowance scan. It rewinds to the first occurrence an n-gram (n >= 2) loop that reaches the END of the decode with at least `tail_loop_min_copies` (default 2, `0` = off, mapping key `tailLoopMinCopies`) whole copies followed by a copy cut off MID-TOKEN (last token a strict prefix of the expected one). A speaker never stops half-way through a word; a decoder still looping when its window ends does, so the cut-off is the discriminator. The QW-10 (c) allowances (8 repeats for 1-2-grams) are untouched, so clinical repetition survives. The reported line `എന്ന് വെച്ചാൽ നിന്ന് വെച്ചാൽ നിന്ന് വെച്ചാൽ നിന്ന് വെച്ച` → `എന്ന് വെച്ചാൽ നിന്ന്` (finding `വെച്ചാൽ നിന്ന്`, 5 tokens dropped). The guard config has no wire block, so this is a module default with no contract change.
- Tests: `apps/stt/tests/unit/postprocessing/test_repeat_guard_bug067.py` — the exact reported line (direct and through `StreamingInferenceWorker`), an English cut-off loop, and nine lines that must stay byte-identical (`on the left side of the left side`, `I caught fever it was 104 degree`, `twice a day twice a day`, `metformin 500 mg metformin 500 mg`, `no no no`, `chest pain chest pain chest`, a truncated token mid-text, one copy plus a cut-off). RED: `AssertionError: assert 'എന്ന് വെച്ചാ... നിന്ന് വെച്ച' == 'എന്ന് വെച്ചാൽ നിന്ന്'`; GREEN with the TASK-985 guard suite: `40 passed`.

## Remaining step — measurement owed (ticket stays open)
1. Record or collect a noise-in-the-room corpus (pauses, ambient noise, a faint second voice; the ST-4 scorecard clips are not committed) and run the streaming scorecard harness on it with the current defaults, logging per-final RMS and VAD probabilities.
2. A live 3-minute Playground streaming session with pauses on the tenant default agent (Not declared · code-switch), finals inspected.
3. Only then decide on (a) Silero `vad.enabled` for the realtime agents (reverses TASK-977 D-1, needs the measurement), (b) wiring `energyVeto` (lane D files), or (c) decode thresholds — none is changed until the corpus says which helps without costing quiet speech.

## Change History

- 2026-10-30: created from GitHub issue #67 (read-only investigation).
- 2026-10-31: OD-1 recorded; tuning evaluated knob by knob and stopped with evidence (see "OD-1 outcome"). Nothing changed in the seed.
- 2026-10-31: OD-2 recorded; worker repeat guard rewinds a loop cut off mid-token at the end of a decode. Measurement still owed.
- 2026-10-31: stage ③ on `dev-2.3` @ `d24620ad0` (orchestrator, wave 2 + review fixes, artifacts regenerated in `b5c1cfa95`, no drift after the fix round): `turbo build lint typecheck` 34/34; `turbo test` (ui excluded) — api 477, applications 1678, database 140, domains 206, types 17, utils 6, vox-node 66, vox 248 files green; admin-console 666/667, the one failure (`settings-registry-screen`) is a load flake that passes 44/44 alone, twice; `pytest apps/stt/tests` 4473 passed. e2e (live test gateway :8968 + STT :8961 + harness :8966, full suite): 1520 passed, 67 skipped, 4 failed, all unrelated to this ticket: two need the text/LLM service the test stack does not run (503 `GATEWAY.DOWNSTREAM_UNAVAILABLE`), and two are stale specs (`task-635` sends a random `sttSessionId`, refused since TASK-1045 with 409 `STT_SESSION_NOT_ACTIVE`; `workflow-run-live-audio-cross-tenant` compares 404 messages that embed different ids). All 16 streaming tests passed, including `streaming-resume-after-drop`, now unskipped. Opus correctness + security review findings fixed in the wave-2 review-fix merges.

- 2026-10-31 — TASK-1112 cluster e2e (dev-505fa361): NOT RUN on the ticket's engine (observe only; Sarvam emitted nothing on 30 s silence).
