# PRD coverage, modules 3-4: recording lifecycle, STT and vocabulary

Purpose: point-in-time assessment of the ALaaS product requirements against HOPE (`hope-v2@dev-2.3`), kept as research input for the ALaaS refactor.
> Status: historical. Written 2026-10-26; HOPE has changed since (several gaps listed here were ticketed and closed or reshaped). Treat counts, verdicts and `path:line` evidence as of that date and verify against the code before acting.
Last verified: not re-verified since 2026-10-26.
See also: [README](README.md), [ALaaS integration lessons](../lessons/alaas.md).

## Summary
- Evidence detail for [prd-hope-coverage-2026-10-26](prd-hope-coverage-2026-10-26.md) (coverage-m03-04). Read the parent summary first.


HOPE branch `dev-2.3`, read-only review 2026-10-26. Paths are relative to the hope-v2 repo root.
Abbreviations: `CC` = `apps/api/src/modules/consultation/consultation.controller.ts`; `TR` = `packages/applications/src/services/consultation/transcript-record/transcript-record.service.ts`.

## Per-AC table (57 ACs)

| Req ID | Story | Verdict | Conf | Evidence / what's missing |
|---|---|---|---|---|
| US-10-AC1 | US-10 | COVERED | H | Server FSM `POST consultations/:id/{start,pause,stop}` (CC:978, 1006, 1023): illegal moves → 409 `CONSULTATION_TRANSITION_ILLEGAL`; `useConsultation().start/pause/stop` (`packages/agentic-sdk-v2/src/hooks/useConsultation.ts:114-117`), vox-node `ConsultationHandle`. Resume = `start` from PAUSED. |
| US-10-AC2 | US-10 | CLIENT | H | Badge UI. Data: `useConsultation().status` (seven-value lifecycle) + `GET consultations/:id/events` SSE. |
| US-10-AC3 | US-10 | PARTIAL | H | CONFLICT: HOPE allows **STOPPED → RECORDING** ("From STOPPED the current encounter continues", CC:981-983), and `reopen` exists. "Stop is final" must be enforced by the client, or HOPE needs a tenant flag such as `consultation.capture.stopIsFinal` that makes `start` refuse 409 from STOPPED. |
| US-10-AC4 | US-10 | COVERED | M | Stop finalizes every bound STT session; `end_session` flushes the tail and uploads `complete.wav` + `transcript.json` (`apps/stt/src/stt/streaming/session_manager.py:2645-2660`). Audio goes to object storage, not "local disk" (D-16). The audio agent's local buffers are a CLIENT concern. |
| US-11-AC1 | US-11 | CLIENT | H | Per D-10 the audio agent computes dBFS. The browser SDK has only a 0–100 linear level at 100 ms (`useArcaAudio.ts:82, 686`), not dB. |
| US-11-AC2 | US-11 | CLIENT | H | Colour zones are UI. HOPE gives no dB value. |
| US-11-AC3 | US-11 | CLIENT | H | UI; drive it from lifecycle status. |
| US-11-AC4 | US-11 | CLIENT | H | UI. |
| US-11-AC5 | US-11 | CLIENT | H | Rendering performance. |
| US-12-AC1 | US-12 | PARTIAL | H | `GET consultations/:id/recording` (CC:1123) returns parts on a consultation timeline (`startMs`, `durationMs`, `totalMs`) with presigned URLs (TTL 3600 s, CC:164). Missing: no wrapper in either SDK (vox has only `/recordings` list/add, `core/constants.ts:176-178`). The 7-day window depends on the purge, which does not exist (see US-12-AC5). |
| US-12-AC2 | US-12 | CLIENT | H | mm:ss from `totalMs`/`durationMs`. |
| US-12-AC3 | US-12 | CLIENT | M | HTML5 seek. The recording is MULTI-PART (one part per stop, codec in manifest), so the client must stitch the parts or HOPE must serve one merged object. |
| US-12-AC4 | US-12 | CLIENT | H | Player UI. |
| US-12-AC5 | US-12 | GAP | H | No audio retention or purge job was found. Retention exists only for audit logs, trajectory, composed prompts, workflow runs and tenant deletion (`services/audit-retention`, `settings-registry/descriptors/*retention*`). `GET recording` has no "purged" state: it returns 404 `RECORDING_NOT_READY` or `url:null`. Needs: a tenant setting `consultation.audio.retentionDays` (db-config), a sweep that deletes media objects and stamps the manifest `purgedAt`, and `GET recording` → 410 `RECORDING_PURGED`. |
| US-12-AC6 | US-12 | CLIENT | H | Error handling in the player. HOPE returns typed 404 codes and `url:null` per part. |
| US-13-AC1 | US-13 | CLIENT | H | Router intercept and `onbeforeunload`. Status from `useConsultation`. |
| US-13-AC2 | US-13 | CLIENT | H | Copy text. |
| US-13-AC3 | US-13 | CLIENT | H | — |
| US-13-AC4 | US-13 | CLIENT | M | Audio already streamed is persisted server-side, and no "discard audio" verb exists. The client can `close` (→ CLOSED_INCOMPLETE). An abandoned session is caught by `consultation/timeout-sweep`. A server-side discard needs a new verb. |
| US-13-AC5 | US-13 | CLIENT | H | Gate on status STOPPED/APPROVED. |
| US-14-AC1 | US-14 | PARTIAL | M | Detection building blocks: consultation status is server state (RECORDING), the lifecycle SSE `GET consultations/:id/events`, and SDK cross-tab infra `core/SimpleCrossTabSync.ts` (BroadcastChannel `agentic.<tenantId>`). Missing: no exclusive recording lock. A second tab's `start` binding a new session SUPERSEDES the first (`consultation-lifecycle.service.ts:162-163, 749`); it does not refuse. The 200 ms target is not measured. |
| US-14-AC2 | US-14 | CLIENT | H | Disable Start and show the message. |
| US-14-AC3 | US-14 | PARTIAL | M | Lock release happens implicitly through the status leaving RECORDING/PAUSED. No lock primitive exists. Smallest fix: `start` with `sessionId` while another live session is bound returns 409 `CONSULTATION_CAPTURE_HELD` unless `takeover:true`. |
| US-15-AC1 | US-15 | CLIENT | H | Accordion UI. Duration from the recording `totalMs` or a client timer. |
| US-15-AC2 | US-15 | CLIENT | H | — |
| US-15-AC3 | US-15 | CLIENT | H | — |
| US-16-AC1 | US-16 | CLIENT | H | Dropdown. Options come from `GET audio/transcription-jobs/language-modes` (`apps/api/src/modules/streaming/transcription-job.controller.ts:894`), with per-agent capability `native`/`degraded`/`unsupported`. |
| US-16-AC2 | US-16 | CLIENT | H | Default selection is a client choice. HOPE accepts `ml-en` as `spokenLanguageMode` (`open-consultation.request.ts:140`). |
| US-16-AC3 | US-16 | COVERED | H | Catalog: `en`, `ml`, `ml-en`, `vi`, `vi-en`, `auto` (`apps/stt/src/stt/pipeline/language_modes.py:147-165`). Doc 05 also lists Tamil and Hindi, which are NOT in the catalog (catalog extension is data plus a capable model). |
| US-16-AC4 | US-16 | COVERED | M | The language is fixed at consultation `open` and stream-session creation, so it cannot change mid-stream without a new session. The UI lock is a CLIENT concern. |
| US-16-AC5 | US-16 | COVERED | H | `spokenLanguageMode` / `language` on open (`open-consultation.request.ts:110-141`) → stream session → ResolvedAsrSpec (language pin plus code-switch prompt, `language_modes.py:180-200`). |
| US-17-AC1 | US-17 | PARTIAL | L | Partials and finals stream over `/ws/stt/stream` (LocalAgreement streamer, `streaming/local_agreement_streamer.py`). No < 1.5 s SLO or test was found. It depends on engine and GPU. |
| US-17-AC2 | US-17 | PARTIAL | M | `ml-en` is served by a code-switch fine-tune that "code-switches natively" (`language_modes.py:224-230`). Script fidelity is model quality with a known collapse risk: TASK-946 keeps hotwords out of the decoder prompt for that reason (`pipeline/spec.py:935-940`). No per-word script normaliser exists. |
| US-17-AC3 | US-17 | CLIENT | H | Font and glyph rendering (Noto Sans Malayalam). Text is UTF-8. |
| US-17-AC4 | US-17 | PARTIAL | H | The diarizer emits ANONYMOUS `Speaker N` / `Unknown speaker`. Role labels "are layered on later — this seam is where they will be injected" (`packages/applications/src/services/stt/streaming/speaker-label.ts:12-20`). An enrolled doctor voice profile labels that speaker with the profile label (`apps/stt/src/stt/diarization/preseed.py:100-104`). A client may declare `speaker_label` per mic through the stream `metadata` frame (`stream-metadata-timeline.ts:277`; used at `TR:201`). Missing: automatic Doctor/Patient role assignment (enrolled = Doctor, others = Patient). |
| US-17-AC5 | US-17 | COVERED | H | Transcript events over WS. SDK `SttWebSocketClient` and `useArcaAudio`; vox-node `RealtimeSttSocket` `transcript` events. |
| US-17-AC6 | US-17 | CLIENT | H | Auto-scroll. |
| US-18-AC1 | US-18 | CLIENT | M | The server does not block segment edits while RECORDING: `assertContentWritable` locks only APPROVED/CLOSED (`lifecycle/consultation-lifecycle.gate.ts:32-44`). The UI must enforce read-only. |
| US-18-AC2 | US-18 | COVERED | H | `PATCH consultations/:id/context/:contextId` with If-Match (CC:1764-1800) on TRANSCRIPT_SEGMENT items. Versions via `GET …/context/:contextId/versions`. |
| US-18-AC3 | US-18 | COVERED | H | Summary generation (`POST consultations/:id/summary/async`) is independent of edits. |
| US-18-AC4 | US-18 | COVERED | M | Per-segment ("dialogue block") versioned edit. Content is Unicode, so Malayalam works. |
| US-18-AC5 | US-18 | COVERED | M | A segment edit triggers `onSegmentEdited` → `rebuildFullTranscript` (changeSource `segment_edit`), which emits `FullTranscriptRebuilt` (`context.service.ts:694`, `TR:352-380`). The note composer reads the rebuilt FULL_TRANSCRIPT. |
| US-19-AC1 | US-19 | CLIENT | H | Context-menu UI (P2). |
| US-19-AC2 | US-19 | PARTIAL | M | HOPE has a `hotwords` term list (agent `instruction.hotwords` / model profile `decoding.hotwords`, `build-resolved-asr-spec.ts:342`), plus post-decode phonetic+edit-distance correction to those terms (`apps/stt/src/stt/postprocessing/lexicon.py:1-15`). It stores TARGET terms only, not (heard → intended) pairs. |
| US-19-AC3 | US-19 | GAP | H | No per-clinician dictionary was found. Hotwords are per agent or model (tenant-wide) and there is no `user_custom_dictionaries`-like model in the Prisma schema. Smallest fix: a user-scoped term list merged into the resolved spec's hotwords at session start (the gateway already resolves per user for voice profiles). |
| US-19-AC4 | US-19 | GAP | M | No ASR adaptation dataset pipeline was found. A training-capture switch exists, but only for note feedback (`settings-registry/descriptors/training-capture.descriptors.ts`). P2, backlog. |
| US-20-AC1 | US-20 | PARTIAL | M | Same as US-17-AC2: depends on the quality of the ml-en model. |
| US-20-AC2 | US-20 | COVERED | H | The note output language is tenant policy, default English and independent of the spoken language. `ml-en` is refused as an output language (`settings-registry/descriptors/consultation-output-language.descriptors.ts:70-95`, `consultation/summary-language.ts`). |
| US-20-AC3 | US-20 | PARTIAL | H | CONFLICT with an owner directive (2026-10-22, TASK-1092): "accept the Malayalam-mixed text as a model limitation. Do NOT filter any words". The script guard only counts Indic script and does not strip or translate it (`live-documentation/realtime/script-guard.ts:1-7`). A harness dose normaliser handles Malayalam-script numbers (`apps/harness/src/harness/services/note_plan/coverage.py:162-226`). Zero leakage is not guaranteed. |
| US-20-AC4 | US-20 | COVERED | M | LLM note generation through tenant agents, prompt templates and workflows (harness), with English output stated explicitly. Translation quality depends on the model and prompt and is not measured here. |
| US-20-AC5 | US-20 | COVERED | M | See US-18-AC2/AC4. |
| US-21-AC1 | US-21 | PARTIAL | M | Hotword biasing plus lexicon correction for configured terms only (`lexicon.py`). No global medical lexicon: OD-2(b) declined it ("not a medical dictionary"). The tenant must curate the drug list. |
| US-21-AC2 | US-21 | PARTIAL | L | No ASR-side dose/unit normaliser was found. The harness repairs Malayalam-script dose words at note time (`coverage.py:162-226`). Transcript digit accuracy depends on the model. |
| US-21-AC3 | US-21 | PARTIAL | L | Same mechanism as AC1 (configure lab and radiology names as hotwords). No notation normaliser. |
| US-22-AC1 | US-22 | COVERED | H | Browser SDK: exponential backoff with a 1000 ms base, a `{type:'resume', sessionId, lastSeq}` handshake and a bounded audio replay buffer (`packages/agentic-sdk-v2/src/core/SttWebSocketClient.ts:103, 1036, 1721`). vox-node `RealtimeSttSocket` auto-resumes (3 attempts, fresh single-use ticket each time, `packages/vox-node/src/core/realtime-stt-socket.ts:32, 134`). A Windows agent must reuse the protocol. |
| US-22-AC2 | US-22 | PARTIAL | M | Model: "one UNMIXED session per microphone", with `context.mic_ids` echoed on every segment and `sessionEpochMs` as the cross-session anchor (`packages/vox-node/src/resources/stt.ts:73-81`). Sample-clock timing is per session (`stream-metadata-timeline.ts`). Missing: no server-side multi-channel reassembly or ≤ 50 ms alignment guarantee. The browser SDK MIXES multiple mics into mono (`types/audio.ts:391-437`). A consultation binds ONE live session, and a new one supersedes it. |
| US-22-AC3 | US-22 | PARTIAL | M | Within a session the order is preserved: segments are idempotent on `(sttSessionId, utteranceIndex)` and sorted (`TR:170`), and resume replays. Merging two concurrent mic sessions into one chronological consultation transcript was not found. |

## Per-story roll-up

| Story | P | Verdict mix | Platform gap (one line) | Residual ALaaS-client work |
|---|---|---|---|---|
| US-10 Recording FSM | P0 | 2 COVERED, 1 PARTIAL, 1 CLIENT | `start` is allowed from STOPPED; add an opt-in "stop is final" flag | Badges; hide Start after Stop |
| US-11 dB indicator | P0 | 5 CLIENT | none (the agent computes dBFS per D-10) | Whole feature in the audio agent and UI |
| US-12 Playback timeline | P1 | 1 PARTIAL, 4 CLIENT, 1 GAP | No audio retention/purge and no purged state; no SDK wrapper for `GET recording`; multi-part recording | Player and stitching of parts |
| US-13 Leave warning | P1 | 5 CLIENT | (optional) a server discard verb | Router guard and modal |
| US-14 Multi-tab lock | P0 | 2 PARTIAL, 1 CLIENT | No exclusive capture lock; a second `start` supersedes | BroadcastChannel UI lock |
| US-15 Accordion | P1 | 3 CLIENT | none | UI |
| US-16 Language select | P0 | 3 COVERED, 2 CLIENT | Tamil and Hindi are not in the catalog | Dropdown, default and lock |
| US-17 Live diarized transcript | P0 | 1 COVERED, 3 PARTIAL, 2 CLIENT | No Doctor/Patient role labelling; latency SLO unverified; script fidelity depends on the model | Bubbles, fonts, scroll |
| US-18 Transcript editing | P1 | 4 COVERED, 1 CLIENT | Server does not lock edits while RECORDING (minor) | Editor UI |
| US-19 Custom dictionary (P2) | P2 | 1 PARTIAL, 2 GAP, 1 CLIENT | No per-clinician term pairs; no adaptation dataset | Context menu |
| US-20 Native script + English note | P0 | 3 COVERED, 2 PARTIAL | Owner policy allows Malayalam leakage into notes; script fidelity is model-bound | — |
| US-21 Medical terms | P0 | 3 PARTIAL | No curated medical lexicon or dose normaliser; tenant hotwords only | Supply the term list |
| US-22 WS / dual-channel | P0 | 1 COVERED, 2 PARTIAL | No multi-session merge or alignment into one consultation transcript | Agent WS client: one session per mic |

## Top gaps (ranked by business impact)

1. **Doctor/Patient speaker roles (US-17-AC4, P0).** The diarizer emits `Speaker N`. Smallest change: at the `speaker-label.ts` seam, map the enrolled clinician profile to "Doctor" and the other speakers to "Patient". Alternatively, ALaaS declares `speaker_label` per mic through the stream `metadata` frame (supported today).
2. **Dual-channel merge and alignment (US-22-AC2/3, P0).** A consultation binds one live session, and per-mic sessions are not merged. Smallest change: let a consultation bind N concurrent sessions tagged by `mic_id` (no supersede when `context.mic_ids` differ), and order the full-transcript rebuild by `sessionEpochMs + startMs`.
3. **Audio retention and purge (US-12-AC5, US-47).** Nothing exists. Smallest change: a tenant setting `consultation.audio.retentionDays`, a sweep that deletes media objects and stamps `purgedAt` on the recording manifest, and `GET recording` → 410 `RECORDING_PURGED`.
4. **Capture lock across tabs and devices (US-14, P0).** `start` supersedes rather than refuses. Smallest change: 409 `CONSULTATION_CAPTURE_HELD` when another live session is bound, plus an explicit `takeover` flag.
5. **Stop finality (US-10-AC3, P0).** STOPPED → RECORDING is legal in HOPE. Smallest change: a tenant flag that makes `start` refuse from STOPPED. Otherwise ALaaS simply never calls it.
6. **Malayalam leakage into the English note (US-20-AC3, P0).** This conflicts with the owner directive of 2026-10-22, so an owner decision is needed. If reversed, re-enable the translate-only retry in `script-guard.ts` behind a tenant flag.
7. **Medical vocabulary (US-21, P0).** Only tenant-curated hotwords exist. Smallest change: seed a SYSTEM reference hotword list for the BCMCH formulary on the ASR agent, plus a dose/unit normaliser in STT postprocessing.
8. **Per-clinician dictionary (US-19, P2).** Add a user-scoped term list merged into the resolved spec's hotwords. Store the (heard → intended) pairs for a future adaptation dataset.

Also minor: no SDK wrapper for `GET consultations/:id/recording` (vox or vox-node), and the recording is multi-part.
