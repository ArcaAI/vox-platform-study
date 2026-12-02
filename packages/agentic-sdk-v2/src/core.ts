/**
 * @arcaai/vox/core
 *
 * Core SDK exports WITHOUT plugin dependencies.
 * This entry point provides a lightweight bundle (~200KB) for consumers
 * who don't need audio capture / backend streaming STT.
 *
 * Use this when:
 * - Building admin/dashboard apps that only need API access
 * - Server-side rendering where audio plugins aren't needed
 * - Reducing initial bundle size with lazy-loaded plugins
 *
 * @example
 * ```tsx
 * // Import only core functionality
 * import { AgenticProvider, useArca } from '@arcaai/vox/core';
 *
 * // For the full SDK, including the audio facade (`useArcaAudio`) and TTS playback:
 * import { AgenticProvider, useArca, useArcaAudio } from '@arcaai/vox';
 * ```
 *
 * @packageDocumentation
 */

// =============================================================================
// Provider
// =============================================================================

export { AgenticProvider, useAgenticContext, useSDKLogger } from './providers';
export type { AgenticProviderProps } from './providers';

// =============================================================================
// Hooks
// =============================================================================

export {
  useArca,
  // Surface the focused domain hooks (siblings of
  // useArcaSession/useArcaSummary) so consumers can use them without the useArca() aggregate.
  useArcaLiveSummary,
  // the live clinician-assist feed (grammar corrections +
  // interpreter suggestions). SSE only, no audio/ML, so it belongs in core.
  useArcaLiveAssist,
  useArcaAudio,
  useArcaConfig,
  useArcaDevices,
  useArcaContext,
  useArcaSession,
  // One handle over the whole consultation lifecycle (start/pause/stop/approve/close/reopen + attachments/feedback).
  useConsultation,
  // Surface the dedicated summary hook from the core entry.
  useArcaSummary,
  useAudioRecordings,
  useAuth,
  useConsultationChain,
  useConsultationJob,
  // TASK-974: submit a clinician's writing samples to the hidden DNA analyst agent.
  useDnaWritingStyle,
  // TASK-991: the doctor SELF-service surface over the report itself — read/edit,
  // redaction rules (written via the report PATCH), the on/off toggle, and generation.
  useDnaReport,
  // Schema discovery + the consultation-loop event stream
  useConsultationSchema,
  useConsultationWorkflow,
  useSelectableConsultationWorkflows,
  // TASK-1102: tiered personalization — resolved template + selectable set, writing-style
  // provenance, the doctor's own template bindings. Plain reads/writes: no audio, no ML.
  useDocumentTemplateResolution,
  useWritingStyleProvenance,
  useDocumentTemplatePreferences,
  // TASK-1104: the clinician notification inbox (list + badge + live per-user SSE).
  useNotifications,
  // TASK-865: the ASR Agent picker's data source (no audio/ML — a plain read).
  useSelectableAsrAgents,
  // workflow invocation (run / watch / cancel). No audio or ML, so
  // it belongs in /core: an admin or dashboard surface runs workflows too.
  useWorkflowRun,
  // TASK-1039: the run handle — one hook for a workflow OR agent run (start / text / events / result / cancel, resumable).
  useRun,
  // TASK-890: the workflow human-review surface, and invoking a published agent. Both are
  // plain reads/writes with no audio or ML, so they belong in /core alongside useWorkflowRun.
  useWorkflowReview,
  useAgentInvocation,
  useConsultationEvents,
  useArcaSttLanguageModes,
  // Native batch (pre-recorded file) transcription queue
  useBatchTranscription,
  usePolicies,
  useStorage,
  useUserSettings,
  useVoiceEmbedding,
  // Voice enrollment gate helper + the non-React checker factory it wraps —
  // plain read/derive logic (no audio/ML), so /core is the right home.
  useVoiceEnrollmentStatus,
  createVoiceEnrollmentChecker,
} from './hooks';

export type {
  BreakGlassCredentials,
  Bucket,
  CreatePolicyInput,
  Policy,
  UpdatePolicyInput,
  UseArcaAudio,
  UseArcaConfigReturn,
  UseArcaContext,
  UseArcaReturn,
  UseArcaSession,
  UseArcaSessionReturn,
  UseArcaSummary,
  UseAudioRecordingsReturn,
  UseAuthReturn,
  UseConsultationChainReturn,
  UseConsultationJobReturn,
  UseConsultationSchemaReturn,
  UseDnaWritingStyleReturn,
  PollIngestJobOptions,
  UseDnaReportReturn,
  PollDnaJobOptions,
  UseConsultationWorkflowReturn,
  UseSelectableConsultationWorkflowsReturn,
  UseSelectableConsultationWorkflowsOptions,
  UseDocumentTemplateResolutionReturn,
  UseWritingStyleProvenanceReturn,
  UseDocumentTemplatePreferencesReturn,
  InboxNotification,
  MarkAllNotificationsReadInput,
  NotificationCategory,
  NotificationStreamFrame,
  NotificationsStreamStatus,
  UseNotificationsOptions,
  UseNotificationsReturn,
  DocumentTemplateBindingKey,
  SetDocumentTemplateBindingInput,
  ClearDocumentTemplateBindingInput,
  // workflow invocation.
  StartWorkflowRunOptions,
  UseWorkflowRunOptions,
  UseWorkflowRunReturn,
  UseConsultationEventsReturn,
  ConsultationEventsStreamStatus,
  UseArcaSttLanguageModesReturn,
  UsePoliciesReturn,
  UseStorageReturn,
  UseUserSettingsReturn,
  UseVoiceEmbeddingReturn,
  VoiceProfile,
  EnrollFiles,
  EnrollOptions,
  VoiceEnrollmentTarget,
  UseVoiceEnrollmentStatusOptions,
  UseVoiceEnrollmentStatusReturn,
  VoiceEnrollmentChecker,
  UserRole,
} from './hooks';

// Typed built-in role identifiers
export { USER_ROLES } from './hooks';

// =============================================================================
// Types - Configuration
// =============================================================================

export type {
  AgenticConfig,
  ApiConfig,
  AudioPluginConfig,
  // Logging configuration types
  LoggingConfig,
  LoggingConsoleConfig,
  LoggingHighlightConfig,
  LoggingClarityConfig,
  LoggingCaptureConfig,
  LoggingLokiConfig,
  LoggingOTelConfig,
  ModelDefinition,
  ModelRegistryConfig,
  NERPluginConfig,
  // The single remaining audio pipeline stage name (TASK-1006 removed
  // `noiseFilter`/`vad` and the client-inference gate — the browser never
  // runs a model).
  AudioPluginStageName,
  PersonalizationConfig,
  PluginConfig,
  STTPluginConfig,
  // Tenant configuration types
  TenantAudioConfig,
  TenantFeatureFlags,
  TTSPluginConfig,
  UserPreferences,
} from './types';

// =============================================================================
// Types - Consultation
// =============================================================================

export type {
  Consultation,
  ConsultationStatus,
  LegacyConsultationStatus,
  CreateConsultationInput,
  OpenSessionInput,
  SessionActions,
  SessionState,
  StartRevisitInput,
  TimelineEntry,
  TimelineScope,
  UpdateConsultationInput,
} from './types';

export { CONSULTATION_STATUS_ORDER, isNewVisit, isRevisit, normalizeConsultationStatus } from './types';

// TASK-865: published-Agent selection types (business plane).
export type { AgentTask, SelectableAgent, SelectableAsrAgent } from './types';
export type { NamedEntityRecognitionInput, NamedEntityRecognitionOutput, RecognizedEntity } from './types';
export type { UseSelectableAsrAgentsReturn } from './hooks';
export type {
  UseConsultationOptions,
  UseConsultationReturn,
  ConsultationStartOptions,
  ConsultationGenerateSummaryOptions,
  ConsultationAttachmentInput,
  ConsultationAttachmentResult,
  ConsultationFeedbackInput,
  FeedbackTargetInput,
  SendAttachmentOptions,
} from './hooks';
export type { ConsultationLifecycleStatus, ConsultationProcessingState } from './types/consultation';
export { toLifecycleState } from './types/consultation';
// A note is ready when STOPPED + (IDLE with NOTE_READY | AWAITING_REVIEW); labels leave HOPE stripped.
export { isNoteReady, NOTE_READY_REASON, TRANSCRIPT_READY_REASON, isTranscriptReadyForNote, stripCitationLabels, citationLabelsOf } from '@arcaai/types';
export { LIFECYCLE_HEADER } from './core/constants';
// TASK-1101 — manual summary trigger: the typed 409 and the shared vocabulary.
export { isConsultationNotStoppedError } from './core/summary-trigger';
export { captureHolderOf, isCaptureHeldError, isCaptureTakenOverClose, isStopFinalError } from './core/capture-lock';
export type { ConsultationSummaryTrigger, SummaryTriggerMode, SummaryTriggerSource } from '@arcaai/types';
// TASK-1102 — tiered personalization vocabulary (shared with the gateway and `@arcaai/vox-node`).
export { PERSONALIZATION_ERROR_CODES, isPersonalizationErrorCode } from '@arcaai/types';
export { isPersonalizationError } from './core/personalizationErrors';
export type {
  MyDocumentTemplateAssignment,
  PersonalizationErrorCode,
  ResolvedConsultationTemplateView,
  SelectableDocumentTemplate,
  SelectableDocumentTemplateList,
  SelectableDocumentTemplateTier,
  TierResolvedFrom,
  TierResolvedVia,
  WritingStyleProvenance,
} from '@arcaai/types';
// TASK-890 (OD-F) — invoking a published agent from the browser.
export type { AgentInvocationFrame, AgentInvocationInput, AgentInvocationResult } from './types';
export type { UseAgentInvocationReturn, UseWorkflowReviewReturn } from './hooks';

export type { LiveSummarySnapshot, LiveSummarySection, LiveSummaryEntity, LiveSummaryStats, LiveSummaryVitals } from './types';
export type { LiveAssistEvent, LiveAssistSuggestion, LiveAssistProposal, LiveAssistCorrections } from './types';
export type { UseArcaLiveAssistReturn, LiveAssistStreamStatus } from './hooks';

// =============================================================================
// Types - Context
// =============================================================================

export type {
  AddContextInput,
  CaseNoteInput,
  ContextActions,
  ContextFilters,
  ContextItem,
  ContextItemType,
  ContextSource,
  ContextState,
  ContextVersionEntry,
  MedicalCodes,
  MedicalEntity,
  MedicalEntityType,
  NERData,
} from './types';

// Audio recording types (dual-capture X8)
export type { AudioRecording, AddAudioRecordingInput } from './types';

// =============================================================================
// Types - Consultation Context Schema
// =============================================================================

export type {
  ConsultationContextSchemaDefinition,
  ConsultationSchemaBundle,
  // the discovery answer returned by `useConsultationWorkflow`, and the selectable
  // set returned by `useSelectableConsultationWorkflows`.
  ConsultationWorkflow,
  SelectableConsultationWorkflow,
  ContextKindDeclaration,
  ContextKindDeprecation,
  ContextOutputDeclaration,
  ContextPrimitive,
  LoopEvent,
} from './types';

export { CONTEXT_PRIMITIVES, findConsultationContextKind, isConsultationContextKindDeprecated } from './types';

// =============================================================================
// Types + guards — workflow invocation
// =============================================================================

export type {
  TerminalRunStatus,
  WorkflowRunEvent,
  WorkflowRunEventPayload,
  WorkflowRunEventType,
  WorkflowRunHandle,
  WorkflowRunStatus,
  WorkflowSchemaDescription,
  WorkflowSummary,
  // TASK-890 — the human-review surface of a run.
  WorkflowReview,
  WorkflowReviewDecision,
  WorkflowReviewDecisionResult,
} from './types';

export { TERMINAL_RUN_STATUSES, isTerminalRunStatus } from './types';

// TASK-1039 — `useRun`'s types, and the errors it reports by name.
export type { StartRunOptions, UseRunOptions, UseRunReturn } from './hooks';
export type { RunEvent } from './core/run/runState';
export type { RunStatus, RunResult, RunError, RunEventV2, RunEventType, RunGuardrailNotice } from './core/run/run-protocol';
export { guardrailNoticeProblems, isRunGuardrailNotice } from './core/run/run-protocol';
export { RunFailedError, RunResultError, RunResultIntegrityError } from './core/run/errors';
export { RunStreamInterruptedError } from './core/run/RunStreamClient';

// TASK-1050 — guardrail notices, the typed 422 / 503 errors, and the hold helpers.
export type { GuardrailNotice } from './core/guardrail';
export {
  EGRESS_REDACTION_UNAVAILABLE_CODE,
  EgressRedactionUnavailableError,
  GUARDRAIL_BLOCKED_PROBLEM_TYPE,
  GUARDRAIL_HOLD_PROCESSING_REASONS,
  GuardrailBlockedError,
  GuardrailHoldError,
  isGuardrailHoldReason,
  isGuardrailNotice,
  mergeGuardrailNotices,
} from './core/guardrail';
export type {
  GuardrailAcknowledgementVia,
  GuardrailApproveRequestAdditions,
  GuardrailApproveResponseAdditions,
  GuardrailHoldResolution,
  GuardrailNoticeAcknowledgement,
  HoldResolution,
} from '@arcaai/types';

/**
 * The reserved run-identity keys and their detector — exported so a caller can
 * validate an `input` object BEFORE handing it to `start()` (e.g. while
 * building it from form fields), rather than catching the throw.
 */
export { RESERVED_RUN_IDENTITY_KEYS, ReservedRunIdentityError, reservedRunIdentityKeysIn } from './hooks';

// =============================================================================
// Types - Audio
// =============================================================================

export type {
  AudioActions,
  AudioOptions,
  AudioPluginStates,
  AudioState,
  PluginState,
  STTPluginState,
  TranscriptionResult,
  TranscriptionSegment,
  // WS-B store segment + word-level timestamps it now carries
  TranscriptSegment,
  // TASK-985 M-27 — the live partial plus its commit geometry (transport only).
  SttInterim,
  TranscriptWord,
  VADEvent,
  VADEventType,
  // argument/return shapes of already-public audio surfaces
  // (`audio.start(options)`, dual capture, the store's pipeline/connection
  // state). Types only: erased at build, so `/core` stays audio-code-free.
  ActivePipelineInfo,
  AudioProcessingConstraints,
  AudioStartOptions,
  DualCaptureResult,
  SttConnectionState,
} from './types';

// =============================================================================
// Types - Summary
// =============================================================================

export type {
  AsyncJobResponse,
  // Widened comprehensive summary options.
  ComprehensiveSummaryGenerationOptions,
  ComprehensiveSummaryOptions,
  ComprehensiveSummaryResponse,
  // Summary tagging input.
  CreateSummaryTagInput,
  DNAStyle,
  DNAStyleData,
  NEREntity,
  PreSummaryOptions,
  SummaryActions,
  SummaryApprovalResponse,
  // Story 148: Summary approval
  SummaryApprovalStatus,
  // Canonical summary-generation options.
  SummaryGenerationOptions,
  SummaryJobStatus,
  SummaryMeta,
  SummaryOptions,
  SummaryResponse,
  NoteVersionReason,
  SummaryState,
  // Summary tag.
  SummaryTag,
  SummaryVersionEntry,
  // WS-3: Summary versioning
  UpdateSummaryOptions,
  // Version diff result.
  VersionDiff,
} from './types';

// =============================================================================
// Types - Provenance / Citations
// =============================================================================

export type {
  CitationClaim,
  CitationsMap,
  ClaimEvidence,
  ClaimStatus,
  ClinicalReviewData,
  DocumentSectionGroup,
  DocumentSectionKey,
  DocumentSectionSpec,
  HighlightSegment,
  LegacySoapSectionCode,
  SensorScores,
  // Deprecated aliases of DocumentSectionKey / DocumentSectionGroup.
  SoapSection,
  SoapSectionGroup,
  TranscriptSource,
} from './types';

// =============================================================================
// Types - DNA Writing Style (SDK-207 WS-4)
// =============================================================================

export type {
  DnaGenerateInput,
  DnaJobResult,
  DnaJobStatus,
  DnaReport,
  DnaReportData,
  DnaReportWithFallback,
  DnaStyleVersion,
  DnaUpdateInput,
} from './types';

// DNA aggregate dashboard types
export type { DnaDashboard, DnaDashboardDailyCount, DnaDashboardRecentActivity, DnaDashboardUsageEntry } from './types';

// DNA writing-sample ingest types (TASK-974, business plane)
export type { DnaWritingSampleKind, DnaWritingSample, DnaWritingSamplesIngestInput, DnaIngestJobResponse, DnaIngestJobStatus } from './types';

// =============================================================================
// Types - Prompt Template (SDK-207 WS-4)
// =============================================================================

export type {
  AssignDepartmentPromptInput,
  CreatePromptInput,
  DepartmentPromptField,
  PromptListFilters,
  PromptTemplate,
  PromptTemplateCategory,
  PromptTemplateStatus,
  PromptTestMetrics,
  PromptTestResult,
  PromptVariable,
  PromptVersion,
  UpdatePromptInput,
} from './types';

// =============================================================================
// Types - Diff (SDK-207 WS-4)
// =============================================================================

export type { DiffChange, DiffMode, DiffResult, DiffStats, PromptVersionDiff, PromptVersionDiffField } from './types';

// =============================================================================
// Types - STT Streaming
// =============================================================================

export type {
  AiModelResponse,
  AsrPipelineResponse,
  CreateStreamingSessionRequest,
  LanguageMode,
  LanguageModeCatalog,
  StreamingSessionResponse,
  StreamingSessionStatus,
  TranscriptionJobResponse,
  TranscriptionJobStatusCounts,
  WsAudioFrame,
  WsClientMessage,
  WsCloseMessage,
  WsErrorMessage,
  WsMetadataMessage,
  WsMetadataSpan,
  WsServerMessage,
  WsStatusMessage,
  AsrDegradation,
  // TASK-985 M-22/M-43 — the two frames that used to fall into the client's
  // "unknown message type" branch.
  WsReadyMessage,
  WsAudioAckMessage,
  WsGapMessage,
  WsStopMessage,
  WsTranscriptResult,
  WsWordTimestamp,
} from './types';

export { AiModelDownloadStatus, ResourceStatus, TranscriptionJobStatus, TranscriptionJobType } from './types';

// =============================================================================
// Types - Language selection (TASK-1004)
// =============================================================================

export type {
  LanguageModeId,
  LanguageResolution,
  LanguageResolutionDegradeReason,
  LanguageResolutionParams,
  LanguageResolutionSource,
} from './types';

// =============================================================================
// Types - Common
// =============================================================================

export type {
  AgenticErrorCode,
  AgenticEventHandler,
  AgenticEventType,
  AllowedPageSize,
  AsyncStatus,
  HookStatus,
  PaginatedResponse,
  PaginationParams,
} from './types';

export { AgenticError, DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from './types';

export type { AuthUser, ImpersonateResponse, AdminImpersonateOptions, LoginResponse } from './types/auth';

// Monitoring + platform runtime metrics types
export type { HeartbeatRecord, ServiceSessionCount, ServiceUptime, SessionCounts } from './types';
export type {
  ConsumptionConsultations,
  ConsumptionRollup,
  OpenSockets,
  PlatformMetrics,
  PlatformModelMetric,
  PlatformModelsSummary,
  PlatformServiceMetric,
  RequestVolumePoint,
} from './types';

// Settings + OCC error — exported here so
// admin-UI consumers can `instanceof ConfigConflictError` without
// pulling in audio/STT plugin code.
export type {
  CreateGlobalSettingInput,
  CreateUserSettingInput,
  GlobalSetting,
  UpdateGlobalSettingInput,
  UpdateUserSettingInput,
  UserSetting,
} from './types';
export { ConfigConflictError } from './types';

// Frontend pipeline config types (incl. CaptureMode/TranscriptionMode)
export type { CaptureMode, FrontendPipelineConfigJson, TenantFrontendConfig, TranscriptionMode, UpsertTenantFrontendConfigInput } from './types';

// =============================================================================
// Types - Global-admin ops surfaces
// =============================================================================

export type {
  BulkJobActionResult,
  JobDetail,
  JobOptions,
  JobStatusFilter,
  JobSummary,
  ListJobsParams,
  PaginatedJobs,
  PrismaStudioStatus,
  QueueJobCounts,
  QueueStats,
  RateLimitPolicy,
  RateLimitRoutePolicy,
  RateLimitTierName,
  RateLimitTierPolicy,
  RateLimitValueSource,
  RedisHealth,
  SetRateLimitRouteInput,
  SetRateLimitTierInput,
} from './types';

// =============================================================================
// Constants - Endpoint Definitions
// =============================================================================

export {
  AUDIO_RECORDING_ENDPOINTS,
  AUTH_ENDPOINTS,
  CONSULTATION_ENDPOINTS,
  CONSULTATION_JOB_ENDPOINTS,
  CONTEXT_ENDPOINTS,
  // TASK-974: DNA writing-style sample ingest (business plane).
  DNA_WRITING_STYLE_ENDPOINTS,
  // TASK-1102: document-template selection endpoints.
  DOCUMENT_TEMPLATE_ENDPOINTS,
  ENTITLEMENTS_ENDPOINTS,
  ENTITY_ENDPOINTS,
  HEALTH_ENDPOINTS,
  MY_TENANT_ENDPOINTS,
  NLP_ENDPOINTS,
  PERSONALIZATION_ENDPOINTS,
  POLICY_ENDPOINTS,
  STORAGE_ENDPOINTS,
  STT_ENDPOINTS,
  SUMMARY_ENDPOINTS,
  TEXT_ENDPOINTS,
  USER_SETTINGS_ENDPOINTS,
  VOICE_EMBEDDING_ENDPOINTS,
} from './core/constants';

// =============================================================================
// Types - Models
// =============================================================================

export type {
  AvailableSttModel,
  ModelLoadingStates,
  ModelLoadOptions,
  ModelLoadProgress,
  ModelLoadStatus,
  ModelRegistryActions,
  ModelRegistryState,
  SelectedModels,
  SttTask,
} from './types';

export { DEFAULT_AVAILABLE_STT_MODELS, DEFAULT_MODELS, DEFAULT_STT_MODELS, DEFAULT_VAD_MODELS } from './types';

// =============================================================================
// Utilities
// =============================================================================

export {
  // TEXT error → AgenticErrorCode classification helpers.
  classifyHttpError,
  classifyTextError,
  // SDK-207 WS-4: Diff utilities
  computeDiff,
  computePromptDiff,
  computeSummaryDiff,
  createUnifiedPatch,
  // Cursor (keyset) response normalizer (offset sibling: extractPaginated).
  extractCursorPaginated,
  extractPromptVariables,
  formatDate,
  formatDateTime,
  formatRelativeTime,
  // Idempotency-Key helpers.
  generateIdempotencyKey,
  getErrorCode,
  getErrorMessage,
  getToday,
  isAgenticError,
  isAuthError,
  isNetworkError,
  isRetriableError,
  isSameDay,
  parseDate,
  // Stories 117-118: Prompt variable substitution
  substitutePromptVariables,
  validatePromptVariables,
  withIdempotencyKey,
  wrapError,
  // Provenance/citations helpers for the review UI.
  SOAP_SECTIONS,
  SOAP_SECTION_LABELS,
  labelForSection,
  isNeedsAttention,
  sortClaimsByAttention,
  selectClaimsNeedingAttention,
  groupClaimsBySection,
  buildTranscriptHighlights,
  confidencePercent,
} from './utils';

// Cursor page result type (PageResult<T>-shaped),
// returned by `extractCursorPaginated`.
export type { CursorPageResult } from './utils';

// =============================================================================
// Core Classes (Advanced Usage)
// =============================================================================

export { AgenticClient } from './core/AgenticClient';
export { ConfigManager, type ConfigManagerOptions } from './core/ConfigManager';
export type { AppConfig, DeepPartial, TextConfig } from './core/ConfigSchema';
export { ModelRegistry, type ModelLoadProgressCallback } from './core/ModelRegistry';
export { PersonalizationManager, type PreferencesChangeCallback } from './core/PersonalizationManager';

// =============================================================================
// STT Streaming Clients
// =============================================================================

export { FileTranscriptionService, type FileTranscribeOptions } from './core/FileTranscriptionService';
export {
  BatchTranscriptionQueue,
  DEFAULT_BATCH_LIMITS,
  type BatchQueueItem,
  type BatchItemStatus,
  type BatchRejectionReason,
  type BatchTranscriptSegment,
  type BatchTranscriptionLimits,
  type BatchTranscriptionOptions,
  type BatchTranscriptionQueueConfig,
} from './core/BatchTranscriptionQueue';
export { probeAudioDurationSeconds, type ProbeAudioDurationOptions } from './core/audioDuration';
export type { UseBatchTranscriptionProps, UseBatchTranscriptionReturn, BatchTranscriptionLimitsResponse } from './hooks/useBatchTranscription';
export { SSEClient, type SSEConnectOptions } from './core/SSEClient';

/**
 * The WebSocket lane of a workflow run stream (TASK-931), exported alongside `SSEClient` for
 * the same reason: a surface that wants to watch a run outside `useWorkflowRun` — a worker, a
 * non-React shell — needs the client, not just the hook. `SocketUnavailableError` is exported
 * so that refusal is catchable by name rather than by message.
 */
export {
  SocketUnavailableError,
  WorkflowRunSocketClient,
  resolveWorkflowSocketUrl,
  workflowRunStreamTicketPath,
  type WorkflowRunStreamTicket,
} from './core/WorkflowRunSocketClient';

// Dual-stream recorder (dual-capture X8): records raw + processed
// tracks in parallel via two MediaRecorders.
export { DualStreamRecorder } from './core/DualStreamRecorder';
export type { DualStreamRecorderOptions, DualStreamRecorderResult } from './core/DualStreamRecorder';
export { StreamingSessionManager, type SessionManagerStatus } from './core/StreamingSessionManager';
export { SttWebSocketClient, type WsConnectOptions, type WsReconnectOptions, type WsDrainOptions } from './core/SttWebSocketClient';

// =============================================================================
// Store (Advanced Usage)
// =============================================================================

// The PUBLIC `useAgenticStore` stays the @deprecated
// module singleton so external importers (`import { useAgenticStore } from
// '@arcaai/vox'`) keep working without an <AgenticProvider>. Internal SDK code
// uses the context-backed `useAgenticStore` from `./store` instead (per-tenant
// isolation, audit C-1).
export { agenticStoreSingleton as useAgenticStore } from './store/agenticStore';
export type { AgenticActions, AgenticState } from './store/agenticStore';

// Publicly expose the per-provider, context-backed
// store accessors. Consuming apps MUST read
// provider-initialized state through these, NOT the inert @deprecated
// `useAgenticStore` singleton above (no provider initializes it, so its
// `apiClient`/`configManager`/`logger` stay `null` forever).
// - `useArcaStore` is the SAME context-backed hook the SDK uses internally
//   (`useStore(useStoreApi(), selector)`), just under the public name.
// - `useStoreApi` returns the nearest provider's `StoreApi` for imperative
//   `.getState()` reads inside callbacks/loops.
// Both fail loud (throw) outside an <AgenticProvider>, never the singleton.
export { useAgenticStore as useArcaStore, useStoreApi } from './store/agenticStore';
export type { AgenticStoreApi } from './store/agenticStore';

// EXPORTED audio-drop selectors. The external vox consultation UI
// reads the drop signal via `useArcaStore(selectAudioDropped)` /
// `useArcaStore(selectAudioDegraded)` (never a direct store import; select
// atomically). `selectAudioDropped` → per-session dropped-frame count;
// `selectAudioDegraded` → session-sticky "audio was lost" latch.
export { selectAudioDropped, selectAudioDegraded } from './store/agenticStore';

// Constants — defaults and plugin configs (endpoints exported above)
export { DEFAULT_NER_CONFIG, DEFAULT_STT_CONFIG, DEFAULT_SYNC_INTERVAL, DEFAULT_TIMEOUT, STORAGE_KEYS } from './core/constants';

// =============================================================================
// Logging (Advanced Usage)
// =============================================================================

export {
  // Transports
  ConsoleTransport,
  // Logger factory
  createSDKLogger,
  createTraceparent,
  extractTraceContext,
  // Utilities
  generateId,
  generateSpanId,
  generateTraceId,
  getGlobalLogger,
  HighlightTransport,
  LOG_LEVEL_VALUES,
  LokiTransport,
  OTelTransport,
  safeStringify,
  SDKLogger,
  serializeError,
  setGlobalLogger,
} from './core/logger';

export type {
  ConsoleTransportConfig,
  CorrelationContext,
  ErrorContext,
  HighlightTransportConfig,
  HttpMeta,
  // Transport types
  ILogTransport,
  // Logger types
  ISDKLogger,
  LogEntry,
  LoggerConfig,
  LogLevel,
  LogMeta,
  LokiTransportConfig,
  OperationContext,
  OperationTimer,
  OTelTransportConfig,
  ResourceInfo,
  SDKMeta,
  // Context types
  TraceContext,
  UserContext,
} from './core/logger';
