# TASK-1100 — Multi-microphone capture groups and Doctor/Patient speaker roles

**Status:** In Progress · **Type:** feature · **Branch:** dev-2.3 · **Source:** ALaaS coverage gap G-01 (2026-10-26) · **Stories:** US-06-AC3/AC4, US-17-AC4, US-22-AC2/AC3 (all P0)

## Summary
- Problem: HOPE has no speaker role. One consultation feeds ONE live STT session into one live-note stream, and the diarizer emits only anonymous `Speaker N`, so ALaaS cannot show "Doctor"/"Patient" turns or merge two microphones into one ordered transcript.
- Decided (2026-10-31): ALaaSv3 `mmr_agent` captures; the browser relays raw frames to `audio-stream-svc`, which mixes to mono and declares the active mic on ONE session via `@arcaai/vox-node` 5.0.1 (Option C). HOPE ships **A (capture groups) + hardened C**, in HOPE + vox-node + agentic-sdk-v2 only (OD-1/2).
- Plan: AC-5 declared-role precedence lands first as the interim for C, together with the nurse = `ATTENDANT` rule change (OD-3); then client-clock marks, group-aware lifecycle, N live-note subscriptions, merge, and per-member metering (OD-5/6).
- Waves: W1 contract, W2 precedence/metering/STT/SDK, W3 clock+merge and lifecycle+live-note, W4 e2e and artifacts, W5 review. Lanes rebase on the merged wave-1 tree (1104+1103+1101).
- Next step: second approval gate on this plan (Phase 3), then lane L1 freezes the contract. Status stays Pending.

## Requirement Analysis

### Problem statement (ALaaS PRD, `ALaaSDocs/docs/technical/rtm.csv`, module docs 03 and 05)
| AC | PRD intent (paraphrased) | Who needs it |
|---|---|---|
| US-06-AC3 | An administrator assigns a speaker role (Doctor, Patient; doc 03 also lists Nurse/Attendant) to each physical input | Windows audio agent (admin pane) → ALaaS server → HOPE session |
| US-06-AC4 | Dual-channel capture reaches STT diarization with no cross-talk and no duplication | HOPE STT + transcript record |
| US-17-AC4 | Every live transcript turn carries a "Doctor"/"Patient" tag | ALaaS UI, via the agent socket or ALaaS server (vox-node) |
| US-22-AC2 | Clinician and patient channels stay aligned within ≤ 50 ms | HOPE gateway clock + merge |
| US-22-AC3 | Dialogue order is chronological with no missing turns (sessions > 15 min) | HOPE transcript record + live note |

Per doc 03 §"Streaming and channel sync", every chunk carries a UTC timestamp, and the backend reassembles and syncs the channels before STT. The target architecture (`hope-coverage-assessment/09-target-architecture.md` §1) has the agent stream PCM straight to the gateway on single-use tickets that the ALaaS server mints through `hope.stt.createStreamSession`.

### Acceptance criteria (this ticket)
| # | Criterion (testable, HOPE terms) |
|---|---|
| AC-1 | `POST audio/transcription-jobs/stream/session` accepts the optional `captureGroupId` (UUID), `micId` (≤ 64 chars, `[A-Za-z0-9._-]`) and `speakerRole` (`SpeakerRole`). They are stored on the gateway session binding and echoed on the response. Without them, the response and every transcript frame are byte-identical to today. |
| AC-2 | `POST consultations/:id/start` accepts `sessionIds: string[]` (mutually exclusive with `sessionId`, otherwise 400 `START_SESSION_TARGET_CONFLICT`). Every id must be live (409 `STT_SESSION_NOT_ACTIVE`), must belong to this consultation and to the caller's principal (otherwise 404), and must share one `captureGroupId` with distinct `micId`s (400 `CAPTURE_GROUP_INVALID`). The count is ≤ `stt.captureGroup.maxMicrophones` (400 `CAPTURE_GROUP_TOO_LARGE`). |
| AC-3 | Supersede is group-aware. A start binding group G supersedes every live bound session outside G, plus any older session in G with the same `micId`. It never supersedes a sibling in G. An ungrouped session is a group of one, so today's last-writer-wins behaviour is unchanged (pinned by the existing task1003/task1045 tests). |
| AC-4 | Pause, resume and stop act on every session of the bound group. `stop` waits on all of them (`awaitFinal` over N ids), as it does today for N live bindings. |
| AC-5 | Speaker precedence on every path (live captions, live note ingest, turn utterances, transcript record): **declared `speakerRole` → declared `metadata.speaker_label` → diarizer label → none**. The display label comes from setting `consultation.speakerRoles.displayLabels`. The transcript frame carries `speakerRole` and `speakerLabel`. |
| AC-6 | A new in-band WS frame `{type:'clock', captureMs}` places a clock mark at the session's current audio offset. Without one, the gateway stamps marks itself at the first forwarded byte and at each resume. Each transcript frame of a grouped session carries `wallStartMs`/`wallEndMs` derived from the nearest earlier mark. |
| AC-7 | The full-transcript rebuild and the live-note utterance order of a multi-mic encounter sort by `(encounterSeq, wallStartMs, segmentSeq)`. Two sessions fed the same scripted audio with a known 0–40 ms offset come out interleaved correctly (integration test with fixture marks). |
| AC-8 | Cross-mic de-duplication: two segments from different mics of one group that overlap by ≥ `overlapRatio` and match by ≥ `similarity` render once, under the mic whose `levelDbfs` is higher. The suppressed segment is kept in storage (no delete) and reported in `metaData.crossMicDuplicateOf`. |
| AC-9 | `apps/stt` adds `level_dbfs` to each final transcript result and outbox segment: raw RMS before `normalize`, over the utterance window. |
| AC-10 | `LiveDocumentationService` holds N STT subscriptions per consultation (one per group member), each with its own epoch. A sibling joining or leaving never resets accumulated note state. Turn utterances carry `role`, and `turn-contract` judges "clinician spoke" by `role === 'CLINICIAN'` when present (regex fallback otherwise). |
| AC-11 | SDKs: vox-node `stt.createStreamSession({captureGroupId, micId, speakerRole})`, `RealtimeSttSocket.sendClock(captureMs)`, `ConsultationHandle.startGroup(sessionIds)`. `@arcaai/vox` (agentic-sdk-v2) only types and passes through the new optional transcript fields (`speakerRole`, `micId`, `captureGroupId`, `wallStartMs`, `wallEndMs`, `levelDbfs`) in `SttWebSocketClient` / `types/stt.ts`; no unmixed browser capture (OD-1: the browser does not use `@arcaai/vox` for audio). |
| AC-12 | Tenancy: a `sessionIds` entry that is another tenant's or another principal's session answers 404 (never 403). The capture group is never readable across tenants. Pinned by a new `*cross-tenant*.spec.ts`. |
| AC-13 | OD-3: nurse is `ATTENDANT`, not clinician. The regex fallback `CLINICIAN_SPEAKER` no longer contains `nurse`, so a line labelled "Nurse" (or any `ATTENDANT`-role line) is judged non-clinician at all six use sites. A "Nurse"-labelled line is never counted as stated clinician advice, as a clinician question stem, or as a clinician-spoken source. Pinned by a new test and by the updated r18 case (see Test-impact map). |
| AC-14 | OD-5: each member session of a group takes its own `maxConcurrentSessions` slot and meters its own minutes. The `transcribe.stream` usage row of a grouped session carries `attributesJson.captureGroupId` (a UUID, declared in the PHI allow-list `usageLedger/usage-attributes.ts`); an ungrouped row is byte-identical to today. `captureGroupId` is read from the session's job row at teardown (it is never sent to `apps/stt`). |

### Out of scope
- A multi-channel PCM uplink (Option B), any change to `ResolvedAsrSpec`, and per-session diarization overrides (see Risks R-5).
- Device enumeration, DSP, the admin mic-mapping pane, the 250 ms mic-loss pause (US-06-AC1/2/5, US-07/08/09). All of these are agent/client work.
- Recording playback of N audio files as one track (`GET consultations/:id/recording` stays per session; follow-up).
- The exclusive capture lock across groups (G-06 / US-14). This ticket defines `captureGroupId` so G-06 can refuse "another group" instead of "another session" (OD-7).
- Automatic role from an enrolled voice profile on a single mixed mic (OD-4 = follow-up ticket). Unmixed browser capture and any change to the ALaaS agent, `audio-stream-svc` or the ALaaS broker (OD-1).

### Owner decisions required (original options; SUPERSEDED by "Owner Decisions" below, which override every recommendation here)
| OD | Question | Options | Recommendation | Links |
|---|---|---|---|---|
| **OD-1** | Who captures audio? (PRD **D-10**) | (a) Windows `audio_agent.exe` captures, applies DSP, and streams N sockets on tickets the ALaaS server mints. (b) The browser captures through `useArcaAudio`. (c) Both. | **(a) for P0.** It is the majority PRD statement (US-17, US-22, image1, image7) and the only path that keeps US-07 DSP, the US-09 250 ms mic-loss pause, US-11 dBFS at 20 Hz (C-10) and the admin-only device mapping (US-06-AC1/5). The HOPE contract below is capture-agnostic, so (b) can follow with lane L6b. | D-10, C-10, `09-target-architecture.md` §5 |
| **OD-2** | HOPE multi-mic contract | **A** — N unmixed per-mic sessions in one capture group (this README). **B** — one 2-channel interleaved PCM uplink with `channelRoles` on the session, split inside `apps/stt` (two ASR states in one session). **C** — the client keeps a mono mix and declares the active speaker with `setMetadata({mic_id, speaker_label})` whenever the dominant mic changes. | **A.** It is already the documented integration model ("one UNMIXED session per microphone", `packages/vox-node/src/resources/stt.ts:75-81`). The lifecycle already fans control out to N bindings. Per-channel ASR survives overlapping speech. No STT ingest or spec change. B rewrites `session_manager.py` (≈6.7k lines), breaks the mono byte clock (`stt-ws.gateway.ts:2188`) and both SDK framers. C works **today** once AC-5 precedence lands, so it is the interim for ALaaS phase 1–2, but it labels a whole utterance by majority span (`stream-metadata-timeline.ts:273-278`) and mislabels fast turn changes. | G-01, `03-modules-03-04-recording-stt.md` #1–2 |
| OD-3 | Role vocabulary and label text | (a) Fixed protocol enum `SpeakerRole = CLINICIAN \| PATIENT \| ATTENDANT \| OTHER`, display text from a tenant setting. (b) Free-text labels only. | **(a).** The role is protocol vocabulary like `ConsultationStatus`. The label is config. PRD "Nurse/Attendant" maps to `ATTENDANT`, which is NOT clinician for turn rules. Today `CLINICIAN_SPEAKER` counts "nurse" as clinician (`realtime/turn-contract.ts:4218`), so the owner must confirm which side a nurse is on. | US-06-AC3, doc 03 |
| OD-4 | Role from an enrolled voice profile (single mic) | (a) In this ticket: STT flags `speaker_enrolled`, the seam maps enrolled → CLINICIAN and others → PATIENT. (b) Follow-up ticket. | **(b)** if OD-1 = (a). It is needed only when one mixed mic serves both speakers. | US-17-AC4, `03-modules…` #1 |
| OD-5 | Quota and metering of a group | (a) Each member session takes a `maxConcurrentSessions` slot and meters its own minutes, with `captureGroupId` stamped on the usage row. (b) The group counts as one. | **(a).** Each member is a real GPU decode stream. Sizing for TASK-1098 (100 concurrent) must assume 2× streams per ALaaS consultation. | `transcription-job.controller.ts:994` (`channelCount` passed at `:1089`), `streaming-session.dto.ts:59-63` |
| OD-6 | Which clock is trusted for alignment? | (a) The client `clock` frame (the agent's UTC, one clock for all mics), bounded by `stt.clock.maxSkewMs`, with gateway marks as fallback. (b) Gateway receipt time only. | **(a).** Only a common capture clock can meet ≤ 50 ms. Gateway receipt adds per-socket network jitter. | US-22-AC2, doc 03 "every chunk carries a UTC timestamp" |
| OD-7 | Order with G-06 (capture lock) | (a) TASK-1100 first; G-06 builds its 409 on "a live group other than mine". (b) G-06 first, rebased later. | **(a).** Both edit `supersedeByDurableBinding`. One writer per file per wave. | G-06, C-11 |

## Current State Evaluation

### What exists (verified on `dev-2.3`, 2026-10-26)
| Area | Evidence | Note |
|---|---|---|
| Mono uplink | `apps/stt/src/stt/streaming/api/schemas.py:109-117` — `channel_count` is "a metadata signal, not a PCM channel count"; stored only for teardown `session_manager.py:1894-1895,6699` | Option B would be new ingest |
| Browser mixes mics | `packages/agentic-sdk-v2/src/types/audio.ts:385-432` (`secondaryDeviceId`, `additionalDeviceIds` → one `AudioMixer` uplink), `hooks/useArcaAudio.ts:121-133`, `packages/room/src/core/AudioMixer.ts` | Browser has no unmixed mode |
| Anonymous diarizer | `apps/stt/src/stt/diarization/speaker_tracker.py:34,87` emits `Speaker 1..N`. An enrolled profile registers with its display label (`diarization/preseed.py:100-104`). The wire carries no enrolled flag (`segment_outbox.py:131-132` sends only `speaker`). | |
| Label seam | `packages/applications/src/services/stt/streaming/speaker-label.ts:12-20,40-46` (re-verified), called once in `streamingAudioBridge.service.ts:813,897` | Role injection point |
| Per-mic declaration (TASK-951/1066/1092) | WS `metadata` frame `stt-ws.gateway.ts:2087`, also in-band on audio frames (`applyMetadataFrame` before `forwardAudioFrame`, ~`:2081`). Byte clock `session.audioBytesForwarded += data.length` `:2188`. Timeline `stream-metadata-timeline.ts:1-60,273-278`. vox-node `realtime-stt-socket.ts:303`. Transcript record fallback `transcript-record.service.ts:183,201` | Already works per session |
| Session echo | `sessionEpochMs = Date.now()` at session **create** (`apps/api/src/modules/streaming/transcription-job.controller.ts:994`), echoed only when `context` is declared (`streamingAudioBridge.service.ts:914`) | Not an audio anchor (see contradictions) |
| Lifecycle N-awareness | pause, resume and stop fan out to every live bound session (`consultation-lifecycle.service.ts:156,223,260`, `liveBoundSessions` `:644`); `awaitFinal(consultationId, ids[])` `transcript-record.service.ts:328-334` | Already plural |
| Supersede | `start` → `supersedeByDurableBinding` (private, `consultation-lifecycle.service.ts:749`; sole caller `:162-163`; option declared in `start()` `:119`) supersedes every OLDER live STREAMING job of the consultation. Controller `beginLiveCapture` `apps/api/src/modules/consultation/consultation.controller.ts:1491-1510`; callers `POST :id/start` `:1112-1136` and the deprecated alias `:1519-1535`; the option is `!liveDocumentationService.isActive(id)` (`:1134-1135`, `:1534-1535`), i.e. the durable supersede only runs when no in-process live session exists (the in-process rebind covers the rest) | The single-session rule lives here |
| Live note is single-stream | `LiveSession.sttStreamEpochMs`/`sttSubscription` `live-documentation.service.ts:1168,1199`; re-bind supersedes `:2468-2473` (`announceSupersededSttSession` call `:2472`, method `:6811`); `attachSttStream` unsubscribes the previous one `:6832` | Main refactor |
| Precedence is inconsistent | live ingest: diarizer label wins over the declaration (`live-documentation.service.ts:6872`, its comment at `:6866-6871` argues "measurement wins"; AC-5 reverses it); transcript record: diarizer wins (`transcript-record.service.ts:201`); turn utterances: declaration wins (`live-documentation.service.ts:~9552`) | AC-5 unifies it |
| Rebuild order = arrival | `ContextItemRepository.findSegments` orders by `segmentSeq` (`packages/domains/src/repositories/generated/core/ContextItemRepository.ts:687`), and `segmentSeq` is allocated at ingest (`transcript-record.service.ts:188`) | Interleaving across mics = outbox batch timing |
| Speaker-judged rules use a regex on the label | `packages/applications/src/services/consultation/live-documentation/realtime/turn-contract.ts:4218` (`CLINICIAN_SPEAKER` includes "nurse"; used at `:3042`, `:4243`, `:4407`, `:4538`, `:4633`, `:4727`), and a separate role-aware regex at `:4388` (no "nurse") | AC-10 |
| Spec unaffected | `packages/types/src/asr-spec.ts:216-233` ↔ `apps/stt/src/stt/pipeline/spec.py:352-367`, parity `tests/contracts/resolved-asr-spec-parity.contract.test.ts` | No change |

### Where the code contradicts the backlog (`06-hope-gap-backlog.md` G-01)
1. "A newer one supersedes it": only a `start` that **names** a session supersedes, and only **older** live sessions (`consultation-lifecycle.service.ts:762-768`). A sibling created later survives, and pause/stop already address all live bindings. The single-session assumption mostly lives in `LiveDocumentationService` (`:2468-2473`, `:6832`), not in the lifecycle.
2. "Order the rebuild by `sessionEpochMs + startMs`" does not give ≤ 50 ms. `sessionEpochMs` is the gateway *create* time (`transcription-job.controller.ts:994`). `startMs` counts samples processed since the first forwarded byte and freezes while paused (`stream-metadata-timeline.ts:20-30`, `stt-ws.gateway.ts` (`audioBytesForwarded`, `:319`)). The error is create-to-first-audio latency plus paused time, per session. Hence the clock marks in AC-6.
3. "Send `speaker_label` per mic (supported today)" is true, but it loses to any diarizer label on the caption and record paths (`live-documentation.service.ts:6872`, `transcript-record.service.ts:201`). With diarization on, the declared role never reaches the transcript.
4. Minor: `speaker-label.ts:13` documents `"Speaker 0"`, but the tracker starts at `Speaker 1` (`speaker_tracker.py:34,87`).

### Related tickets
TASK-951 (stream context + metadata timeline), TASK-1066 (mic-speaker fallback, `transcript-record.mic-speaker.task1066.test.ts`), TASK-1092 (session→encounter binding, declared speakers; `docs/implementation/TASK-1092-E2E-Round17/`), TASK-1003/1045 (start/supersede, `consultation-lifecycle.service.task1045.test.ts`), TASK-933 (machine principal owner of a session), TASK-1042 (foreign-session 404 posture), TASK-1098 (100-concurrent sizing, `docs/implementation/TASK-1098-Platform-Scaling-100-Concurrent/`). Archived tickets are cited by id only.

## Implementation Plan

### Design

**§1 Types (`packages/types/src/speaker-role.ts`, new; mirrored in vox-node `src/types/stt.ts`)**
```ts
export type SpeakerRole = 'CLINICIAN' | 'PATIENT' | 'ATTENDANT' | 'OTHER';   // OD-3
export interface CaptureMember { captureGroupId: string; micId: string; speakerRole?: SpeakerRole }
```

**§2 Session create (additive):**
```http
POST /api/v1/audio/transcription-jobs/stream/session
{ "consultationId": "0193…c1", "captureGroupId": "0193…a0", "micId": "usb-left", "speakerRole": "CLINICIAN",
  "context": { "stream": { "mic_ids": ["usb-left"] } } }
→ 201 { "sessionId": "…", "ticket": "…", "captureGroupId": "0193…a0", "micId": "usb-left", "speakerRole": "CLINICIAN", "sessionEpochMs": 1793… }
```
- `captureGroupId`, `micId` and `speakerRole` are stored on the gateway binding record (`apps/api/src/common/stream-session-tenant-binding.service.ts`, next to `context`/`sessionEpochMs` `:102-119`) and on the STREAMING `TranscriptionJob.metaData`. They are never forwarded to `apps/stt` (TASK-951 posture).
- `micId` without `captureGroupId` → 400 `CAPTURE_GROUP_INVALID`. `captureGroupId` on a `workflowSlug` session → 400 (consultation-only in this ticket).

**§3 Start (additive):**
```http
POST /api/v1/consultations/:id/start   { "sessionIds": ["s-doc", "s-pat"] }
→ 200 CaptureStateResponse + { "sessionIds": ["s-doc","s-pat"], "captureGroupId": "0193…a0" }
```
Validation order (existence first, rule 05): load the consultation (404) → each session's job: `consultationId == :id` and binding `owner == caller principal`, otherwise **404** → live (409) → group/mic rules (400) → transition. `IConsultationLifecycleService.start(id, { sttSessionIds, supersedeByDurableBinding })`. `sttSessionId` stays as the single-id form.

**§4 WS and transcript wire (additive, only for grouped sessions):**
- Client → gateway: `{ "type": "clock", "captureMs": 1793012345678 }` sent immediately before the first audio frame and after each resume (optionally every 10 s). The gateway appends `{ audioSec: audioBytesForwarded/(sampleRate*2), wallMs: captureMs, source: 'client' }` to the session marks record (`stream-session-marks:<id>`, same Redis key as the metadata spans). A frame whose `|captureMs − now| > stt.clock.maxSkewMs` is ignored with error `CLOCK_INVALID` (non-fatal, like `METADATA_INVALID`). The gateway writes `source: 'gateway'` marks at the first forwarded byte and on each resume.
- Gateway → client transcript adds `speakerRole`, `micId`, `captureGroupId`, `wallStartMs`, `wallEndMs`, `levelDbfs`. The existing `speakerLabel` now follows AC-5 precedence.
- Pure helper `wallTimeOf(marks, audioSec)` in `stream-metadata-timeline.ts` (nearest mark at or before `audioSec`).

**§5 Merge (`packages/applications/src/services/consultation/transcript-record/mic-timeline.ts`, new, pure):**
`mergeMicTimeline(segments, policy)` sorts by `(encounterSeq, wallStartMs ?? t0Ms, segmentSeq)`, then suppresses cross-mic duplicates (AC-8). It is used by `rebuild/render` (`transcript-record.service.ts:700-793`) and by live-note utterance assembly. Ingest stamps `metaData.{captureGroupId, micId, speakerRole, wallStartMs, wallEndMs, levelDbfs}`. `segmentSeq` (citation identity, `[S7 E1]`) is unchanged, so cited labels can appear out of numeric order in the rendered text (accepted, R-4).

**§6 Settings descriptors** (registering a descriptor is the only step needed to govern a key; file `packages/applications/src/services/settings-registry/descriptors/stt-capture-group.descriptors.ts`, new)
| Key | Tier | Type | maxScope | failMode | Default | Validate |
|---|---|---|---|---|---|---|
| `stt.captureGroup.maxMicrophones` | global-kv | number | tenant | open-to-default | 3 | int 1–4; still bounded by the entitlement `maxConcurrentSessions` |
| `consultation.speakerRoles.displayLabels` | global-kv | json | tenant | open-to-default | `{CLINICIAN:'Doctor',PATIENT:'Patient',ATTENDANT:'Attendant',OTHER:'Speaker'}` | every role key present, 1–32 chars |
| `consultation.transcript.crossMicDedup` | global-kv | json | tenant | open-to-default | `{enabled:true, overlapRatio:0.6, similarity:0.8}` | ratios in (0,1] |
| `stt.clock.maxSkewMs` | global-kv | number | system (`globalOnly`) | open-to-default | 120000 | int 1000–600000 |
Resolution is tenant → SYSTEM (rule 00). There is no department tier, because there is no department setting precedent in this area.

**§7 Events.** No new sys-event type: start keeps its existing lifecycle `started` event, and its payload gains `sessionIds`/`captureGroupId`. `STT_SESSION_SUPERSEDED_EVENT` is unchanged and fires only for non-siblings. Usage teardown rows carry `captureGroupId` (OD-5). No new Prisma model, so there is no `ResourceType` change.

### Design deltas from the Owner Decisions (2026-10-31)
| OD | Delta against the Design above |
|---|---|
| OD-1 | Capture is ALaaSv3 `mmr_agent` -> browser relay -> `audio-stream-svc` -> HOPE. Today that service sums mics to mono (`AudioMixer`, `audio-transform.ts:298` in the ALaaS repo) and declares the active mic through `setMetadata` on ONE session using `@arcaai/vox-node` 5.0.1. HOPE scope is gateway, STT, vox-node, agentic-sdk-v2; the ALaaS agent and broker are untouched. **Dropped:** the conditional browser lane L6b and the `useArcaAudio` / `StreamingSessionManager` unmixed-capture files. **Kept (types only):** agentic-sdk-v2 learns the new optional transcript fields so a browser consumer of the live socket does not strip them. `useConsultation.ts` is not touched (wave-1 TASK-1101 and wave-3 TASK-1105 own it). |
| OD-2 | A + hardened C. **AC-5 ships first and alone** (wave W2) because it is what makes ALaaS's Option C reliable: with diarization on, today's declared `speaker_label` loses to the diarizer on the caption path (`live-documentation.service.ts:6872`) and the record path (`transcript-record.service.ts:201`). Order after AC-5: declared `speakerRole` -> declared `metadata.speaker_label` -> diarizer label -> none. AC-5 is NOT gated by `captureGroupId`: it changes any session that has both a declaration and a diarizer label. All other new wire fields stay group-gated. |
| OD-3 | `ATTENDANT` (nurse) is not clinician. `CLINICIAN_SPEAKER` (`turn-contract.ts:4218`) loses `nurse`; `role === 'CLINICIAN'` is judged first when the utterance carries `role`. Display label for `ATTENDANT` defaults to "Attendant" (setting `consultation.speakerRoles.displayLabels`; a tenant may set it to "Nurse" without changing turn rules). The six use sites are `:3042` (stated advice), `:4243` (question stems), `:4407` and `:4633` (clinician-spoken sources), `:4538` and `:4727` (utterance `clinician` flag). The `:4388` role-aware matcher already excludes nurse and stays. |
| OD-4 | Follow-up ticket (voice-profile role on a single mixed mic). Nothing in this plan. |
| OD-5 | Each member meters itself. No quota code change (each member is already one `maxConcurrentSessions` slot). New: `captureGroupId` is stored on the gateway binding and on the STREAMING job `metaData`; at teardown `StreamingSessionService.emitStreamingUsage` (`streamingSession.service.ts:700-791`) reads it from the job row (the same row that already supplies `resolvedSpec`) and stamps `attributesJson.captureGroupId`. `captureGroupId` must be added to `USAGE_ATTRIBUTE_KEYS` (`usageLedger/usage-attributes.ts`, closed allow-list: an undeclared key is REJECTED at emission). `channelCount` (`streamingSession.service.ts:402,743`; `transcription-job.controller.ts:1089`) is untouched: a group member is one mic, so `channelCount` stays 1; idempotency key `UsageIdempotencyKey.sttStreamSession(sessionId)` (`:709`) is already per session, so members cannot collide. TASK-1098 sizing note: 2x STT streams per grouped consultation. |
| OD-6 | The client `clock` frame is the primary alignment source, bounded by `stt.clock.maxSkewMs`; gateway marks are the fallback (design §4 unchanged). The client is the ALaaS audio stream service/agent through vox-node `RealtimeSttSocket.sendClock`. |
| OD-7 | 1100 merges before 1105 (wave 2 vs 3). 1105 will extend `claim` to the group; this ticket's `captureGroupId` is the join key. |

**Coordination (2026-10-31).** TASK-1114 edits `run-protocol.ts` (async-contract, vox-node, agentic-sdk-v2), `apps/api` `agent-run.service.ts`, `admin-transcription-job.controller.ts` and `packages/applications/src/services/stt/job/**`: this ticket must stay out of all of them (the gateway, the non-admin `transcription-job.controller.ts`, `services/stt/streaming/**` and `services/stt/internal/**` are not on that list). TASK-1101 (an earlier wave) also edits `consultation-lifecycle.service.ts`, `live-documentation.service.ts`, `consultation.controller.ts`, vox-node `consultation-handle.ts`, agentic-sdk-v2 `useConsultation.ts` and `packages/types/src/consultation-lifecycle.ts`: every TASK-1100 lane branches from the merged wave-1 tree (1104 + 1103 + 1101), never from the pre-wave HEAD, and re-measures its `file:line` citations after the rebase.

### Layer order and files
| # | Layer | Files (create **C** / modify **M**) |
|---|---|---|
| 1 | Database | none. All new fields live in `TranscriptionJob.metaData`/`ContextItem.metaData` JSON. No migration, no `db:*`. |
| 2 | Domain | none. `ContextItemRepository.findSegments` keeps `segmentSeq` order; wall-clock ordering lives in the pure merge (§5). |
| 3 | Types (L1) | **C** `packages/types/src/speaker-role.ts`; **M** `packages/types/src/index.ts`; **M** vox-node `src/types/stt.ts` (mirror); DTO classes `services/stt/streaming/dto/streaming-session.dto.ts`, `apps/api/src/modules/streaming/dto/transcription-job.dto.ts`, `apps/api/src/modules/consultation/dto/lifecycle-command.request.ts`; **M** `consultation/lifecycle/lifecycle-errors.ts` (codes); **C** `settings-registry/descriptors/stt-capture-group.descriptors.ts` (+ registry barrel) |
| 4a | Services: precedence and role (L2) | **M** `stt/streaming/speaker-label.ts` (role-aware `deriveSpeakerLabel`), `stt/streaming/streamingAudioBridge.service.ts` (`:813,897`), `consultation/live-documentation/live-documentation.service.ts` (only the two precedence sites `:6872`, `~:9552`), `consultation/transcript-record/transcript-record.service.ts` (only `:201`), `live-documentation/realtime/turn-contract.ts` (`CLINICIAN_SPEAKER` without `nurse`; role-first) |
| 4b | Services: binding and metering (L3) | **M** `apps/api/src/modules/streaming/transcription-job.controller.ts`, `apps/api/src/common/stream-session-tenant-binding.service.ts`, `stt/streaming/streamingSession.service.ts` (read `captureGroupId` from the job row at teardown), `usageLedger/usage-attributes.ts` |
| 4c | Services: clock and merge (L4) | **M** `apps/api/src/modules/streaming/stt-ws.gateway.ts` (`clock` frame, wall fields), `stt/streaming/stream-metadata-timeline.ts` (`wallTimeOf`); **C** `consultation/transcript-record/mic-timeline.ts`; **M** `transcript-record.service.ts` (ingest stamp, rebuild order), internal segment DTOs (TS side) |
| 4d | Services: lifecycle and live note (L7a, L7b) | L7a **M** `consultation/lifecycle/consultation-lifecycle.service.ts`, `IConsultationLifecycleService.ts`, `consultation/consultation/consultation.service.ts` (`startRecording` option type only), `apps/api/src/modules/consultation/consultation.controller.ts` (`beginLiveCapture` with ids[]). L7b **M** `live-documentation/live-documentation.service.ts` (N subscriptions) |
| 5 | Python (L5) | **M** `apps/stt/src/stt/streaming/inference.py` / `preprocessor.py` (raw utterance RMS -> `level_dbfs`), `segment_outbox.py`, `streaming/api/schemas.py`; **M** `apps/api/src/modules/internal/dto/...segments` + `services/stt/internal/dto/internal.request.ts` (`levelDbfs`) are owned by L4 (TS side) |
| 6 | SDKs (L6) | **M** `packages/vox-node/src/resources/stt.ts`, `core/realtime-stt-socket.ts` (`sendClock`), `resources/consultation-handle.ts` (`startGroup`; re-measure after the 1101 merge: it changed in `2f0a1d27c`); **M** `packages/agentic-sdk-v2/src/types/stt.ts`, `src/core/SttWebSocketClient.ts` (`:1454` normalizer passes the new fields). `hooks/useConsultation.ts` (changed in `9b8f6b507`, owned by 1101/1105) and all `hooks/useArcaAudio.ts` / `StreamingSessionManager.ts` are NOT touched |
| 7 | Artifacts and docs | orchestrator: regenerate `apps/api/route-manifest.json`, `openapi.json`, portal, vox-node `gen:admin`; `.changeset/*.md`; this README; `docs/operations/` STT integration note |

### TDD test list (RED first)
| Layer | Test file (new unless marked M) | Cases |
|---|---|---|
| Services | `stt/streaming/__tests__/speaker-label.task1100.test.ts` | role beats declared beats diarizer; label text from setting; unknown sentinel unchanged; no role and no declaration → byte-identical to today |
| Services | `stt/streaming/__tests__/stream-metadata-timeline.clock.task1100.test.ts` | client mark placed at the byte offset; gateway fallback marks; resume mark; skew-rejected frame; `wallTimeOf` before the first mark → undefined |
| Services | `consultation/lifecycle/__tests__/consultation-lifecycle.capture-group.task1100.test.ts` | start with ids[] binds all and stamps offsets; siblings never superseded; same-mic older superseded; out-of-group superseded; ungrouped = today (re-run the task1045 cases); pause/stop reach all members |
| Services | `transcript-record/__tests__/mic-timeline.task1100.test.ts` | interleave by wall time with 0/20/40 ms offsets; the pause gap does not reorder; dedup keeps the louder mic; dedup off by setting; no wall time → `t0Ms` order |
| Services | `transcript-record/__tests__/transcript-record.capture-group.task1100.test.ts` | ingest stamps metaData; rebuild renders `Doctor:`/`Patient:` lines in wall order; citation `segmentSeq` unchanged |
| Services | `live-documentation/__tests__/live-documentation.capture-group.task1100.test.ts` | two subscriptions feed one session; sibling join does not reset `generation`; utterances carry `role`; supersede event only for a non-sibling |
| Services | `realtime/__tests__/turn-contract.role.task1100.test.ts` | `role:'CLINICIAN'` with label "Doctor (ml)" is clinician; `ATTENDANT` labelled "Nurse" is not (OD-3) |
| Services | `settings-registry/__tests__/stt-capture-group.descriptors.task1100.test.ts` | validators and defaults; tenant→SYSTEM resolution |
| API unit | `streaming/__tests__/transcription-job.controller.capture-group.task1100.test.ts` | field validation; `micId` without group → 400; echo; omitted → response unchanged |
| API unit | `streaming/__tests__/stt-ws.gateway.clock.task1100.test.ts` | `clock` frame recorded at the offset; `CLOCK_INVALID` non-fatal; grouped transcript carries wall fields |
| API unit | `consultation/__tests__/consultation.controller.start-group.task1100.test.ts` | ids[] vs sessionId conflict; delegates `sttSessionIds` |
| Contract | M `tests/contracts/resolved-asr-spec-parity.contract.test.ts` (unchanged, must stay green) | proves no spec drift |
| Python | `apps/stt/tests/unit/test_level_dbfs_task1100.py` | silence → ≤ −60 dBFS; full-scale sine ≈ −3 dBFS; measured pre-normalize; present on outbox segment |
| SDK | `packages/vox-node/src/__tests__/stt.capture-group.task1100.test.ts`, `consultation-handle.start-group.task1100.test.ts`, `realtime-stt-socket.clock.task1100.test.ts` | request bodies; `sendClock` frame; `startGroup` posts ids[] and attaches N sockets |
| E2E | `apps/api/tests/e2e/consultation-capture-group-task1100.spec.ts` | two sessions, one group, start ids[], stop waits for both, the full transcript has both roles in order (STT stubbed as in `stt-session-cross-tenant.spec.ts`) |
| E2E | `apps/api/tests/e2e/stt-capture-group-cross-tenant.spec.ts` | a foreign tenant's session id in ids[] → 404; another principal's session → 404; tenant B cannot read A's group echo |
| E2E | `task-776-route-authz-matrix.spec.ts` (auto) | `start` keeps its credential matrix after the manifest regen |

| Services | `live-documentation/realtime/__tests__/turn-contract.nurse.task1100.test.ts` | OD-3: a "Nurse"-labelled advice line is not stated clinician advice (`:3042`); a "Nurse" question does not add clinician stems (`:4243`); `ATTENDANT` role beats label text; "Doctor", "Dr", "Physician", "Consultant", "Provider", "Surgeon" still clinician; no label and no role -> unchanged |
| Services | `stt/streaming/__tests__/speaker-label.precedence.task1100.test.ts` + `live-documentation/__tests__/live-documentation.precedence.task1100.test.ts` | AC-5 on the caption path and the turn-utterance path: role > declared label > diarizer > none, with a diarizer label present |
| Services | `usageLedger/__tests__/usage-attributes.task1100.test.ts`, M `stt/streaming/__tests__/streamingSession.teardown-summary.task985.test.ts` (new cases only) | AC-14: `captureGroupId` accepted by the allow-list, stamped from the job row, absent for an ungrouped row; two members of one group emit two rows with distinct idempotency keys |
| SDK | `packages/agentic-sdk-v2/src/core/__tests__/SttWebSocketClient.capture-group.task1100.test.ts` | normalizer keeps the new optional fields; frames without them are byte-identical |

### Test-impact map (found by grepping the changed symbols, routes, error codes and strings, 2026-10-31)
| Changed behaviour / symbol | Existing tests that pin it | Action |
|---|---|---|
| `CLINICIAN_SPEAKER` without `nurse` (grep `nurse` across `packages`, `apps`, `tests`; label-position hits only) | `packages/applications/src/services/consultation/live-documentation/realtime/__tests__/turn-contract.e2e-r18.task1092-w3c.test.ts:328-333` ("the nurse, when the nurse really spoke (a labelled Nurse line), keeps the attribution") is the ONLY TS test with a Nurse-labelled speaker. Its attribution check goes through the `:4388` matcher (no nurse) so it may stay green, but the nurse line stops being a clinician source | Run first (RED/GREEN evidence). If it flips, update the expectation and state OD-3 in the commit. Do not weaken it |
| same | Every other `nurse` hit is body text under a `Doctor` label (`turn-contract.e2e-r14/r15/r16/r19/r20.*`, `task939`, `live-documentation.accumulates.task939`, `fact-ledger.stated-vitals.task1092-w6c`, `encounter-recap.renderer.task1092-w5b`, `note-input-composer.spoken-vitals-r14.task1079`) | The regex tests the speaker label, not the text: expect no change; keep them in the related-test run as a regression net |
| same | `apps/harness/src/harness/eval/golden/fixtures/multi_encounter_v1.json:4075` has `"speaker": "Nurse"` (consumers: `eval/note_completeness/*.py`) | Not TS turn-contract; confirm no behaviour read, no edit expected |
| AC-5 transcript-record precedence (`transcript-record.service.ts:201`) | `transcript-record/__tests__/transcript-record.mic-speaker.task1066.test.ts:93` "a diarization speaker wins over the declaration" pins the OLD order | Update to the new order with OD-2 as the reason; keep `:99` ("invents nothing") and `:113` unchanged |
| AC-5 live ingest and turn utterances (`live-documentation.service.ts:6872`, `~9552`) | `live-documentation/__tests__/live-documentation.declared-speakers.task1092-w6b.test.ts:90`, `...speaker-utterances.task1079r17.test.ts`, `...transcript-timing.test.ts`; `apps/api/src/modules/streaming/__tests__/stt-run-transcript-mirror.task1036.test.ts` (`speakerLabel`) | Re-run; update only where the diarizer label used to beat a declaration |
| `deriveSpeakerLabel` signature | `stt/streaming/__tests__/speaker-label.test.ts` (3 cases), `streamingAudioBridge.service.test.ts`, `session-context-echo.task951.test.ts`; fix the stale `"Speaker 0"` doc line `speaker-label.ts:13` (tracker starts at `Speaker 1`) | Keep the old signature working (second arg optional); the three cases stay unchanged |
| Session create response, `StreamSessionTenantBindingService` record | `apps/api/src/modules/streaming/__tests__/transcription-job.context-echo.task951.test.ts`, `stt-ws.gateway.context-echo.task951.test.ts`, `stt-ws.gateway.metadata-spans.task951.test.ts`, `packages/vox-node/src/resources/__tests__/stt.context.task951.test.ts`, `apps/api/tests/e2e/task-951-stt-context-echo.spec.ts`, `task-951-stt-metadata-spans.spec.ts` | Unchanged and must stay green (ungrouped = byte-identical) |
| Supersede / start (`beginLiveCapture`, `supersedeByDurableBinding`, `STT_SESSION_NOT_ACTIVE`) | `lifecycle/__tests__/consultation-lifecycle.service.task1045.test.ts`, `...start-staged-encounter.task1094.test.ts`; `consultation/consultation/__tests__/consultation.service.stt-supersede.task1003.test.ts`, `...recording.test.ts`, `...recording-stt-guard.task1001.test.ts`; `live-documentation/__tests__/live-documentation.stop-lifecycle.task1003.test.ts`; `apps/api/src/modules/consultation/__tests__/consultation.controller.recording-lifecycle.task1003.test.ts`, `...lifecycle.task1045.test.ts`, `...substrate-gate.test.ts`; `apps/api/src/modules/streaming/__tests__/stt-ws.gateway.task1003.test.ts`; e2e `consultation-lifecycle-task1045.spec.ts`, `consultation-state-machine.spec.ts`, `task-933-service-account-consultation.spec.ts` | Unchanged; they ARE the "ungrouped = today" proof. Re-run unmodified |
| `StartConsultationRequest` (`sessionIds`) + new codes `START_SESSION_TARGET_CONFLICT`, `CAPTURE_GROUP_INVALID`, `CAPTURE_GROUP_TOO_LARGE`, `CLOCK_INVALID` | grep of these strings in `packages apps` finds no existing hits (new codes); `core/__tests__/errors.test.ts` and `exception.interceptor.test.ts` map 409 shapes | Add new cases only |
| Route manifest / authz | `apps/api/tests/e2e/task-776-route-authz-matrix.spec.ts` (auto, `start` row) | Regenerate artifacts, run, no edit expected |
| vox-node `ConsultationHandle` | `resources/__tests__/consultation-handle.task1045.test.ts`, `...task1059.test.ts`, `task933-consultation-realtime.test.ts`, `__tests__/consultation-handle.external-capture.task1045.test.ts` | Unchanged; `start()` and `startCapture()` keep their signatures (1101 rebases first) |
| Usage allow-list | `usageLedger/__tests__/usage-attributes.test.ts`, `usage-attributes.task957.test.ts`, `usage-ledger.service.test.ts` (`channelCount`) | Add `captureGroupId` cases; if a test enumerates all keys, update it in the same commit |
| Settings descriptors | `settings-registry/__tests__/consumed-by-resolvability.governance.test.ts`, `console-route.governance.task1033.test.ts`, `consultation-gate-seed-parity.test.ts` | Run: a new key must pass the governance sweeps (consumer declared) |
| Contract | `tests/contracts/resolved-asr-spec-parity.contract.test.ts` | Must stay green (no spec change) |
| Python | `apps/stt/tests/unit/**` for `segment_outbox`, `streaming/api/schemas` | Run the module tests; `level_dbfs` is additive on the outbox segment |

### Agent execution plan
All lanes branch from the merged wave-1 tree (1104 + 1103 + 1101) on `dev-2.3`, in `../hope-v2-task-1100-<lane>`, with `.env.dev`/`.env.test` copied in and `pnpm install` run by the orchestrator. Lanes stop at gate (2): `pnpm exec dotenv -e .env.test -- vitest related <changed files> --run` plus `typecheck` and `lint` of the touched packages. Gate (3) runs once, in the orchestrator, after the final merge. Every lane's final message is DATA for the orchestrator: files changed, RED and GREEN lines pasted, gate (2) output pasted, deviations.

| Lane | Agent / tier / effort | Branch | Owns | Must NOT touch | Gate (2) |
|---|---|---|---|---|---|
| L1 Contract (W1) | `hope-lane-deep` / opus / high | `task-1100/contract` | `packages/types/src/speaker-role.ts`, `packages/types/src/index.ts`, vox-node `src/types/stt.ts`, `services/stt/streaming/dto/streaming-session.dto.ts`, `apps/api/src/modules/streaming/dto/transcription-job.dto.ts`, `apps/api/src/modules/consultation/dto/lifecycle-command.request.ts`, `consultation/lifecycle/lifecycle-errors.ts`, `settings-registry/descriptors/stt-capture-group.descriptors.ts` (+ barrel) | service logic, gateway, live-doc, `run-protocol.ts` | `pnpm --filter @arcaai/types build typecheck`; `pnpm --filter @arcaai/applications typecheck lint`; related tests incl. `settings-registry/__tests__/consumed-by-resolvability.governance.test.ts` |
| L2 Precedence + role + nurse (W2) | `hope-lane-deep` / opus / medium | `task-1100/precedence` | `stt/streaming/speaker-label.ts`, `stt/streaming/streamingAudioBridge.service.ts`, `live-documentation.service.ts` (only the precedence sites), `transcript-record.service.ts` (only `:201`), `realtime/turn-contract.ts` | gateway, lifecycle, `services/stt/job/**` | `vitest related` on the five files; the r18 nurse case and the `turn-contract.e2e-r*` family; `pnpm --filter @arcaai/applications typecheck lint` |
| L3 Binding + metering (W2) | `hope-lane` / sonnet / medium | `task-1100/binding` | `apps/api/src/modules/streaming/transcription-job.controller.ts`, `apps/api/src/common/stream-session-tenant-binding.service.ts`, `stt/streaming/streamingSession.service.ts`, `usageLedger/usage-attributes.ts` | `admin-transcription-job.controller.ts`, `services/stt/job/**`, gateway | `vitest related` on the four files; `pnpm --filter @arcaai/api typecheck lint`; `pnpm --filter @arcaai/applications typecheck lint` |
| L5 STT level (W2) | `hope-lane` / sonnet / medium | `task-1100/stt` | `apps/stt/src/stt/streaming/{inference,preprocessor,segment_outbox}.py`, `streaming/api/schemas.py` | `pipeline/spec.py`, TS code | `pnpm stt:test`, `pnpm stt:lint`, `pnpm stt:typecheck` (run from the worktree; `hope_worktree_guard` must pass) |
| L6 SDK (W2) | `hope-lane` / sonnet / medium | `task-1100/sdk` | vox-node `resources/stt.ts`, `core/realtime-stt-socket.ts`, `resources/consultation-handle.ts`; agentic-sdk-v2 `types/stt.ts`, `core/SttWebSocketClient.ts` | `src/resources/admin/**` (generated), `run-protocol.ts`, `hooks/useConsultation.ts`, `hooks/useArcaAudio.ts` | `pnpm --filter @arcaai/vox-node build typecheck lint`, `vitest related`; `pnpm --filter @arcaai/vox typecheck lint`, `vitest related` |
| L4 Clock + merge (W3) | `hope-lane-deep` / opus / high | `task-1100/merge` | `stt-ws.gateway.ts`, `stt/streaming/stream-metadata-timeline.ts`, `consultation/transcript-record/mic-timeline.ts` (C), `transcript-record.service.ts`, internal segment DTOs (TS side) | lifecycle, live-doc, controller | `vitest related`; `pnpm --filter @arcaai/api typecheck lint`; gateway suites `stt-ws.gateway.*` and `stream-metadata-timeline.task951` |
| L7a Lifecycle (W3) | `hope-lane-deep` / opus / high | `task-1100/lifecycle` | `consultation-lifecycle.service.ts`, `IConsultationLifecycleService.ts`, `consultation.service.ts` (option type), `consultation.controller.ts` | gateway files, transcript-record, live-doc | `vitest related`; the task1045/1094/1003 suites listed in the Test-impact map unmodified |
| L7b Live note N subscriptions (W3) | `hope-lane-deep` / opus / high (escalate to xhigh on evidence, rule 14 §1) | `task-1100/livenote` | `live-documentation.service.ts` (N `StreamTap`s, `sttStreamEpochMs` per tap) | lifecycle, controller, transcript-record | `vitest related` on live-documentation incl. `...stop-lifecycle.task1003`, `...declared-speakers.task1092-w6b`; `pnpm --filter @arcaai/applications typecheck lint` |
| L8 e2e (W4) | `hope-lane` / sonnet / medium | `task-1100/e2e` | `apps/api/tests/e2e/consultation-capture-group-task1100.spec.ts`, `stt-capture-group-cross-tenant.spec.ts` | source code, artifacts | typecheck of the specs; the specs themselves are run by the orchestrator |
| R1 / R2 / R3 (W5) | `hope-reviewer` / opus-high (correctness, ordering, supersede over N), opus-high (tenancy, 404-over-403, quota, clock abuse, no PHI in usage row), sonnet-medium (wire parity, artifacts, changeset) | read-only | - | - | findings with failure scenario |

Waves: **W1** L1 (orchestrator merges, freezes the contract) -> **W2** L2 || L3 || L5 || L6 (disjoint files; L2 ships AC-5 + nurse as the ALaaS interim) -> **W3** L4 || L7a || L7b (after L2 merged, since L4 and L7b touch the same files at other lines) -> **W4** L8, then the orchestrator regenerates the five artifacts and runs gate (3) -> **W5** reviews. The orchestrator alone owns merges, `pnpm install`, artifact regen, e2e and Docker/DB; there is no `db:*` step.

Tier rationale (rule 14 §1): opus/high only for the contract freeze, the clock+merge verdict (US-22) and the lifecycle / live-note refactor; L2 is opus/medium because the nurse rule and the precedence order change what the note writes. DTO, metering, Python and SDK lanes are mechanical on a frozen contract and use sonnet. Reviewers that judge correctness and tenancy are never downshifted. The Phase A scout (haiku) already ran on 2026-10-31, so there is no L0.

### Instructions for implementers
1. Branch every worktree from `dev-2.3` after the contract merge (rule 14 §3). Copy `.env.dev`/`.env.test` in, run `pnpm install`, and never `git stash`.
2. Keep ungrouped behaviour byte-identical. Every new wire field is emitted only when the session declared `captureGroupId` (mirror TASK-951's `context`-gated echo, `streamingAudioBridge.service.ts:914`). Re-run the existing task951/1066/1092/1045 suites unchanged.
3. Supersede order: read the group of the started ids first, then compute the superseded set. Never emit `STT_SESSION_SUPERSEDED_EVENT` for a sibling. Keep "never throws" on supersede.
4. Ownership: compare each session's binding owner (TASK-933 principal, the same check TASK-1042 uses for `RUN_AUDIO` sessions). A mismatch is 404, never 403.
5. Live documentation: replace `sessionId`/`sttSubscription`/`sttStreamEpochMs` with a `Map<sessionId, StreamTap>`. Keep the existing single-id call signature working (wrap it as a one-member map). Do NOT reset `sections().forget` on a sibling join (`:2476-2488` explains why (`this.sections().forget(...)` at `:2488`)).
6. Settings: add the descriptors only. There is no allow-list. `failMode: 'open-to-default'` for all four. Read them through the registry (tenant → SYSTEM), and key per-tenant caches by `tenantId`.
7. Python: measure RMS on the raw frames before `normalize`. Never log audio or text. Run from the worktree so the conftest guard sees in-tree sources (rule 14 §4).
8. No `ResolvedAsrSpec` change. If one becomes tempting (per-session diarization off), stop: `session_manager` caches callables by `runtimeKey`, so a per-session override would leak across sessions (R-5).
9. API artifacts, all five, together: `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin`. Never hand-edit `packages/vox-node/src/resources/admin/**`. No `pnpm gen:mapper`.
10. Every new public field needs `@ApiPropertyOptional` + class-validator (the global pipe rejects undeclared fields). `sessionIds` uses `@IsArray() @ArrayMaxSize(4) @IsString({each:true})`.
11. Changeset: minor for the linked SDK family (`@arcaai/types`, `@arcaai/vox-node`, `@arcaai/vox`). Publish locally per `docs/operations/vox-sdk-release/` (never the CI job).

12. Rebase on the merged wave-1 tree before the first edit and re-measure every `file:line` in this README (1101 moves `consultation-lifecycle.service.ts`, `live-documentation.service.ts`, `consultation.controller.ts`, `consultation-handle.ts`).
13. Nurse rule (OD-3): change `CLINICIAN_SPEAKER` in `realtime/turn-contract.ts:4218` only together with the new test and the r18 case result; paste the RED line. A tenant that wants "Nurse" as display text sets the `ATTENDANT` label; it never makes the nurse a clinician.
14. Metering (OD-5): read `captureGroupId` from the job row; never forward it to `apps/stt`; declare it in `USAGE_ATTRIBUTE_KEYS` first (undeclared keys are rejected at emission).
15. Stay out of TASK-1114 files (`run-protocol.ts`, `agent-run.service.ts`, `admin-transcription-job.controller.ts`, `services/stt/job/**`).

### Best practices and references
- Exemplars: `stream-metadata-timeline.ts` (pure timeline + exhaustive tests); `consultation-lifecycle.service.ts` `liveBoundSessions` (N-aware control); `consultation-lifecycle.descriptors.ts` (descriptor shape); TASK-1042 foreign-session 404 (rule 08 §"Live audio into a standalone workflow run"); `transcript-record.mic-speaker.task1066.test.ts` (fixture style).
- External: WebSocket in-band ordering is the reason clock marks travel on the audio socket (RFC 6455 message order). Alignment budget: 50 ms ≈ 800 samples at 16 kHz.

### Verification criteria (stage 3, orchestrator, once after the final merge)
| Gate | Command | Green means |
|---|---|---|
| Changed packages | `pnpm turbo run build lint typecheck test --filter=...[origin/dev-2.3]` (or the merge base used for the wave) | 0 failures; no new only-warn warnings |
| Types / services | `pnpm --filter @arcaai/types build && pnpm --filter @arcaai/applications build` | build green |
| Contracts | `tests/contracts/resolved-asr-spec-parity.contract.test.ts` inside `pnpm test:unit` | parity unchanged |
| STT (Python) | `pnpm stt:test && pnpm stt:lint && pnpm stt:typecheck` | green from the worktree, guard passes |
| Artifacts | `pnpm api:build && pnpm api:route-manifest && pnpm api:openapi && pnpm api:portal && pnpm --filter @arcaai/vox-node gen:admin`, then `pnpm api:openapi:check && pnpm api:portal:check && pnpm --filter @arcaai/vox-node gen:admin:check` | no drift |
| SDKs | `pnpm --filter @arcaai/vox-node build test lint typecheck` and `pnpm --filter @arcaai/vox build test lint typecheck` | green |
| E2E (route / authz) | `pnpm test:up:api` then `RESET_DB=false npx dotenv -e .env.test -- npx playwright test consultation-capture-group-task1100 stt-capture-group-cross-tenant task-776-route-authz-matrix consultation-lifecycle-task1045 task-951-stt-context-echo task-951-stt-metadata-spans stt-session-cross-tenant` | all pass; the matrix covers `start` |
| Live check | two `RealtimeSttSocket`s fed one scripted dialogue (doctor/patient WAVs, known offset) against dev | captions tagged Doctor/Patient; transcript interleaved; max ordering error <= 50 ms; no duplicate turns. Separately: one mono session with `setMetadata({speaker_label})` and diarization on shows the declared label (AC-5) |

Risk flags raised: tenancy / authz (`sessionIds` ownership, 404-over-403), public API / route / SDK contract. Not raised: DB schema, infra, UI.

### Rollout and compatibility
- No flag is needed: the feature is opt-in per request (`captureGroupId`). Ungrouped clients are unchanged.
- ALaaS phase 1–2 interim (OD-2 C): mono mix plus `setMetadata({speaker_label})` works after AC-5 alone. AC-5 can ship first as its own commit.
- ALaaS phase 3: the ALaaS server mints one session per configured mic (`captureGroupId` = per-consultation UUID, `micId` and `speakerRole` from `dspsettings.json`) and passes N tickets to the agent. The agent sends `clock` before audio and after each resume, then the server calls `handle.startGroup(ids)`. Reconnect = `refreshTicket` per session (unchanged). Mic hot-swap = new session with the same `micId` + `start {sessionIds:[new]}` (supersedes only that mic).
- SDK minor bump. No deprecations. Billing and quota per OD-5 must be reflected in the TASK-1098 capacity model.

### Risks
| ID | Risk | Mitigation |
|---|---|---|
| R-1 | Mic bleed produces duplicate turns (each mic hears both voices) | Agent noise gate (US-07) + AC-8 dedup on `levelDbfs`; tune through the setting |
| R-2 | 2× GPU decode per consultation halves STT capacity | OD-5; TASK-1098 sizing; Option C stays available for low-capacity tenants |
| R-3 | A client clock that is wrong or malicious misorders the transcript | Skew bound, ignored frames, gateway marks as fallback; ordering only, never auth |
| R-4 | Rendered order no longer matches numeric `segmentSeq` citation labels | Documented; citations resolve by id, not position |
| R-5 | Temptation to disable diarization per session via the spec leaks across the `runtimeKey` callable cache | Out of scope; tenants pick an agent with diarization off for grouped capture |
| R-6 | `live-documentation.service.ts` (10.8k lines) regression | xhigh lane, existing suites unchanged, R1 lens |
| R-7 | Merge conflict with G-06 on `supersedeByDurableBinding` | OD-7 sequencing |
| R-8 | Changing label text breaks regex-judged turn rules | AC-10 role-first judgement |

### Open questions for the second approval gate
| # | Question | Default taken in this plan |
|---|---|---|
| Q1 | Should the single-session declaration (Option C) also accept `speaker_role` in `setMetadata`, so ALaaS gets role-first turn judging without adopting capture groups? | No: AC-5 covers `speaker_label` only; adding the key is a small follow-up in `stream-metadata-timeline.ts` |
| Q2 | Default display text for `ATTENDANT` (OD-3): "Attendant" or "Nurse"? | "Attendant"; tenants override through `consultation.speakerRoles.displayLabels` |
| Q3 | AC-5 is not gated by `captureGroupId`, so an existing ungrouped session with diarization on and a declared `speaker_label` changes its captions/record label (declaration now wins). Accept as the intended OD-2 hardening? | Yes, shipped as its own commit in wave W2 |
| Q4 | `CLINICIAN_SPEAKER` has six use sites, not the four named in OD-3 (`:4633` and `:4727` also). Remove `nurse` at all six? | Yes: one regex, one behaviour |
| Q5 | Cap on group size: 3 default, 4 maximum, per `stt.captureGroup.maxMicrophones` | Unchanged from the draft |

## Owner Decisions (approved 2026-10-31, owner Tap Huynh, in chat with Claude)
- OD-1: **clarified.** ALaaSv3 `mmr_agent` captures every mic. The browser relays the raw frames to `audio-stream-svc`, which today sums them to mono (`AudioMixer`, `audio-transform.ts:298`) and declares the active mic with `setMetadata` on ONE session through `@arcaai/vox-node` 5.0.1, i.e. Option C. The browser does not use `@arcaai/vox` for audio. Scope: HOPE + both SDKs only. The agent and the ALaaS broker are not touched.
- OD-2: **A + harden C.** Capture groups in HOPE + vox-node. AC-5 precedence makes C reliable as the interim ALaaS keeps until it adopts A.
- OD-3: **(a)** fixed `SpeakerRole` enum. Nurse = `ATTENDANT` (NOT clinician). This changes `CLINICIAN_SPEAKER` (`turn-contract.ts`).
- OD-4: **(b)** follow-up ticket.
- OD-5: **(a)** each member session takes a slot and meters its own minutes, stamped with `captureGroupId`.
- OD-6: **(a)** client capture clock bounded by `stt.clock.maxSkewMs`, with gateway marks as fallback.
- OD-7: **(a)** TASK-1100 before TASK-1105.


### Phase B answers (owner, 2026-11-01)
- PB-1: `setMetadata` also accepts `speaker_role`.
- PB-2: the default display label for `ATTENDANT` is 'Attendant'.
- PB-3: AC-5 applies to existing ungrouped sessions too, so the declared label wins over the diarizer's (update `transcript-record.mic-speaker.task1066.test.ts:93`).
- PB-4: `nurse` is removed at all six `CLINICIAN_SPEAKER` sites.

## Implementation Summary
Implemented on dev-2.3 (lanes L1–L8 plus three review-fix lanes):
- Contract: SpeakerRole (nurse = ATTENDANT), capture-group DTOs, error codes and settings.
- Precedence: a declared role beats a declared label, which beats the diarizer, on every path including ungrouped sessions.
- Binding: capture-group binding with per-mic metering. captureGroupId is persisted on the job row, so the stamp is cross-pod safe.
- STT: `levelDbfs` per final.
- Gateway: client capture clock (skew-bounded, rate-limited, resume-safe) with a gateway fallback.
- Merge: one `mergeMicTimeline` rule (chronological, cross-mic duplicates keep the louder) shared by the transcript record and the live note. The live note opens one tap per member and orders by the capture clock.
- Lifecycle: group-aware start/supersede (siblings are never superseded; mic hot-swap), a start-group echo, and the ConsultationModule wiring fix.
- SDKs: `createCaptureGroup`, `sendClock`, `startGroup` and the browser parity.

Reviews (correctness, security): 1 blocker, 3 majors and the minors were fixed (the sibling supersede on a single-id grouped start; bridge level/wall/capture fields; resume clock marks; tenant labels and the ungrouped role in the record).

Accepted residual (owner decision pending): a same-tenant caller can still tell an existing capture group id from an unknown one (400 vs 201). The ids are random UUIDv7. Closing it fully needs owner-scoped group keys.

Follow-ups:
- ~~Bridge live `level_dbfs` for ungrouped captions.~~ Done 2026-11-01 (see Change History).
- ~~A stop on never-streamed members waits for the full final-transcript timeout.~~ Done 2026-11-01 in code, but it only takes effect once the stop's finalize reaches STT; see the next item.
- **Open (found 2026-11-01): the lifecycle never delivers its STT controls.** `ConsultationLifecycleService`'s `audioBridge` and `effectiveSettings` constructor parameters are `@Optional()` with a `Pick<…>` type and no `@Inject(...)`, so their emitted design type is `Object` and Nest injects `undefined` (`dist/.../consultation-lifecycle.service.js` `design:paramtypes`). In the running API, `stop`/`pause`/resume write no `finalize`/`pause`/`resume` to `stt:control:*`, and the tenant `consultation.stop.finalTranscriptTimeoutSeconds` / `stt.captureGroup.maxMicrophones` values are ignored (defaults apply). This has been the case since TASK-1045. Fixing it (add `@Inject(StreamingAudioBridgeService)` / `@Inject(EffectiveSettingsService)`) makes a server-side stop really finalize sessions that streamed and a pause really pause STT. That is the documented contract, but it is a behaviour change, so it needs an owner go-ahead.
- A member named by id only has no wall time until its binding is read.

**Gate ③ evidence (2026-11-01, pushed: origin/dev-2.3 = ea7cc3c37):**
- Unit: applications 22,728 passed; api 5,758; vox 3,599; vox-node 976; domains 2,248; types 297. Python `stt:test` 4,520 passed. Typecheck (api, applications, types, vox-node, vox, admin-console) clean; `sdk-node:check:exports` clean; artifacts regenerated with `api:openapi:check`, `api:portal:check` and `gen:admin:check` green.
- Integration: tag upsert concurrency + notification inbox, 4/4.
- e2e (test gateway 8968 + test STT 8961, `RESET_DB=false`): 1,626 passed, 3 failed, 63 skipped. All 3 failures are environment gaps with no harness/text worker: `task-933` (already recorded in TASK-1112), plus `workflow-run-live-audio-cross-tenant` and `agentic-policy` C, which both get 503 GATEWAY.DOWNSTREAM_UNAVAILABLE. Capture-group specs 22/22.
- Known flake to follow up: the first e2e run after a test-gateway restart fails with "Invalid or expired service-account token", then passes when rerun. The gateway likely reports healthy before service-account verification is ready.

## Change History
- 2026-10-26 — Drafted from ALaaS coverage assessment G-01 (planning only; no code).
- 2026-10-31 — Owner ruled on all ODs (see Owner Decisions). Owner approved the five-ticket program plan: Phase A re-verification, Phase B detailed plans with a second approval gate, waves 1104+1103+1101 → 1100 → 1105, merges into `dev-2.3`, pushes to `origin`. Implementation not yet approved.
- 2026-10-31 — Phase B plan refresh: citations re-verified against `dev-2.3` (HEAD `056723b92` at scout time; docs-only commits since), design deltas from OD-1..OD-7, layer order, TDD list, test-impact map, lane plan (L1..L8, waves W1..W5), stage-3 gates. Status stays Pending; implementation awaits the second approval gate.
- 2026-11-01 — Owner approved the Phase B plan and the W0–W5 wave order (`~/agent-hub/work/hope-v2/plans/alaas-gap-program-1100-1115.md`). Implementation approved.
- 2026-11-01 — Implemented, reviewed and pushed to origin/dev-2.3 (ea7cc3c37). Awaiting owner closure.
- 2026-11-01 — Follow-ups 1 and 2 (`32aaec251` and the follow-up commit). (1) The bridge now projects `levelDbfs` on every final that STT reported a level for, ungrouped captions included. Partials and level-less finals are unchanged. Gateway and both SDKs already passed it through; tests now cover that. (2) The gateway writes `stream-session-audio:<id>` at a session's first audio frame. `clear` leaves it in place and it expires after 24 h. `stop` passes `awaitFinal` a `settledWithoutFinal` predicate: a session with no audio marker that STT no longer reports `active` counts as settled. A session that streamed is still awaited. Unit RED→GREEN in applications (transcript-record, lifecycle) and api (binding, gateway). Live check on this worktree's gateway (port 8978, test STT 8961) with the finalize delivered by hand: a two-member never-streamed group stop returned `complete` in 2.65 s. The old gateway on 8968 returned `pending` at 30.05 s. Capture-group e2e specs: 22/22 on 8978. Found during this check: the lifecycle's STT controls are never injected (see Follow-ups), so the early stop needs that fix to take effect in production.

