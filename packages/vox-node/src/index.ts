/**
 * Public entry point for `@arcaai/vox-node` — the HOPE server-side Node SDK.
 *
 * This is a SEPARATE, non-browser package from `@arcaai/vox`
 * (`packages/agentic-sdk-v2`): no React, no audio/ML stack, no browser
 * globals — `fetch`, `AbortSignal`, Web Crypto, and `ReadableStream` only
 * (see). It
 * shares the "vox" brand with the browser SDK, not its runtime.
 *
 * Deliberately NOT exported: `core/transport.ts#Transport`,
 * `core/retry.ts`/`core/redact.ts`'s internals, and `core/sse.ts#parseSseStream`
 * — the transport is internal plumbing the resources layer builds on, not
 * part of this package's public contract.
 */

export { HopeClient } from './client';
export type { HopeClientOptions, HopeLogger } from './client';
export type { HopeHooks, HopeRequestHookContext } from './client';

export {
  AGENT_PLANE_ROUTES,
  AgentsResource,
  AttachmentFailedError,
  AttachmentUploadError,
  ConsultationHandle,
  ConsultationRecordingResource,
  ConsultationStreamsResource,
  ConsultationSummariesResource,
  ConsultationsResource,
  ConsultationWorkflowsResource,
  DnaWritingStyleResource,
  DocumentTemplatePreferencesResource,
  DocumentTemplatesResource,
  isTerminalJobStatus,
  JobsResource,
  NotificationsResource,
  SttResource,
  TenantsResource,
  WORKFLOW_PLANE_ROUTES,
  WorkflowReviewsResource,
  WorkflowsResource,
} from './resources';
export type {
  AddContextOptions,
  ConsultationHandleEventName,
  ConsultationHandleEvents,
  ConsultationRequestOptions,
  ListConsultationsOptions,
  PatientHistoryOptions,
  ListConsultationWorkflowsOptions,
  ConsultationsResourceOptions,
  InboxNotification,
  InboxPage,
  InvokeAgentOptions,
  ListNotificationsOptions,
  MarkAllNotificationsReadOptions,
  MarkNotificationReadOptions,
  NotificationCategory,
  NotificationData,
  NotificationRequestOptions,
  NotificationStreamEvent,
  ContextSchemaDiscoveryOptions,
  ConsultationSummaryRequestOptions,
  DnaWritingStyleIngestOptions,
  DnaWritingStyleJobRequestOptions,
  ClearDocumentTemplatePreferenceRequest,
  DocumentTemplatePreferenceKey,
  DocumentTemplatePreferenceScope,
  DocumentTemplateRequestOptions,
  JobRequestOptions,
  LiveSummaryHandlers,
  RecordingRequestOptions,
  RunStartOptions,
  SetDocumentTemplatePreferenceRequest,
  StartRunOptions,
  StreamRunOptions,
  SttRequestOptions,
  SttSocketOptions,
  CaptureGroup,
  CaptureGroupMemberInput,
  UpdateLanguageOptions,
  UpdateSummaryOptions,
  WaitForFinalNoteOptions,
  WaitForIngestJobOptions,
  WaitForOptions,
} from './resources';

/**
 * The SUBSCRIPTION shape of an SSE read (TASK-933) — what
 * `hope.consultations.streams.*` and `hope.jobs.subscribe` hand back, and the
 * handler contracts they take. Exported so an integrator can hold a
 * {@link StreamHandle} in its own session bookkeeping and type the handlers it
 * passes; `subscribeToSse` itself stays internal, like the transport it builds
 * on.
 */
export type { StreamCloseReason, StreamHandle, StreamHandlers, StreamHandlersBase, SubscribeOptions } from './core/sse-subscription';

/**
 * The realtime STT socket (TASK-933, owner decision OD-2). Exported as a CLASS
 * because a server-side integrator legitimately constructs one directly — from
 * a session another process opened, say — rather than only through
 * `hope.stt.socket(session)`. It needs a ticket refresher either way: the
 * ticket it is handed is consumed at the first handshake.
 */
export { MAX_STT_METADATA_BYTES, RealtimeSttSocket } from './core/realtime-stt-socket';
/** TASK-1184 W8 E1 — the close code (4504) and reason (`ACK_STALL`) on a socket the client closed because acks stalled. */
export { STT_ACK_STALL_CLOSE_CODE, STT_ACK_STALL_CLOSE_REASON } from '@arcaai/types';
/**
 * TASK-1184 W8 E2 — the close code (4408) and reason (`CONNECT_TIMEOUT`) on a connect attempt the client
 * abandoned for want of `ready`, and the paced resume-replay window (128 KiB).
 */
export { REPLAY_WINDOW_BYTES, STT_CONNECT_TIMEOUT_CLOSE_CODE, STT_CONNECT_TIMEOUT_CLOSE_REASON } from '@arcaai/types';
export type {
  RealtimeSttCloseEvent,
  RealtimeSttEventName,
  RealtimeSttSocketEvents,
  RealtimeSttSocketOptions,
  RealtimeSttSocketSession,
} from './core/realtime-stt-socket';

/**
 * The reserved run-identity keys a workflow `input` may never carry
 * Exported so an integrator can validate a payload BEFORE it
 * reaches the SDK — e.g. while building it from user-supplied fields — rather
 * than catching {@link ReservedRunIdentityError} after the fact.
 */
export { RESERVED_RUN_IDENTITY_KEYS, reservedRunIdentityKeysIn } from './core/run-identity';
export { RunAudioFieldError } from './core/run-with-audio';
export type { RunAudio, RunWithAudioOptions } from './core/run-with-audio';

/**
 * The run-socket ticket shape (TASK-931). Exported because the ticket is minted over an
 * ordinary route: an integrator may want to mint one here and hand it to a socket somewhere
 * else — a browser, a worker — rather than iterate {@link WorkflowsResource.streamRun} in this
 * process. `resolveSocketUrl` is the other half of that hand-off.
 */
export { resolveSocketUrl } from './core/socket';
export type { SocketFrame, WorkflowRunStreamTicket } from './core/socket';

/**
 * Inbound-webhook signature verification. HOPE signs every
 * delivery `X-Hope-Webhook-Signature: sha256=<hex>` over the RAW body
 * (`services/webhook/webhook-delivery.processor.ts`); this is the receiver
 * half. Synchronous and zero-dependency, so it runs unchanged in Node, Bun,
 * Deno and edge runtimes.
 */
export { WEBHOOK_SIGNATURE_HEADER, verifyWebhookSignature } from './core/webhook-signature';

/**
 * The OUTBOUND half of the webhook pair (TASK-890): sign an inbound workflow
 * trigger for `POST /hooks/workflows/{hookId}`.
 *
 * A different header and a different signed string from the delivery
 * signature above — the trigger folds the `X-Hope-Timestamp` value into the
 * HMAC, which is what makes the gateway's 300-second replay window mean
 * something. Same zero-dependency core.
 */
export { WEBHOOK_TRIGGER_SIGNATURE_HEADER, WEBHOOK_TRIGGER_TIMESTAMP_HEADER, signWebhookTrigger } from './core/webhook-signature';

/**
 * The service-account credential shape. Exported HERE, not
 * only from `core/`, because `HopeClientOptions.serviceAccount` is typed with
 * it: without this line an integrator can construct the client but cannot
 * NAME the type they are constructing it from — no `const creds:
 * ServiceAccountCredentials = …` in their own config module, and no way to
 * type a helper that returns one.
 */
export type { ServiceAccountCredentials } from './core/service-account-token';

/**
 * The `/api/v1/admin/**` surface: the hand-authored
 * {@link AdminResource} base, the {@link AdminNamespace} that `hope.admin` is
 * an instance of, and the 48 generated per-area resources.
 *
 * Five admin controllers are deliberately ABSENT and stay absent by owner
 * decision — see `resources/admin/index.ts` for the table naming each decision.
 */
export * from './resources/admin';
/** Request/response types for every generated admin method, derived from the gateway's DTOs. */
export type * from './resources/admin/schemas';

export {
  APIConnectionError,
  APITimeoutError,
  AuthenticationError,
  CaptureHeldError,
  ConflictError,
  FinalNoteTimeoutError,
  FinalNoteUnavailableError,
  BadRequestError,
  ClinicianRequiredError,
  CredentialClassError,
  DnaIngestJobTimeoutError,
  EGRESS_REDACTION_UNAVAILABLE_CODE,
  EgressRedactionUnavailableError,
  GUARDRAIL_BLOCKED_PROBLEM_TYPE,
  GatewayTimeoutError,
  GuardrailBlockedError,
  GuardrailHoldError,
  HopeAPIError,
  HopeStreamError,
  isPersonalizationError,
  isConsultationNotStoppedError,
  NotFoundError,
  PermissionError,
  PreconditionRequiredError,
  QuotaExceededError,
  RateLimitError,
  ReservedRunIdentityError,
  RunFailedError,
  RunResultIntegrityError,
  RunStreamInterruptedError,
  SocketUnavailableError,
  TranscriptionJobTimeoutError,
  StopFinalError,
  VersionConflictError,
} from './core/errors';
export type { GuardrailErrorInit, HopeAPIErrorInit, RateLimitErrorInit, VersionConflictErrorInit } from './core/errors';

/**
 * The run handle (TASK-1039): what `hope.workflows.run()` and `hope.agents.run()` return, and the
 * protocol-v2 event types it yields. The handle class is exported as a VALUE so an integrator can
 * `instanceof` it and type a field with it; its constructor is not a public entry point — obtain
 * one from `run()` or `attach()`.
 */
export { RunHandle } from './core/run-handle';
export type {
  RunCancelOptions,
  RunCancelResult,
  RunEvent,
  RunEventsOptions,
  RunHandleTuning,
  RunOutcome,
  RunPausedState,
  RunResultOptions,
  RunTextOptions,
  RunWaitOptions,
} from './core/run-handle';
export { RUN_PROTOCOL_VERSION, guardrailNoticeProblems, isRunGuardrailNotice } from './core/run-protocol';
export type {
  RunGuardrailNotice,
  RunGuardrailNotice as GuardrailNotice,
  RunPausedReason,
  RunError,
  RunEventDataMap,
  RunEventType,
  RunEventV2,
  RunResult,
  RunResyncReason,
  RunSnapshot,
  RunStatus,
  RunTokens,
} from './core/run-protocol';

export { CONTEXT_CONTENT_MAX_LENGTH, CONTEXT_PRIMITIVES, TERMINAL_RUN_STATUSES, isTerminalRunStatus } from './types';

/** Guardrail notices, holds and the one-call approve (TASK-1050). */
export { GUARDRAIL_HOLD_PROCESSING_REASONS, isGuardrailHoldReason } from './types';
export type {
  ApproveGuardrailOptions,
  GuardrailAcknowledgementVia,
  GuardrailApproveRequestAdditions,
  GuardrailApproveResponseAdditions,
  GuardrailHoldProcessingReason,
  GuardrailHoldResolution,
  GuardrailNoticeAcknowledgement,
  GuardrailNoticesResponse,
  GuardrailResultFields,
  HoldResolution,
} from './types';

/** ASR degradation vocabulary (TASK-1048): the runtime `degraded` reasons and the status-frame guard. */
export { ASR_RUNTIME_DEGRADED_REASONS, isSttDegradedStatus } from './types';

/** Exclusive capture lock / stop is final (TASK-1105): the 409 codes and bodies, the capture events, the takeover close frame. */
export {
  CAPTURE_HOLDER_CREDENTIAL_CLASSES,
  CAPTURE_LIFECYCLE_EVENT_TYPES,
  CAPTURE_LOCK_ERROR_CODES,
  CAPTURE_TAKEN_OVER_CLOSE_CODE,
  CAPTURE_TAKEN_OVER_CLOSE_REASON,
} from './types';
export type {
  CaptureHeldConflictBody,
  CaptureHeldHolder,
  CaptureHolderCredentialClass,
  CaptureLifecycleEventType,
  CaptureLockErrorCode,
  ConsultationCaptureView,
  StopFinalConflictBody,
} from './types';

/** Capture groups (TASK-1100): speaker roles, the `clock` frame, the per-mic member echo and the group refusal codes. */
export {
  CAPTURE_GROUP_ERROR_CODES,
  CAPTURE_GROUP_MAX_MICROPHONES_CEILING,
  MIC_ID_MAX_LENGTH,
  MIC_ID_PATTERN,
  SPEAKER_LABEL_METADATA_KEY,
  SPEAKER_ROLES,
  SPEAKER_ROLE_METADATA_KEY,
  isClockFrame,
  isSpeakerRole,
} from './types';
export type {
  CaptureGroupErrorCode,
  CaptureGroupStartEcho,
  CaptureMember,
  CaptureTranscriptFields,
  SpeakerRole,
  SttClockFrame,
  SttSpeakerDeclaration,
} from './types';

/** Note-ready predicate and the citation-label helpers (labels are stripped before text leaves HOPE for an EMR). */
export {
  NOTE_READY_REASON,
  isNoteReady,
  TRANSCRIPT_READY_REASON,
  CONSULTATION_NOT_STOPPED_CODE,
  isTranscriptReadyForNote,
  CITATION_LABEL_PATTERN,
  citationLabelsOf,
  stripCitationLabels,
} from './types';

/** The spoken-language selection contract shared with `apps/stt`, `@arcaai/vox`, and ALaaS (TASK-1004). */
export type {
  LanguageModeId,
  LanguageResolution,
  LanguageResolutionDegradeReason,
  LanguageResolutionParams,
  LanguageResolutionSource,
} from './types';

/**
 * Re-exported from `@arcaai/types` (D-6): the consultation-context refusal-code union
 * and the scope presets the tenant console's create-key dialog offers. Declared once in
 * `@arcaai/types` so the gateway, both SDKs and `vox-codegen` all import the same values —
 * `@arcaai/types` is a `devDependency` ONLY (see `tsup.config.ts`), so these two constants are
 * INLINED into the built bundle and this package's zero-runtime-dependency guarantee holds.
 */
export { OPEN_REFUSAL_CODES, API_KEY_SCOPE_PRESETS } from '@arcaai/types';
export type { OpenRefusalCode, GoverningRunSummary, ApiKeyScopePreset, ApiKeyScopePresetKey } from '@arcaai/types';

export type {
  AcceptedCorrectionProposal,
  AddContextRequest,
  AsyncJobResponse,
  ConsultationOpenResponse,
  CreateStreamSessionRequest,
  DocumentSection,
  HarnessProgressEvent,
  HarnessProgressStage,
  LiveAssistEvent,
  LiveSummaryEntity,
  LiveSummaryEvent,
  LiveSummaryGroundedness,
  LiveSummaryGroundednessSegment,
  LiveSummarySection,
  LiveSummaryStreamEvent,
  LiveSummaryVitals,
  LoopEvent,
  OpenConsultationRequest,
  PreSummaryEvent,
  PreSummaryStatus,
  RecordingStateResponse,
  SectionAnnotation,
  SectionAnnotationKind,
  SectionPatchEvent,
  SectionProvenance,
  StartRecordingRequest,
  StopRecordingRequest,
  UpdateConsultationLanguageRequest,
  StreamSessionResponse,
  StreamReconnectPolicy,
  AsrSessionWarning,
  AsrRuntimeDegradedReason,
  SttDegradedStatusMessage,
  StreamTicketRefreshResponse,
  StreamingSessionStatus,
  SttAudioFrame,
  SttClientMessage,
  SttCloseMessage,
  SttErrorMessage,
  SttMetadataSpan,
  SttResumeFailedMessage,
  SttResumeRequest,
  SttResumedMessage,
  SttServerMessage,
  SttStatusMessage,
  // TASK-985 M-22/M-43 — the readiness signal and the discarded-results signal.
  SttReadyMessage,
  SttAudioAckMessage,
  SttGapMessage,
  SttStopMessage,
  SttTranscriptResult,
  SttWordTimestamp,
  ConsultationContextSchemaDefinition,
  ConsultationGetResponse,
  ConsultationStatus,
  ConsultationListItem,
  ConsultationNoteSync,
  PaginatedConsultations,
  PatientHistoryQuery,
  ListConsultationsQuery,
  ContextItemVersionResponse,
  VersionDiffResponse,
  ExternalSyncEntry,
  ExternalSyncStatus,
  SetExternalSyncRequest,
  ExternalSyncResponse,
  ConsultationSchemaBundle,
  ConsultationSummaryResponse,
  ConsultationSummaryStructuredData,
  ConsultationSummarySection,
  NoteVersionReason,
  ConsultationSummaryDuplicateAnnotation,
  ContextItemResponse,
  ContextItemSource,
  ContextItemType,
  ContextKindDeclaration,
  ContextKindDeprecation,
  ContextOutputDeclaration,
  ContextPrimitive,
  GeneratePreSummaryRequest,
  GenerateSummaryRequest,
  JobStatusResponse,
  JobStatusType,
  JobStreamEvent,
  JobType,
  UpdateSummaryRequest,
  StartWorkflowRunRequest,
  WorkflowReview,
  WorkflowReviewDecision,
  WorkflowReviewDecisionResult,
  WorkflowSchemaDescription,
  WorkflowClaimCheckRef,
  WorkflowRunCancelResult,
  WorkflowRunEvent,
  WorkflowRunEventPayload,
  WorkflowRunEventType,
  WorkflowRunHandle,
  WorkflowRunStatus,
  WorkflowSummary,
  AgentInvocationEvent,
  AgentInvocationEventPayload,
  AgentInvocationResult,
  AgentSummary,
  AgentTask,
  InvokeAgentRequest,
  NamedEntityRecognitionInput,
  NamedEntityRecognitionOutput,
  RecognizedEntity,
  SpeechRequest,
  SpeechSynthesis,
  TranscribeSource,
  TranscriptionJobEvent,
  TranscriptionJobHandle,
  TranscriptionJobStatus,
  DnaIngestJobResponse,
  DnaIngestJobStatus,
  DnaWritingSample,
  DnaWritingSampleKind,
  DnaWritingSamplesIngestRequest,
} from './types';

/** The consultation LIFECYCLE vocabulary and the `ConsultationHandle` request/response types. */
export type {
  ActivityEntry,
  ActivityKind,
  ApproveOptions,
  AttachmentInput,
  AttachmentResult,
  CaptureHandle,
  CaptureState,
  CloseOptions,
  ConsultationActivityPage,
  ConsultationLifecycleStatus,
  ConsultationProcessing,
  ConsultationState,
  EncounterRecap,
  FeedbackInput,
  FeedbackResponse,
  GenerateSummaryOptions,
  HistoryQuery,
  KeyFinding,
  LifecycleEvent,
  ReopenOptions,
  SendAttachmentOptions,
  StartCaptureOptions,
  StopCaptureOptions,
  StopResult,
} from './types';

// TASK-1102 — tiered personalization: tier vocabulary, error codes, resolution read models.
export { PERSONALIZATION_ERROR_CODES, isPersonalizationErrorCode } from './types/personalization';
export type {
  DocumentTemplateVisitTypeKey,
  MyDocumentTemplateAssignment,
  PersonalizationErrorCode,
  ResolvedConsultationTemplateView,
  SelectableConsultationWorkflow,
  SelectableConsultationWorkflowList,
  SelectableDocumentTemplate,
  SelectableDocumentTemplateList,
  SelectableDocumentTemplateTier,
  TierResolvedFrom,
  TierResolvedVia,
  WritingStyleProvenance,
} from './types/personalization';
