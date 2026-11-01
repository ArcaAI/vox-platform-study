# @arcaai/types — Changelog

## 5.2.0

### Minor Changes

- 3a04b74: BUG-066 — `SttWebSocketClient` no longer abandons a whole reconnect episode the first time `refreshTicket` throws. A transient failure (network down, a 5xx) spends that attempt and the next attempt of the same budget mints again; only a definitive refusal ends the episode at once. New option `WsReconnectOptions.isFatalRefreshError(error)` decides which is which; the default treats an error carrying `status` 401, 403 or 404 as definitive. `onReconnectFailed` no longer fires after an intentional `disconnect()` (a reconnect callback that was already running when the caller stopped), and a refresh that resolves after `disconnect()` opens no socket.

  BUG-069 — `OpenSessionInput` gains an optional `previousConsultationIds?: string[]` (the earlier consultations a revisit draws on), forwarded unchanged on the `POST /consultations/open` body when set and absent from it when not.

  BUG-066 wave-2 review — the default `isFatalRefreshError` also recognises the SDK's own `AgenticError` (status in `context.status`, or the `NOT_FOUND` / `FORBIDDEN` / `AUTHENTICATION_ERROR` code), so a 404 on a finalized session no longer retries every attempt. New `WsReconnectOptions.maxEpisodeMs`: no reconnect attempt starts at or after it (set it to the gateway's resume grace window). New `SttWebSocketClient.applyReconnectPolicy(policy)`, called by the SDK's own audio path with the stream-session response's new optional `reconnectPolicy`; every field is clamped to `STT_RECONNECT_POLICY_BOUNDS`. `@arcaai/types` exports `STT_RECONNECT_POLICY_BOUNDS`, `MAX_TIMER_DELAY_MS`, `clampSttReconnectPolicy` and `sttReconnectPolicyProblem`.

- 019ef08: Manual summary trigger (TASK-1101): `TRANSCRIPT_READY_REASON` (`processingReason` `TRANSCRIPT_READY`: STOPPED, final transcript in, no note requested yet) and `isTranscriptReadyForNote(state)`. `isNoteReady` stays false for it, and the pre-4.x projection keeps it as `DRAINING`. `ConsultationLifecycleFields.summaryTrigger` (`ConsultationSummaryTrigger`: `mode` `manual` or `auto_on_stop`, plus `source`) and `CONSULTATION_NOT_STOPPED_CODE` for the 409 a manual-mode summary request gets while capture is live.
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

## 5.1.0

No changes in this release.

## 5.0.1

No changes in this release.

## 5.0.0

### Major Changes

- e24c335: TASK-1045 — consultation lifecycle simplification: one consultation handle, seven statuses, one processing marker. A major: the exported `ConsultationStatus` type changes meaning. If the same release also carries another major, this entry adds no extra bump (the fixed group moves together).

  **The lifecycle vocabulary (`@arcaai/types`, re-exported by both SDKs)**

  - `@arcaai/types` `ConsultationStatus` is now seven values: `OPEN`, `RECORDING`, `PAUSED`, `STOPPED`, `APPROVED`, `CLOSED_COMPLETE`, `CLOSED_INCOMPLETE`. The twelve-value status (`PRIMED`, `DRAINING`, `DRAFT_PENDING_SENSORS`, `PENDING_REVIEW`, `SIGNED`, `TIMED_OUT`, `REOPENED`, `CLOSED`) is `LegacyConsultationStatus`; the SDKs keep their own twelve-value `ConsultationStatus` marked `@deprecated` for one release.
  - Background work is a second field, `processing`: `IDLE`, `FINALIZING_TRANSCRIPT`, `SUMMARIZING`, `PROCESSING_ATTACHMENT`, `AWAITING_REVIEW`, `FAILED` (with `processingReason`). "Is the note ready" is not a status of its own: a written note is `status === 'STOPPED'` with `processing === 'IDLE'` and `processingReason === 'NOTE_READY'`; `AWAITING_REVIEW` means a written note a human must look at (coverage gaps, escalation). Use `isNoteReady(state)` (exported by `@arcaai/types` and both SDKs) rather than comparing fields.
  - A closed consultation carries `closedReason` (`AUTO`, `MANUAL`, `APPROVED`) and `closedAt`; the response also carries `lastActivityAt`, `autoCloseAt`, `reopenCount`, `reopenAllowed`, `currentEncounterSeq`, `encounters` and `approval`.
  - `LifecycleEvent` (`opened`, `encounter_appended`, `started`, `paused`, `stopped`, `transcript_final`, `processing_changed`, `approved`, `closed`, `reopened`) is the frame of `GET consultations/:id/events`, which always speaks the seven-value vocabulary.

  - Inline citation labels in a generated note (`[S7 E1]`, `[A2]`) stay in HOPE's note; `stripCitationLabels(text)` and `citationLabelsOf(text)` (all three packages) give the EMR / export text and the chip labels.

  **`@arcaai/vox-node`**

  - `hope.consultations.open(request)` now resolves a `ConsultationHandle` (also exported); `hope.consultations.attach(id)` builds one for a consultation you did not open. The handle carries the open response's fields and tracks `status`, `processing` and `version` as commands and events arrive. Verbs: `start`, `pause`, `stop`, `generateSummary({ sectionKeys, outputLanguage, wait })`, `sendAttachment`, `sendFeedback` (+ `feedbackReasonCodes`), `approve`, `close`, `reopen`, `history` (+ `historyAll`), `recap`, `on('transcript' | 'status' | 'capture-state' | 'error')` and `dispose()`. `approve` / `close` / `reopen` send `If-Match` from the handle's own version unless `ifMatch` is passed.
  - Callers that run their own STT session bind it with `handle.startCapture(sttSessionId)` (no SDK socket); `handle.refresh()` re-reads the consultation and updates `status`, `processing` and `version`; `hope.consultations.feedbackReasonCodes()` reads the tenant's reason codes with no consultation open.
  - `start` opens the STT session, binds it and connects the socket; call it again after `pause` to resume. `stop` waits for the final transcript by default (`waitForFinal`). `sendAttachment` uploads direct to storage with retries and resolves once the gateway has processed it; it throws `AttachmentUploadError` / `AttachmentFailedError`.
  - Every call the handle makes sends `X-Hope-Lifecycle: 2` (`LIFECYCLE_HEADER`, `withLifecycleHeader`). Without that header the gateway projects `status` onto the old twelve values for one release.
  - `@deprecated` in favour of the handle: `consultations.recording.{start,stop}` (use `start` / `pause` / `stop`), `consultations.waitForFinalNote` (use `stop` plus `generateSummary({ wait: true })`, or the `status` events), and the `(id, request, { ifMatch })` signature of `consultations.close` (use `handle.close()`).

  **`@arcaai/vox`**

  - New `useConsultation()` (from `@arcaai/vox` and `@arcaai/vox/core`): one hook over `useArcaSession`, `useArcaAudio` and `useArcaSummary` returning `status`, `processing`, `isCapturing`, `segments` and the verbs `start`, `pause`, `stop`, `generateSummary({ sectionKeys })`, `sendAttachment`, `sendFeedback`, `approve`, `close`, `reopen`, `history`, `recap`. Every command carries `X-Hope-Lifecycle: 2`.
  - `audio.start` / `audio.stop` and the per-summary approve are `@deprecated` in favour of `useConsultation`; the per-summary approve now approves the whole consultation.
  - New `ConsultationLifecycleStatus` / `ConsultationProcessingState` types and `toLifecycleState`, which splits an older status into `{ status, processing }`. The twelve-value `ConsultationStatus` is `@deprecated` and is removed in the release after 5.0.

## 4.1.0

No changes in this release.

## 4.0.1

No changes in this release.

## 4.0.0

### Major Changes

- TASK-1006 — `@arcaai/types` joins the vox SDK family's Changesets `fixed` group and versions in
  lockstep with it. `@arcaai/vox` depends on it (its declarations import from it), but the registry
  held only `0.1.0` while the source moved on, so a vox consumer resolved types that no longer
  matched — `consultation-context`, `api-key-presets`, `asr-model-profile` and more were missing.
  4.0.0 publishes the current surface. The manifest now carries the family's `publishConfig`
  (restricted, GitHub Packages) and `repository`, and ships only `dist` + `README.md`.
