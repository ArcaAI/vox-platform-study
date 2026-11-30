/**
 * Barrel for `@arcaai/vox-node` request/response types — the v2 native,
 * consultation-bound surface (`hope.consultations.*`, `hope.agents.*`, `hope.workflows.*`, ...).
 *
 * The v1-compat, stateless summarization types (`SummaryResponse`, `PreSummaryResponse`, ...)
 * were removed outright with `hope.summarization.*` (TASK-1004 D-8, zero traffic in production) —
 * use `hope.consultations.summaries.*` instead.
 */

export { ASR_RUNTIME_DEGRADED_REASONS, isSttDegradedStatus } from './stt';

/** Capture groups — N unmixed per-mic sessions of one consultation (TASK-1100). */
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
} from './stt';
export type {
  CaptureGroupErrorCode,
  CaptureGroupStartEcho,
  CaptureMember,
  CaptureTranscriptFields,
  SpeakerRole,
  SttClockFrame,
  SttSpeakerDeclaration,
} from './stt';
export { CONTEXT_CONTENT_MAX_LENGTH } from './consultation';

/** Guardrail notices, holds and the one-call approve (TASK-1050). */
export { GUARDRAIL_HOLD_PROCESSING_REASONS, isGuardrailHoldReason } from './guardrail';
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
} from './guardrail';

/** The spoken-language selection contract shared with `apps/stt`, `@arcaai/vox`, and ALaaS (TASK-1004). */
export type {
  LanguageModeId,
  LanguageResolution,
  LanguageResolutionDegradeReason,
  LanguageResolutionParams,
  LanguageResolutionSource,
} from './language';

export type {
  GenerateSummaryRequest,
  GeneratePreSummaryRequest,
  UpdateSummaryRequest,
  ApproveSummaryRequest,
  SummaryApprovalResponse,
  AddContextRequest,
  ContextItemResponse,
  ContextItemType,
  ContextItemSource,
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
  ConsultationSummaryStructuredData,
  ConsultationSummaryResponse,
  ConsultationSummarySection,
  NoteVersionReason,
  ConsultationSummaryDuplicateAnnotation,
  JobStatusType,
  JobType,
  AsyncJobResponse,
  JobStatusResponse,
  JobStreamEvent,
} from './consultation';

/** The consultation REALTIME lifecycle — open, recording, and the live planes (TASK-933). */
export type {
  AcceptedCorrectionProposal,
  CloseConsultationRequest,
  ConsultationOpenResponse,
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
} from './consultation-realtime';

/** The STT streaming session and the `/ws/stt/stream` wire protocol (TASK-933). */
export type {
  CreateStreamSessionRequest,
  SttAudioFrame,
  SttClientMessage,
  SttCloseMessage,
  SttErrorMessage,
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
  SttMetadataSpan,
  SttTranscriptResult,
  SttWordTimestamp,
  StreamSessionResponse,
  StreamReconnectPolicy,
  AsrSessionWarning,
  AsrRuntimeDegradedReason,
  SttDegradedStatusMessage,
  StreamTicketRefreshResponse,
  StreamingSessionStatus,
} from './stt';

export { CONTEXT_PRIMITIVES } from './consultation-context-schema';

export type {
  ConsultationSchemaBundle,
  ConsultationContextSchemaDefinition,
  ContextKindDeclaration,
  ContextKindDeprecation,
  ContextOutputDeclaration,
  ContextPrimitive,
} from './consultation-context-schema';

/** Workflow invocation plane — `hope.workflows.*` and `hope.consultations.workflows.*`. */
export { TERMINAL_RUN_STATUSES, isTerminalRunStatus } from './workflow';

export type {
  StartWorkflowRunRequest,
  WorkflowClaimCheckRef,
  WorkflowRunCancelResult,
  WorkflowRunEvent,
  WorkflowRunEventPayload,
  WorkflowRunEventType,
  WorkflowRunHandle,
  WorkflowRunStatus,
  WorkflowSchemaDescription,
  WorkflowSummary,
} from './workflow';

/** Human-review plane — `hope.workflows.reviews.*` (TASK-890). */
export type { WorkflowReview, WorkflowReviewDecision, WorkflowReviewDecisionResult } from './workflow';

/** Published-Agent invocation plane — `hope.agents.*` (TASK-865). */
export type {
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
} from './agent';

/** DNA writing-style ingest — `hope.dnaWritingStyle.*` (TASK-974). */
export type {
  DnaIngestJobResponse,
  DnaIngestJobStatus,
  DnaWritingSample,
  DnaWritingSampleKind,
  DnaWritingSamplesIngestRequest,
} from './dna-writing-style';

/** The consultation LIFECYCLE vocabulary and the handle's request/response types. */
export type {
  ActivityEntry,
  ActivityKind,
  ActivityRunRecord,
  ApproveOptions,
  AttachmentCompleteResponse,
  AttachmentData,
  AttachmentInput,
  AttachmentInputKind,
  AttachmentIntentResponse,
  AttachmentKind,
  AttachmentProgressPhase,
  AttachmentResult,
  AttachmentStatus,
  CaptureHandle,
  CaptureState,
  CaptureStateName,
  CloseOptions,
  ConsultationActivityPage,
  ConsultationClosedReason,
  ConsultationCommandOptions,
  ConsultationHandleCallOptions,
  ConsultationLifecycleFields,
  ConsultationLifecycleStatus,
  ConsultationProcessing,
  ConsultationState,
  EncounterBlock,
  EncounterRecap,
  EncounterSummary,
  FeedbackInput,
  FeedbackRating,
  FeedbackReasonCode,
  FeedbackReasonCodesResponse,
  FeedbackResponse,
  FeedbackTarget,
  FeedbackTargetKind,
  GenerateSummaryOptions,
  KeyFinding,
  HistoryQuery,
  LifecycleEvent,
  LifecycleEventType,
  ReopenOptions,
  RunSummary,
  SendAttachmentOptions,
  StartCaptureOptions,
  StopCaptureOptions,
  StopResult,
} from './consultation-lifecycle';
export {
  NOTE_READY_REASON,
  isNoteReady,
  TRANSCRIPT_READY_REASON,
  CONSULTATION_NOT_STOPPED_CODE,
  isTranscriptReadyForNote,
} from './consultation-lifecycle';
/** Exclusive capture lock / stop is final (TASK-1105): the 409 codes and bodies, the capture events, the takeover close frame. */
export {
  CAPTURE_HOLDER_CREDENTIAL_CLASSES,
  CAPTURE_LIFECYCLE_EVENT_TYPES,
  CAPTURE_LOCK_ERROR_CODES,
  CAPTURE_TAKEN_OVER_CLOSE_CODE,
  CAPTURE_TAKEN_OVER_CLOSE_REASON,
} from './consultation-lifecycle';
export type {
  CaptureHeldConflictBody,
  CaptureHeldHolder,
  CaptureHolderCredentialClass,
  CaptureLifecycleEventType,
  CaptureLockErrorCode,
  ConsultationCaptureView,
  StopFinalConflictBody,
} from './consultation-lifecycle';
export { CITATION_LABEL_PATTERN, citationLabelsOf, stripCitationLabels } from './citation-labels';
