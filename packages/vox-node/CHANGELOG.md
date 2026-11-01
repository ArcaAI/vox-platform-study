# @arcaai/vox-node — Changelog

## 5.2.0

### Minor Changes

- 95d9fb4: Multi-mic capture groups (TASK-1100): `hope.stt.createCaptureGroup(consultationId, [{ micId, speakerRole }])` opens one unmixed session per microphone under one `captureGroupId`; `ConsultationHandle#startGroup(sessionIds)` binds them with `POST :id/start { sessionIds }`; `RealtimeSttSocket#sendClock(captureMs?)` plus the opt-in `captureClock` option send the shared capture-clock frame; `setMetadata({ speaker_role })` is validated against `SpeakerRole` (TypeError). Transcripts carry `speakerRole`, `micId`, `captureGroupId`, `wallStartMs`, `wallEndMs`, `levelDbfs` when present. New exported types `CaptureGroup`, `CaptureGroupMemberInput` (barrel export pending).
- 019ef08: Manual summary trigger (TASK-1101): `handle.summaryTrigger` (`{ mode, source }` or `null`), `handle.transcriptReady` and `handle.isAwaitingSummaryRequest()` (STOPPED + IDLE + `TRANSCRIPT_READY`: call `generateSummary()` to start the note; `generateSummary()` itself is unchanged). `generateSummary` while capture is live in `manual` mode is a 409 `CONSULTATION_NOT_STOPPED`; test it with `isConsultationNotStoppedError(e)` (a `ConflictError`). New exports `TRANSCRIPT_READY_REASON`, `isTranscriptReadyForNote`, `CONSULTATION_NOT_STOPPED_CODE`; `isNoteReady` stays false for `TRANSCRIPT_READY`.
- 2f0a1d2: Tiered personalization (TASK-1102): the document template and the writing style of a note are chosen per consultation by one tier chain (doctor, department, tenant, default), and a department has its own workflow set.

  `@arcaai/vox-node`: `consultations.open` takes `documentTemplateSlug`; `handle.generateSummary({ documentTemplateSlug })` sets (string), clears (`null`) or keeps (absent) the sticky choice; `handle.documentTemplate()`, `.selectableDocumentTemplates()` and `.writingStyle()` read the resolution; `consultations.listWorkflows({ departmentId })` returns each workflow with `tier` and `isDefault`; the new `hope.documentTemplates` resource has `listSelectable()` and `preferences.list/get/set/clear` (a service account must name `clinicianUserId`: `ClinicianRequiredError`). `isPersonalizationError(e, code?)` narrows the new 400/403/409 codes. `GenerateSummaryRequest.template` and `dnaStyleId` are deprecated and ignored.

  `@arcaai/vox`: `session.open` and `generateSummaryAsync` take `documentTemplateSlug`; new hooks `useDocumentTemplateResolution`, `useWritingStyleProvenance` and `useDocumentTemplatePreferences`; `useSelectableConsultationWorkflows({ departmentId })` exposes `tier`, `isDefault` and `defaultWorkflow`.

  `@arcaai/types`: `TierResolvedFrom`, `TierResolvedVia`, `PersonalizationErrorCode` (+ `PERSONALIZATION_ERROR_CODES`), `ResolvedConsultationTemplateView`, `WritingStyleProvenance` and the selectable-template and binding shapes.

  `@arcaai/vox`: `isPersonalizationError(e, code?)` reads the gateway code from `error.context.code` (`error.code` is the status bucket). `@arcaai/vox-node`: `isPersonalizationError` also recognises the local `ClinicianRequiredError`. `SelectableConsultationWorkflow.isTenantDefault` is `@deprecated` (use `isDefault`). DNA report and ingest types gain an optional `departmentId`.

  Gateway behaviour changes:

  - `POST consultations/open` has new 400s: `DEPARTMENT_NOT_ASSIGNED`, `DEPARTMENT_REQUIRED`, `WORKFLOW_NOT_IN_DEPARTMENT`, `TEMPLATE_NOT_SELECTABLE`.
  - `PATCH consultations/:id` answers 409 `DEPARTMENT_FIXED_AT_OPEN` (and the department-change 400s): the department is fixed at open.
  - Synchronous text generation now applies the tier writing style without a style id.
  - Deprecated and ignored: `dnaStyleId` / `dna_writing_style_id` (summary, pre-summary, sync text), the legacy `template`, `isTenantDefault` on the workflow picker, and `Department.dnaWritingStylePromptId` (also on `DepartmentResponse`). See `docs/operations/deprecation-register.md` section TASK-1102.
  - `GET consultations/workflows` now admits service accounts holding `svc:consultation:session:write`.
  - New response fields: `scopeOverrides`, `departmentId` on DNA reports, `matchedDepartmentId`.

- bb1f126: Consultation list, patient history, note versions and EMR sync (TASK-1103).

  `hope.consultations.list(options)` returns one offset page (`{ data, count, page, limit }`, rows carry `noteSync`), `iterate(options)` walks every page, `patientHistory(patientId, options)` / `iteratePatientHistory` read a patient's history for one clinician. Filters: `from`, `to`, `departmentId`, `status` (repeated), `processing`, `visitType`, `q`, `patientId`, `sort`, `page`, `limit` (at most 100). A service-account client must name `clinicianUserId` (`ClinicianRequiredError` locally). `contextVersions(id, itemId)` and `contextVersion(id, itemId, n)` read context-item versions.

  `hope.consultations.summaries.versions(id, noteId)`, `version(id, noteId, n)` and `diff(id, noteId, from, to)` read a note's revisions; every version carries `externalSync[]`. `setExternalSync(id, noteId, versionNumber, { target, status, syncedAt, externalRef? })` records whether a version reached an EMR. New types: `ConsultationListItem`, `PaginatedConsultations`, `ListConsultationsQuery`, `PatientHistoryQuery`, `ContextItemVersionResponse`, `VersionDiffResponse`, `ExternalSyncEntry`, `SetExternalSyncRequest`, `ExternalSyncResponse`.

  Requires the gateway routes of TASK-1103.

- 13cf539: Clinician notification inbox (TASK-1104).

  `@arcaai/vox-node`: new `hope.notifications` resource. `list(options)` returns one cursor page, `iterate(options)` is an async generator over every page, `unreadCount()` returns a number, `markRead(id, { read? })`, `markAllRead({ before?, category?, consultationId? })` returns how many rows changed. `subscribe([userId], handlers)` streams one clinician's frames (default `me`, bearer only) and `subscribeTenant(handlers)` streams the whole working tenant (service account only). Both streams are handler subscriptions with a required `onError`, ids and counters only, no replay (reload with `list({ since })` after a reconnect). A service-account client must name `clinicianUserId` on every owner-scoped call (`ClinicianRequiredError`). `ContextKindDeclaration.patientDisplay` types the new context-schema marker that lets a notification carry `patient.displayName`.

  `@arcaai/vox`: new `useNotifications({ userId, read?, category?, consultationId?, limit?, live? })` returning `{ items, unread, hasMore, isLoading, error, streamStatus, refresh, loadMore, markRead, markAllRead }`, with live updates over the per-user stream (ticket scope `user_notifications:<userId>`) and cleanup on unmount. New `NOTIFICATION_ENDPOINTS` and `userNotificationsScopeFor`.

  Requires the gateway routes under `notifications` (TASK-1104).

- 9aa2ab9: Exclusive capture lock and stop is final (TASK-1105): `ConsultationHandle#start({ takeover: true })` takes the capture over from another live session; a start refused by the lock throws `CaptureHeldError` (409 `CONSULTATION_CAPTURE_HELD`, `error.holder` = `{ heldSince, leaseExpiresAt, credentialClass, heldByCaller, status }`) and a start on a stopped consultation throws `StopFinalError` (409 `CONSULTATION_STOP_FINAL`); both extend `ConflictError`. The handle exposes `captureHeld` and `capture`, follows `capture_taken_over` / `capture_released` lifecycle events, emits `capture-taken-over` and `capture-released`, and `applyLifecycleEvent(event)` folds an event you read elsewhere.

  The 4409 `CAPTURE_TAKEN_OVER` socket close is surfaced and never auto-resumed: `RealtimeSttSocket`'s `close` event carries `takenOver`, and the handle sets `captureTakenOver` and emits `capture-socket-taken-over`.

### Patch Changes

- 9b8f6b5: `generateSummary({ outputLanguage })` no longer sends `outputLanguage`. The gateway never accepted the field: `@arcaai/vox-node` got a 400 from `POST consultations/:id/summary/async`, and `@arcaai/vox` sent it inside `options`, where it was ignored. The note is written in the tenant's configured output language (TASK-1001). The option stays in the types, marked `@deprecated`, so existing callers still compile. `summaries.generateAsync` also strips it from a raw request.

## 5.1.0

### Minor Changes

- TASK-1071 — SDK observability. Both SDKs instrument against the optional `@opentelemetry/api` peer
  (no-op without a host SDK): logical `hope.<resource>.<op>` spans parenting `{METHOD} {urlTemplate}`
  HTTP spans, W3C `traceparent` propagation, a UUIDv7 `X-Request-Id` per call reused across retries,
  and the gateway-echoed request id on every error. vox-node gains `logger` (silent by default,
  `HOPE_LOG` opt-in), `hooks` (`onRequest`/`onResponse`/`onRetry`/`onError`) and `instrumentHttp`, and
  redacts `HopeAPIError.message`/`problems`. vox gains an injectable `logger`; its OTLP log transport
  now ships to the gateway ingest `POST /api/v1/telemetry/v1/logs` with allow-listed attributes and a
  `sampleRatio` (errors always shipped). Behaviour change: `installGlobalCapture` no longer captures
  window errors by default (opt in). Deprecated: Highlight.io, Microsoft Clarity and direct-Loki
  transports.

## 5.0.1

### Patch Changes

- TASK-1059 — two `ConsultationHandle` fixes found by the TASK-1058 end-to-end run.

  - The lifecycle event stream's 15 s heartbeat frame (`{"type":"heartbeat"}`) and any frame without a `seq` are no longer dispatched as lifecycle events. They only keep the connection alive; they used to blank `processingReason` on the handle and on `status` listeners, which dropped a guardrail hold.
  - `sendAttachment`: when the presigned upload URL cannot be reached (a network failure on the PUT, after its retries), the file is sent through the gateway's multipart `…/attachments/:attachmentId/content` route instead. An HTTP refusal from object storage (4xx or 5xx) still fails the upload and does not fall back.

## 5.0.0

### Major Changes

- 020628b: TASK-1039 — one run handle, one protocol (run protocol v2, TASK-1038).

  **`@arcaai/vox-node`**

  - **Breaking:** `hope.workflows.run(slug, input, options?)` and `hope.agents.run(slug, input, options?)` now start a run and return a `RunHandle<TOutput>`. `input` is the workflow's input object itself (an agent's flat `{ text, context?, variables? }`), no longer wrapped in `{ input }`. The pre-5.0 `run()` (the bare 202 body) is now `start()`.
  - `RunHandle`: `runId`, `kind`, `slug`, `joined`, `text({ field?, nodeId? })`, `events({ after?, autoResume? })` (typed protocol-v2 events, resume by `seq`, honours `run.resync`, never infers loss from a `seq` gap), `result()` (inline or a signed ref whose sha256 is checked; `null` when nothing was delivered; `RunFailedError` when the run did not complete), `wait({ poll?, intervalMs? })` → `RunOutcome`, idempotent `cancel()`, `status`, `lastSeq`, `outcome`. Breaking out of a loop, aborting or losing the connection never cancels a run.
  - `hope.workflows.attach(slug, runId)` / `hope.agents.attach(slug, runId)` pick a run up by id without a request.
  - Every start sends an `Idempotency-Key` (`options.idempotencyKey`, else a fresh UUIDv7); the same key joins the run in flight (`joined === true`).
  - A normaliser maps the legacy workflow frame shapes onto protocol-v2 events for one release.
  - `start()`, `runAndWait()`, `runAndStream()`, `streamRun()` and `waitForRun()` stay in 5.x, marked `@deprecated` where `RunHandle` supersedes them.

  **`@arcaai/vox`**

  - `useRun({ workflow | agent })` → `{ start, text, events, result, status, runId, lastSeq, cancel, error }`: Idempotency-Key on every start, protocol v2 over a run-scoped ticket (workflow) or a header-authenticated fetch stream (agent), resume on drop and on mount, `run.resync`, result via the result route. Exported from `@arcaai/vox/core`.
  - `useRunAudio` (from `@arcaai/vox/plugins`) composes `useArcaAudio` + `useRun`: microphone and STT session first, run second.
  - `useConsultationJob` mints the `consultation_job:<jobId>` ticket scope and reads the full-status named frames.
  - `useWorkflowRun` is `@deprecated` for single runs. `AgenticClient.requestRaw` returns an unparsed `Response`. `AgentCompiledConfig.resolvedPrompt` carries prompt `variables` declarations.

- e24c335: TASK-1045 — consultation lifecycle simplification: one consultation handle, seven statuses, one processing marker. A major: the exported `ConsultationStatus` type changes meaning. If the same release also carries another major, this entry adds no extra bump (the fixed group moves together).

  **The lifecycle vocabulary (`@arcaai/types`, re-exported by both SDKs)**

  - `@arcaai/types` `ConsultationStatus` is now seven values: `OPEN`, `RECORDING`, `PAUSED`, `STOPPED`, `APPROVED`, `CLOSED_COMPLETE`, `CLOSED_INCOMPLETE`. The twelve-value status (`PRIMED`, `DRAINING`, `DRAFT_PENDING_SENSORS`, `PENDING_REVIEW`, `SIGNED`, `TIMED_OUT`, `REOPENED`, `CLOSED`) is `LegacyConsultationStatus`; the SDKs keep their own twelve-value `ConsultationStatus` marked `@deprecated` for one release.
  - Background work is a second field, `processing`: `IDLE`, `FINALIZING_TRANSCRIPT`, `SUMMARIZING`, `PROCESSING_ATTACHMENT`, `AWAITING_REVIEW`, `FAILED` (with `processingReason`). "Is the note ready" is not a status of its own: a written note is `status === 'STOPPED'` with `processing === 'IDLE'` and `processingReason === 'NOTE_READY'`; `AWAITING_REVIEW` means a written note a human must look at (coverage gaps, escalation). Use `isNoteReady(state)` (exported by `@arcaai/types` and both SDKs) rather than comparing fields.
  - A closed consultation carries `closedReason` (`AUTO`, `MANUAL`, `APPROVED`) and `closedAt`; the response also carries `lastActivityAt`, `autoCloseAt`, `reopenCount`, `reopenAllowed`, `currentEncounterSeq`, `encounters` and `approval`.
  - `LifecycleEvent` (`opened`, `encounter_appended`, `started`, `paused`, `stopped`, `transcript_final`, `processing_changed`, `approved`, `closed`, `reopened`) is the frame of `GET consultations/:id/events`, which always speaks the seven-value vocabulary.

  - Inline citation labels in a generated note (`[S7 E1]`, `[A2]`) stay in HOPE's note; `stripCitationLabels(text)` and `citationLabelsOf(text)` (all three packages) give the EMR / export text and the chip labels.

  **`@arcaai/vox-node`**

  - `hope.consultations.open(request)` now resolves a `ConsultationHandle` (also exported); `hope.consultations.attach(id)` builds one for a consultation you did not open. The handle carries the open response's fields and tracks `status`, `processing` and `version` as commands and events arrive. Verbs: `start`, `pause`, `stop`, `generateSummary({ sectionKeys, outputLanguage, wait })`, `sendAttachment`, `sendFeedback` (+ `feedbackReasonCodes`), `approve`, `close`, `reopen`, `history` (+ `historyAll`), `recap`, `on('transcript' | 'status' | 'capture-state' | 'error')` and `dispose()`. `approve` / `close` / `reopen` send `If-Match` from the handle's own version unless `ifMatch` is passed.
  - `handle.reopen({ reason, clinicianUserId })`: a service-account caller may name the clinician the reopen is for (otherwise the consultation's own clinician), as `approve` and `close` already allow.
  - Callers that run their own STT session bind it with `handle.startCapture(sttSessionId)` (no SDK socket); `handle.refresh()` re-reads the consultation and updates `status`, `processing` and `version`; `hope.consultations.feedbackReasonCodes()` reads the tenant's reason codes with no consultation open.
  - `start` opens the STT session, binds it and connects the socket; call it again after `pause` to resume. `stop` waits for the final transcript by default (`waitForFinal`). `sendAttachment` uploads direct to storage with retries and resolves once the gateway has processed it; it throws `AttachmentUploadError` / `AttachmentFailedError`.
  - Every call the handle makes sends `X-Hope-Lifecycle: 2` (`LIFECYCLE_HEADER`, `withLifecycleHeader`). Without that header the gateway projects `status` onto the old twelve values for one release.
  - `@deprecated` in favour of the handle: `consultations.recording.{start,stop}` (use `start` / `pause` / `stop`), `consultations.waitForFinalNote` (use `stop` plus `generateSummary({ wait: true })`, or the `status` events), and the `(id, request, { ifMatch })` signature of `consultations.close` (use `handle.close()`).

  **`@arcaai/vox`**

  - New `useConsultation()` (from `@arcaai/vox` and `@arcaai/vox/core`): one hook over `useArcaSession`, `useArcaAudio` and `useArcaSummary` returning `status`, `processing`, `isCapturing`, `segments` and the verbs `start`, `pause`, `stop`, `generateSummary({ sectionKeys })`, `sendAttachment`, `sendFeedback`, `approve`, `close`, `reopen`, `history`, `recap`. Every command carries `X-Hope-Lifecycle: 2`.
  - `audio.start` / `audio.stop` and the per-summary approve are `@deprecated` in favour of `useConsultation`; the per-summary approve now approves the whole consultation.
  - New `ConsultationLifecycleStatus` / `ConsultationProcessingState` types and `toLifecycleState`, which splits an older status into `{ status, processing }`. The twelve-value `ConsultationStatus` is `@deprecated` and is removed in the release after 5.0.

### Minor Changes

- 020628b: TASK-1042 — live audio into a standalone workflow run.

  - `@arcaai/vox-node`: `hope.workflows.runWithAudio(...)` opens a workflow-bound STT session (`CreateStreamSessionRequest.workflowSlug`), starts the run with `input.<audioField>.sttSessionId`, streams the audio, and finalizes the session (an already-ended session's 404 is tolerated). Ending the audio never cancels the run.
  - `@arcaai/vox`: `useRunAudio({ workflow, audioField? })` runs standalone when no consultation is open; `audio.start({ workflowSlug })` passes the workflow to the STT session create; `RunAudioFieldError` is exported from `@arcaai/vox/plugins`.

## 4.1.0

### Minor Changes

- 32e064e: TASK-1020 — consultation visit lifecycle: a single visit and a same-day return visit are two chained consultations, and the SDKs now say so.

  **`@arcaai/vox-node`**

  - `consultations.open` responses are typed and gain `status` (the 12-value `ConsultationStatus`, now exported), `visitType` (`'new-visit' | 'revisit'`), `externalRef` (`string | null`), `parentConsultationId` (`string | null`) and `recordable` (`boolean`). With an `externalRef` (the schema's marked encounter/event id) the same ref returns the same consultation and a new ref creates a new one; a `revisit` open with no parent gets a server-derived same-day parent; a signed or closed consultation is returned with `recordable: false` — do not call `recording.start` on it, open a return visit with a new `externalRef` instead.
  - **Behaviour change (documented defect fix):** every HTTP 409 used to throw `QuotaExceededError`. A 409 is now a new exported `ConflictError` that carries the server's `code` (`CONSULTATION_NOT_RECORDABLE`, `CONSULTATION_TRANSITION_ILLEGAL`, `EXTERNAL_REF_CONFLICT`, `STT_SESSION_NOT_ACTIVE`), and `QuotaExceededError` extends `ConflictError` and is thrown only for `DOMAIN.QUOTA_EXCEEDED`. `instanceof QuotaExceededError` keeps working for real quota errors; code that used it as a catch-all for 409s should catch `ConflictError` (or match `status === 409` and `code`).
  - New `consultations.waitForFinalNote(id, { since, timeoutMs = 180000, pollIntervalMs = 5000, signal })`: resolves with the latest summary only once it is newer than `since` and the consultation is note-ready, so a stale note from an earlier recording is never returned. Rejects with the new `FinalNoteUnavailableError` (closed `CLOSED_INCOMPLETE` with no fresh note) or `FinalNoteTimeoutError`.
  - New `consultations.chain(id)` (`GET consultations/:id/chain`).
  - Docs corrected: visit type and encounter id travel as schema-marked context fields (there is no separate request field), `recording.stop` moves the consultation to `DRAINING` rather than reverting it, and an STT `finalize` ends the session.

  **`@arcaai/vox`**

  - `ConsultationStatus` is now the real 12 Prisma values (`OPEN`, `PRIMED`, `RECORDING`, `DRAINING`, `DRAFT_PENDING_SENSORS`, `PENDING_REVIEW`, `SIGNED`, `TIMED_OUT`, `REOPENED`, `CLOSED_COMPLETE`, `CLOSED_INCOMPLETE`, `CLOSED`). The invented `TRANSCRIBING`, `SUMMARIZING`, `REVIEW` and `CANCELLED` and the lower-case `active`/`completed`/`cancelled` are removed from the union; `normalizeConsultationStatus` still accepts the three legacy strings (`LegacyConsultationStatus`) and maps them. `CONSULTATION_STATUS_ORDER` follows the real lifecycle.
  - `OpenSessionInput` gains `parentConsultationId`, `context` and `metadata`. `Consultation` gains `parentConsultationId`, `visitType`, `externalRef` and `recordable`, and the `useArcaSession()` consultation now keeps `isNew`, `version`, `language`, `parentConsultationId`, `status`, `visitType`, `recordable` and `externalRef`.
  - `isRevisit` reads `visitType`, then the top-level `parentConsultationId`, before the legacy `metadata` marker.
  - `close()` / `reopen()` doc comments corrected: close ends at `CLOSED_COMPLETE` / `CLOSED_INCOMPLETE`, reopen at `REOPENED`.

## 4.0.1

### Patch Changes

- 461cab7: TASK-1012 — legacy residue sweep (agent/workflow architecture only). Fixes two live bugs and stops sending inputs the gateway refuses; dead exports are marked `@deprecated` and are removed in 5.0.0. No export is removed in this release.

  **Fixed**

  - `@arcaai/vox`: `generateSummary()` / `generatePreSummary()` (on `useArca().summary` and `useArcaSummary()`) and `KnowledgePipeline.triggerSummarization()` 404'd in 4.0.0 — they POSTed the synchronous `/consultations/:id/summary` and `/summary/pre-summary` routes that TASK-1006 removed. They now start the async job (`POST …/summary/async`, `…/summary/pre-summary/async`), poll `GET /consultations/jobs/:jobId` until it completes, and resolve the persisted note from `…/summary/latest` / `…/summary/pre-summary/latest`. Same signatures, same resolved `SummaryResponse` / text. A `FAILED` / `CANCELLED` job rejects with the job's error, and a job that has not finished within 5 minutes rejects too.
  - `@arcaai/vox`: every summary generate method (`useArca()` and `useArcaSummary()`, sync-shaped and `*Async`) now sends ONLY the fields its route's DTO declares — the gateway's ValidationPipe is `forbidNonWhitelisted`, so any other key was a 400. Summary (`GenerateSummaryRequest`): `transcription`, `dnaStyleId`, `template`, `includeNER`, `contextItemIds`, `options`, `idempotencyKey`, with the deprecated `transcript` → `transcription` and `promptTemplateId` → `template` mapped. Pre-summary (`GeneratePreSummaryRequest`): `dnaStyleId`, `caseNoteIds`, `options`, `idempotencyKey` only. Everything else — `departmentId` on both (the gateway reads the department from the consultation; `options.departmentId` was never read), and `transcript`/`transcription`/`promptTemplateId`/`template`/`includeNER` on pre-summary — is dropped with a one-time `console.warn` naming the key. `triggerSummarization` no longer sends the unknown `type` field.
  - `@arcaai/stt`: `StreamingBackendSTTProvider` no longer forwards a caller-supplied `pipelineId` on the streaming session create (the gateway answers 400 for it). The option stays typed and `@deprecated`, is ignored with one console warning per process, and `getPipelineId()` now always returns `null`.
  - `@arcaai/vox`: removed the dead `remoteConfig.pipelineId` → `resolvedConfig.stt.transcriptionPipelineId` injection (`AgenticProvider`, on mount and on a same-tab user switch) and the `remoteConfig.agentSlug` read in `useArcaAudio().startFromPreferences()` — the gateway has not sent `remoteConfig` since TASK-1006. The ASR agent is the gateway's choice unless you pass `agentSlug`.

  **Deprecated (removed in 5.0.0)**

  - `@arcaai/vox`: `SUMMARY_ENDPOINTS.GENERATE` / `SUMMARY_ENDPOINTS.PRE_SUMMARY` (no such POST routes), `NLP_ENDPOINTS` (no `/nlp/*` routes); the browser model registry — `ModelRegistry` (still used internally for the tenant config), `DEFAULT_STT_MODELS`, `DEFAULT_VAD_MODELS`, `DEFAULT_MODELS`, `DEFAULT_AVAILABLE_STT_MODELS`, `AvailableSttModel`, `SttTask`, `SelectedModels`, `ModelRegistryState`, `ModelRegistryActions`, `ModelLoadingStates`, `ModelLoadProgress`, `ModelLoadStatus`, `ModelLoadOptions`, `ModelRegistryConfig`, `ModelDefinition`, `AgenticConfig.models`, `useArcaConfig().models` / `.selectModel` / `.selectSttTask`; `RemoteConfigResponse` and `UserPreferences.remoteConfig`; `resolvedConfig.stt.transcriptionPipelineId` (never populated now); the legacy `TenantAudioConfig` browser-model fields (`defaultSttModel`, `vadSensitivity`, `localAsrModels`, `localVadModels`, `localNoiseSuppressionModels`), `LocalAsrModelInfo` / `LocalVadModelInfo` / `LocalNoiseSuppressionModelInfo` and their `TENANT_CONFIG_KEYS` entries.
  - `@arcaai/stt`: `StreamingRemoteProviderConfig.pipelineId`, `STTStreamingTransport.pipelineId`, `StreamingBackendSTTProvider.getPipelineId()`.
  - `@arcaai/vox-node`: `HopeStreamError` (nothing throws it since `hope.summarization.*` was removed).

  **Docs**

  - `@arcaai/vox`: deleted `docs/Compat-API-Reference.md` and `docs/Batch-Transcription-Reference.md` (they documented the removed compat entry and the removed `pipelineId` contract); `docs/API-Reference.md` and the README mark what 4.0.0 removed and use `agentSlug` throughout. `@arcaai/room` / `@arcaai/stt`: READMEs no longer link to the deleted `@arcaai/vad` / `@arcaai/noise-filter` / `@arcaai/med-ner`. `@arcaai/vox-node`: 48 admin areas (not 49), stale `summarization.ts` / `text-compat` references removed; the unexported, empty `PREFIX_EXEMPT_PATHS` set is gone (every path gets `api/v1`, as before).

## 4.0.0

### Major Changes

- 9fc7adc: TASK-1004 — spoken-language selection end to end, and outright removal of the v1-compat surface (zero production traffic; OD-1/D-8).

  **Breaking**

  - `@arcaai/vox`: removed the `./compat` entry point (`ArcaCompatProvider`, `useArcaSessionManager`, `useAudioCapture`, `useArcaSpeechToText`, `useText`, `useArcaBatchTranscription`, `useArcaSttProvider`, the v1 type surface, `mapV1ConfigToAgenticConfig`) and its `package.json#exports["./compat"]` entry. `StreamingSessionManager.setCompatSwitchEnabled()` and `useArcaAudio().switchProvider(target, { useCompatEndpoint })` are gone — `switchProvider` is natively bidirectional and needs neither.
  - `@arcaai/vox-node`: removed `hope.summarization.*` (the stateless, v1-compat pre-summary/summary surface — `preSummary`/`preSummaryStream`/`summary`/`summaryStream`, their request/response/stream-event types, and the `api/smr/api/v1/*` prefix exemptions). Use `hope.consultations.summaries.*` (consultation-bound) instead, or `hope.agents.invoke()` against a `TEXT_GENERATION` agent for a one-shot call with no consultation.

  **Added**

  - `LanguageModeId` (a widened catalog id, e.g. `'en'` / `'ml-en'` / `'auto'`) and `LanguageResolution` (the resolution receipt: `requestedMode`, `source`, `appliedMode`, `engine`, `provider`, `params`, `degraded`, `reason`), exported from both packages.
  - `@arcaai/vox-node`: `consultations.updateLanguage(consultationId, { languageMode }, { ifMatch? })` — change a consultation's declared spoken-language mode after open (OCC `PATCH`; omits `ifMatch` and it reads the consultation first to build one). `stt.createStreamSession()`'s response, the STT `status`/`ready` socket frames, and `agents.transcribe()`'s job handle/status now carry `languageResolution`. `agents.transcribe()` also gains `languageMode` on both source shapes, and now correctly forwards `consultationId` on the JSON (`{ mediaId }`) route — previously silently dropped.
  - `@arcaai/vox`: `session.open()` accepts `languageMode` alongside `language`; `stt.createStreamSession()`'s response and the WS `status`/`ready` frames carry `languageResolution`. Corrected the stale TSDoc on `OpenSessionInput.language` — it is the SPOKEN language, not the note's language (TASK-1001 OD-12).

- TASK-1006 — R4: the browser never runs a model (TASK-865 completed). Removes every remaining client-side inference path and pre-agent pipeline selector across the SDK family.

  **Breaking**

  - `@arcaai/vox-node`: removed `consultations.summaries.generate()` and `.generatePreSummary()` (the synchronous generation routes) along with `SYNC_GENERATION_TIMEOUT_MS` and `GenerateSummaryOptions` — use `generateAsync()`/`generatePreSummaryAsync()` + `hope.jobs.waitFor()`. Removed `CreateStreamSessionRequest.pipelineId` (the deprecated request-side ASR selector) — selection is `agentSlug` only, same rule TASK-865 already applied browser-side. Response fields that echo which ASR pipeline served a session (`StreamSessionResponse.pipelineId`, per-utterance transcript provenance) are unaffected — those report server state, not a client selector.
  - `@arcaai/vox`: removed `usePipelines`, `useArcaPipelines`, `useSttProviderToggle`, `useLocalVoiceEmbedding`, every client-AI hook re-export from `./plugins`, and the whole `./plugins/med-ner` entry point. `audio.start()` no longer accepts `pipelineId` or `clientInference` — ASR selection is `agentSlug` only. See `@arcaai/vox`'s own CHANGELOG entry for the full list.
  - The `@arcaai/vad`, `@arcaai/noise-filter`, and `@arcaai/med-ner` packages are deleted outright and removed from the Changesets `fixed` version group.
  - `@arcaai/vox-node` `hope.admin.*` (generated): the `audioPipeline` and `tenantSttConfig` areas are removed with their gateway routes (`admin/audio/pipelines/**`, `admin/stt-config/**`), and `hope.admin.tenant.resync()` (`POST admin/tenants/:id/pipelines/resync`) is gone. ASR is configured on agents (`hope.admin.agent.*`) and BYO credentials on provider connections. `hope.admin.*` is now 48 areas.

  **Added**

  - `@arcaai/vox-node`: the published `index.d.ts` is self-contained. Through 3.6.0 it still said `import { GoverningRunSummary } from '@arcaai/types'` — a package vox-node's manifest does not depend on — so a consumer's compiler saw `any` for `GoverningRunSummary`, `OpenRefusalCode` and the `ApiKeyScopePreset*` types (or a missing-module error without `skipLibCheck`). The declarations are now inlined like the runtime values already were.
  - `@arcaai/vox-node`: `hope.admin.modelResidency.catalogue()` — the catalogue-first residency view (every self-hosted model grouped by the service that runs it, loaded or not, with its consumers, keep policy and allowed actions; TASK-1005).

## Unreleased

### Minor Changes

- The live note flags a paragraph repeated across sections, says when the model is repeating itself, and `recording.start` refuses a closed STT session. Adds the `duplicate` section annotation kind (with `duplicateOf` / `duplicateOfTitle`), the `repetition_pressure` degrade code, a 409 `STT_SESSION_NOT_ACTIVE` on `recording.start`, and a clarified contract: a consultation's `language` is its SOURCE language and never the language of the note (HOPE TASK-1001).
- `StreamSessionResponse` gains `agentSource?: 'explicit' | 'workflow' | 'department' | 'tenant'`, naming which rule picked the session's ASR agent. When `agentSlug` is omitted from `createStreamSession`, a `consultationId` whose governing workflow names a speech-to-text agent now wins over the tenant admin's assignment (department, then tenant default) — previously the assignment cascade was the only rule. A governing workflow naming an unusable or more than one speech-to-text agent refuses the session with 409 `WORKFLOW_ASR_AGENT_UNAVAILABLE`.

### Details (Unreleased)

- **`SectionAnnotationKind` gains `duplicate`; `SectionAnnotation` gains `duplicateOf` and
  `duplicateOfTitle`.** A `duplicate` annotation marks a span of one section that ANOTHER section
  of the same document already carries: `duplicateOf` is that section's `sectionKey`,
  `duplicateOfTitle` its title as HOPE knows it (prefer the title for display, and fall back to
  the key). `start`/`end` still index THIS section's `content`. It is a flag, never a removal: the
  text is left exactly as written, so render it as something like "Also in Family History" and
  keep the text. It arrives on `section.patch` (`streams.liveSummary`) and on
  `documentSections()` rows. It is dropped when a section is replaced or edited by a clinician,
  because the offsets would be stale.
- **New degrade code `repetition_pressure`** on the live-documentation flush stats
  (`degradeReason` on `LiveDocSessionStatsResponse`, via `hope.admin.harness.listLiveSessions` /
  `getLiveSession`). Unlike every other code, it comes with `flushFailed: false`: the flush
  **succeeded** and the note exists, but the model spent the turn restating what the note already
  said, and HOPE's sentence dedup kept the repeats out. Use `flushFailed`, not `degradeReason`
  alone, to decide whether there is a note.
- **`language` is the consultation's SOURCE language, not the note's.** On `open()` and on the
  consultation responses, `language` is what is spoken and transcribed: `en`, `ml`, `en-IN`, or a
  code-switch mode such as `ml-en` (Malayalam-led, English mixed), which `open()` accepts again.
  It never chooses the language the pre-summary or the note is written in. That comes from the
  tenant's output-language policy, or from the platform default (English) when the tenant has
  none. A caller that sent `language` hoping for a note in that language gets an English note
  unless the tenant admin configures otherwise.
- **`recording.start` can now answer 409 `STT_SESSION_NOT_ACTIVE`.** When the `sessionId` you
  pass names an STT streaming session that is no longer live, the gateway refuses the start
  instead of binding the recording to it. "No longer live" means `closed`, `finalizing`,
  `rejected`, or `unknown` when the STT service does not know the id. Nothing is written, and the
  body carries `code`, `message`, `sttSessionId` and `sttSessionStatus`. It typically means a
  retried `start` whose older request landed after the newer one had already completed. Treat it
  as "this attempt is stale": a start that a newer one has superseded can drop it; a current
  start should create a fresh STT session (`hope.stt.createStreamSession`) and call
  `recording.start` again with that id. A start with no `sessionId`, or with a live one, behaves
  exactly as before.

### Read this before you upgrade

- This SDK maps **every** HTTP 409 to `QuotaExceededError`, and the new refusal is no exception.
  Match on `error.status === 409 && error.code === 'STT_SESSION_NOT_ACTIVE'`, never on the class
  name. _(Superseded in 4.1.0 — TASK-1020: a 409 is now a `ConflictError` carrying its `code`, and
  `QuotaExceededError` is raised only for `DOMAIN.QUOTA_EXCEEDED`. Matching on `status` + `code` still works.)_
- A renderer that switches over `SectionAnnotationKind` exhaustively needs a `duplicate` branch.
  A renderer that ignores unknown kinds keeps working and simply shows no flag.

## 3.6.0

### Minor Changes

- Schema-driven consultation context, aligned end to end. vox-node: typed `open<TContext>`, `consultations.listContext`, `governingRun` on consultation responses, `HopeAPIError.problems`, run status `degraded` + node counts, `WorkflowSchemaDescription.contextSchema` / `reviewNodes`, `OPEN_REFUSAL_CODES` and `API_KEY_SCOPE_PRESETS` re-exported, a new refusal `WORKFLOW_CONTEXT_INCOMPATIBLE` on `open` (400). Browser SDK: `problems` on errors, `governingRun`, `degraded` + counts on `useWorkflowRun`. Codegen: `--check`, `OpenConsultationContext`, `@schemaVersion` / `@contextSchema` / `@reviewNodes` annotations, no ticket numbers in emitted text.

### Details (3.6.0)

- **`consultations.listContext(consultationId)`** — `GET consultations/{id}/context`. Reads back
  every context item written on the consultation, including `kindKey` and
  `contextSchemaVersionId`, which `addContext`'s own response never projected. Scope
  `svc:consultation:session:read`.
- **`open<TContext>(request)` is now generic** on `context`'s shape. A caller that ran
  `vox-codegen --tenant` can pass the generated `OpenConsultationContext` type here and have the
  payload checked at the call site; the default (`Record<string, unknown>`) is unchanged for an
  untyped caller.
- **`ContextItemResponse` now carries `kindKey: string | null` and
  `contextSchemaVersionId: string | null`** (always present, possibly `null`) — the gateway's
  `ContextDtoMapper` did not project either field before this release, so a caller had to
  remember what it sent rather than read it back.
- **`ConsultationGetResponse` gains `language`, `metadata`, `parentConsultationId`, and
  `governingRun`; `ConsultationOpenResponse` gains `governingRun`.** `governingRun` is
  `GoverningRunSummary | null` (re-exported from `@arcaai/types`): the consultation's governing
  workflow run, derived from the persisted `metadata.governingEngine` marker, never a live
  harness call.
- **`HopeAPIError.problems?: string[]`**, lifted in `fromResponse` from the house
  `{ message, code, problems? }` body shape, for every 4xx status. `open()` can now answer 400
  `WORKFLOW_CONTEXT_INCOMPATIBLE` — read this ticket's full refusal-code union as
  `OPEN_REFUSAL_CODES` (`OpenRefusalCode`), re-exported from `@arcaai/types`.
- **`WorkflowSchemaDescription` gains `contextSchema` and `reviewNodes`.** `contextSchema` names
  the schema (and version) a definition's `core.trigger` is bound to, and whether it tracks the
  tenant's pin (`followsLatest`) or is frozen to the published version. `reviewNodes` is every
  `core.humanReview` node in the graph, in graph order — the intended way to discover a review
  node id rather than hardcoding one.
- **`WorkflowRunStatus` gains `degraded: boolean` and four node counts** (`nodeCount`,
  `failedNodeCount`, `degradedNodeCount`, `skippedNodeCount`, each `number | null`). DEGRADED
  stays a per-run FLAG, never a persisted run STATUS — `status` never carries the interpreter's
  own `DEGRADED` word; read `degraded` instead.
- **`API_KEY_SCOPE_PRESETS` / `ApiKeyScopePreset` / `ApiKeyScopePresetKey`** re-exported from
  `@arcaai/types` — the three scope presets (`consultation-app`, `types-codegen`,
  `agents-and-workflows`) the tenant console's create-key dialog offers.
- New example — **`examples/06-realtime-consultation.ts`**: the whole machine-driven consultation
  journey, open through close, including the review gate and the approve/close finish.
- `@arcaai/types` is now a **devDependency** (not a runtime dependency) — the two runtime
  constants it supplies (`OPEN_REFUSAL_CODES`, `API_KEY_SCOPE_PRESETS`) are inlined into the built
  bundle by `tsup`, so the package's **zero-runtime-dependency guarantee is unchanged**;
  `pnpm check:exports` (`attw --pack . && publint`) is the gate that would catch it drifting into
  a real dependency.

### Read this before you upgrade

- `open()`'s new `WORKFLOW_CONTEXT_INCOMPATIBLE` refusal is a NEW way an existing call can fail:
  a consultation whose context does not match what its governing workflow accepts now refuses
  synchronously (400) on the CREATE path, rather than opening ungoverned. Catch it alongside the
  other members of `OPEN_REFUSAL_CODES`.
- `ContextItemResponse.kindKey` / `.contextSchemaVersionId` and `ConsultationGetResponse.governingRun`
  / `ConsultationOpenResponse.governingRun` are additive fields — no existing field changed shape.

## 3.5.0

### Minor Changes

- **The finish half of the consultation plane — `hope.consultations.summaries.approve()` and `hope.consultations.close()` (TASK-972).** The realtime plane (TASK-933) opened `open`/`recording.*`/the live SSE streams to machines, but the sign-off and the close were never wrapped, so a machine integration could run a consultation end to end and then had no way to submit the clinician's reviewed note or finish the session — `close` was always real and OCC-guarded at the gateway (the browser SDK's `useArcaSession().close()` already calls it); only the SDK surface was missing.
  - **`hope.consultations.summaries.approve(consultationId, contextItemId, request, options)`** — `POST consultations/{id}/summary/{contextItemId}/approve`. Signs and locks the summary under optimistic concurrency; `options.ifMatch` is **required** (the route carries `@RequiresIfMatch()` — a 428 otherwise). `request.clinicianUserId` names the clinician the approval is attested for: required for a service-account caller, refused for a non-admin human, 404 for a clinician outside the tenant.
  - **`hope.consultations.close(consultationId, request, options)`** — `POST consultations/{id}/close`, the bookend to `open()`. Legal only from `SIGNED`/`TIMED_OUT` (409 otherwise — `summaries.approve()` must succeed first from `PENDING_REVIEW`). Same required `options.ifMatch` and optional `request.clinicianUserId` shape as `approve()`.
  - Both methods are reachable by **either** machine credential class — an API key or a service account — — neither route refuses a credential class client-side, so no client-side guard is applied.
  - **`options.ifMatch` accepts a version NUMBER or a raw `ETag`.** The gateway accepts only a strong validator (`/^"(0|[1-9][0-9]*)"$/`), and the only version a consumer can read is `ConsultationGetResponse.version` — a number — so `String(c.version)` would send the one form the gateway rejects. Pass `ifMatch: consultation.version` and the SDK quotes it; a raw `"7"` or `W/"7"` passes through untouched.
  - **`ConsultationGetResponse.version` and `ConsultationSummaryResponse.version` are now declared.** The gateway returns both (`ConsultationResponse.version` is documented as "Read this to build the `If-Match` header"), but neither SDK type carried the field — so the one value the new methods require could not be read without a cast.
  - `hope.consultations.summaries.update()` is unchanged — it already reaches both machine classes once the gateway grants the scope; this release adds no client code for it.

## 3.4.0

### Minor Changes

- **`hope.consultations.documentSections(consultationId, documentKey?)`** — the template-shaped note. Reads `GET /consultations/{id}/documents/sections` (scope `svc:consultation:report:read`) and returns `DocumentSection[]`: one row per section HOPE persisted (`documentKey`, `sectionKey`, `title`, `idx`, `state`, `revision`, `content`, `documentTemplateVersionId`, …). HOPE persists only the sections that carry content, so a caller lays the rows onto the template it already holds from the live snapshot — which is what lets a client render the partial and the finalized note as ONE document with the same keys and order.

## 3.3.0

### Minor Changes

- TASK-951 — the ArcaAI realtime contract on the SDKs.

  - `hope.stt.createStreamSession({ context })` (vox-node) / the stream-session request (vox): a client-declared session context (≤ 4 KB), validated against the ASR agent's frozen context schema and echoed VERBATIM on every transcript of that session together with `sessionEpochMs`.
  - `RealtimeSttSocket.setMetadata(value)` (vox-node) and `SttWebSocketClient.setMetadata(value)` (vox): declare the metadata in force from the current point of the audio onward — one microphone at a time, sticky until the next declaration, no timestamp. Every transcript then carries `metadata` (the flat object in force over its audio, e.g. `{ mic_id: '2' }`) and `metadataSpans` (`SttMetadataSpan[]` / `WsMetadataSpan[]`, the exact bounds clipped to the segment). Refusals arrive on the error channel — `METADATA_TOO_LARGE`, `METADATA_INVALID`, `METADATA_SCHEMA_VIOLATION` with `problems` — and never end the session.
  - `@arcaai/vox-codegen`: the context-schema marker roles (`userIdentity`, `department`, `visitType`, `externalRef`, `materializeAs`, `streamContext`) are emitted as documentation tags on the generated kind types.

## 3.2.0

### Minor Changes

- **The realtime consultation plane — a server can now drive a HOPE consultation end to end (TASK-933).**

  `@arcaai/vox-node` previously stopped at stateless summarization and job submission; a service that already had audio (a telephony bridge, a recording relay) had no way to open a consultation, stream into it, or watch it produce a note. It does now, and the package still has **zero runtime dependencies**.

  - **`hope.consultations.open(request)`** takes `clinicianUserId`, REQUIRED for a service-account caller and refused (400) for a human one — a machine is never recorded as the clinician, so the named user lands on `Consultation.doctorId` and the audit names the service account as the actor beside them. Identity fixes at open: `departmentId` selects the workflow and note shape, `parentConsultationId` is the visit-type signal, and `language` fixes the note's language (never the STT language). `hope.consultations.get(id)` reads it back.
  - **`hope.consultations.recording.{start,stop}`** and the four live SSE planes under **`hope.consultations.streams`** — `liveSummary`, `liveAssist`, `harnessProgress`, `loop`. Each is a handler subscription returning `{ close() }`, and `onError` is REQUIRED on every one: a subscription is fire-and-forget, so a 403 with nowhere to go is indistinguishable from a quiet consultation. `liveSummary` is MULTIPLEXED — snapshot / `section.patch` / `presummary`, discriminated by the `event` field IN THE JSON, never by the SSE `event:` line.
  - **`hope.stt.*`** — `createStreamSession` / `refreshTicket` / `closeStreamSession` / `socket(session)` — plus **`RealtimeSttSocket`**: binary PCM16 LE mono up, typed `transcript` / `status` / `error` / `resumed` events down. The handshake carries a SINGLE-USE ticket, never a credential, so every reconnect mints a fresh one and re-handshakes with `{type:'resume', sessionId, lastSeq}`. It is `globalThis.WebSocket` and nothing else — a runtime without it gets `SocketUnavailableError`, not a silent polyfill.
  - **`hope.jobs.subscribe`** joins the existing `jobs.stream` generator with the same handler shape.

  ASR selection stays `agentSlug` or nothing, resolved by the gateway: this is a socket client for HOPE's `/ws/stt/stream` protocol, **not** an inference stack — no capture, no VAD, no denoise, no models.

  **Both machine credential classes now reach the consultation plane.** `assertCredentialClass()` replaced the hard-coded API-key check per resource, so an API key and a service-account token both reach consultations, agents and workflows; only `hope.admin.*` stays service-account-only. `CredentialClassError` / `assertApiKeyPlane` remain exported for integrators on older versions.

### Patch Changes

- a0e73e1: **`RealtimeSttSocket#stop()` is renamed to `finalize()` — its old doc comment was wrong, and it cost real consultations.** `stop()` documented itself as "finalize the current utterance. The SESSION stays open — this is not a close." That was never true: the `{type:'stop'}` frame it sends is forwarded by the gateway to the tenant's ASR service as a `finalize` control command, which flushes the tail of the utterance and then CLOSES the session (observed live: `status finalizing` → `status closed`, the session's Redis status ending `closed`). Two integrators called `stop()` mid-consultation expecting to keep streaming and lost the rest of the session.

  `finalize()` carries the corrected doc and is now the primary name; `stop()` is kept as a `@deprecated` alias that delegates to it and sends the exact same wire frame — no wire-protocol change, this is a documentation and naming fix. Existing callers of `stop()` are unaffected functionally and should migrate to `finalize()` at their own pace.

- e8e8518: `consultations.summaries.generate` and `generatePreSummary` now wait up to `SYNC_GENERATION_TIMEOUT_MS` (180 s) when neither the call nor the client names a `timeoutMs`, instead of the transport's 60 s default; `ConsultationSummaryRequestOptions.timeoutMs` overrides it per call. A four-note pre-summary took 46–68 s on a local model and the old default gave up before the gateway answered (TASK-946).

## 3.1.0

### Minor Changes

- 2e09493: **A service account can now run agents and workflows, NER is a task, and a run stream can
  be a socket (3.1.0).**

  **The invocation plane accepts both credential classes.** `hope.agents.*` and
  `hope.workflows.*` were API-key-only: every method called `assertApiKeyPlane`, so a client
  constructed with a service account was refused locally. The gateway now declares
  service-account scopes for those routes (`svc:agent:definition:read`,
  `svc:agent:invocation:write`, `svc:workflow:definition:read`, `svc:workflow:run:read`,
  `svc:workflow:run:write`), so the local refusal is gone and ONE client can both administer
  and invoke. The rule that made the refusal necessary is unchanged and still enforced at
  construction: a service-account client never sends `X-Tenant-Id`, because `workingTenantId`
  binds at token EXCHANGE. The admin plane is still service-account only, and an API key still
  cannot reach `/admin/*` under any scope.

  **Named entity recognition.** `AgentTask` gains `'NAMED_ENTITY_RECOGNITION'`, so
  `hope.agents.list({ task: 'NAMED_ENTITY_RECOGNITION' })` types, and `invoke` returns the
  agent's entities. `NamedEntityRecognitionInput` / `NamedEntityRecognitionOutput` /
  `RecognizedEntity` describe the default schema. It is a one-shot task — `invokeAndStream`
  on a NER agent is a gateway 400, not a slower answer.

  **`transport: 'socket'` on `streamRun` / `waitForRun` / `runAndStream`.** Mints a run-scoped
  single-use ticket (`POST /workflows/{slug}/runs/{runId}/stream-ticket`) and reads the run's
  events over `globalThis.WebSocket`, resolving the ticket's `url` against the client's
  `baseUrl` (`http(s)` → `ws(s)`). Same events, same terminal detection, same
  `waitForRun` return. **Still zero runtime dependencies**: the socket is the platform global,
  which means Node **22 or newer**. On a runtime without it the SDK throws
  `SocketUnavailableError` naming that floor instead of importing a polyfill you did not ask
  for. SSE remains the default and the only lane that RESUMES — a dropped socket ends the
  iteration, where SSE reconnects with `Last-Event-ID`.

  **`SDK_VERSION` is derived from `package.json` at build time.** It was a hand-maintained
  literal and had already drifted, so every request from the shipped SDK announced the wrong
  version in `User-Agent` — discoverable only mid-incident, while correlating SDK versions in
  gateway logs.

  **Docs.** The generated `hope.admin.*` surface is **49 areas**, not the 52 the 3.0.1 notes
  and the README claimed (three areas left with the routes they wrapped: `ai-task-defaults`,
  `pipeline-policy`, `tenant-tts-config`). `docs/architecture/vox-node-gateway-gaps.md` G3
  ("webhooks never fire") is closed — delivery shipped in TASK-890. New example
  `examples/05-agents-and-workflows.ts` runs an agent, streams a workflow and releases a
  human-review node end to end.

All notable changes to the `@arcaai/vox-node` server SDK are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

This file starts at `[Unreleased]`. Releases up to and including `3.0.0` shipped
without a changelog of their own — the package is versioned in lockstep with the
`@arcaai/*` SDK family, so their history is
[`packages/agentic-sdk-v2/CHANGELOG.md`](../agentic-sdk-v2/CHANGELOG.md) and the
release notes in [`docs/operations/release-notes/`](../../docs/operations/release-notes/).

---

## [Unreleased]

### Added — TASK-931: the invocation plane accepts a service account

`hope.agents.*` and `hope.workflows.*` were API-key-only: every method called
`assertApiKeyPlane`, which refused a service-account client LOCALLY, before any request, because
`route-manifest.json` declared `svcScopes: []` on those routes and a 403 with no grantable scope
behind it is worse than an explanation. TASK-930 declares the scopes
(`svc:agent:definition:read`, `svc:agent:invocation:write`, `svc:workflow:definition:read`,
`svc:workflow:run:read`, `svc:workflow:run:write`), so the refusal is gone and ONE client can
administer and invoke.

The rule that made the refusal necessary is unchanged, and still enforced at construction: a
service-account client never sends `X-Tenant-Id`, because `workingTenantId` binds at token
EXCHANGE. `hope.admin.*` remains service-account only, and an API key still cannot reach
`/admin/*` under any scope — that is platform policy, enforced by a boot audit.

`CredentialClassError` and `assertApiKeyPlane` are still exported: the consultation-bound plane
(`hope.consultations.workflows`) is API-key/JWT only and still uses them.

### Added — TASK-931: `NAMED_ENTITY_RECOGNITION`

`AgentTask` gains the value, so `hope.agents.list({ task: 'NAMED_ENTITY_RECOGNITION' })` types
and filters. `invoke()` returns the agent's entities;
`NamedEntityRecognitionInput` / `NamedEntityRecognitionOutput` / `RecognizedEntity` describe the
task's DEFAULT schema (`{ text, language? }` → `{ entities: [{ text, label, start, end, score? }] }`)
— a tenant may author a different one, which is why they are a convenience type and not a
constraint on `invoke`.

It is a ONE-SHOT task: `?mode=stream` on a NER agent is a gateway 400 (`MODE_UNSUPPORTED`), so
`invokeAndStream` on one fails rather than answering slowly.

### Added — TASK-931: `transport: 'socket'` on the workflow run stream

`streamRun`, `waitForRun` and `runAndStream` accept `{ transport: 'socket' }`. The SDK mints a
run-scoped single-use ticket (`POST /workflows/{slug}/runs/{runId}/stream-ticket`) and reads the
run's events over `globalThis.WebSocket`, resolving the ticket's `url` against the client's
`baseUrl` (`http(s)` → `ws(s)`). Same event objects, same terminal detection, same `waitForRun`
return value — a one-word change at the call site.

**Still zero runtime dependencies.** The socket is the platform global, which means **Node 22 or
newer**; on a runtime without it the SDK throws `SocketUnavailableError` naming that floor rather
than importing a polyfill you did not ask for.

**SSE remains the default, and remains the only lane that RESUMES.** A dropped socket ends the
iteration (the ticket is single-use and the gateway replays nothing), where SSE reconnects with
`Last-Event-ID` and loses no frames. Reach for `socket` when something between you and the
gateway buffers `text/event-stream` — the symptom is a run that looks stalled and then completes
all at once — or when a socket is the budget you already hold.

### Fixed — TASK-931: `SDK_VERSION` is derived from `package.json`

It was a hand-maintained literal in `core/transport.ts` and had already drifted — it read `3.0.0`
while the package was `3.0.1`, so every request from the shipped SDK announced the wrong version
in `User-Agent`. `tsup` now substitutes the manifest's value at build time, with a manifest read
as the fallback when the source runs unbuilt.

### Fixed — TASK-931: the admin surface is 49 areas, not 52

`src/index.ts` and the README said 52 — the count from TASK-773, before `ai-task-defaults`
(TASK-881), `pipeline-policy` (TASK-882) and `tenant-tts-config` (TASK-888) left with the routes
they wrapped. The generated tree has said 49 since; only the prose was stale.
`docs/architecture/vox-node-gateway-gaps.md` G3 ("webhook deliveries never fire") is closed for
the same reason: delivery shipped in TASK-890.

### Added — TASK-931: `examples/05-agents-and-workflows.ts`

Runs a published agent, streams a workflow run over both transports, and releases a
`core.humanReview` node — the three surfaces the examples did not cover.

---

## [3.0.1] — 2026-09-07

### Added — TASK-890: `hope.agents.*`, the tenant's published agents

Hand-authored (like `hope.workflows`), API-key plane, six methods over five gateway routes:

| Method                                    | Route                                          |
| ----------------------------------------- | ---------------------------------------------- |
| `hope.agents.list({ task? })`             | `GET /api/v1/agents`                           |
| `hope.agents.get(slug)`                   | `GET /api/v1/agents/{slug}`                    |
| `hope.agents.invoke(slug, body)`          | `POST /api/v1/agents/{slug}/invocations`       |
| `hope.agents.invokeAndStream(slug, body)` | `POST /api/v1/agents/{slug}/invocations` (SSE) |
| `hope.agents.synthesize(slug, body)`      | `POST /api/v1/agents/{slug}/speech`            |
| `hope.agents.transcribe(slug, …)`         | `POST /api/v1/agents/{slug}/transcriptions`    |

**Selection is a `slug`, never a model, provider or pipeline id.** An agent names the
tenant's own published lineage; which model actually serves it is the agent's binding, resolved
server-side.

This surface is **API-key only** — every method calls `assertApiKeyPlane`
(`src/resources/agents.ts`), so a client constructed with a service account is refused locally
rather than at the gateway. Realtime ASR stays the browser SDK's job: this package still has
**zero runtime dependencies** and no audio stack.

### Added — TASK-890: the workflow surface completes

- `hope.workflows.run(slug, body)` — `POST /api/v1/workflows/{slug}/runs`
- `hope.workflows.runAndWait(slug, body)` — start, then poll/stream to a terminal status
- `hope.workflows.runAndStream(slug, body)` — start and yield `WorkflowRunEvent`s off
  `GET /api/v1/workflows/{slug}/runs/{runId}/stream` (SSE parsed off `response.body`, never
  `EventSource`)
- `hope.workflows.schema(slug)` — `GET /api/v1/workflows/{slug}/schema`, the run-input shape a
  caller must satisfy without reading the graph
- `hope.workflows.reviews.get(slug, runId, nodeId)` / `.decide(...)` — the human-review proxy,
  `GET`/`POST /api/v1/workflows/{slug}/runs/{runId}/reviews/{nodeId}[/decide]`

`hope.consultations.workflows.*` carries the same run/stream shape under a consultation.

### Added — TASK-890: `signWebhookTrigger`, the outbound half of the webhook pair

`signWebhookTrigger`, `WEBHOOK_TRIGGER_SIGNATURE_HEADER` (`X-Hope-Signature`) and
`WEBHOOK_TRIGGER_TIMESTAMP_HEADER` (`X-Hope-Timestamp`) sign an INBOUND workflow trigger for the
public `POST /api/v1/hooks/workflows/{hookId}` (`WorkflowHooksController.trigger`).

Deliberately a different header and a different signed string from the existing
`verifyWebhookSignature` (`X-Hope-Webhook-Signature`, delivery side): the trigger folds the
timestamp into the HMAC, which is what makes the gateway's 300-second replay window mean
anything. Same zero-dependency core, so it runs unchanged in Node, Bun, Deno and edge runtimes.

### Changed — the generated `hope.admin.*` surface

Regenerated by `pnpm --filter @arcaai/vox-node gen:admin` against
`apps/api/route-manifest.json` cross-checked with `apps/api/openapi.json`. It now carries
**49 administration areas over 429 routes** (`src/resources/admin/**`, counted from the generated
tree; the manifest declares 455 `/api/v1/admin/*` routes in total — the 40 unreached ones are the
five owner-closed areas plus routes with no service-account scope). Notable new members from this
ticket: `hope.admin.aiModel` gains the tenant-facing catalogue read
(`GET admin/ai-models/catalogue`, reachable with `svc:admin:ai-model:read` as well as `:manage`)
and the inventory sweep (`POST admin/ai-models/inventory`); `hope.admin.agent` covers
`POST admin/agents/{id}/test[/finalize]`; `hope.admin.tenant` covers
`POST admin/tenants/{id}/reference-set/sync`; `hope.admin.aiProvider` covers
`PUT admin/providers/{service}/{provider}/models`; `hope.admin.aiService` covers
`GET`/`POST admin/ai-services/readiness[/refresh]`.

Never hand-edit `src/resources/admin/**` — only `admin-resource.ts` is hand-authored, and
`gen:admin:check` fails CI on any drift.

### Note — this package is where the browser SDK's admin surface went

`@arcaai/vox` removed its 25 admin hook families and every admin-bearing endpoint constant in
this same ticket (OD-F/OD-K); `AgenticClient` now throws `AdminPlaneRefusedError` before the
network call. **`hope.admin.*` here, with a service-account credential, is the supported
replacement** (the other being the admin console). No API-key integration is affected: every
`/admin/*` route is `@ForbidApiKey()`, so a key could never have reached them.

### Fixed — TASK-890 black-box J6: `hope.agents.invoke` sends the body the gateway validates

`invoke()` and `invokeAndStream()` wrapped the caller's object as `{ input }`. The gateway's
invocation body is **flat** — `{ text, context?, variables? }` — and it is validated against the
agent's own `inputSchema` (`additionalProperties: false` over `{ text, variables }`), so the
envelope failed that check on **every** call: a body that answered 200 over `curl` answered 400
through this SDK. The `{ input }` envelope belongs to the WORKFLOW plane
(`POST /workflows/{slug}/runs`), which is a different contract.

`context` is why it cannot be nested at all — the controller withholds it from the `inputSchema`
check and validates it against the agent's frozen context schema instead, so it is only
expressible at the top level.

**This is a behaviour change for callers**: the argument is now the body itself. A caller that had
worked around the bug by passing `{ input: {...} }` must unwrap it. The TASK-865 test that had
asserted the envelope now pins the flat body for both modes.

### Added — packaging

`CHANGELOG.md` is included in the published tarball (`package.json#files`).

### Added — TASK-773: the administration plane and the service-account credential class

The version number does not carry the size of this change — `3.0.0 → 3.0.1` was a deliberate
patch bump per owner decision D-4, taken so the SDK family stays in lockstep. Read this entry,
not the number, for what landed.

`new HopeClient({ serviceAccount: { clientId, clientSecret } })`. The SDK exchanges the pair at
`POST /auth/service-token` for an opaque short-lived token and presents it as
`X-Service-Account-Token`. Construction still never touches the network: the first call exchanges
lazily, the token is cached and refreshed on a margin before expiry, concurrent calls during a
refresh collapse to one exchange, and a token revoked mid-flight (revocation is immediate, not
TTL-bound) is re-exchanged once and the call retried. Neither the secret nor the token can reach a
log line or a serialized error.

An API key still cannot reach `/admin/*` under any scope, including `*` — platform policy,
enforced by a boot audit, not a gap. A service account is the only path.

**`workingTenantId` binds at exchange, not per request.** This is the one place API-key intuition
misleads: a token _carries_ its working tenant, so the SDK never sends `X-Tenant-Id` alongside it.
Supplying top-level `tenantId` together with `serviceAccount` throws at construction rather than
being silently dropped, as does supplying `apiKey` and `serviceAccount` together (the gateway
rejects two credentials, so failing at construction turns a runtime refusal into a programming
error).

`hope.admin.*` is generated from the gateway's own route metadata cross-checked against its
OpenAPI document, with a CI gate that fails on drift. Areas are named after the scope they require
(`svc:admin:tenant-tts-config:manage` → `hope.admin.tenantTtsConfig`), and every 403 names the
scope that route needs.

Three behaviours worth knowing before writing against it:

- **Use `listIterate()` rather than a hand-rolled page loop.** The gateway echoes back the raw
  `page`/`limit` query values, so reading them off the response and incrementing does not work;
  the iterator drives pagination from the request side.
- **The row is the OCC precondition**, not a header — `update(id, patch, { ifMatch: row })`.
  `ifMatch` is a required property, so forgetting it is a compile error rather than a 428. List
  responses carry no ETag at all, since one validator cannot represent N rows.
- **A 404 can mean "not yours"**, not "does not exist" — the platform answers cross-tenant reads
  with 404 deliberately.

Five admin areas are deliberately absent, machine-closed by owner decision: service-account
issuance (self-replication), impersonation (it would defeat audit attribution, which records
exactly one actor — human or machine, never both), consent grants (consent is an act of a
person), and the monitoring and service-health telemetry surfaces. A method that always 403s is
worse than no method.

Also exports `ServiceAccountCredentials` from the root barrel, previously reachable only from the
`core` subpath, so integrators could not name the type of the credential they were constructing.

### Added — earlier in the 3.0.1 window

Back-filled from git history; each shipped between `3.0.0` (2026-08-18) and the `3.0.1` bump.

- **TASK-865** — `hope.agents.*`: invoke a tenant's published Agents from a server (list, get,
  invoke, invokeAndStream, synthesize, transcribe). Selection is a `slug`, never a model,
  provider or pipeline id.
- **TASK-858** — `verifyWebhookSignature`: verify an inbound HOPE webhook delivery from the
  server SDK, zero dependencies, constant-time.
- **TASK-856** — workflow clone (`admin` surface) reached the generated tree.
- **TASK-855** — the model-download / model-registry admin surface reached the generated tree.
- **TASK-850b** — `hope.workflows` and `hope.consultations.workflows`: the workflow invocation
  plane, with SSE resume (`Last-Event-ID`), reserved run-identity refusal, and the blocking
  ceiling handled as non-retryable.
- **TASK-800** — consultation context write plus context-schema discovery.
- **TASK-760 / TASK-742** — `core/url.ts`'s prefix-exemption set re-synced with the gateway's
  own `main.ts` exclusion list.
