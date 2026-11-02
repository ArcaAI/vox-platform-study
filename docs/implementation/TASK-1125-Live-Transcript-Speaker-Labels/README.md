# TASK-1125 — Live transcript speaker labels: time-boxed A/B before any build

| Field | Value |
|---|---|
| Status | Pending |
| Type | decision, then feature only if the A/B passes |
| Tier | Standard for the A/B (no production code). Major if built. Risk flags: PHI and biometric data, public API or SDK contract, infra (GPU) |
| Priority | P2. F-24 is Medium, and the gain for notes is unproven. Note accuracy work in 1119, 1122 and 1124 comes first |
| Repos | hope-v2 `dev-2.3` (A/B scripts). If built: ALaaSv3.0 `design/web-ui-shadcn-redesign`, hope-v2-deployment `main` |
| Source | TASK-1118 finding F-24 |
| Related | BUG-028 (voice enrolment; adjacent, see below); TASK-1100 (speaker-role attribution; commits in git log, extended here); TASK-1123 (assertion could use roles later); TASK-1124 (A/B harness shared; ASR quality confounds this A/B) |
| Depends on | Stage 2 should wait for TASK-1124's engine choice. Stage 1 can start now |

## Summary
Every final segment says only "Desk mic", so doctor and patient turns cannot be told apart. Research does not show that labels improve notes; role labels are plausibly useful for assertion.
We recommend a time-boxed A/B (3 working days): first the zero-cost arm using known roles from the scripts, and a real diarizer only if that arm shows a gain.
Status: not started. Next step: owner decides OD-1. Build nothing before the result.

## Findings covered
| ID | Severity | Finding text | Evidence |
|---|---|---|---|
| F-24 | Medium | Live transcript segments. No `transcript.segment` carries a speaker or diarization label, so the doctor and patient turns are indistinguishable to the abstractor. | E2E/evidence/10-alaas-e2e/*/S*.frames.jsonl |

E2E = docs/implementation/TASK-1118-ArcaAI-UAT-Tenant-E2E.

**The evidence differs from the literal text of F-24.** All 1,717 final segments in the 9 live encounters DO carry a label: `speakerLabel: "Desk mic"`, also in `context.stream` and `metadata`. That is the microphone's name, one value per session, not a person. The practical point of F-24 holds: the abstractor cannot separate doctor from patient. The fix is role or person labels, not "add a label field". From the code, the label should reach the note prompt in lines shaped like `[S87 E1 Desk mic 01:32]`; I did not see a recorded prompt to confirm this (renderer: `packages/applications/src/services/consultation/note-composition/labelled-transcript.renderer.ts:39-50`).

**Possible costs of this gap, from the reviews (not proven to come from it):** denied symptoms and questions written as findings: HEME S1 bone pain, lump, headache; RHEUM S1-E1 denied dryness as symptoms; "a question is never written as a finding" is the review's own suggested guard (`results/alaas-e2e-accuracy-review.md:8`, `results/ui-e2e-accuracy-review.md`). HEME S1's case also has an ASR cause ("New bone pain new lump" for "No bone pain. No lumps."), which labels would not fix.

## Requirement Analysis
Thresholds are proposals (OD-2).

**A/B acceptance criteria**
- **AC-1** Given 11 departments' existing scripts, when notes are generated through the consultation path, post-pass included (`E2E/scripts/07-consultation-path.mjs`), with roles stripped (arm A) and with true Doctor, Patient and Attendant roles (arm B), 3 runs each, on the loaded `lms-gemma-4-e2b-it-qat`, then a report gives recall, score and critical errors per arm by the `accuracy-review.md` §Method, with a blind reader.
- **AC-2** Given arm B's result, when recall gains under 0.10 and critical errors fall under 25% against arm A, then the ticket closes as "not worth building", and F-24 is recorded as accepted.
- **AC-3** Given arm B passes, and the owner approves a model load, when a diarizer runs on the saved audio (arm C), then the report gives diarization error rate, role accuracy, latency per segment, and GPU memory, and a note A/B with its labels against A.
- **AC-4** Given the time box of 3 working days ends, then a verdict and a recommendation exist, even if arm C has not run.
- **AC-5** Given the report, then it states that all speech is synthetic TTS and that real two-person clinical audio was not tested.

**If the owner approves a build (a new set of ACs is then written; these are placeholders)**
- **AC-6** Given diarization on, when a segment is final, then it has a stable per-session speaker id; a wrong or unknown role shows as "Unknown", never a guess.
- **AC-7** Given no consent or enrolment, when a session runs, then no voice embedding is stored for any person.

**Out of scope**
- Any production change before the verdict.
- Enrolling patients.
- Re-adding the retired sortformer backend without an owner decision.
- Role classification from text with an LLM (no verified source; a later arm if wanted).

**Assumptions:** the scripts' "Doctor:/Patient:/Attendant:" prefixes (`E2E/testdata/*.json`, also parsed by `09-make-audio.py:13-17`) are ground truth. Arm A/B use text input, so they exclude ASR noise on purpose. They show the most that labels could add.

**Open questions**
- **OD-1 (owner): approve the time-boxed A/B, stage 1 only?** Recommended: yes. It uses only the loaded model and no GPU change. If declined, F-24 stays open with no evidence, and a build would be on faith.
- **OD-2 (owner):** accept the AC-2 gates? Recommended: yes. If lower, build risk rises against an unproven gain.
- **OD-3 (owner):** approve loading a speaker-embedding model for arm C? Recommended: decide after stage 1. No model load without approval.
- **OD-4 (owner):** if built, which route first: two microphones with declared roles (no model, needs hardware), or a diarizer on one microphone? Recommended: two mics where available, since it exists already and has no biometric data; but it is not tested on real hardware (F-42, TASK-1137).
- **OD-5 (owner, with legal or privacy advice):** if voice models are used, what consent and retention apply? Recommended: session-only anonymous tracking with no stored patient embeddings; explicit written consent policy for clinicians. See below.

## Current State Evaluation
**What exists already:**
- Attribution order: declared role → declared label → diarizer → none (`packages/applications/src/services/stt/streaming/speaker-label.ts:99-108`). Used by `packages/applications/src/services/consultation/transcript-record/transcript-record.service.ts:233` and live documentation (`packages/applications/src/services/consultation/live-documentation/live-documentation.service.ts:7132-7159`). A session role from a capture group shows the tenant's display label. Git log places this under TASK-1100 (`d92b75806`, `71c8bf797`; ticket archived, not read).
- ALaaS declares `speaker_label` per microphone (ALaaSv3.0 `apps/audio-stream-svc/src/consultation/stt-lane.ts:1434`), which is where "Desk mic" comes from. So a two-mic setup can already give roles with no model. Not exercised: TASK-1118 used one stream.
- Diarization code exists: `apps/stt/src/stt/diarization/` (`speaker_tracker.py`, `speaker_identifier.py`, `embedding_service.py`, `segmentation_service.py`) wired at `apps/stt/src/stt/streaming/session_manager.py:1173-1260`. Only backend: `embedding`; sortformer was retired by TASK-980 (`apps/stt/src/stt/pipeline/spec.py:407`).
- Seed default is off: `audioFrontEnd.diarization: { enabled: false, backend: 'embedding', embeddingModelSlug: 'wespeaker-voxceleb-resnet34', maxSpeakers: 2, matchThreshold: 0.6 }` (`packages/database/src/prisma/db_main/seed/25-agents.ts:600`).
- Config: `audioFrontEnd.diarization.enabled` is tenant-editable (`packages/workflow-contract/src/agent-schemas.ts:766`), which is narrower than F-09's "ANY". The embedding model and threshold are platform-managed. Under `00-project-context.md` rule 2, a tenant's on/off wins; the SYSTEM row is the fallback.
- A diarizer labels "Speaker 1, 2"; assigning **doctor vs patient** is a separate step that nothing here does. The tracker's quality is unmeasured on this audio. Test at `apps/stt/tests/integration/streaming_diarization_quality.py` and fixture `apps/stt/tests/e2e/fixtures/clinical/two_speaker_consult_01.turns.json` exist; not read in depth.

**BUG-028 (voice enrolment):** status Completed; `e05a1a00e` is an ancestor of `fdc88720e` (pipeline 1559), so it was in the tested build, though TASK-1118 did not exercise enrolment. It only fixed rejection of browser WebM. Enrolment is still gated by `ASR_AGENT_DIARIZATION_DISABLED` (409) from TASK-977 (`5b42080a4`). Its README says a full 201 enrolment was not proven live; it needs diarization on and the embedding model loaded. So enrolment exists but has not been shown working end to end.

**Consent and PHI facts:**
- `UserVoiceProfile` (`packages/database/src/prisma/db_main/user.prisma:243-300`) stores a speaker embedding, for a staff `userId`. Its comment calls it "biometric PHI", tenant-scoped.
- The embedding is **not field-encrypted**, by a recorded decision, as similarity search needs raw vectors; protection is disk encryption and RBAC.
- **No consent column:** no "consent" in `user.prisma`. Consent is a UI sentence: "Your voice is biometric data, visible only to you. Recording or uploading a sample is your consent to enroll it." (`apps/admin-console/src/features/playground-voice-profiles/components/enrollment-card.tsx:204`). No record of who agreed, to what, or when was found.
- **Patients:** an anonymous per-session tracker computes embeddings of the patient's voice in memory. Whether any survive the session is unverified; check `speaker_tracker.py` before a build. Patients cannot enrol or consent through this flow.
- A build must define: lawful basis and notice for patients; a consent record for clinicians; retention and deletion; no embeddings in logs or traces; tenant isolation. Which laws apply was not researched: legal advice is needed.

## Best Practice
| Source | What it says | What it changes here |
|---|---|---|
| Corti docs, https://docs.corti.ai/stt/diarization.md (vendor) | Its downstream language models "do not rely on diarization labels or speaker assignments" to generate clinical documents | One vendor's design, not a study. Reason not to assume a gain; supports running the A/B first |
| Streaming Sortformer, https://arxiv.org/abs/2507.18446 (Interspeech 2025) | Arrival-order speaker cache, low-latency claim; no DER or latency numbers in the abstract | Sortformer is retired here. Adopting it would need an owner decision and its own benchmark. Arm C starts with the existing `embedding` backend |

Evidence is weak. No verified study shows that speaker labels improve note quality. Role labels helping assertion (patient-reported vs clinician-stated) is engineering judgement; TASK-1123's rule engine reads no role today. Two-speaker test practice (report DER and role accuracy) is also judgement.

## Implementation Plan
**Stage 1, no production code, about 1 day.** Arms A and B on text. Use `E2E/scripts/07-consultation-path.mjs` as the base; add a stripped-role input mode. Do not use `06-abstractor-tests.mts`: it invokes the agent directly with no post-pass, so its notes differ from what clinicians get, and it could not close F-24. Limit: `07` posts each transcript as one `TRANSCRIPT` context item with inline role prefixes (`:67`), not per-segment speakers as in a live session (unverified how the prompt renders them), and F-17 work in TASK-1127 may change this route. Hand review per `E2E/results/accuracy-review.md` §Method. Blind the reader to the arm.

**Stage 2, only with OD-3, about 2 days.** Arm C on `E2E/testdata/audio` (33 WAV files), offline, one run at a time. Audio has one voice per speaker and 350 ms gaps, so results will flatter a diarizer. Ground-truth turns from the scripts.

**GPU budget (`.claude/rules/09-infrastructure-devops.md:114-120`):**
- 8 allocatable `nvidia.com/gpu` (2 RTX 2000 Ada, time-sliced ×4); 6 in use: LM Studio 4, STT 1, STT worker 1.
- The dev vLLM `asr` pool takes 1 of the 2 free units when flipped on.
- "A slice is a scheduling turn, not capacity": free units add no compute or memory to either 16 GB card.
- No memory isolation: a CUDA OOM in one pod can hit card-mates.
- Diarization in-process inside `hope-stt` uses its existing unit, but adds to that card's memory and time. Whether the embedding model needs GPU at all, and how much, is unmeasured. Arm C must record it, and must not coincide with live testing.
- Node has 62.8 GiB RAM and one k3s node; a CPU arm should be tried first.

**Test list.** Stage 1 and 2 produce a report, not product code. Scorer checks only:
| AC | Test | File |
|---|---|---|
| 1, 2 | Role strip keeps all words; gate logic | `E2E/scripts` test beside the new mode (or `apps/stt/tests/unit/eval/` if scorer is shared with TASK-1124) |
| 3 | DER and role-accuracy scorer on a small known fixture | `apps/stt/tests/unit/eval/test_diarization_scorer_task1125.py` (new) |
| 4, 5 | Report checklist; no test | ticket README |
| 6, 7 | Written only if built | `apps/stt/tests/unit/` and `speaker-label.precedence.task1100.test.ts` |

**Test-impact map.** None for stages 1–2. If built: `packages/applications/src/services/stt/streaming/__tests__/speaker-label.precedence.task1100.test.ts`; renderer and `speakerLabel` tests (grep `renderSegmentLine`); `apps/stt/tests/integration/streaming_diarization_quality.py`; `tests/contracts/resolved-asr-spec.fixture.json`; `managed-asr-addon-posture.test.ts` (seed defaults); voice-profile controller tests; ALaaS broker specs.

**File order if built (for later planning, not approved):** seed/row config → `asr-spec.ts` ↔ `spec.py` → `session_manager.py` → attribution and record services → harness prompt → console and ALaaS.

**Stage-③ gates:** stages 1–2: scripts only, no gates beyond lint on changed files; report the rest as NOT RUN. If built: `pnpm turbo run build lint typecheck test --filter=...[dev-2.3]`, `pnpm stt:test`, API e2e, and UI gates in `13-nextjs-apps.md`.

**Rollback:** no production change in the A/B. Any temporary agent uses a test tenant copy, and diarization stays off in UAT afterwards.

**Parallel lanes.** Owns only the new `E2E/scripts` A/B mode and report files. No conflict in stage 1. If built: `session_manager.py` and `asr-spec.ts` conflict with TASK-1124 and TASK-1126.

**Model tier:** sonnet for script changes; opus (or a human) for the blind review and verdict, as this verdict decides whether to build.

**Re-verify on the cluster:** only if built: `E2E/scripts/10-alaas-e2e.mjs` then `S*.frames.jsonl` show role labels, and the hand review repeats. Otherwise the report closes the ticket.

## Implementation Summary
Not started.

## Change History
| Date | Change |
|---|---|
| 2026-11-02 | Ticket created from TASK-1118 findings. |
| 2026-11-02 | Independent code review; its corrections applied. Plan only: nothing built or run. |
