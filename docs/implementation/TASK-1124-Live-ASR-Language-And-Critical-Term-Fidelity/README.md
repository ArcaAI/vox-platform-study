# TASK-1124 — Live ASR: Malayalam script in English sessions, invented names, and numbers, doses and laterality

| Field | Value |
|---|---|
| Status | Review |
| Type | bugfix + decision (engine choice on measured evidence) |
| Tier | Major. Risk flags: config tier or cascade, public API or SDK contract (new flag fields), PHI (saved audio and transcripts stay synthetic), infra/deploy if a model is loaded |
| Priority | P0. ASR is the largest single cause on the final build: 10 of 23 critical errors in 17 live notes, none signable |
| Repos | hope-v2 `dev-2.3`; ALaaSv3.0 `design/web-ui-shadcn-redesign` (show flags); hope-v2-deployment `main` only if a model is rolled out |
| Source | TASK-1118 findings F-23, F-28 (ASR part), F-41 (ASR 10) |
| Related | BUG-064, BUG-065, BUG-067 (same defect, see below); BUG-010 (adjacent); TASK-1079, TASK-946 and TASK-985 (measurement history; extended here); TASK-1122 (abstractor guards, boundary below); TASK-1132 (explains F-09); TASK-1111 (the warning surface reused) |
| Depends on | None to start. Rollout depends on OD-1 and OD-2 |

## Summary
English sessions pin `language=en`, and the receipt confirms it, yet the Malayalam-English fine-tune still writes Malayalam script, garbles numbers and invents names. Filtering is banned by an owner directive that still stands.
We will run an A/B on saved audio against another Whisper build (owner approval first), then add flags for numbers, doses and laterality that show to the clinician and never change a value. Flags remove 0 of the 10 ASR critical errors; only an engine change can.
Status: Review. Flags on every path, their persistence, the note read and console display, the side check and the script notice through ALaaS are built; no rule is seeded, so all flags stay off, and no arm was run. **Flags remove 0 of the 10 ASR critical errors; only an engine change can.** Next step: owner decides OD-2 and the proposed rule values.

## Findings covered
| ID | Severity | Finding text | Evidence |
|---|---|---|---|
| F-23 | High (accuracy) | Live ASR `arcaai-whisper-large-ml-en-gguf`, languageMode `en`. On English audio (Indian-English synthetic voices), 11–21% of transcript segments come back in Malayalam script, plus invented speaker names ("Dr. Kyle Klarich"). Word recall against the script is only 0.74–0.85. Malayalam text reaches 2 GEN Case-notes. Errors pass straight into notes: "366kg" for 66 kg (GEN Recap), "Vitamin D6 000 IU", "Weight 75 4", "lumstelax 6.5 mg", and a left/right knee mix-up (ORTH S2-E2). | E2E/results/alaas-e2e-summary.json, E2E/evidence/10-alaas-e2e/*/S*-transcript.txt, *-case-note.md |
| F-28 (ASR part) | Critical (clinical safety) | Live ALaaS notes (ASR → gemma-4-e2b). Review of 9 live notes: mean recall 0.29, score 1.2/5; 7 unsafe, none usable. 13 critical errors: 7 from ASR (e.g. "Vitamin D6 000 IU × 5 more doses" for 60,000 IU with 2 doses left). "Fix ASR first" is F-28's own conclusion, later replaced by F-41. | E2E/results/alaas-e2e-accuracy-review.{md,json} |
| F-41 (ASR 10) | High (accuracy) | Live note provenance. Hand review of 17 live notes through the web UI on the final build: mean recall 0.45, score 1.41 of 5, 23 critical errors in 14 notes, none signable. Causes: ASR 10, abstractor 8, prior-note content 4, wrong date 1. Replaces the earlier reading that ASR causes most errors. | E2E/results/ui-e2e-accuracy-review.md |

E2E = docs/implementation/TASK-1118-ArcaAI-UAT-Tenant-E2E. F-09 is the platform-managed rule, quoted under Current State.

**What the evidence shows when re-read (recomputed from `S*.frames.jsonl`, runs GEN-1793581863118, HEME-1793582747823, ORTH-1793582749835):**
| Check | Result | Against the finding |
|---|---|---|
| Segments with Malayalam, all `transcript.segment` frames | 11.2–21.7% (550 of 3,149) | Matches 11–21%, but that count mixes partials and finals |
| Same, **final segments only** | **17.3–40.2% (476 of 1,717)** | Higher than the finding. This is what reaches the record |
| Finals below 50% Latin with at least 12 letters | About 50 by my own count, not by running `_is_script_mismatch` | Would meet the tripwire condition |
| `script_mismatch` frame or log line | **0 anywhere under `evidence/`** | Clinician got no notice |
| `detectedLanguage` on finals | "en" on all 1,717 | Echoes the pin; carries no information |
| Word recall (`tx_fidelity`) | 0.736–0.854 | Matches. Order-free and coarse (`10-alaas-e2e.mjs:87`) |

**Three parts of F-23 do not match its evidence:**
1. **"366kg for 66 kg":** the script says "I was around 78 kilo... I lost about six kilo, no no, four kilo only. 78 to 74" (`testdata/GEN.json`). "66" does not occur in that file. The true value is 74 kg. ASR gave "abouts 366kg"; the recap says "now about 366kg".
2. **Left/right knee (ORTH S2-E2):** the ASR final reads "right knee KL grade 2", and the note says "Review of left knee KL grade 2". The review codes this as cause b, the abstractor (`alaas-e2e-accuracy-review.md:228`). It is not an ASR error. KL grade and interval are ASR errors (script: grade three, six weeks).
3. **"lumstelax 6.5 mg":** this word is not in the transcript. ASR wrote Malayalam script, "plan stop ലൻസ്റ്റെലാക്സ്റ്റെ... takes 6 50mg, 650, 650". The abstractor romanised it. So one drug error took two stages; the wrong script hid a drug name.

Other examples, from the frames and reviews: "Vitamin D6 000 IU weekly 5 more doses" (script: 60,000 IU, 2 more left); "Weight 75 4"; "No bone pain. No lumps." heard as "New bone pain new lump"; invented labels "Dr. Kyle Klarich:", "Dr. Malcolm Bell:", "Dr. Sharonne Hayes:" in GEN, HEME and ORTH S1 transcripts. Malayalam reaches the note in **6 of 17** notes on the final build (GEN S2-E1, GEN S2-E2, HEME S2-E2, ORTH S2-E2, RHEUM S1-E1, SURG S1-E1), beyond the 2 GEN notes in F-23.

**Limits of these numbers.** The audio is macOS `say` synthetic speech (`scripts/09-make-audio.py`: Doctor "Rishi", Attendant "Aman", one voice per patient), clean, with 350 ms gaps. It has no room noise, overlap or real clinician. Results may be better or worse on real speech. **Real clinical audio has not been tested.** Also, each case ran once. The same audio varied by up to 0.08 word recall between runs (`ui-e2e-accuracy-review.md:110`).

**Expected value, against the 23 critical errors in F-41** (`results/ui-e2e-accuracy-review.json`, cause a):
| Part of this ticket | ASR errors removed | Why |
|---|---|---|
| Flags, notice, laterality check | **0 of 10** | They never change text, so every error stays in the note. They can only help a clinician notice it |
| Engine change (OD-2, OD-6) | Unknown, at most 10 | Only this can remove them. No estimate until the A/B reports, and synthetic results may not carry over |

Flags will not even mark every one. At least 4 of the 10 hold no wrong number, dose or side to check: HEME S1-E1 "The new iron tablets.", HEME S2-E1 "New bruises have coming...", ORTH S2-E1 "Sometimes fever", BREN S1-E1 "New allergies". The others: ORTH S2-E2 "Continue Diclofenac 1", DIET S1-E1 "Set a glipid 10 after.", NEPH S1-E1 "2 Linoglobulin 10-5...", RHEUM S1-E1 "Blood insulin 2ml...", SONC S1-E1 "Levothyroxine 16, 15, 15, 15 20...", SURG S1-E1 "Pain for the last 2 weeks".

**Overlap with TASK-1119.** 2 of the 10 appear only in the compiled recorded-facts block, so TASK-1119 also counts them: DIET "Set a glipid 10 after." and NEPH "2 Linoglobulin 10-5...". HEME "The new iron tablets." is also in the note body, so it counts here only. Added across tickets, TASK-1119 8 + TASK-1122 up to 7 + TASK-1124 10 = 25 against 23 real errors; these 2 are the difference. Do not count them twice. TASK-1119 stops the block asserting them, while the wrong ASR text stays in the transcript until the engine changes.

## Requirement Analysis
Numbers are proposals; see OD-3. Eval set: the 33 WAV files in `E2E/testdata/audio` (11 departments × 3) with `testdata/*.json` scripts, hand-labelled critical terms (TL-1), each arm run 3 times.

- **AC-1** Given a session in `en` mode, when finals are scored, then the share of finals containing non-Latin letters is under 1% with the chosen engine (now 27.7%).
- **AC-2** Given the eval set, when transcribed, then order-free word recall is at least 0.90 (now 0.74–0.85), and term-restricted error (drugs, doses, numbers, laterality) is reported per arm with confidence intervals.
- **AC-3** Given the eval set, when transcribed, then invented "Dr. Name:" labels number 0 where no such speech exists.
- **AC-4** Given the A/B is run, then a report states each arm's results, latency, VRAM, and a recommendation; no engine change occurs without an owner decision recorded in this README.
- **AC-5** Given a pinned Latin-script session with a decode failing the script check, when the final publishes, then the text is unchanged (the TASK-1092 passthrough still holds unless OD-1 changes it), and a `script_mismatch` notice reaches the broker and the web UI.
- **AC-6** Given a segment with "366kg", "D6 000 IU" or "Weight 75 4", when post-processing runs, then the segment carries a flag naming the span and reason, and the published text is byte-identical.
- **AC-7** Given a flagged value cited by a note line, when the note renders in the console and ALaaS, then the clinician sees the flag beside that line, and the note text is unchanged.
- **AC-8** Given a note says "left" where its cited segments say only "right" for the same body part, when the note is finalised, then a laterality flag shows and the note text is unchanged.
- **AC-9** Given a session with flagged values and a live summary, when the clinician sees or clicks "Fill from live summary", then a flag count shows beside the button, and the inserted text is byte-identical to `formatSoapSections` output (OD-4).
- **AC-10** Given no plausibility config on the row, when post-processing runs, then no flag is raised and no literal band exists in code.
- **AC-11** Given the labelled set, when the flag check runs, then it catches at least 80% of wrong numeric, dose and laterality tokens and flags at most 10% of correct ones.

**Out of scope**
- Silently correcting or dropping any word or value. Post-correction by an LLM.
- Fine-tuning a model. Hotwords or prompt biasing (`apps/stt/src/stt/streaming/whisper_cpp_asr.py:668-680` records the measured harm).
- The silence and noise measurement owed by BUG-067 (stays there; it can share the harness).
- Abstractor guards (TASK-1122). This ticket's laterality check only compares a note line with its cited segments and flags it; it does not correct or block.
- Blocking Approve/Sign on a flag (TASK-1111 OD-4 kept warnings advisory; a gate needs its own decision).

**Assumptions:** `E2E/testdata/audio` stays synthetic. Cluster model availability below comes from a script comment and is unverified.

**Open questions**
- **OD-1 (owner): does the 2026-10-22 directive still stand?** "For English transcription, we accept the Malayalam-mixed text as a model limitation. Do NOT filter any words." (`apps/stt/tests/unit/streaming/test_task1092_nl_malayalam_passthrough.py:1-10`). Recommended: keep no-silent-filter, fix through engine choice, surface a notice. The lumstelax case shows a limit of this directive, so it deserves a fresh look. If reversed, a re-decode with `--suppress-regex` could be tried; that needs its own test and has no published evidence.
- **OD-2 (owner): approve the A/B?** This loads a model, which needs owner approval. Run offline on saved audio, one arm at a time. Arms: (A) `arcaai-whisper-large-ml-en-gguf`, `en`, control; (B) `whisper-large-en-medical-260726-merged-gguf-q8_0`, already the UAT fallback and marked AVAILABLE by `05-create-agents.mjs:12`; (C) `faster-whisper-large-v3-turbo-int8`, the seed's `realtime-transcription-en` model (`packages/database/src/prisma/db_main/seed/25-agents.ts:1065`). The script comment says seed fallbacks are MISSING on the cluster. Arm C may need a download. Recommended: approve B, then C if B misses AC-1. Without approval, this ticket can deliver only flags and the notice.
- **OD-3 (owner):** accept AC-1, AC-2 and AC-11 thresholds? Recommended: yes for the synthetic set. Real-audio thresholds are set after OD-5.
- **OD-4 (owner):** autofill. I found no auto-filled structured field: the one autofill site appends free text on a clinician's click (Current State). Removing a flagged value from that text would silently change it. Recommended: keep the text, warn beside the button. If the owner wants a stronger rule, disable the button until flags are reviewed; that is a new gate and needs its own test.
- **OD-5 (owner):** provide consented real clinical audio, with a legal basis, for a final check? Recommended: yes, before any claim of clinical accuracy. Otherwise, every result stays "synthetic only".
- **OD-6 (owner):** if English wins with B or C, what about sessions mixing Malayalam and English? Recommended: English-only departments bind the English model; `ml-en` remains for mixed-language sessions. An English-model default would lose code-switching.

## Current State Evaluation
**How `languageMode: en` reaches the engine.**

*Streaming:*
1. ALaaS opens with `languageMode: 'en'` (`E2E/scripts/10-alaas-e2e.mjs:25`).
2. Gateway: `apps/api/src/modules/streaming/transcription-job.controller.ts:997` reads the requested mode, `:1043` resolves the agent, and `:1092` forwards mode and source through `effectiveLanguage` (`:288-296`, request > consultation).
3. Agent choice is separate and never revisited: `packages/applications/src/services/stt/agent-resolver/asr-agent-resolver.service.ts:205-217` has explicit, then the workflow's node, then the cascade. Only tier 3 uses the `language:<mode>` tag.
4. STT: `apps/stt/src/stt/streaming/api/routes.py:170` → `apps/stt/src/stt/streaming/session_manager.py:1693`, `:1817-1827`, resolved at `:3341` through `apps/stt/src/stt/pipeline/language_modes.py:486`, `:765`.
5. Adapter: `apps/stt/src/stt/streaming/whisper_cpp_asr.py:616-621` pins `self._language`; a code-switch pair would go unpinned. `:1215` passes `language` to whisper.cpp.

*Batch:* `transcription-job.controller.ts:750`, `:839` → `dispatchBatchJob` → `apps/stt/src/stt/transcription/workers/transcribe_file.py:80-81`, `:288-291` (`_plan_job_language`), `:821` (`resolve_language`). Same resolver, same pin. TASK-1118 did not measure batch.

**Proof that the pin was applied.** The `streaming` status frame in `S1-E1.frames.jsonl` says: `requestedMode: en, source: request, appliedMode: en, engine: WHISPER_CPP, params: {language: en, codeSwitching: false, streamingEnglishGloss: false, primed: false}, degraded: false, sttAgentSlug: uat-realtime-scribe`. So this is not a routing or a language-loading bug. The decoder writes Malayalam under an English pin.

**Why this agent.** TASK-1118 bound `uat-realtime-scribe` to the `ml-en` model, with an English medical Whisper only as fallback (`E2E/scripts/05-create-agents.mjs:70-75`), and named it in the workflow (`08-workflows.mjs:25`). The workflow tier wins over the language selector.

**Config rules.** F-09: "A tenant cannot set NER `threshold`/`aggregation` nor ANY `SPEECH_TO_TEXT` parameter (decoding.languageMode, beamSize, fallback.*, audioFrontEnd.*)... 403". So decoding is platform-managed. Enforced at `packages/applications/src/services/agent/agent.service.ts:1823-1829`. Owner rules: `00-project-context.md` rule 1 (engine names, thresholds, labels are not literals or env) and rule 2 (tenant → SYSTEM; "super-admin-only" is a documented exception). **F-09 is broader than the code:** tenants may edit `audioFrontEnd.vad.enabled`, `.denoise.enabled` and `.diarization.enabled` (`packages/workflow-contract/src/agent-schemas.ts:766`). And the agent's **model** binding is the tenant's, as the UAT script shows. So a tenant can bind an English model; the platform owns decoding values. New plausibility bands and flag rules belong on the model row (`_metadata`), and reach STT on the spec (rule 06, TASK-861), not in env or code. `clinicalTaxonomy` already has vitals bands, `weightKg` (`packages/database/src/prisma/db_main/seed/ai-models/nlp.ts:578`; `apps/nlp/src/nlp/services/vitals_extractor.py:104-112`), to reuse for the idea, not the object.

**Hypotheses for wrong script (none proven):**
- H1: the fine-tune's decoder drifts to Malayalam on this voice and window size, whatever the language token. TASK-946 measured 100% Latin with the same pin on the owner's recording at 7 s spans, no prompt (`apps/stt/src/stt/pipeline/language_modes.py:248-256`), so the pin alone does not always fail.
- H2: short windows. Partial window is 7 s (`packages/database/src/prisma/db_main/seed/25-agents.ts:631`), and a seed comment records 31% garbage partials at 6 s against 0% at 15 s (`:575`).
- H3: the UAT agent omitted all parameters (a tenant must). Resolved values may differ from `ASR_PARAMETERS` (`25-agents.ts:587-619`). Not read from the database; check during the A/B.
- H4: VAD is off platform-wide (`25-agents.ts:593`, TASK-977 D-1), so non-speech reaches the decoder. Unmeasured in BUG-067.

**Why no notice arrived.** Worker tripwire: `apps/stt/src/stt/streaming/inference.py:605-622`, `:624-660`, `:898`. Types include it: `packages/vox-node/src/types/stt.ts:172`. No `script_mismatch` occurs under `evidence/` or in `broker.log`, and it does not appear in ALaaS `apps/audio-stream-svc/src`, `apps/web_ui/src` or `components`. Unverified which hop drops it, or whether the worker emitted one. Check Prometheus `stt_streaming_script_mismatch_total` (no cluster call made).

**Available signal for flags.** The adapter computes per-segment probability (`apps/stt/src/stt/streaming/whisper_cpp_asr.py:1288-1295`, `:1333`), but the frame has no `confidence` (keys seen in the frames: `text`, `startTime`, `endTime`, `isFinal`, `utteranceIndex`, `resultType`, `detectedLanguage`, `speakerLabel`, `inferenceMs`, `context`, `sessionEpochMs`, `metadata`, `metadataSpans`, `seq`). Word-level is unverified.

**Auto-fill site (traced).** `apps/admin-console/src/features/playground-consultation/lib/soap-autofill.ts:33-52`: `formatSoapSections` joins live sections into prose, and `composeAutofill` fills an empty buffer or appends. It is called only from `apps/admin-console/src/features/playground-consultation/components/scribe/case-note-column.tsx:610` (block) and `:770-776` (the clinician-initiated "Fill from live summary" button). A section is only `title` + `content` (`soap-autofill.ts:18-21`), with no segment link, so per-value marking is not possible there; a session-level count is. No autofill match in ALaaS `apps/web_ui` `components`, `src` or `hooks`. The harness "autofill SOAP" wording (`apps/harness/src/harness/temporal/interpreter/nodes/consultation_realtime.py:4`) names the live note path, not a separate field fill. Not searched beyond these paths.

**Existing precedent.** `apps/harness/src/harness/sensors/computational/numeric_dose.py` is described as flagging a dose mismatch and never correcting it (`consultation_realtime.py:5-7`; sensor body not read). Check it before writing the laterality and number pass.

**How flags reach the note and UI (proposed). Transcript flags attach to the segment → persist with it (`packages/applications/src/services/consultation/transcript-record/transcript-record.service.ts`) → the note's existing segment citations ("[S87 E1]", `labelled-transcript.renderer.ts`) tie a line to its flags → a harness post-pass stores a report beside the coverage report → an additive read, modelled on `GET :id/notes/:noteId/coverage-gaps` (`apps/api/src/modules/consultation-history/consultation-history.controller.ts:74`) → admin console `playground-consultation/components/scribe/case-note-column.tsx` and ALaaS web UI. Flags are data about the text, never edits. A test asserts note text is byte-identical with the feature on and off.

**Shipped work, and whether it was in the tested build.** The tested build is pipeline 1559, `fdc88720e` (`dev-fdc88720`, promoted `638b753`).
| Ticket | Commits, ancestor of `fdc88720e`? | What it did | Why the defect still occurred |
|---|---|---|---|
| BUG-064 | `bb72c94cb`, `bc43ba4f4`: yes | Stripped control tokens; added `language:<mode>` selector at tier 3 | OD-1 closed Malayalam script as known limitation, no filter. The selector cannot act: the workflow tier chose the agent first. TASK-1112 also noted no `language:*` assignment on dev |
| BUG-065 | `856a9db48`: yes | Console shows `script_mismatch` as a one-time notice | Console text only; decode unchanged. ALaaS has no such notice |
| BUG-067 | `bc43ba4f4` (tail-loop guard), `e3e6ca750` (TASK-985): yes | Rewinds a loop cut off mid-token | Status In Progress, "measurement owed". "366kg. 366kg. 366kg." is a whole-token repeat inside the 8-repeat allowance. VAD stays off |
| BUG-010 | ALaaS `7d1bcdb`: in ALaaS HEAD, not a hope-v2 commit | Language selector loads reliably | Unrelated: the mode loaded and was applied, per the receipt |

## Best Practice
| Source | What it says | What it changes here |
|---|---|---|
| whisper.cpp CLI README, https://github.com/ggml-org/whisper.cpp/blob/master/examples/cli/README.md | `-l` default `en`; `--suppress-regex` exists; `--vad` default false; no-speech 0.60, entropy 2.40, logprob -1.00; no compression-ratio flag | We already pin. Suppress-regex is an option only if OD-1 changes, and pywhispercpp support is unverified. Log thresholds per arm |
| faster-whisper README, https://github.com/SYSTRAN/faster-whisper | `vad_filter=True`; "only removes silence longer than 2 seconds"; VAD default only for batched | Arm C compares like with like only if VAD state is recorded |
| Whisper-CD, https://arxiv.org/abs/2603.06193 (preprint) | Errors can accumulate through previous-text context; proposes contrastive decoding | Supports keeping context off (`25-agents.ts:619`, `whisper_cpp_asr.py:435`). It does not test disabling, so no gain is promised |
| arXiv 2501.11378, https://arxiv.org/abs/2501.11378 (ICASSP 2025) | Hallucinations from non-speech; "bag of hallucinations" post-processing reduces WER | "Dr. Name:" labels are candidates, but filtering conflicts with OD-1; flag first |
| Careless Whisper, https://arxiv.org/abs/2402.08021 | About 1% of transcriptions held whole hallucinated phrases; 38% of hallucinations include explicit harms | Reason to measure invented text as its own line. Not a clinical measure |
| MedWER, https://arxiv.org/abs/2609.05728 (preprint, one author) | Term-restricted WER with 95% CIs | AC-2 method. Overall word recall hides these errors |
| Accents Still Confuse AI, https://www.medrxiv.org/content/10.1101/2025.08.29.25333548v1 (preprint) | Whisper errs more on non-native speakers; GPT-4o post-processing recovered much accuracy | Accent is a real factor, so real audio matters. LLM correction stays out of scope because it could alter values (judgement) |

Evidence is weak: no study on script checks, number guards or laterality flags for Whisper was found. Those are engineering judgement, tested here by AC-11.

## Implementation Plan
**Test list (RED first)**
| AC | Test | File |
|---|---|---|
| 1–4 | Offline A/B scorer: script rate, recall, term error, invented labels | `apps/stt/tests/unit/eval/test_critical_term_scorer_task1124.py` (new); harness `apps/stt/scripts/asr_ab_task1124.py` (new, based on `mlen_scorecard.py`) |
| 5 | Notice reaches the frame; text unchanged | `apps/stt/tests/unit/streaming/test_task946_script_guard.py`; ALaaS `consultation-broker` spec |
| 6, 10 | Flagging from row config; byte-identical text; no config means no flags | `apps/stt/tests/unit/postprocessing/test_critical_term_flags_task1124.py` (new) |
| 7 | Flag on the note line; `case-note-column` render, axe | `apps/admin-console/src/features/playground-consultation/components/scribe/__tests__/`; ALaaS web UI spec |
| 8 | Left vs right, note vs cited segment | `apps/harness/src/harness/tests/unit/note_plan/test_critical_term_flags_task1124.py` (new) |
| 9 | Count beside the button; inserted text byte-identical | `apps/admin-console/src/features/playground-consultation/lib/__tests__/soap-autofill.test.ts` (unchanged, must stay green); `.../components/scribe/__tests__/` (count) |
| 11 | Catch and false-flag rates on TL-1 | Same scorer as AC-1 |

TL-1: hand-label numbers, doses, drugs and sides in the 33 scripts, from `ground_truth` where it exists.

**Test-impact map**
- `test_task1092_nl_malayalam_passthrough.py`, `test_task946_script_guard.py`, `test_bug064_control_tokens.py`: must stay green unless OD-1 changes.
- `asr-agent-resolver.language-selector.bug064.test.ts`, `task-1079-en-asr-agent.test.ts`: if seeds change.
- `apps/admin-console/src/shared/sandbox/api/__tests__/asr-degradation.bug065.test.tsx`: notice.
- `tests/contracts/resolved-asr-spec.fixture.json` and its parity tests in TS and Python: new spec field.
- `consultation-history` coverage tests, `apps/api/tests/e2e` specs for the new read; ALaaS `consultationProtocol.generated.js` regenerate.

**File order**
1. Report-only A/B (`apps/stt/scripts`). No production code. Decide (OD-2, OD-6).
2. Database/config: row metadata shape (`packages/database/.../ai-models/shared.ts`; seeds). No schema migration unless segments have no metadata home: check `transcript-record.service.ts`.
3. Contract: `packages/types/src/asr-spec.ts` ↔ `apps/stt/src/stt/pipeline/spec.py`, resolved by `AsrAgentResolverService`.
4. STT: new `apps/stt/src/stt/postprocessing/critical_term_flags.py`, called once on finals from `inference.py`, after text is final; adds a field only.
5. Services and API: persist flags; note-level report; additive read route.
6. Harness: `services/note_plan/` flag pass.
7. Console, then ALaaS broker and web UI (`script_mismatch` relay, flag display).

**Merge order:** (1) A/B report, no product code. (2) hope-v2: spec contract → STT flags → services and read route → harness `services/note_plan/` flag pass → console. The note_plan pass merges after TASK-1119 and TASK-1122 changes in that folder, then re-runs the harness suite. (3) SDK types. (4) ALaaS.

**Stage-③ gates:** `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`; `pnpm stt:test`, `pnpm harness:test`; API e2e for affected specs and five generated artifacts; `13-nextjs-apps.md` UI gates (runtime check, both themes, axe); ALaaS gates (tsc, `hope:codegen:check`, jest). Harness replay tests only if `workflows.py` changes.

**Rollback:** flags are additive and row-configured; removing config stops them. An engine change is a row or workflow rebind, reversible by rebind (v1 of the workflow is kept). Model loads go through a Git edit in the deployment repo, never `kubectl scale`.

**GPU note.** STT has 1 unit, its worker 1 (`09-infrastructure-devops.md`). Run arms in sequence, and record VRAM: no memory isolation on the shared cards. Confirm the model can fit before loading. The A/B must not run during clinical testing.

**Parallel lanes.** Owns `apps/stt/src/stt/postprocessing/critical_term_flags.py`, `apps/stt/scripts/asr_ab_task1124.py`, the spec field. Conflicts: `inference.py` with TASK-1126 (coordinate); `services/note_plan/` with 1119 and 1122, so run this flag pass in its own new file; `case-note-column.tsx` with 1119 if it adds labels; ALaaS broker with 1136. `asr-spec.ts` with 1125 if a diarization field changes.

**Model tier:** haiku for TL-1 extraction, then human check; sonnet for the scorer and script; opus for the A/B verdict and flag design.

**Re-verify on the cluster:** `E2E/scripts/10-alaas-e2e.mjs` and `13-alaas-ui-e2e.mjs`, then repeat the hand review by `results/ui-e2e-accuracy-review.md` §Method. Report ASR-caused critical errors against 10 of 23.

## Implementation Summary
**Flags remove 0 of the 10 ASR critical errors. They change no text, so every error stays in the note. Only an engine change can remove them, and OD-2 (the A/B that would inform one) is not approved.** No model was loaded and no arm was run. The 2026-10-22 no-filter directive stands (OD-1): no word is removed or replaced.

**Real catch rate.** Of the number tokens whose value the scripts never state, the rules flag **14 of 194 (7%)**. Of the 10 named ASR critical lines they flag **2**. AC-11's 80% target would not be met. Details and limits in the table below.

**Everything is off until a platform or tenant admin sets a row.** Nothing is seeded. With no row: no flag is raised, the route answers an empty list, the console shows nothing. Only the script notice runs regardless, because it predates this ticket and needs no row.

**What was built**
- `apps/stt/src/stt/postprocessing/critical_term_flags.py`: marks `quantity_out_of_band`, `fragmented_number`, `repeated_number`, `dose_missing_unit` and `script_run` on finals. Each flag names a span and a reason. Published text is byte-identical with the feature on and off, tested through the worker.
- All three final paths flag: worker, vendor duplex (`session_manager._publish_duplex_transcript`) and batch (`transcribe_file._flagged_transcript_segments`, on the chain that actually served the job). An engine switch brings the new row's rules; phase 1 left the old rules in force.
- Rules are row configuration, `AiModel._metadata.asr.criticalTermFlags`, carried on `models.asr.metadata`. Each section is its own switch.
- **Persistence, no schema change.** Streaming: `ContextItem._metadata.criticalTermFlags`. Batch: `TranscriptSegment._metadata.criticalTermFlags`. Stored as `{kind, reason, start, end}` only: the plaintext `content` column was dropped and `_metadata` is plaintext JSON, so storing the span's words would put PHI at rest unencrypted. A reader slices them from the decrypted text. An edited segment loses its flags, because the offsets no longer fit.
- **Side check wired into finalisation** by one line in `executor.py` (`with_laterality_flags`). The vocabulary is a new tenant → SYSTEM setting, `consultation.note.lateralityFlags`, default none, carried on the plan as `lateralityVocabulary`. Flags land in the encrypted coverage report as `lateralityFlags`. They change neither the note, nor the coverage status, nor the review gate. A test proves `document`, status and gaps equal with the check on and off.
- **Read route** `GET consultations/:id/notes/:noteId/critical-term-flags` (report-read scopes, 404 over 403, audited with counts only). It ties a segment flag to a note line through that line's citation, and a side flag to the line holding its span; it decrypts only the flagged segments the note cites.
- **Console:** a marker directly after the flagged line, with icon and words, never colour alone; a list above the text box while editing; "N flagged values in the transcript" beside "Fill from live summary". Inserted text is byte-identical with and without flags (test).
- **ALaaS:** `stt-lane.ts` relays `status: degraded` as a new `transcript.notice` event; `TranscriptNotices` shows it in the footer.
- `apps/stt/scripts/asr_ab_task1124.py`: `score-saved`, `flags-saved`, `run-arm`. `run-arm` exits 2 without `--od2-approved-by` and `--od2-approved-on`. Scoring is unit-tested; `run-arm` itself has never executed.

**Which hop dropped the notice (AC-5).** The ALaaS broker. At `f64d604`, `stt-lane.ts` `onStatus` logged the frame at debug and read only `status.languageResolution`, so a `status: degraded` went no further, and `broker.log` is not at debug. Upstream was checked by reading code: worker publish, bridge projection (tested in phase 1), gateway default forward, vox-node `case "status"` emit. **This hop is proven by code. Whether the cluster's worker emitted for those sessions is still unverified:** that needs Prometheus `stt_streaming_script_mismatch_total`, and no cluster call was made. The notice fires once per session by design, so 94 tripwire finals mean at most one frame per affected session, not 94.

**Acceptance criteria**
| AC | State | Evidence or reason |
|---|---|---|
| AC-1 Latin finals under 1% | NOT RUN | OD-2 not approved. Control from saved frames: 28.0% non-Latin, CI 26.6–29.4 (`results/control-arm-from-saved-frames.json`) |
| AC-2 recall at least 0.90, term error | NOT RUN | OD-2 not approved, TL-1 labels not made. Saved control recall 0.58–0.74 by this scorer. That is lower than the 0.74–0.85 above: different runs and a multiset count, so the two are not comparable |
| AC-3 no invented labels | NOT RUN | OD-2 not approved. Saved control: 1 label ("Dr. Sharonne Hayes") |
| AC-4 report and recommendation | NOT RUN | OD-2 not approved. No engine change made |
| AC-5 notice reaches broker and web UI | Met in unit tests | Worker, bridge, broker, reducer tested; text unchanged. Browser NOT RUN |
| AC-6 flag with byte-identical text | Met in unit tests | Worker, duplex and batch. Batch flags are stored, but no route reads them yet: the note route follows `S` labels, which are streaming segments |
| AC-7 flag beside a note line | Console met in unit tests; ALaaS not built | Browser NOT RUN. ALaaS note display was out of this lane |
| AC-8 side flag on the finalised note | Met in unit tests | Off until a row is set. A wrong citation can hide the error: F-23's own "left knee KL grade 2" cites S253, which states no side, so it is still not flagged |
| AC-9 count beside autofill | Met in unit tests | Browser NOT RUN. The count is the whole transcript's, since a live section has no segment link. It only shows once a draft exists, because the button does |
| AC-10 no config, no flags, no literal band | Met | Tests at parser, builder, spec, flag, route and console layers |
| AC-11 catch 80%, false-flag 10% | NOT RUN | TL-1 labels need a human check. The proxy below says the catch target would **not** be met |

**Proposed values for the owner, none applied**
- `AiModel._metadata.asr.criticalTermFlags`: `config/critical-term-flags.proposed.json`.
- `consultation.note.lateralityFlags`: `config/laterality-flags.proposed.json`.
- Decide the `script` section separately. On the saved runs it flags 28% of finals, about 66 flags per encounter, which would swamp the count and the note markers. The number rules raise 13 flags in 17 encounters. Recommended: start with the number and side rules, and leave `script` off, since the session notice already covers it.

**What the flags catch on saved TASK-1118 transcripts** (17 encounters of the reviewed final-build runs, 3,933 finals, proposed config; `results/flags-on-saved-transcripts.json`)
| Measure | Result |
|---|---|
| Finals flagged | 1,111 of 3,933; nearly all script |
| `script_run` | 1,125 flags, covering all 1,101 finals that hold non-Latin letters (28.0%). A floor of 2 letters missed 266 of them, many a lone "ൽ", so the proposed floor is 1 |
| Number and dose flags | 13: 6 `repeated_number`, 5 `quantity_out_of_band`, 2 `dose_missing_unit`, 0 `fragmented_number` |
| The 10 named ASR critical lines | **2 of 10 flagged**: "Continue Diclofenac 1", "Levothyroxine 16, 15, 15, 15 20". The other 8 carry no number shape or known term the rules can see |
| F-23 examples | All 4 flagged: 366kg, D6 000 IU, Weight 75 4, the Malayalam run hiding the drug name |
| Proxy catch: number tokens whose value the script never states | 14 of 194 flagged (7%) |
| Proxy false flags: number tokens whose value the script does state | 8 of 357 flagged (2.2%) |
| Laterality, 17 reviewed notes | 0 conflicts |
| Laterality, earlier ALaaS ORTH S2-E2 note | 1 flag: "left knee flexion is 135", cited to S180 ("left", which names no body part) and S234 ("right knee flexion"). F-23's own line, "Review of left knee KL grade 2 [S253 E2]", is **not** flagged: S253 reads "4 weeks" and states no side, so a wrong citation hides the error |

The proxy is coarse: a wrong value can coincide with a script value, and a correct one can be spoken in a form the proxy misses. The dose term list was taken from the same TASK-1118 scripts, so these catch numbers are optimistic. Synthetic audio only; real clinical audio is untested.

**`inference.py` change (shared with TASK-1126):** one import block, one line in `__init__`, two small methods beside `_build_lexicon_corrector`, and one field on each of the two final `SegmentResult`s.

**Public protocol additions, all additive and absent when empty**
- Result stream field `critical_term_flags_json`.
- WS and SDK transcript field `criticalTermFlags: { kind, reason, start, end, text }[]`. Offsets are code points; `text` repeats the span for UTF-16 consumers.
- `AiModel._metadata.asr.criticalTermFlags`; `AsrSpecModelMetadata.criticalTermFlags`; admin `AsrProfileRequest.criticalTermFlags`.
- `POST internal/stt/segments` and `POST internal/stt/transcripts`: optional `segments[].criticalTermFlags: { kind, reason, start, end }[]`.
- New route `GET consultations/:id/notes/:noteId/critical-term-flags`.
- New setting `consultation.note.lateralityFlags`. Note plan `lateralityVocabulary`; coverage report `lateralityFlags`.
- ALaaS WS event `transcript.notice { consultationId, sttSessionId, reason, utteranceIndex? }`, added to `SERVER_EVENT_NAMES`.
- New `@arcaai/types` exports: `AiModelAsrCriticalTermFlags`, `AsrCriticalTermFlag`, `criticalTermFlagsFromWire`.

**Deploy order:** gateway and STT both before any row gets rules. An old worker refuses a spec carrying the new key (`extra='forbid'`), and an old gateway refuses a whole segment batch carrying `criticalTermFlags` (`forbidNonWhitelisted`), then STT drops it as a permanent 4xx: **that would lose clinical segments**. Likewise gateway before a side vocabulary row, since its coverage schema is strict. With no row no key is sent, so code can ship in any order. ALaaS may ship any time; an older browser ignores an event it does not know.

**Files changed, hope-v2:** `apps/stt/src/stt/postprocessing/critical_term_flags.py`, `apps/stt/src/stt/pipeline/{spec,dto}.py`, `apps/stt/src/stt/streaming/{inference,schemas,session_manager,segment_outbox}.py`, `apps/stt/src/stt/transcription/workers/transcribe_file.py`, `apps/stt/scripts/asr_ab_task1124.py`; `apps/harness/src/harness/services/note_plan/{critical_term_flags,executor,models}.py`; `packages/types/src/{asr-model-profile,asr-spec}.ts`; `packages/applications/src/services/`: `stt/agent-resolver/build-resolved-asr-spec.ts`, `ai-model/dto/asr-profile.request.ts`, `stt/streaming/{streamingAudioBridge.service,dto/streaming-session.dto}.ts`, `stt/internal/{sttInternal.service,dto/internal.request}.ts`, `consultation/transcript-record/{transcript-record.service,ITranscriptRecordService}.ts`, `consultation/lib/transcript-segments.ts`, `consultation/history/{note-critical-term-flags,IConsultationHistoryService,consultation-history.service,index}.ts`, `consultation/history/dto/{note-critical-term-flags.response,index}.ts`, `consultation/note-composition/{note-input-composer.service,note-plan.types}.ts`, `settings-registry/descriptors/consultation-note-composition.descriptors.ts`; `apps/api/src/modules/consultation-history/consultation-history.controller.ts`; `apps/admin-console/src/features/playground-consultation/`: `api/{note-critical-term-flags,keys,index}.ts`, `components/scribe/{note-line-flags,case-note-column}.tsx`, `components/consultation-demo-screen.tsx`; `packages/agentic-sdk-v2/src/{core/SttWebSocketClient,types/stt}.ts`; `packages/vox-node/src/types/stt.ts`; their tests; `apps/api/tests/e2e/task-1124-note-critical-term-flags.spec.ts`; and `config/`, `results/` here.

**Files changed, ALaaS:** `apps/audio-stream-svc/src/consultation/{protocol,stt-lane,stt-lane.spec}.ts`; `apps/web_ui/src/{consultationProtocol,consultationProtocol.generated,transcriptNotice,functionMap}.js`, `apps/web_ui/src/reducer/session.js`, `apps/web_ui/hooks/useClinicalLogic.js`, `apps/web_ui/ClinicalUIPopUp.jsx`, `apps/web_ui/components/TranscriptNotices.jsx`, `apps/web_ui/tests/{serviceProtocolFixtures,transcriptNotice.task1124.test}.mjs`.

**Left open**
- ALaaS note display of flags (AC-7's other half): broker read of the new route, then the note panel.
- A reader for batch flags. They are stored on `TranscriptSegment._metadata`; the note route follows `S` labels only.
- `SCRIPT_MISMATCH_MIN_LETTERS` and `SCRIPT_MISMATCH_LATIN_RATIO` in `language_modes.py` are literals from before this ticket, against owner rule 1. Unchanged here.
- TL-1 labels, then AC-11 on them.
- Duplex finals skip the script tripwire, because it lives in the worker's decode path. They do get `script_run` flags when the row asks.

### Gate evidence
```
RED  apps/stt flags:   ModuleNotFoundError: No module named 'stt.postprocessing.critical_term_flags'
RED  TS contract:      Test Files 4 failed (4); Tests 23 failed | 6 passed (29)
RED  A/B scorer:       FileNotFoundError: ... apps/stt/scripts/asr_ab_task1124.py
RED  harness pass:     1 error during collection (module absent)
GREEN flags + worker:  49 passed
GREEN spec:            4 passed
GREEN scorer:          25 passed
GREEN harness pass:    18 passed
GREEN TS contract:     Test Files 4 passed (4); Tests 29 passed (29)
GREEN vox normalize:   Test Files 1 passed (1); Tests 5 passed (5)
Related, apps/stt unit modules importing the changed files: 2778 passed
Related, vitest related over the 9 changed TS files: Test Files 1328 passed, 129 failed.
  All 129 were apps/api, from "Failed to resolve entry for package @arcaai/async-contract" (no dist in
  this fresh worktree). After building it here, those 129 re-run: Test Files 129 passed; Tests 1320 passed.
typecheck: @arcaai/types, @arcaai/applications, @arcaai/vox, @arcaai/vox-node exit 0. ruff: all checks passed.
```
NOT RUN (phase 1): `apps/stt` e2e and integration modules (need infra); every A/B arm (OD-2). `run-arm` refusal was run and exits 2.

Phase 2:
```
RED  STT paths:        3 failed, 6 passed (duplex final, engine switch, outbox)
RED  batch:            ImportError: cannot import name '_flagged_transcript_segments'
RED  gateway persist:  Tests 3 failed | 2 passed (5)
RED  harness side:     1 error during collection (with_laterality_flags absent)
RED  read + setting:   Cannot find module '../note-critical-term-flags'; Failed Tests 5
RED  route:            Tests 2 failed (2)
RED  console:          Tests 6 failed | 4 passed (10)
RED  broker:           Tests: 3 failed, 2 passed (notice tests)
RED  web UI:           ERR_MODULE_NOT_FOUND .../src/transcriptNotice.js
GREEN STT new:         14 passed. Modules importing the changed files: 1457 passed
GREEN harness:         note_plan 1374 passed; other modules using the plan 34 passed
GREEN vitest related, non-console: Test Files 1 failed | 1523 passed; Tests 1 failed | 18770 passed | 3 skipped.
  The failure, ai-model-download.processor.task1023 (J2), is outside this change and passes alone: 7 passed
  (load-dependent under the full run). Report only, not edited.
GREEN console related: Test Files 21 passed; Tests 236 passed
GREEN broker: tsc exit 0; related jest Test Suites 81 passed, Tests 1114 passed; protocol:web --check clean
GREEN web UI: tsc clean; node --test tests 1268, pass 1268, fail 0
ruff: all checks passed on the changed files. Applications eslint: 0 errors; warnings on the changed files are not from these lines.
```
typecheck: `@arcaai/applications` and `apps/api` exit 0; `apps/admin-console` has 1 error, in `workflow-studio/lib/__tests__/schema-form.test.ts:91`, a file this ticket did not touch.
NOT RUN: Playwright `task-1124-note-critical-term-flags.spec.ts` (written; the orchestrator runs e2e). Browser checks: console and web UI, both themes, runtime axe (a unit axe test passes). `hope:codegen:check`: it stopped at its target-mismatch guard before contacting HOPE. No model loaded, no cluster call.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
| 2026-11-02 | Owner go-ahead for the P0 and P1 wave, in chat 2026-11-02: "lets align sub-agents or sub-sessions for maximizing parallel tasks, you can go with P0, P1". The owner did not answer the ODs one by one, so the ticket's recommended answers apply as reversible defaults: OD-1 keep no silent filtering. OD-3 yes. OD-4 keep the text and warn beside the button. OD-2 (A/B) is NOT approved: no model load, so build the harness but do not run it. OD-5 and OD-6 stay open. |
| 2026-11-02 | Lane TASK-1124: critical-term flags, laterality pass, A/B harness and protocol additions built. Flags run on saved transcripts. No model loaded, no arm run. Status Review. |
| 2026-11-02 | Lane TASK-1124 phase 2: flags on batch and duplex finals, persisted without span text; side check wired, vocabulary as a tenant setting; note read route; console display and autofill count; ALaaS `transcript.notice`. The dropping hop is the ALaaS broker. Nothing seeded, so flags stay off. Status Review. |
| 2026-11-03 | Merged to `dev-2.3` at `610cc361a` on the owner's go-ahead. Not pushed or deployed. Post-merge gates are in the TASK-1118 fix-tickets index. |
