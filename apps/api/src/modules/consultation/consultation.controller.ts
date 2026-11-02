import {
  IConsultationService,
  IContextService,
  ISummaryService,
  TimelineService,
  ComprehensiveSummaryRequest,
  OpenConsultationRequest,
  UpdateConsultationRequest,
  ConsultationResponse,
  ConsultationWorkflowResponse,
  SelectableConsultationWorkflowListResponse,
  PaginatedConsultationResponse,
  AddContextRequest,
  AddAudioRecordingRequest,
  AudioRecordingResponse,
  UpdateContextRequest,
  ContextItemResponse,
  ContextItemVersionResponse,
  VersionDiffResponse,
  ComprehensiveSummaryResponse as ComprehensiveSummaryResponseDto,
  GenerateSummaryRequest,
  GeneratePreSummaryRequest,
  UpdateSummaryRequest,
  SummaryApprovalRequest,
  SummaryResponse,
  SummaryProvenanceResponse,
  AggregateNerResponse,
  ConsultationTimelineResponse,
  HttpMethod,
  PolicyEngine,
  AppAbility,
  ITagService,
  CreateTagRequest,
  TagResponse,
  TagDtoMapper,
  LiveDocumentationService,
  StartRecordingRequest,
  StopRecordingRequest,
  RecordingStateResponse,
  IHighlightService,
  CreateHighlightRequest,
  HighlightResponse,
  // Lane D — the REST half of the DocumentSection state machine.
  IDocumentSectionService,
  DocumentSectionResponse,
  UpdateDocumentSectionRequest,
  HarnessProgressService,
  HarnessAssuranceService,
  HarnessLiveAssistService,
  // dedicated Redis subscriber for the trajectory SSE relay.
  RedisSubscriberService,
  // Consultation-loop lifecycle signal caller.
  LoopContextSignalService,
  // TASK-932 S2-4 — the `global-kv` cascade (tenant row -> SYSTEM row ->
  // descriptor default) the sharing gate resolves through.
  CONSULTATION_SHARING_ENABLED_KEY,
  TenantSettingsService,
  // The consultation lifecycle (start / pause / stop / approve / close / reopen) and the episode reads.
  IConsultationLifecycleService,
  IConsultationLifecycleServiceToken,
  // TASK-1100 — a capture-group start (`sessionIds`).
  LifecycleBadRequestCode,
  lifecycleBadRequest,
  type StartCaptureGroup,
  type StartLiveDocumentationParams,
  // TASK-1105 — the exclusive capture lock: the credential principal and GET :id `capture`.
  type CapturePrincipal,
  ConsultationDtoMapper,
  IConsultationEncounterService,
  IConsultationEncounterServiceToken,
  EncounterResponse,
  IMediaService,
  IBlobStorageService,
  parseStorageUri,
  // TASK-1102 — the sticky document-template choice and the consultation personalization reads.
  IDocumentTemplateOverrideService,
  ISummaryTriggerService,
  ConsultationDocumentTemplateResponse,
  ConsultationWritingStyleResponse,
  SelectableDocumentTemplateListResponse,
  // TASK-1103 — the clinician list / history queries and the note EMR-sync write.
  ListConsultationsQuery,
  PatientHistoryQuery,
  IExternalSyncService,
  SetExternalSyncRequest,
  ExternalSyncResponse,
} from '@arcaai/applications';
import type { ClinicalCaller as LifecycleCaller } from '@arcaai/applications';
import {
  Controller,
  Body,
  Param,
  Inject,
  Query,
  ParseIntPipe,
  Headers,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  Logger,
  Optional,
  Get,
  Sse,
  HttpCode,
  HttpException,
  HttpStatus,
  // TASK-972 Lane 4 — the finish half of this plane has to know WHICH credential is
  // calling, and only the request object carries all three principals (see `callerOf`).
  Req,
  Post,
  UseInterceptors,
  type MessageEvent,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiHeader,
  ApiOkResponse,
  ApiParam,
  ApiProperty,
  ApiPropertyOptional,
  ApiQuery,
  ApiResponse,
  ApiOperation,
} from '@nestjs/swagger';
import { Observable } from 'rxjs';
// `@RequiresIfMatch()` + `@ExpectedVersion()` gate the OCC-enforced note-content
// PATCH/POST routes on this controller.
import {
  ApiDeprecated,
  ApiEndpoint,
  Authorize,
  RequiredScopes,
  RequiredSvcScopes,
  RequiresIfMatch,
  ExpectedVersion,
  RequiresConsent,
} from '../../decorators';
import { StreamSessionTenantBindingService, TenantOwnedResource, type StreamSessionBinding } from '../../common';
import { StreamScope } from '../auth';
import { ClsService } from 'nestjs-cls';
import type { IActiveUserContext } from '@arcaai/applications';
import { ChainSummaryService, sseFromRedisChannel } from '@arcaai/applications';
import { IConsultationJobService } from '@arcaai/applications';
import { INoteGenerationService, GenerationTrigger } from '@arcaai/applications';
import { ConsentPurpose, ResourceType } from '@arcaai/domains';
import type { RequestWithAuth } from '../../types/request-with-auth';
import {
  ApproveConsultationRequest,
  CaptureHeldConflictResponse,
  CaptureStateResponse,
  CloseConsultationRequest,
  ConsultationRecordingResponse,
  ReopenConsultationRequest,
  StartConsultationRequest,
  StopConsultationRequest,
  StopResultResponse,
} from './dto';
import { ConsultationLifecycleVocabularyInterceptor } from './consultation-lifecycle-vocabulary.interceptor';
import { summaryTranscriptionNotAccepted } from './summary-transcription-refusal';

/**
 * TASK-972 Lane 4 — `ClinicalCaller` as the applications layer declares it
 * (`services/consultation/summary/clinician-attribution.ts`).
 *
 * DERIVED from the service signature rather than imported, because that module is deliberately
 * not on the `@arcaai/applications` barrel: it exports the RULE (`resolveAttributedClinician`,
 * `assertAttributedClinicianInTenant`) plus this type, and the rule belongs to the two services
 * that own it, not to every consumer of the package. Deriving keeps the controller in lockstep
 * with the type — a field added there is a type error here — without widening a public surface.
 */
type ClinicalCaller = NonNullable<NonNullable<Parameters<ISummaryService['updateSummary']>[2]>['caller']>;

/** `summary/latest` 404 for a consultation whose summary is not written yet (vs a missing consultation). */
const SUMMARY_NOT_READY_CODE = 'SUMMARY_NOT_READY';

/** `GET :id/recording` 404 for a consultation with no recorded audio yet (vs a missing consultation). */
const RECORDING_NOT_READY_CODE = 'RECORDING_NOT_READY';

/**
 * Lifetime of the presigned recording-part URLs. Mirrors the other presigned media reads
 * (`StorageController`, the context timeline): long enough to play a consultation through.
 */
const RECORDING_URL_TTL_SECONDS = 3600;

/**
 * The one-release window of the pre-lifecycle routes (recording start/stop, prime, per-summary
 * approve). `removeIn` is the deprecation-register placeholder; `sunsetAt` is the RFC 8594 date
 * clients see until the owner names the release.
 */
const LIFECYCLE_ALIAS_DEPRECATION = { ticket: 'TASK-1045', removeIn: 'R5', sunsetAt: 'Sun, 31 Jan 2027 00:00:00 GMT' } as const;

/** The recording manifest the transcript-record service keeps on the AUDIO_RECORDING item (`metaData.manifest`). */
interface RecordingManifestPart {
  audioRecordingId: string;
  mediaId: string;
  encounterSeq: number;
  startMs: number;
  durationMs: number;
}
interface RecordingManifest {
  codec: string | null;
  totalMs: number;
  parts: RecordingManifestPart[];
}

function recordingManifestOf(metadata: Record<string, unknown> | undefined): RecordingManifest | null {
  const manifest = metadata?.manifest as Partial<RecordingManifest> | undefined;
  if (!manifest || !Array.isArray(manifest.parts)) return null;
  return {
    codec: typeof manifest.codec === 'string' ? manifest.codec : null,
    totalMs: typeof manifest.totalMs === 'number' ? manifest.totalMs : 0,
    parts: manifest.parts,
  };
}

/** The controller's credential view, in the shape the lifecycle service reads. */
function toLifecycleCaller(caller: ClinicalCaller): LifecycleCaller {
  switch (caller.credentialClass) {
    case 'service-account':
      return { isMachine: true, serviceAccountId: caller.principalId };
    case 'api-key':
      return { isMachine: true, apiKeyId: caller.principalId, ...(caller.boundUserId ? { userId: caller.boundUserId } : {}) };
    default:
      return { isMachine: false, userId: caller.principalId };
  }
}

/**
 * The If-Match version of an approve. `@RequiresIfMatch()` answers 428 before the handler runs; this
 * keeps the same answer for an in-process caller that reached the handler without one.
 */
function requireExpectedVersion(expectedVersion: number | undefined): number {
  if (expectedVersion === undefined) {
    throw new HttpException(
      { code: 'PRECONDITION_REQUIRED', message: 'If-Match header is required for this operation.' },
      HttpStatus.PRECONDITION_REQUIRED,
    );
  }
  return expectedVersion;
}

/** `?encounter=n` on the section reads: encounters are 1-based, so anything below 1 is a 400. */
function assertEncounterSeq(encounter: number | undefined): void {
  if (encounter !== undefined && encounter < 1) {
    throw new BadRequestException('encounter must be a positive integer.');
  }
}

/** The real lifecycle status of a consultation response, whatever its `status` was projected to. */
function lifecycleStatusOf(consultation: ConsultationResponse): string | undefined {
  return consultation.lifecycle?.status ?? consultation.status;
}

class AsyncJobResponseDto {
  @ApiProperty({ description: 'Async job ID' })
  jobId: string;

  @ApiProperty({ description: 'Job status', enum: ['pending', 'processing', 'completed', 'failed'] })
  status: 'pending' | 'processing' | 'completed' | 'failed';

  @ApiProperty({ description: 'Associated consultation ID' })
  consultationId: string;

  @ApiProperty({ description: 'Job creation timestamp' })
  createdAt: string;

  @ApiPropertyOptional({ description: 'Job progress percentage (0-100)' })
  progress?: number;

  @ApiPropertyOptional({ description: 'Job result (partial summary)' })
  result?: Partial<SummaryResponse>;

  @ApiPropertyOptional({ description: 'Error message if job failed' })
  errorMessage?: string;

  constructor(data: {
    jobId: string;
    status: 'pending' | 'processing' | 'completed' | 'failed';
    consultationId: string;
    createdAt: string;
    progress?: number;
    result?: Partial<SummaryResponse>;
    errorMessage?: string;
  }) {
    this.jobId = data.jobId;
    this.status = data.status;
    this.consultationId = data.consultationId;
    this.createdAt = data.createdAt;
    this.progress = data.progress;
    this.result = data.result;
    this.errorMessage = data.errorMessage;
  }
}

class SummaryApprovalResponseDto {
  @ApiProperty({ description: 'Context item ID of the approved summary' })
  contextItemId: string;

  @ApiProperty({ description: 'Approval status' })
  approvalStatus: string;

  @ApiProperty({ description: 'User ID who approved' })
  approvedBy: string;

  @ApiProperty({ description: 'Approval timestamp' })
  approvedAt: string;

  constructor(data: { contextItemId: string; approvalStatus: string; approvedBy: string; approvedAt: string }) {
    this.contextItemId = data.contextItemId;
    this.approvalStatus = data.approvalStatus;
    this.approvedBy = data.approvedBy;
    this.approvedAt = data.approvedAt;
  }
}

class OkResponseDto {
  @ApiProperty({ description: 'Success indicator', example: true })
  ok: true;

  constructor() {
    this.ok = true;
  }
}

type LiveCaptureGroupParam = NonNullable<StartLiveDocumentationParams['captureGroup']>;

/**
 * TASK-1100 review A — the group a start hands the live note: the group's live membership with the
 * started session(s) first (in the order named), and without any other member on a started
 * session's mic — that member is the one a hot-swap replaces, so the live note supersedes exactly
 * that tap. The lifecycle keeps the FULL membership: its durable supersede needs the replaced one.
 */
function liveCaptureGroup(group: StartCaptureGroup, startedSessionIds: readonly string[]): LiveCaptureGroupParam {
  type Member = StartCaptureGroup['members'][number] & { speakerRole?: StreamSessionBinding['speakerRole'] };
  const members = group.members as ReadonlyArray<Member>;
  const started = new Set(startedSessionIds);
  const startedMembers = startedSessionIds
    .map((sessionId) => members.find((member) => member.sessionId === sessionId))
    .filter((member): member is Member => member !== undefined);
  const startedMics = new Set(startedMembers.map((member) => member.micId));
  const siblings = members.filter((member) => !started.has(member.sessionId) && !startedMics.has(member.micId));
  return {
    captureGroupId: group.captureGroupId,
    members: [...startedMembers, ...siblings].map(({ sessionId, micId, speakerRole }) => ({
      sessionId,
      micId,
      ...(speakerRole ? { speakerRole } : {}),
    })),
  };
}

@ApiBearerAuth()
@ApiTags('consultations')
@Controller('consultations')
@Authorize()
// CLASS-level default for the ~42 consultation routes that carried
// no API-key declaration (context items, transcriptions, highlights, recording
// control, streams, entity extraction). The 11 summarization/session routes
// that already carry their own finer method-level @RequiredScopes are
// UNAFFECTED — Reflector.getAllAndOverride takes the method's value first, so
// this only fills the gaps.
@RequiredScopes('consultation:session:write')
// Older clients read the previous status vocabulary unless they send `X-Hope-Lifecycle: 2`.
@UseInterceptors(ConsultationLifecycleVocabularyInterceptor)
export class ConsultationController {
  private readonly logger = new Logger(ConsultationController.name);

  constructor(
    @Inject(IConsultationService)
    private readonly consultationService: IConsultationService,
    @Inject(IContextService)
    private readonly contextService: IContextService,
    @Inject(ISummaryService)
    private readonly summaryService: ISummaryService,
    private readonly chainSummaryService: ChainSummaryService,
    @Inject(IConsultationJobService)
    private readonly consultationJobService: IConsultationJobService,
    // the single seam every note-generation entry point routes
    // through. `generateSummaryAsync` calls it directly now that
    // the legacy `SummaryProcessor`/`createSummaryJob` dispatch it used to
    // rely on has been deleted.
    @Inject(INoteGenerationService)
    private readonly noteGenerationService: INoteGenerationService,
    private readonly timelineService: TimelineService,
    private readonly cls: ClsService<IActiveUserContext>,
    private readonly policyEngine: PolicyEngine,
    // TASK-932 S2-4 — replaces the raw `GlobalSettingRepository` this controller
    // used to read the sharing flag from directly (a rule-05 violation: a
    // controller holds no business logic and no data access). Same position, so
    // the positional test fixtures below keep their arity.
    private readonly tenantSettings: TenantSettingsService,
    @Inject(ITagService)
    private readonly tagService: ITagService,
    // Clinical Workflow Playground (WS1/WS2) — per-consultation realtime watcher.
    private readonly liveDocumentationService: LiveDocumentationService,
    @Inject(IHighlightService)
    private readonly highlightService: IHighlightService,
    private readonly harnessProgressService: HarnessProgressService,
    private readonly harnessAssuranceService: HarnessAssuranceService,
    // relays `consultation:live-assist:{id}` (interpreter
    // suggestions + correction proposals) to the clinician surface.
    private readonly harnessLiveAssistService: HarnessLiveAssistService,
    // dedicated Redis subscriber for the trajectory SSE relay.
    private readonly redisSubscriber: RedisSubscriberService,
    // Best-effort consultation-loop lifecycle signals
    // (`signalConsultationEnding`/`signalLoopCancel`); gated inside that service
    // by the tenant's `agenticLoop` subscription entitlement composed with the
    // `harness.loop.emergencyStop` platform veto, and never lets a
    // harness failure surface here.
    private readonly loopContextSignalService: LoopContextSignalService,
    // Lane D — the CLINICIAN writer for `DocumentSection`, counterpart to the
    // flush writer inside `liveDocumentationService`. Appended LAST so the
    // positional test fixtures below keep their arity (this file's own warning:
    // "the count is the contract").
    @Inject(IDocumentSectionService)
    private readonly documentSectionService: IDocumentSectionService,
    // The lifecycle commands and the episode reads. Appended after the existing parameters, and
    // optional to the compiler only, so the positional fixtures keep their arity — Nest still
    // resolves all four (none carries `@Optional()`), so a missing provider fails the boot.
    @Inject(IConsultationLifecycleServiceToken)
    private readonly lifecycleService?: IConsultationLifecycleService,
    @Inject(IConsultationEncounterServiceToken)
    private readonly encounterService?: IConsultationEncounterService,
    // `GET :id/recording` presigns each recording part's stored object.
    @Inject(IMediaService)
    private readonly mediaService?: IMediaService,
    @Inject(IBlobStorageService)
    private readonly blobStorage?: IBlobStorageService,
    // TASK-1102 — the sticky template choice (`open`, `summary/async`) and the three
    // personalization reads. Provided globally by `DocumentTemplateOverrideServiceModule`;
    // `@Optional()` so a composition without it answers 503 on those paths, not a boot failure.
    @Optional()
    @Inject(IDocumentTemplateOverrideService)
    private readonly documentTemplateOverride?: IDocumentTemplateOverrideService,
    // TASK-1101 — the manual-trigger refusal on `summary/async` (OD-4). Appended last, like the
    // two before it, so the positional fixtures keep their arity; absent => 503, never a silent pass.
    @Inject(ISummaryTriggerService)
    private readonly summaryTrigger?: ISummaryTriggerService,
    // TASK-1103 (AC-6) — the note EMR-sync write. Appended last so the positional fixtures keep their
    // arity; Nest still resolves it (no `@Optional()`), so a missing provider fails the boot.
    @Inject(IExternalSyncService)
    private readonly externalSyncService?: IExternalSyncService,
    // TASK-1100 — the STT session bindings a capture-group `start { sessionIds }` is checked against
    // (owner, tenant, consultation, group). Appended last for the positional fixtures; `@Optional()`
    // so a composition without it answers 503 on a group start, and a single-id start is unchanged.
    @Optional()
    @Inject(StreamSessionTenantBindingService)
    private readonly streamSessionBinding?: Pick<StreamSessionTenantBindingService, 'lookupBinding' | 'lookupFinalized' | 'listGroupMembers'>,
  ) {}

  /** A provider DI always supplies (see the constructor); absent only in a fixture that does not exercise it. */
  private wired<T>(dependency: T | undefined, name: string): T {
    if (dependency === undefined) {
      throw new ServiceUnavailableException(`${name} is not wired on this gateway`);
    }
    return dependency;
  }

  /** heartbeat cadence keeping idle trajectory streams alive through proxies. */
  private static readonly TRAJECTORY_HEARTBEAT_MS = 15000;

  private getDoctorId(): string {
    const user = this.cls.get('user');
    if (!user?.id) {
      throw new UnauthorizedException('User context not available');
    }
    return user.id;
  }

  /**
   * TASK-933 — the MACHINE principal, when the caller is one.
   *
   * `UnifiedAuthGuard` puts a service account on its OWN CLS key and never on `user`, precisely
   * so that no `requestUser?.id` read records a machine's action against a person. Every helper
   * below therefore has to ASK rather than infer: a null `user` means "not a human", not
   * "unauthenticated".
   */
  private getServiceAccountId(): string | undefined {
    const principal = this.cls.get('serviceAccount') as { id?: string } | undefined;
    return typeof principal?.id === 'string' ? principal.id : undefined;
  }

  /**
   * The acting principal that STARTS a note job — a user, else the service account — recorded as
   * the job's `initiatorId`. Resolved exactly as `TenantOwnedResourceInterceptor` resolves the
   * caller, so the principal that started a job is the one its creator check later recognises.
   */
  private getJobInitiatorId(): string | undefined {
    const userId = this.cls.get('user')?.id;
    if (typeof userId === 'string' && userId.length > 0) return userId;
    const serviceAccountId = this.getServiceAccountId();
    return serviceAccountId && serviceAccountId.length > 0 ? serviceAccountId : undefined;
  }

  /**
   * TASK-972 Lane 4 — WHICH CREDENTIAL is making this clinical write, read off the REQUEST.
   *
   * CLS cannot answer this, and the failure mode of pretending it can is silent. There is no
   * `apiKey` CLS key at all: `UnifiedAuthGuard.handleApiKeyAuth` publishes `{ id, tenantId }`
   * into CLS `user` with no roles and no key id (pinned as load-bearing by
   * `unified-auth.guard.apikey-principal-shape.test.ts`), so an API-key caller is
   * indistinguishable there from a human whose roles happen to be empty. Leave the caller to be
   * derived downstream and that key is classified `jwt`, which skips "a credential never
   * exceeds its human" entirely — a key bound to clinician A could then sign for clinician B on
   * the strength of A's own admin role never being consulted. The request object carries all
   * three principals, which is why `DnaWritingStyleIngestController.callerOf` reads it the same
   * way, and this returns the same shape.
   *
   * `principalId` is the CREDENTIAL's id, never the bound human's — it is what the WORM `ATTEST`
   * row records as the ACTOR beside the attesting clinician.
   *
   * `boundUserId` is `null` rather than omitted for an UNBOUND key, so "this key belongs to
   * nobody" is a value the rule can refuse on, not a missing field it could read as unchecked.
   *
   * An ABSENT request is the in-process/fixture path (no HTTP layer): fall back to what CLS can
   * still tell us, which is a service account or a human — never an API key, by construction.
   */
  private callerOf(req: RequestWithAuth | undefined): ClinicalCaller {
    if (req?.serviceAccount?.id) return { credentialClass: 'service-account', principalId: req.serviceAccount.id };
    if (req?.apiKey) return { credentialClass: 'api-key', principalId: req.apiKey.id, boundUserId: req.apiKey.userId ?? null };
    if (req?.user?.id) return { credentialClass: 'jwt', principalId: req.user.id };

    const serviceAccountId = this.getServiceAccountId();
    if (serviceAccountId) return { credentialClass: 'service-account', principalId: serviceAccountId };
    return { credentialClass: 'jwt', principalId: this.cls.get('user')?.id ?? '' };
  }

  /**
   * TASK-1105 (OD-4, AC-11) — the CREDENTIAL principal of the exclusive capture lock, read off the
   * request exactly as {@link callerOf} does: a service account, else the API key's own id (never
   * its bound user), else the JWT user. So a service account acting for clinician X and X's own JWT
   * are different holders. No request (the in-process path) ⇒ `undefined`, and the lifecycle reads
   * the principal from CLS as it always has.
   */
  private capturePrincipalOf(req: RequestWithAuth | undefined): CapturePrincipal | undefined {
    if (!req) return undefined;
    const { credentialClass, principalId } = this.callerOf(req);
    return principalId ? { credentialClass, principalId } : undefined;
  }

  /** TASK-1105 — the `start` options of the capture lock; empty when nothing was asked (AC-1, byte for byte). */
  private captureLockOptions(req: RequestWithAuth | undefined, takeover?: boolean): { takeover?: boolean; capturePrincipal?: CapturePrincipal } {
    const capturePrincipal = this.capturePrincipalOf(req);
    return { ...(takeover !== undefined ? { takeover } : {}), ...(capturePrincipal ? { capturePrincipal } : {}) };
  }

  /**
   * TASK-933 §3.2 — WHO this consultation is for, as far as the CONTROLLER can tell.
   *
   * `Consultation.doctorId` names a person, always. A human caller is that person. A service
   * account is not a person at all, so it NAMES the clinician it acts for and the service
   * validates that name (tenant membership + the named user's own `create:Consultation`).
   *
   * The two 400s are deliberate and are opposite refusals of the same field:
   *
   *   · `CLINICIAN_REQUIRED` — a machine that named nobody AND sent no context payload that
   *     could identify anybody. Defaulting to the account itself would write a machine id into
   *     `doctorId`, which every downstream consumer (DNA style, the redaction gate, the
   *     doctor's report, the prompt tier, the audit trail) reads as a clinician. There is no
   *     safe default, so there is no default.
   *   · `CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER` — a human that named someone. Their clinician
   *     IS their authenticated identity; honouring a body field here would be impersonation
   *     with no gate, and silently ignoring it would be worse (the caller would believe it took
   *     effect). 400 says so out loud.
   *
   * TASK-950 §D-6 — the THIRD possibility is a machine that identified its clinician by STAFF
   * ID inside `context`, in whichever field the tenant's schema marks as its user identity.
   * Answering that needs the tenant's effective schema and the user directory, neither of which
   * a controller may touch (rule 05: no business logic, no repository access here), so this
   * returns `null` and `ConsultationService.getOrCreate` settles it — including the D-7
   * agreement rule when BOTH are sent (400 `CLINICIAN_MISMATCH`) and the `CLINICIAN_REQUIRED`
   * refusal when the schema declares no marker or the payload carries no value.
   *
   * The refusal a controller CAN still answer alone stays here: a machine that sent neither
   * `clinicianUserId` nor any `context` at all has named nobody by any route, and there is
   * nothing for the service to resolve. Refusing at the edge keeps that request from reaching a
   * tenant read.
   */
  private resolveActingClinicianId(request: OpenConsultationRequest): string | null {
    const serviceAccountId = this.getServiceAccountId();

    if (serviceAccountId) {
      if (request.clinicianUserId) return request.clinicianUserId;
      // A context payload MIGHT carry the schema-declared identity value; only the service can
      // tell. Defer, rather than refuse something that may well name a clinician.
      if (request.context && Object.keys(request.context).length > 0) return null;

      throw new BadRequestException({
        message:
          'A service account has no clinician of its own. Name the clinician this consultation belongs to with `clinicianUserId`, or send their staff identifier in the context field your schema marks as its user identity; a service account is never recorded as the doctor.',
        code: 'CLINICIAN_REQUIRED',
      });
    }

    if (request.clinicianUserId) {
      throw new BadRequestException({
        message:
          '`clinicianUserId` is honoured only for a service-account caller. Your consultation is opened for the authenticated user; remove the field.',
        code: 'CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER',
      });
    }

    return this.getDoctorId();
  }

  private getUserAbility(): AppAbility | undefined {
    return this.cls.get('userAbility') as AppAbility | undefined;
  }

  /**
   * Is cross-doctor consultation sharing available to the REQUEST's tenant?
   *
   * TASK-932 S2-4 — resolved through the settings-registry cascade
   * (`tenant row -> SYSTEM row -> descriptor default`), not by a
   * `GlobalSettingRepository.findAll` issued from a controller. Three things
   * change, and the third is the one to read carefully:
   *
   *  1. NO DATA ACCESS HERE. Rule 05: a controller holds no business logic and
   *     no Prisma/repository access. `TenantSettingsService.resolve` is
   *     SYNCHRONOUS — it reads the AppSettings in-memory cache — so this is
   *     also strictly less work per request than the query it replaces.
   *  2. THE VALUE CASCADES. A platform admin can now withdraw sharing from one
   *     tenant, or platform-wide, from the Feature availability matrix; before,
   *     only a row physically present in that tenant could say anything, and
   *     the flag was un-writable through any governed lane.
   *  3. ABSENCE AND FAILURE ARE NO LONGER THE SAME ANSWER.
   *       - ABSENCE (no tenant row, no SYSTEM row) resolves the DESCRIPTOR
   *         default, which is `true`. Every seeded tenant carries an explicit
   *         `'true'` row today and OD-1 removes those clones so tenants inherit
   *         that default — the sweep is behaviour-preserving precisely because
   *         the default matches what the rows said. This IS a change for a
   *         tenant that never had a row (runtime-created tenants: previously
   *         closed, now open); it is the owner's decision, recorded as OD-1.
   *       - FAILURE (the resolver raised: cache not initialised, unknown key
   *         after a bad rename) is NOT a value and stays fail-CLOSED. An
   *         unreachable control plane must never be reported as "the default"
   *         on a path that grants read access to a clinical record.
   *
   * Still tenant-scoped and still strict: no tenant in context is closed, and
   * only the boolean `true` opens the fallback.
   */
  private isSharingEnabled(): boolean {
    const tenantId = this.cls.get('tenantId');
    if (!tenantId) return false;
    try {
      return this.tenantSettings.resolve<boolean>(CONSULTATION_SHARING_ENABLED_KEY, tenantId).value === true;
    } catch (err) {
      this.logger.warn({
        message: 'isSharingEnabled resolution failed; defaulting to CLOSED',
        tenantId,
        error: (err as Error)?.message,
      });
      return false;
    }
  }

  /**
   * Two-layer READ access check:
   *
   * Layer 1 — CASL PolicyEngine (database-driven):
   *   The `@Authorize()` decorator already ran the guard and built the
   *   user's ability. If the static CASL rules grant `read Consultation`
   *   with matching conditions (e.g., owner via `doctorId: ${user.id}`),
   *   access is allowed immediately.
   *
   * Layer 2 — Dynamic shared-patient fallback:
   *   If the caller is NOT the owner, check whether they have any
   *   consultation with the same patient in the same tenant AND the
   *   `enable-consultation-sharing` feature gate is on for that tenant
   *   (TASK-932 S2-4: resolved through the settings cascade). This is a
   *   runtime lookup that cannot be expressed as a static CASL condition.
   */
  private async verifyConsultationAccess(consultationId: string): Promise<ConsultationResponse> {
    const consultation = await this.consultationService.getById(consultationId);
    if (!consultation) {
      throw new NotFoundException(`Consultation ${consultationId} not found`);
    }

    // TASK-933 §3.3 — Layer 0: the MACHINE branch. Tenant + scope, and nothing else.
    //
    // A service account's authority is exactly its `svc:*` scopes, which the guard has already
    // required to reach this handler, plus the tenant it bound at token EXCHANGE. What it is
    // NOT is a doctor: there is no `doctorId` equality to evaluate, no CASL `userAbility` to
    // consult (that CLS key is only ever written for a human, and reading it here would widen a
    // machine to whatever the last human in this process held), and no shared-patient
    // relationship to look up.
    //
    // The TENANT boundary is already closed twice over by the time we get here, which is why
    // there is nothing left to assert: `ConsultationService.getById` runs `assertEqualTenants`
    // against the CLS tenant, and `Consultation` is in `TENANT_SCOPED_MODELS` so the extended
    // Prisma client scopes the read in the first place. Both answer 404, never 403.
    if (this.getServiceAccountId()) {
      return consultation;
    }

    const doctorId = this.getDoctorId();

    // Layer 1: owner check (matches CASL `consultation-own-manage` policy)
    if (consultation.doctorId === doctorId) {
      return consultation;
    }

    // Layer 1b: CASL ability check for non-owner read (e.g., tenant-admin, dept-head)
    const ability = this.getUserAbility();
    if (ability) {
      const canRead = this.policyEngine.can(ability, 'read', 'Consultation', {
        tenantId: this.cls.get('tenantId'),
        doctorId: consultation.doctorId,
      } as Record<string, unknown>);
      if (canRead) return consultation;
    }

    // Layer 2: dynamic shared-patient check (configurable per tenant).
    // Not awaited: the cascade read is synchronous (see `isSharingEnabled`).
    const sharingEnabled = this.isSharingEnabled();
    if (!sharingEnabled) {
      throw new ForbiddenException('You do not have access to this consultation');
    }

    const tenantId = this.cls.get('tenantId') ?? '';
    const hasSharedPatient = await this.consultationService.doctorHasPatientRelationship(doctorId, consultation.patientId, tenantId);
    if (!hasSharedPatient) {
      throw new ForbiddenException('You do not have access to this consultation');
    }

    this.logger.debug({
      message: 'Shared-patient read access granted',
      doctorId,
      consultationId,
      patientId: consultation.patientId,
    });

    return consultation;
  }

  /**
   * Two-layer WRITE access check:
   *
   * Layer 1 — Ownership: only the assigned doctor can mutate.
   * Layer 1b — CASL: admin/dept-head with `manage Consultation` bypasses.
   *
   * Shared-patient doctors NEVER get write access.
   */
  private async verifyConsultationOwnership(consultationId: string): Promise<ConsultationResponse> {
    const consultation = await this.consultationService.getById(consultationId);
    if (!consultation) {
      throw new NotFoundException(`Consultation ${consultationId} not found`);
    }

    // TASK-933 §3.3 — the MACHINE branch, same shape and same reasoning as the read check
    // above: the account was granted `svc:consultation:session:write` on purpose, the tenant
    // boundary is closed before this line, and the ROW supplies the clinician.
    if (this.getServiceAccountId()) {
      return consultation;
    }

    const doctorId = this.getDoctorId();
    if (consultation.doctorId === doctorId) {
      return consultation;
    }

    // Allow admin/dept-head with broad `manage` permission
    const ability = this.getUserAbility();
    if (ability) {
      const canManage = this.policyEngine.can(ability, 'manage', 'Consultation', {
        tenantId: this.cls.get('tenantId'),
        doctorId: consultation.doctorId,
      } as Record<string, unknown>);
      if (canManage) return consultation;
    }

    throw new ForbiddenException('Only the assigned doctor can modify this consultation');
  }

  /**
   * Verify the caller has a relationship with a patient (at least one
   * consultation with them) before allowing access to patient-level data.
   */
  private async verifyPatientAccess(patientId: string): Promise<void> {
    const doctorId = this.getDoctorId();
    const tenantId = this.cls.get('tenantId') ?? '';
    const hasRelationship = await this.consultationService.doctorHasPatientRelationship(doctorId, patientId, tenantId);
    if (!hasRelationship) {
      throw new ForbiddenException('You do not have access to this patient');
    }
  }

  // ─── Consultation CRUD ───────────────────────────────────────────

  @ApiEndpoint({
    returnedModel: ConsultationResponse,
    method: HttpMethod.POST,
    path: 'open',
  })
  // AUTH-NOTE: TASK-933 §3.2 — the realtime consultation plane, opened to the machine class. The
  // account's authority is exactly this scope plus the ability it implies (`create:Consultation`);
  // the CLINICIAN it acts for is named on the body — or, since TASK-950, identified by staff id
  // inside `context` — and is validated in the service, which is the only layer that may read the
  // tenant's schema and user directory. `@Authorize` gates the CALLER and cannot express a rule
  // about a third party the body names, which is why that check is imperative
  // (`assertNamedClinicianMayOwnConsultation`, 404-over-403).
  @Authorize(['create', 'Consultation'])
  @RequiredSvcScopes('svc:consultation:session:write')
  @ApiResponse({
    status: 400,
    description:
      'Bad request. `CLINICIAN_REQUIRED` — a service-account caller identified no clinician, by either route; ' +
      '`CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER` — a human caller supplied `clinicianUserId`; ' +
      '`CLINICIAN_MISMATCH` — `clinicianUserId` and the context user-identity value name two different clinicians; ' +
      '`CONTEXT_SCHEMA_VIOLATION` — `context` does not satisfy the effective consultation context schema (every problem listed); ' +
      '`DEPARTMENT_MISMATCH` — `departmentId` and the department named by the context payload are two different departments; ' +
      '`DEPARTMENT_AMBIGUOUS` — the schema resolves departments by NAME and more than one department of this tenant carries that name; ' +
      '`VISIT_TYPE_INVALID` — the stated visit type is not a key or alias of the platform vocabulary; ' +
      '`USER_IDENTITY_INVALID` — the identity value is empty, over-long or carries control characters; ' +
      '`USER_IDENTITY_DEPARTMENT_UNRESOLVED` — a user had to be provisioned and neither the request nor the tenant setting supplied a department; ' +
      '`LANGUAGE_MODE_UNKNOWN` — `languageMode` / `language` names no spoken-language mode (the body lists the catalog).',
  })
  @ApiResponse({
    status: 404,
    description:
      'The named clinician is not a user of this tenant, or may not own a consultation. Also `DEPARTMENT_UNKNOWN` — no department of this tenant carries the code (or name) the context payload stated; `USER_IDENTITY_UNKNOWN` — no user carries that staff id and this tenant does not auto-provision; and `USER_IDENTITY_NOT_USABLE` — the matching user is not enabled.',
  })
  @ApiResponse({
    status: 409,
    description:
      '`USER_IDENTITY_AMBIGUOUS` — more than one user in this tenant carries that staff id. Also the seat quota, when provisioning would exceed it.',
  })
  @ApiResponse({
    status: 400,
    description:
      'TASK-1102 — `TEMPLATE_NOT_SELECTABLE`: `documentTemplateSlug` is not in the allowed set (checked before the consultation is created).',
  })
  @ApiResponse({
    status: 400,
    description:
      'TASK-1102 department resolution at open — `DEPARTMENT_NOT_ASSIGNED`: `departmentId` names a department the clinician is not assigned to; ' +
      '`DEPARTMENT_REQUIRED`: no `departmentId` was given and the clinician has no single default department to fall back on; ' +
      "`WORKFLOW_NOT_IN_DEPARTMENT`: `workflowDefinitionSlug` is not in the effective department's workflow set (nor the tenant's); " +
      '`TEMPLATE_NOT_SELECTABLE`: `documentTemplateSlug` references a template outside the allowed set. The department is FIXED at open.',
  })
  @ApiResponse({
    status: 409,
    description:
      'TASK-1102 — `CONSULTATION_APPROVED`: `open` returned an approved consultation and `documentTemplateSlug` would change its template.',
  })
  @ApiResponse({ status: 503, description: 'Context validation or user-identity resolution is not available on this deployment.' })
  async open(@Body() request: OpenConsultationRequest): Promise<ConsultationResponse> {
    const clinicianId = this.resolveActingClinicianId(request);
    const slug = request.documentTemplateSlug;
    // TASK-1102 AC-7 — a refused choice must not leave a consultation behind, so it is checked
    // BEFORE the open, against the effective department the open will resolve.
    if (typeof slug === 'string') {
      await this.wired(this.documentTemplateOverride, 'Document template choice').assertSelectableAtOpen({
        doctorId: clinicianId,
        requestedDepartmentId: request.departmentId ?? null,
        slug,
      });
    }
    const consultation = await this.consultationService.getOrCreate(request, clinicianId);
    if (slug === undefined) return consultation;

    // The caller IS the consultation's doctor here (or the service account acting for them), so
    // no `actingUserId`; the service re-checks the choice against the stored row.
    const choice = await this.wired(this.documentTemplateOverride, 'Document template choice').applyChoice(consultation.id, slug, {
      setBy: this.getJobInitiatorId() ?? consultation.doctorId,
    });
    // The marker write bumps `_version`: hand back the version a following If-Match needs.
    return choice.changed ? Object.assign(consultation, { metadata: choice.metadata, version: choice.version }) : consultation;
  }

  /**
   * the SELECTABLE-set half of workflow selection.
   *
   * `open` accepts `workflowDefinitionSlug` and authorizes it, but until now nothing returned
   * the set of slugs that would pass that gate, so the contract was "guess a slug, get a
   * 404/403". `GET /workflows` is not that route: it is the exposure plane, gated
   * `CanList('WorkflowDefinition')` + scope `workflow:definition:read` which no clinician-facing
   * integration need hold — and it structurally EXCLUDES the consultation palette
   * (`EXPOSURE_ALLOWED_PALETTES` is `{summarization}`), so it lists none of these.
   *
   * The advertised set and the authorized set are one predicate with two consumers
   * (`consultation-selection-policy.ts`), so this route can never advertise a slug the gate
   * refuses, nor hide one it allows.
   *
   * DECLARATION ORDER IS LOAD-BEARING: this must stay above `getById`'s `:id` route, or Express
   * matches `/consultations/workflows` as a consultation id and answers 404. Do not move it
   * below.
   *
   * AUTH-NOTE: `create:Consultation` on a GET is deliberate and is the whole authorization
   * decision. This route is not a `WorkflowDefinition` read surface — it answers "what may I
   * pass to `open`", so it is gated by the ability `open` itself requires, and by nothing else.
   * Consequences, each of them intended:
   *   * a clinician who can open a consultation can see their options, WITHOUT holding any
   *     `WorkflowDefinition` ability — which is the point; requiring one would leave the gap
   *     this route exists to close;
   *   * the class-level bare `@Authorize()` is deliberately OVERRIDDEN. Inheriting it would let
   *     any authenticated tenant user enumerate the tenant's authored workflows, which is
   *     configuration disclosure with no matching capability. Unlike its sibling
   *     `:id/workflow`, a tenant-wide list has no per-row `verifyConsultationAccess` to lean on,
   *     so the ability IS the boundary;
   *   * `consultation:session:write` — the scope `open` carries — for the same reason, and not
   *     `…:read`: a key scoped only to read cannot open a consultation, so the set would be
   *     useless to it, while a key that CAN open would be unable to discover. The reachable set
   *     is exactly the set that can act on the answer;
   *   * no `@RequiredSvcScopes`, so service accounts are refused (deny-by-default). AMENDED
   *     BY TASK-933: `open` itself IS now reachable by a machine, so this clause no longer
   *     mirrors it — and that asymmetry is the decision, not an oversight. A broker names the
   *     clinician, the patient and the DEPARTMENT, and the department's own assignment picks
   *     the workflow (§1.1); it has no business enumerating the tenant's authored workflows to
   *     override that pick. If a machine ever needs the selectable set, opening this route is
   *     a one-line decision to take on purpose — TASK-1102 (owner, 2026-10-30) TOOK it: a
   *     department now holds a workflow SET with one default (OD-12), so a broker must see the
   *     department set ∪ the tenant set to pick a non-default member. Same rule as the API key:
   *     the `write` twin, the scope `open` itself demands.
   * Cross-tenant does not arise: `tenantId` comes from CLS, never from the request, so there is
   * no foreign identifier to answer 404 for. A privilege failure inside the caller's own tenant
   * is a 403.
   */
  @Get('workflows')
  @Authorize(['create', 'Consultation'])
  @RequiredScopes('consultation:session:write')
  @RequiredSvcScopes('svc:consultation:session:write')
  @ApiOperation({
    summary: 'The workflows this caller may select when opening a consultation.',
    description:
      "The set of `workflowDefinitionSlug` values `POST /consultations/open` will accept for the caller's tenant — the same predicate that route authorizes with, so a slug listed here is never refused and a slug omitted here is never accepted. Tenant-scoped from the session, so it takes no tenant or department parameter. An empty `data` array means the tenant has published no consultation-palette workflow, which is the normal case: the platform default engine governs. `isTenantDefault` marks the TENANT-tier assignment; a department override can still win at open.",
  })
  @ApiQuery({
    name: 'departmentId',
    required: false,
    type: String,
    description:
      "TASK-1102 (OD-12) — the department the consultation will open in: its workflow set is listed with the tenant set. Absent = the caller's default department.",
  })
  @ApiResponse({ status: 200, type: SelectableConsultationWorkflowListResponse })
  @ApiResponse({ status: 403, description: 'The caller may not open consultations, and so may not choose a workflow for one.' })
  @ApiResponse({ status: 503, description: 'This deployment cannot dispatch selected workflows, so it cannot say which are selectable.' })
  async listSelectableWorkflows(@Query('departmentId') departmentId?: string): Promise<SelectableConsultationWorkflowListResponse> {
    // TASK-1102: the department set ∪ the tenant set. Absent stays a zero-argument call
    // ("no department named" = the caller's default department).
    return departmentId === undefined
      ? this.consultationService.listSelectableWorkflows()
      : this.consultationService.listSelectableWorkflows(departmentId);
  }

  @ApiEndpoint({
    returnedModel: ConsultationResponse,
    path: ':id',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiResponse({ status: 404, description: 'Consultation not found' })
  @RequiredScopes('consultation:session:read')
  @RequiredSvcScopes('svc:consultation:session:read')
  async getById(@Param('id') id: string, @Req() req?: RequestWithAuth): Promise<ConsultationResponse> {
    await this.verifyConsultationAccess(id);
    const [result, capture] = await Promise.all([this.consultationService.getByIdWithRelations(id), this.captureViewOf(id, req)]);
    if (!result) throw new NotFoundException(`Consultation ${id} not found`);
    return ConsultationDtoMapper.withCapture(result, capture);
  }

  /**
   * TASK-1105 (AC-9) — `capture` of `GET :id`, read for the caller's credential (`heldByCaller`).
   * Advisory: an unwired lifecycle, exclusive capture off, or a failed read leaves the key absent —
   * the record itself is never refused for it. Runs only after `verifyConsultationAccess`, so a
   * cross-tenant id is 404 before any holder is computed (AC-11).
   */
  private async captureViewOf(
    id: string,
    req: RequestWithAuth | undefined,
  ): Promise<Awaited<ReturnType<IConsultationLifecycleService['captureView']>>> {
    if (!this.lifecycleService) return undefined;
    const capturePrincipal = this.capturePrincipalOf(req);
    try {
      return await this.lifecycleService.captureView(id, capturePrincipal ? { capturePrincipal } : {});
    } catch (error) {
      this.logger.warn({
        message: 'Capture view unreadable — GET consultation answered without `capture`',
        consultationId: id,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  // ─── TASK-1102 — personalization reads (AC-14) ─────────────────────
  //
  // Same access posture as `getById` / `:id/workflow`: `verifyConsultationAccess` FIRST, so an
  // unknown or cross-tenant id is a 404 rather than a disclosure, and a service account is
  // admitted by its scope plus the tenant it bound at exchange. Reached by all three credential
  // classes with the consultation READ scope.

  @Get(':id/document-template')
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @RequiredScopes('consultation:session:read')
  @RequiredSvcScopes('svc:consultation:session:read')
  @ApiOperation({
    summary: 'Which document template this consultation resolves to now, and why.',
    description:
      'Runs the tier chain a note write would run (explicit choice → doctor (department, then general) → department → department workflow → tenant → tenant workflow → tenant default → built-in SOAP) and returns the result with its provenance: `resolvedFrom` (tier), `resolvedVia` (how), and the visit type that matched. No shape is returned — read `GET tenants/me/document-template?slug=` for that.',
  })
  @ApiResponse({ status: 200, type: ConsultationDocumentTemplateResponse })
  @ApiResponse({ status: 403, description: 'The caller may not read this consultation.' })
  @ApiResponse({ status: 404, description: 'Unknown or cross-tenant consultation id.' })
  @ApiResponse({ status: 503, description: 'Template resolution is not wired on this gateway.' })
  async getDocumentTemplate(@Param('id') id: string): Promise<ConsultationDocumentTemplateResponse> {
    await this.verifyConsultationAccess(id);
    return this.wired(this.documentTemplateOverride, 'Document template resolution').getResolvedTemplate(id);
  }

  @Get(':id/document-templates/selectable')
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @RequiredScopes('consultation:session:read')
  @RequiredSvcScopes('svc:consultation:session:read')
  @ApiOperation({
    summary: 'The templates that may be chosen explicitly for this consultation.',
    description:
      "The allowed set for `documentTemplateSlug` on `summary/async`: the consultation's department bindings, the tenant bindings, the rest of the servable catalog and the built-in default, each with its `tier`. `overrideSlug` is the current sticky choice, if any.",
  })
  @ApiResponse({ status: 200, type: SelectableDocumentTemplateListResponse })
  @ApiResponse({ status: 403, description: 'The caller may not read this consultation.' })
  @ApiResponse({ status: 404, description: 'Unknown or cross-tenant consultation id.' })
  async listSelectableDocumentTemplates(@Param('id') id: string): Promise<SelectableDocumentTemplateListResponse> {
    await this.verifyConsultationAccess(id);
    return this.wired(this.documentTemplateOverride, 'Document template choice').listSelectable(id);
  }

  @Get(':id/writing-style')
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @RequiredScopes('consultation:session:read')
  @RequiredSvcScopes('svc:consultation:session:read')
  @ApiOperation({
    summary: 'Which DNA writing-style profile applies to this consultation — provenance only.',
    description:
      "Evaluates the two DNA gates (the governing workflow's style / redaction steps and the doctor's opt-out) and then the profile chain (doctor in this department → doctor general → department house style → hospital style). Returns the tier, the profile kind and id, and whether its style and its redaction rules would be applied. The style text and the rules themselves are never returned.",
  })
  @ApiResponse({ status: 200, type: ConsultationWritingStyleResponse })
  @ApiResponse({ status: 403, description: 'The caller may not read this consultation.' })
  @ApiResponse({ status: 404, description: 'Unknown or cross-tenant consultation id.' })
  @ApiResponse({ status: 503, description: 'Writing-style resolution is not wired on this gateway.' })
  async getWritingStyle(@Param('id') id: string): Promise<ConsultationWritingStyleResponse> {
    await this.verifyConsultationAccess(id);
    return this.wired(this.documentTemplateOverride, 'Writing-style resolution').getWritingStyle(id);
  }

  /**
   * the discovery half of workflow selection.
   *
   * The governing-engine decision was already durable (written to
   * `Consultation.metadata` at open, read by `LoopContextSignalService` before every
   * loop signal) but nothing returned it, so a client that selected a workflow had no
   * way to learn whether the selection took effect — dispatch degrades to the default
   * engine on a harness outage, by design and silently.
   *
   * Same access posture as `getById`: `verifyConsultationAccess` first, so an unknown
   * or cross-tenant id is a 404 rather than a disclosure.
   */
  @Get(':id/workflow')
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @RequiredScopes('consultation:session:read')
  @RequiredSvcScopes('svc:consultation:session:read')
  @ApiOperation({
    summary: 'Which engine governs this consultation, and the identity of the tenant-authored workflow when one does.',
    description:
      '`governed: false` means the platform default consultation loop governs — the outcome for every consultation with no workflow assignment and no selection at open, and also the fallback when dispatch of a selected workflow could not proceed. `inputSchema` is always null: no per-definition input schema is declared anywhere in the substrate yet, and the field is present so declaring one later is additive rather than a new field to discover.',
  })
  @ApiResponse({ status: 200, type: ConsultationWorkflowResponse })
  @ApiResponse({ status: 403, description: 'The caller may not read this consultation.' })
  @ApiResponse({ status: 404, description: 'Unknown or cross-tenant consultation id.' })
  async getGoverningWorkflow(@Param('id') id: string): Promise<ConsultationWorkflowResponse> {
    await this.verifyConsultationAccess(id);
    return this.consultationService.getGoverningWorkflow(id);
  }

  @ApiEndpoint({
    returnedModel: ConsultationResponse,
    multi: true,
  })
  // AUTH-NOTE: TASK-1103 (OD-1 a) — opened to the machine class with the read scope its siblings
  // carry. The list is always FOR one clinician: a service account must name it (`clinicianUserId`),
  // an API key is its bound user (another clinician only when that human administers this tenant),
  // a human is itself. That rule is about a third party the query names, so `@Authorize` cannot
  // express it: `resolveListClinician` (service) decides it from the credential class read here.
  @RequiredSvcScopes('svc:consultation:session:read')
  @ApiOperation({
    summary: 'List the consultations of one clinician, filtered, sorted and paginated.',
    description:
      'The acting clinician`s own consultations plus, when the tenant`s consultation-sharing gate is on, those of the patients that clinician has seen. ' +
      'Filters: `patientId`, `from`/`to` (inclusive, on the appointment date), `departmentId`, `status` (repeatable), `processing`, `visitType` ' +
      '(APPROXIMATE: matches a consultation if ANY of its encounters has the type), `q` (2-64 chars over the external reference, patient id, department and doctor name; never note content). ' +
      'Sort `field:asc|desc` from an allow-list; visit type and duration are sorted client-side. Each row carries `noteSync`, the EMR-sync state of its current note`s newest version, or null.',
  })
  @ApiResponse({
    status: 400,
    description:
      'Validation failed (unknown parameter, bad value, unlisted sort field, `limit` over 100). Or `DATE_RANGE_INVALID` — `from` is after `to`; ' +
      '`CLINICIAN_REQUIRED` — a machine caller named no clinician; `CLINICIAN_NOT_ALLOWED` — an API key named a clinician other than its bound user, and that user does not administer this tenant; ' +
      '`CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER` — a human caller sent `clinicianUserId`.',
  })
  @ApiResponse({ status: 404, description: 'The named clinician is not a user of this tenant.' })
  async list(@Query() query: ListConsultationsQuery, @Req() req?: RequestWithAuth): Promise<PaginatedConsultationResponse> {
    return this.consultationService.listConsultations(query, { caller: this.callerOf(req), sharingEnabled: this.isSharingEnabled() });
  }

  @ApiEndpoint({
    returnedModel: ConsultationResponse,
    multi: true,
    path: 'patient/:patientId/history',
    by: ['patientId'],
  })
  @ApiParam({ name: 'patientId', description: 'Patient ID' })
  // Consent & ABAC. Prior-history retrieval is one of the four
  // gated stages named in flow.
  @RequiresConsent(ConsentPurpose.HISTORY_RETRIEVAL)
  // AUTH-NOTE: TASK-1103 (OD-2 a) — the relationship gate is the ACTING clinician's (the one a
  // service account names, an API key's bound user, or the human caller) and runs in the service,
  // which resolves that clinician first; the controller-side `verifyPatientAccess` read the JWT user
  // only, a 401 for a service account. Same clinician rule as `GET consultations`.
  @RequiredSvcScopes('svc:consultation:session:read')
  @ApiOperation({
    summary: 'A patient`s consultation history, for one clinician that has seen the patient.',
    description:
      'Gated by the acting clinician`s relationship with the patient (403 without one), and by the patient`s HISTORY_RETRIEVAL consent. ' +
      'Past the gate it is the patient`s whole history in the tenant. Filters `from`/`to`, `departmentId`, `status`; `sort`; offset pagination (`limit` at most 100).',
  })
  @ApiResponse({
    status: 400,
    description:
      'Validation failed, or `DATE_RANGE_INVALID`, `CLINICIAN_REQUIRED`, `CLINICIAN_NOT_ALLOWED`, `CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER` (see `GET consultations`).',
  })
  @ApiResponse({ status: 403, description: 'The acting clinician has no consultation with this patient, or consent is missing.' })
  @ApiResponse({ status: 404, description: 'The named clinician is not a user of this tenant.' })
  async getPatientHistory(
    @Param('patientId') patientId: string,
    @Query() query: PatientHistoryQuery,
    @Req() req?: RequestWithAuth,
  ): Promise<PaginatedConsultationResponse> {
    return this.consultationService.getPatientHistoryPaginated(patientId, query, { caller: this.callerOf(req) });
  }

  @ApiEndpoint({
    returnedModel: ConsultationResponse,
    multi: true,
    path: 'patient/:patientId/date/:date',
    by: ['patientId', 'date'],
  })
  @ApiParam({ name: 'patientId', description: 'Patient ID' })
  @ApiParam({ name: 'date', description: 'Appointment date (YYYY-MM-DD)' })
  // Consent & ABAC. Same purpose as getPatientHistory — a
  // date-scoped view of the same prior-history retrieval stage.
  @RequiresConsent(ConsentPurpose.HISTORY_RETRIEVAL)
  async getByPatientAndDate(@Param('patientId') patientId: string, @Param('date') date: string): Promise<ConsultationResponse[]> {
    await this.verifyPatientAccess(patientId);
    return this.consultationService.getByPatientAndDate(patientId, date);
  }

  @ApiEndpoint({
    returnedModel: ConsultationResponse,
    multi: true,
    path: ':id/chain',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  // Consent & ABAC. The chain is a cross-visit history view — the
  // same prior-history retrieval stage as getPatientHistory, gated on the
  // SAME purpose even though this route resolves patientId via the loaded
  // consultation (:id) rather than a :patientId param.
  @RequiresConsent(ConsentPurpose.HISTORY_RETRIEVAL)
  @RequiredSvcScopes('svc:consultation:session:read')
  async getChain(@Param('id') id: string): Promise<ConsultationResponse[]> {
    await this.verifyConsultationAccess(id);
    return this.consultationService.getConsultationChain(id);
  }

  // ─── Lifecycle ────────────────────────────────────────

  @ApiEndpoint({
    returnedModel: ConsultationResponse,
    method: HttpMethod.PATCH,
    path: ':id',
    by: ['id'],
  })
  @RequiresIfMatch()
  // AUTH-NOTE: TASK-1004 (OD-2 (a)) — opened to the MACHINE class with the SAME scope `open` carries,
  // because the realtime broker that opens a consultation is the caller that must later change its
  // spoken-language default (`{ languageMode }`) between recordings. API keys reach it through the
  // class-level `consultation:session:write`. The real WRITE gate stays imperative in
  // `verifyConsultationOwnership` (owner doctor, or `manage:Consultation`; a service account is
  // tenant-bound and scope-bound), exactly as for `close`.
  @RequiredSvcScopes('svc:consultation:session:write')
  @ApiOperation({
    summary: 'Update the safely-mutable fields of a consultation',
    description:
      "TASK-1004: `{ languageMode }` changes the consultation's declared spoken-language mode (`en`, `ml`, `ml-en`, `vi`, `vi-en`, `auto`), " +
      'which every LATER live and batch transcription of this consultation inherits when it declares none; an unknown value is ' +
      '`400 LANGUAGE_MODE_UNKNOWN`. It never chooses the transcription engine and never the note language. ' +
      'Optimistic concurrency is ENFORCED: the `If-Match` header (RFC 7232) is REQUIRED and the server runs a ' +
      "Compare-And-Set against the row's `_version`. This closes the last unprotected write on the Consultation " +
      'aggregate — `prime`/`close`/`reopen` and the context/summary sub-resource writes already required it, so a ' +
      'second open tab could previously clobber an edit here silently. Drift is `412 Precondition Failed`; a ' +
      'missing header is `428 Precondition Required`.',
  })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the consultation version the client read (e.g. `"7"`).',
    required: true,
    example: '"7"',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiResponse({
    status: 400,
    description:
      '`LANGUAGE_MODE_UNKNOWN` — `languageMode` names no spoken-language mode (the body lists the catalog). ' +
      "TASK-1102 — a `departmentId` that is not one of the clinician's departments is refused (`DEPARTMENT_NOT_ASSIGNED`).",
  })
  @ApiResponse({ status: 404, description: 'Consultation not found' })
  @ApiResponse({
    status: 409,
    description: "TASK-1102 — `DEPARTMENT_FIXED_AT_OPEN`: the consultation's department is fixed when it is opened and cannot be changed by PATCH.",
  })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and try again with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async update(
    @Param('id') id: string,
    @Body() request: UpdateConsultationRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
  ): Promise<ConsultationResponse> {
    await this.verifyConsultationOwnership(id);
    return this.consultationService.updateConsultation(id, request, expectedFromHeader);
  }

  // ─── Consultation lifecycle ─────────────────────────────────────────
  //
  // The seven-state lifecycle (`IConsultationLifecycleService`): start / pause / stop move the
  // capture; approve / close / reopen move the record and carry `@RequiresIfMatch()` +
  // `@ExpectedVersion()` against the consultation `_version`. An illegal transition, a content
  // lock or a refusal of the service is a coded 409 (`lifecycle-errors.ts`), passed through
  // untouched. `prime`, `recording/start|stop` and the per-summary approve stay one release as
  // deprecated aliases.

  @HttpCode(HttpStatus.OK)
  @Post(':id/start')
  @ApiOperation({
    summary: 'Start (or resume) capturing audio into a consultation',
    description:
      'OPEN / PAUSED / STOPPED → RECORDING. From STOPPED the current encounter continues; to document a new visit, `open` again instead. ' +
      'Naming `sessionId` binds that STT streaming session (one live session per consultation: a different session supersedes the previous one). ' +
      'Starts the live-documentation session. Idempotent while RECORDING.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiOkResponse({ type: CaptureStateResponse })
  @ApiResponse({ status: 404, description: 'Consultation not found (or cross-tenant).' })
  @ApiResponse({
    status: 409,
    description:
      '`CONSULTATION_NOT_RECORDABLE` — APPROVED or closed (reopen it, or open a new consultation); `STT_SESSION_NOT_ACTIVE` — the named STT session is no longer live; `CONSULTATION_TRANSITION_ILLEGAL`. ' +
      "TASK-1105, only while the tenant opted in: `CONSULTATION_CAPTURE_HELD` (`consultation.capture.exclusive`) — another live session holds the capture; the body's `holder` names no session or person; retry with `takeover: true` to take it over. " +
      '`CONSULTATION_STOP_FINAL` (`consultation.capture.stopIsFinal`) — the consultation is STOPPED with no staged next encounter; `open` it again for a new encounter, or `reopen` it. Nothing is written by either refusal.',
    type: CaptureHeldConflictResponse,
  })
  // AUTH-NOTE: the same gate as `recording/start` — the AI_DOCUMENTATION consent checkpoint and
  // the session write scope; ownership (owner doctor, `manage:Consultation`, or a tenant-bound
  // service account) is imperative in `verifyConsultationOwnership`.
  @RequiresConsent(ConsentPurpose.AI_DOCUMENTATION)
  @RequiredSvcScopes('svc:consultation:session:write')
  async start(
    @Param('id') id: string,
    @Body() request: StartConsultationRequest | undefined,
    @Req() req?: RequestWithAuth,
  ): Promise<CaptureStateResponse> {
    // TASK-1105 — `takeover` (OD-5) and the credential principal (OD-4) for the exclusive capture lock.
    const captureLock = this.captureLockOptions(req, request?.takeover);
    const sessionIds = request?.sessionIds;
    if (sessionIds !== undefined) {
      if (request?.sessionId !== undefined) {
        throw lifecycleBadRequest(
          LifecycleBadRequestCode.START_SESSION_TARGET_CONFLICT,
          'Send either sessionId (one STT session) or sessionIds (a capture group), not both.',
        );
      }
      // TASK-1100 — a capture group: the bindings prove each id is this caller's, on this consultation (404 otherwise).
      return this.beginLiveCapture(id, sessionIds, async (supersedeByDurableBinding) => {
        const captureGroup = await this.resolveStartCaptureGroup(id, sessionIds);
        const result = await this.wired(this.lifecycleService, 'IConsultationLifecycleService').start(id, {
          sttSessionIds: sessionIds,
          ...(captureGroup ? { captureGroup } : {}),
          supersedeByDurableBinding,
          ...captureLock,
        });
        return { result, captureGroup };
      });
    }
    const sessionId = request?.sessionId;
    return this.beginLiveCapture(id, sessionId ? [sessionId] : [], async (supersedeByDurableBinding) => {
      const captureGroup = sessionId ? await this.groupOfSession(id, sessionId) : undefined;
      const result = await this.wired(this.lifecycleService, 'IConsultationLifecycleService').start(id, {
        sttSessionId: sessionId,
        supersedeByDurableBinding,
        ...(captureGroup ? { captureGroup } : {}),
        ...captureLock,
      });
      return { result, captureGroup };
    });
  }

  @HttpCode(HttpStatus.OK)
  @Post(':id/pause')
  @ApiOperation({
    summary: 'Pause capture',
    description:
      'RECORDING → PAUSED. The bound STT session flushes its last final first and then drops audio without advancing its clock; `start` resumes. Idempotent while PAUSED.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiOkResponse({ type: CaptureStateResponse })
  @ApiResponse({ status: 404, description: 'Consultation not found (or cross-tenant).' })
  @ApiResponse({ status: 409, description: '`CONSULTATION_TRANSITION_ILLEGAL` — the consultation is not recording.' })
  @RequiredSvcScopes('svc:consultation:session:write')
  async pause(@Param('id') id: string): Promise<CaptureStateResponse> {
    await this.verifyConsultationOwnership(id);
    return this.wired(this.lifecycleService, 'IConsultationLifecycleService').pause(id, { reason: 'user' });
  }

  @HttpCode(HttpStatus.OK)
  @Post(':id/stop')
  @ApiOperation({
    summary: 'Stop capture and finalize the transcript',
    description:
      'RECORDING / PAUSED → STOPPED (processing FINALIZING_TRANSCRIPT). Every live STT session bound to the consultation is finalized; with `waitForFinal` (default true) ' +
      'the response waits, up to the tenant`s final-transcript timeout, for the rebuilt full transcript. `finalTranscript.state` is `complete` or `pending`. ' +
      'On a consultation that is already STOPPED this is an idempotent no-op answering the current `finalTranscript` state, so a client polls by re-POSTing stop. ' +
      'The live note drains and the consultation loop is told the recording ended after the response.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiOkResponse({ type: StopResultResponse })
  @ApiResponse({ status: 404, description: 'Consultation not found (or cross-tenant).' })
  @ApiResponse({
    status: 409,
    description:
      '`CONSULTATION_TRANSITION_ILLEGAL` — the consultation is neither recording, paused nor stopped. A consultation that is still OPEN was never started: `POST :id/start` first (no `sessionId` is needed for a text-only note), then stop.',
  })
  @RequiredSvcScopes('svc:consultation:session:write')
  async stop(@Param('id') id: string, @Body() request: StopConsultationRequest | undefined): Promise<StopResultResponse> {
    const consultation = await this.verifyConsultationOwnership(id);
    const waitForFinal = request?.waitForFinal ?? true;
    // A repeat stop is a poll for the final transcript: nothing to drain, nothing to signal again.
    if (lifecycleStatusOf(consultation) === 'STOPPED') {
      return this.wired(this.lifecycleService, 'IConsultationLifecycleService').stop(id, { waitForFinal });
    }
    await this.liveDocumentationService.markHandoffPending(id);
    let result: StopResultResponse;
    try {
      result = await this.wired(this.lifecycleService, 'IConsultationLifecycleService').stop(id, { waitForFinal });
    } catch (error) {
      this.finishRecordingStop(id, request ?? {}, { signalEnding: false });
      throw error;
    }
    this.finishRecordingStop(id, request ?? {}, { signalEnding: true });
    return result;
  }

  @HttpCode(HttpStatus.OK)
  @Post(':id/approve')
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Approve the consultation',
    description:
      'STOPPED → APPROVED: one approval of the whole record — every item`s current version is pinned in an immutable snapshot, the final note (when there is one) is signed in the same act, and content locks. ' +
      'On CLOSED_INCOMPLETE it is a late sign-off: reopened, approved and closed in one write (CLOSED_COMPLETE). On APPROVED or CLOSED_COMPLETE it is an idempotent no-op, so a retried Copy to EMR never fails. ' +
      'The `If-Match` header carries the consultation version. `clinicianUserId` follows the attribution rule of `close`.',
  })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the consultation version the client read (e.g. `"7"`).',
    required: true,
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiOkResponse({ type: ConsultationResponse })
  @ApiResponse({
    status: 400,
    description:
      '`CLINICIAN_REQUIRED` — a machine credential named no clinician; `CLINICIAN_NOT_ALLOWED` — a human named another clinician without SUPER_ADMIN/TENANT_ADMIN, or an API key named someone other than the human it is bound to.',
  })
  @ApiResponse({ status: 404, description: 'Consultation not found (or cross-tenant), or the named clinician is not a user of this tenant.' })
  @ApiResponse({
    status: 409,
    description:
      '`CONSULTATION_PROCESSING_IN_FLIGHT` — the transcript is finalizing or the note is being written; `CONSULTATION_TRANSITION_ILLEGAL` — not yet stopped; the safety-flag stop when the note carries an open flag and `overrideSafetyFlag` is not set; ' +
      '`GUARDRAIL_HOLD` — a guardrail hold that `resolveHold` did not (or, for an outbound hold, cannot) resolve; `GUARDRAIL_OVERRIDE_NOT_ALLOWED` — `acknowledged` on a block-floor check. Guardrail WARNINGS never block approve.',
  })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and retry with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  // AUTH-NOTE: the same gate as the per-summary approve it replaces — the session write scope; the
  // attested clinician is NAMED on the body and validated imperatively by the signing core.
  @RequiredSvcScopes('svc:consultation:session:write')
  async approve(
    @Param('id') id: string,
    @Body() body: ApproveConsultationRequest | undefined,
    @ExpectedVersion() expectedVersion: number | undefined,
    @Req() req: RequestWithAuth,
  ): Promise<ConsultationResponse> {
    await this.verifyConsultationOwnership(id);
    return this.wired(this.lifecycleService, 'IConsultationLifecycleService').approve(id, {
      expectedVersion: requireExpectedVersion(expectedVersion),
      ...(body?.clinicianUserId !== undefined ? { clinicianUserId: body.clinicianUserId } : {}),
      ...(body?.overrideSafetyFlag !== undefined ? { overrideSafetyFlag: body.overrideSafetyFlag } : {}),
      ...(body?.acknowledgeGuardrailNotices !== undefined ? { acknowledgeGuardrailNotices: body.acknowledgeGuardrailNotices } : {}),
      ...(body?.resolveHold ? { resolveHold: { noticeId: body.resolveHold.noticeId, resolution: body.resolveHold.resolution } } : {}),
      caller: toLifecycleCaller(this.callerOf(req)),
    });
  }

  @Get(':id/encounters')
  @ApiOperation({
    summary: 'The encounters (visits) of a consultation',
    description: 'Every encounter of the consultation, in order. `currentEncounterSeq` on the consultation names the open one.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiOkResponse({ type: [EncounterResponse] })
  @ApiResponse({ status: 403, description: 'The caller may not read this consultation.' })
  @ApiResponse({ status: 404, description: 'Consultation not found (or cross-tenant).' })
  @RequiredScopes('consultation:session:read')
  @RequiredSvcScopes('svc:consultation:session:read')
  async listEncounters(@Param('id') id: string): Promise<EncounterResponse[]> {
    await this.verifyConsultationAccess(id);
    return this.wired(this.encounterService, 'IConsultationEncounterService').listForConsultation(id);
  }

  @Get(':id/recording')
  @ApiOperation({
    summary: 'The consultation recording, part by part',
    description:
      'The one recording of the consultation: each stop appends a part on a consultation-wide timeline (`startMs`), tagged with its encounter. ' +
      'Each part carries a presigned download URL valid until `expiresAt`; a part whose stored object cannot be signed carries `url: null`.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiOkResponse({ type: ConsultationRecordingResponse })
  @ApiResponse({ status: 403, description: 'The caller may not read this consultation.' })
  @ApiResponse({ status: 404, description: 'Consultation not found (or cross-tenant); `RECORDING_NOT_READY` — no audio has been recorded yet.' })
  @RequiredScopes('consultation:session:read')
  @RequiredSvcScopes('svc:consultation:session:read')
  async getRecording(@Param('id') id: string): Promise<ConsultationRecordingResponse> {
    await this.verifyConsultationAccess(id);
    const items = await this.contextService.getContextItems(id, { type: 'AUDIO_RECORDING' });
    const recording = items
      .map((item) => ({ item, manifest: recordingManifestOf(item.metadata) }))
      .find((candidate): candidate is { item: ContextItemResponse; manifest: RecordingManifest } => candidate.manifest !== null);
    if (!recording) {
      throw new NotFoundException({ code: RECORDING_NOT_READY_CODE, message: `Consultation ${id} has no recorded audio yet.` });
    }

    const parts = await Promise.all(
      recording.manifest.parts.map(async (part) => ({
        audioRecordingId: part.audioRecordingId,
        encounterSeq: part.encounterSeq,
        startMs: part.startMs,
        durationMs: part.durationMs,
        ...(await this.presignRecordingPart(id, part.mediaId)),
      })),
    );
    return {
      contextItemId: recording.item.id,
      versionNumber: recording.item.currentVersionNumber ?? 1,
      codec: recording.manifest.codec,
      totalMs: recording.manifest.totalMs,
      parts,
    };
  }

  /** A presigned GET for one recording part's stored object; a part that cannot be signed answers nulls. */
  private async presignRecordingPart(consultationId: string, mediaId: string): Promise<{ url: string | null; expiresAt: string | null }> {
    try {
      const media = await this.wired(this.mediaService, 'IMediaService').fetchById(mediaId);
      const location = parseStorageUri(media?.uri);
      if (!location) return { url: null, expiresAt: null };
      const expiresAt = new Date(Date.now() + RECORDING_URL_TTL_SECONDS * 1000).toISOString();
      const url = await this.wired(this.blobStorage, 'IBlobStorageService').presignGet({
        bucket: location.bucket,
        key: location.key,
        expiresInSeconds: RECORDING_URL_TTL_SECONDS,
      });
      return { url, expiresAt };
    } catch (error) {
      this.logger.warn({
        message: 'recording part could not be presigned',
        consultationId,
        mediaId,
        error: error instanceof Error ? error.message : String(error),
      });
      return { url: null, expiresAt: null };
    }
  }

  // TASK-869 — the published contract says 200 and Nest's POST default is 201.
  // Without this the runtime and `openapi.json` disagreed, and every spec that
  // touched these routes had quietly widened to `[200, 201]` to cope. A
  // generated client (vox-node is generated FROM that document) expects 200.
  @ApiDeprecated({ ...LIFECYCLE_ALIAS_DEPRECATION, replacement: '/api/v1/consultations/{id}/start' })
  @HttpCode(HttpStatus.OK)
  @ApiEndpoint({
    returnedModel: ConsultationResponse,
    method: HttpMethod.POST,
    path: ':id/prime',
    by: ['id'],
  })
  @RequiresIfMatch()
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the version the client read (e.g. `"1"`).',
    required: true,
    example: '"1"',
  })
  @ApiResponse({ status: 404, description: 'Consultation not found' })
  @ApiResponse({ status: 409, description: "Illegal state transition for the consultation's current status." })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and retry with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  // Deprecated: there is no PRIMED state any more — an open consultation is ready to record, so
  // this answers the consultation as it is. The AI_DOCUMENTATION consent checkpoint still runs.
  @RequiresConsent(ConsentPurpose.AI_DOCUMENTATION)
  async prime(@Param('id') id: string, @ExpectedVersion() expectedVersion: number | undefined): Promise<ConsultationResponse> {
    await this.verifyConsultationOwnership(id);
    return this.consultationService.primeConsultation(id, expectedVersion);
  }

  // TASK-869 — the published contract says 200 and Nest's POST default is 201.
  // Without this the runtime and `openapi.json` disagreed, and every spec that
  // touched these routes had quietly widened to `[200, 201]` to cope. A
  // generated client (vox-node is generated FROM that document) expects 200.
  @HttpCode(HttpStatus.OK)
  @ApiEndpoint({
    returnedModel: ConsultationResponse,
    method: HttpMethod.POST,
    path: ':id/close',
    by: ['id'],
  })
  @RequiresIfMatch()
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the version the client read (e.g. `"1"`).',
    required: true,
    example: '"1"',
  })
  @ApiOperation({
    summary: 'Close a consultation',
    description:
      'APPROVED → CLOSED_COMPLETE (`closedReason: APPROVED`); OPEN / RECORDING / PAUSED / STOPPED → CLOSED_INCOMPLETE (`closedReason: MANUAL`; a capturing consultation ' +
      'is flushed first). Idempotent on a closed consultation, so a retried close never fails. A machine integration approves before it closes.\n\n' +
      '`clinicianUserId` names the clinician this close is attributed to. A SERVICE ACCOUNT or API KEY MUST supply it — a machine ' +
      'is never the clinician — and an API key may name only the human it is bound to unless that human holds `SUPER_ADMIN` or ' +
      '`TENANT_ADMIN`. A human caller omits it to act as themselves and may name another clinician only while holding one of ' +
      'those roles. A clinician outside the caller`s tenant is 404, never 403.',
  })
  @ApiResponse({
    status: 400,
    description:
      'Bad request. `CLINICIAN_REQUIRED` — a machine credential named no clinician; `CLINICIAN_NOT_ALLOWED` — a human named ' +
      'another clinician without an administrative role, or an API key named someone other than the human it is bound to.',
  })
  @ApiResponse({ status: 404, description: 'Consultation not found (or cross-tenant), or the named clinician is not a user of this tenant.' })
  @ApiResponse({ status: 409, description: '`CONSULTATION_TRANSITION_ILLEGAL` — the transition is not legal from the current status.' })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and retry with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  // AUTH-NOTE: TASK-972 Lane 4 — the FINISH half of the realtime consultation plane, opened to
  // the machine class on the same scope its `open`/`recording` siblings already carry. The
  // decorator gates the CALLER; WHO the close is attributed to is a rule about a third party the
  // body names, and no `action + subject` pair can state it — so it is imperative in
  // `ConsultationService.closeConsultation` (`clinician-attribution.ts`), 400 on the rule and
  // 404-over-403 on the tenant boundary.
  @RequiredSvcScopes('svc:consultation:session:write')
  async close(
    @Param('id') id: string,
    @ExpectedVersion() expectedVersion: number | undefined,
    @Body() body: CloseConsultationRequest | undefined,
    @Req() req: RequestWithAuth,
  ): Promise<ConsultationResponse> {
    await this.verifyConsultationOwnership(id);
    return this.consultationService.closeConsultation(id, expectedVersion, {
      clinicianUserId: body?.clinicianUserId,
      caller: this.callerOf(req),
    });
  }

  // TASK-869 — the published contract says 200 and Nest's POST default is 201.
  // Without this the runtime and `openapi.json` disagreed, and every spec that
  // touched these routes had quietly widened to `[200, 201]` to cope. A
  // generated client (vox-node is generated FROM that document) expects 200.
  @HttpCode(HttpStatus.OK)
  @ApiEndpoint({
    returnedModel: ConsultationResponse,
    method: HttpMethod.POST,
    path: ':id/reopen',
    by: ['id'],
  })
  @RequiresIfMatch()
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the version the client read (e.g. `"1"`).',
    required: true,
    example: '"1"',
  })
  @ApiOperation({
    summary: 'Reopen a closed consultation',
    description:
      'CLOSED_INCOMPLETE → OPEN always; CLOSED_COMPLETE → OPEN only when the tenant allows it (`reopenAllowed` on the consultation says which). Clears the approval.\n\n' +
      '`clinicianUserId` (optional) names the clinician the reopen is attributed to, under the rule of `close`. A service account that omits it ' +
      'reopens for the clinician the consultation names — a machine is never recorded as the clinician.',
  })
  @ApiResponse({
    status: 400,
    description:
      '`CLINICIAN_NOT_ALLOWED` — a human named another clinician without SUPER_ADMIN/TENANT_ADMIN, or an API key named someone other than the human it is bound to.',
  })
  @ApiResponse({ status: 404, description: 'Consultation not found (or cross-tenant), or the named clinician is not a user of this tenant.' })
  @ApiResponse({
    status: 409,
    description:
      '`CONSULTATION_REOPEN_NOT_ALLOWED` — the tenant does not allow reopening an approved consultation; `CONSULTATION_TRANSITION_ILLEGAL` — not closed.',
  })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and retry with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  // AUTH-NOTE: the reopen half of the finish plane (a late Copy to EMR reopens a CLOSED_INCOMPLETE
  // consultation), on the scope its `approve` / `close` siblings carry. WHO the reopen is attributed
  // to is imperative in `ConsultationLifecycleService.reopen`, as for `close`.
  @RequiredSvcScopes('svc:consultation:session:write')
  async reopen(
    @Param('id') id: string,
    @ExpectedVersion() expectedVersion: number | undefined,
    @Body() body?: ReopenConsultationRequest,
    @Req() req?: RequestWithAuth,
  ): Promise<ConsultationResponse> {
    await this.verifyConsultationOwnership(id);
    const options = {
      ...(body?.reason !== undefined ? { reason: body.reason } : {}),
      // The credential matters only for a NAMED clinician; unnamed, the lifecycle reads the request.
      ...(body?.clinicianUserId !== undefined ? { clinicianUserId: body.clinicianUserId, caller: this.callerOf(req) } : {}),
    };
    return Object.keys(options).length > 0
      ? this.consultationService.reopenConsultation(id, expectedVersion, options)
      : this.consultationService.reopenConsultation(id, expectedVersion);
  }

  // ─── Recording lifecycle + live summary (Clinical Workflow Playground) ───
  //
  // `recording/start|stop` are the deprecated aliases of `:id/start|stop` (one release): start
  // binds the STT session and starts the per-consultation LiveDocumentationService session; stop
  // never waits for the final transcript and drains the live note in the background.
  // live-summary/stream relays the Redis pub/sub channel `consultation:live-summary:{id}` to the
  // client over SSE (auth via @TenantOwnedResource pre-stream guard + @StreamScope ticket).

  /**
   * The shared half of `:id/start` and `recording/start`: ownership, wait for a still-draining
   * stop (that drain ends by tearing the live session down and publishing `closed`), the capture
   * command, then the live session. The live session belongs to the CLINICIAN the row records —
   * for a machine caller there is no caller-as-person at all.
   *
   * One live STT session per consultation: a start naming a different session supersedes the
   * previous one. When this process holds the live session, its re-bind announces the superseded
   * session; otherwise the lifecycle supersedes by the durable binding. Never both.
   *
   * TASK-1100 review A — EVERY grouped start (one id or many, `sessionId` or `sessionIds`) hands the
   * live note the group as `captureGroup`, so a mic hot-swap or a late joiner adds or replaces one
   * member's tap and never supersedes a sibling (locally, or on the owning instance it is forwarded to).
   */
  private async beginLiveCapture<T>(
    id: string,
    sessionIds: string[],
    capture: (supersedeByDurableBinding: boolean) => Promise<{ result: T; captureGroup?: StartCaptureGroup }>,
  ): Promise<T> {
    const owned = await this.verifyConsultationOwnership(id);
    await this.liveDocumentationService.whenStopped(id);
    // The lifecycle refuses (409 STT_SESSION_NOT_ACTIVE) a session that is no longer live, BEFORE
    // the live session below is started or re-bound to it.
    const { result, captureGroup } = await capture(!this.liveDocumentationService.isActive(id));
    // TASK-1100 — a group start names every member as `sessionIds` (the live note holds one
    // subscription per member); `sessionId` stays the first, for the single-stream form.
    const params: StartLiveDocumentationParams & { sessionIds?: string[] } = {
      consultationId: id,
      tenantId: this.cls.get('tenantId') ?? '',
      userId: owned.doctorId,
      sessionId: sessionIds[0],
      ...(sessionIds.length > 1 ? { sessionIds } : {}),
      ...(captureGroup ? { captureGroup: liveCaptureGroup(captureGroup, sessionIds) } : {}),
    };
    this.liveDocumentationService.start(params);
    return result;
  }

  /** The caller's principal as a stream session records its owner (user, else service account). */
  private streamOwnerId(): string | undefined {
    return this.cls.get('user')?.id ?? this.getServiceAccountId();
  }

  /**
   * TASK-1100 (AC-2, AC-12) — the bindings of a `start { sessionIds }`. Every id must be a session
   * of THIS tenant, owned by THIS principal, and (when its binding names one) bound to THIS
   * consultation; otherwise 404, never 403. A session that has already ended is read from its
   * finalized record, so the lifecycle answers it 409 `STT_SESSION_NOT_ACTIVE` rather than 404.
   *
   * Returns the ids' common group with its ACTIVE members on this consultation, or `undefined`
   * when the ids do not share exactly one group — the lifecycle then refuses 400
   * `CAPTURE_GROUP_INVALID`, after its liveness check.
   */
  private async resolveStartCaptureGroup(consultationId: string, sessionIds: string[]): Promise<StartCaptureGroup | undefined> {
    const bindings = this.wired(this.streamSessionBinding, 'StreamSessionTenantBindingService');
    const tenantId = this.cls.get('tenantId');
    const owner = this.streamOwnerId();
    const resolved = await Promise.all(
      sessionIds.map(async (sessionId) => (await bindings.lookupBinding(sessionId)) ?? (await bindings.lookupFinalized(sessionId))),
    );
    resolved.forEach((binding, index) => {
      if (!this.isOwnStartBinding(binding, consultationId, tenantId, owner)) {
        throw new NotFoundException(`STT streaming session ${sessionIds[index]} not found`);
      }
    });
    const groups = new Set(resolved.map((binding) => binding?.captureGroupId));
    const [captureGroupId] = [...groups];
    if (groups.size !== 1 || !captureGroupId || !tenantId) return undefined;
    return this.groupMembers(tenantId, captureGroupId, consultationId);
  }

  private isOwnStartBinding(
    binding: StreamSessionBinding | null,
    consultationId: string,
    tenantId: string | undefined,
    owner: string | undefined,
  ): binding is StreamSessionBinding {
    if (!binding || !tenantId || binding.tenantId !== tenantId) return false;
    // `userId: null` is "owner unproven" — denied, like every other enforcement point.
    if (!owner || binding.userId !== owner) return false;
    return binding.consultationId === undefined || binding.consultationId === consultationId;
  }

  /**
   * TASK-1100 — the group of a single-id start's session, when it declared one, so the lifecycle's
   * supersede spares its siblings. Best-effort: unwired, unreadable, ungrouped, foreign ⇒ `undefined`,
   * and the start is exactly today's. "Foreign" is the group path's own test ({@link isOwnStartBinding}:
   * tenant, OWNER, consultation) — another principal's session is never handed its group.
   */
  private async groupOfSession(consultationId: string, sessionId: string): Promise<StartCaptureGroup | undefined> {
    const tenantId = this.cls.get('tenantId');
    if (!this.streamSessionBinding || !tenantId) return undefined;
    try {
      const binding = await this.streamSessionBinding.lookupBinding(sessionId);
      if (!binding?.captureGroupId || !this.isOwnStartBinding(binding, consultationId, tenantId, this.streamOwnerId())) return undefined;
      return await this.groupMembers(tenantId, binding.captureGroupId, consultationId);
    } catch (error) {
      this.logger.warn({
        message: 'Capture group of the started STT session unreadable — the supersede is ungrouped',
        consultationId,
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /** The group's ACTIVE members bound to this consultation (the member index is tenant-keyed). */
  private async groupMembers(tenantId: string, captureGroupId: string, consultationId: string): Promise<StartCaptureGroup> {
    const members = await this.wired(this.streamSessionBinding, 'StreamSessionTenantBindingService').listGroupMembers(tenantId, captureGroupId);
    return {
      captureGroupId,
      members: members
        .filter((member) => member.consultationId === consultationId)
        .map(({ sessionId, micId, speakerRole }) => ({ sessionId, micId, ...(speakerRole ? { speakerRole } : {}) })),
    };
  }

  // TASK-869 — the published contract says 200 and Nest's POST default is 201.
  // Without this the runtime and `openapi.json` disagreed, and every spec that
  // touched these routes had quietly widened to `[200, 201]` to cope. A
  // generated client (vox-node is generated FROM that document) expects 200.
  @ApiDeprecated({ ...LIFECYCLE_ALIAS_DEPRECATION, replacement: '/api/v1/consultations/{id}/start' })
  @HttpCode(HttpStatus.OK)
  @ApiEndpoint({
    returnedModel: RecordingStateResponse,
    method: HttpMethod.POST,
    path: ':id/recording/start',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiResponse({ status: 404, description: 'Consultation not found' })
  @ApiResponse({
    status: 409,
    description:
      '`code: STT_SESSION_NOT_ACTIVE` — the `sessionId` names an STT streaming session that is no longer live (`sttSessionStatus`: `closed`, `finalizing`, `rejected`, or `unknown` when the STT service does not know it). Typically a stale, superseded start that landed after a newer one; nothing was written, and the recording was not bound to it. Create a new STT streaming session and start with that. Also `CONSULTATION_NOT_RECORDABLE` and an illegal state transition from the consultation`s current status.',
  })
  // Consent & ABAC. Capture start is one of the four gated
  // stages named in flow.
  @RequiresConsent(ConsentPurpose.AI_DOCUMENTATION)
  @RequiredSvcScopes('svc:consultation:session:write')
  async startRecording(
    @Param('id') id: string,
    @Body() request: StartRecordingRequest,
    @Req() req?: RequestWithAuth,
  ): Promise<RecordingStateResponse> {
    // TASK-1105 — the principal only: the deprecated alias carries no `takeover`.
    const captureLock = this.captureLockOptions(req);
    const sessionId = request?.sessionId;
    const consultation = await this.beginLiveCapture(id, sessionId ? [sessionId] : [], async (supersedeByDurableBinding) => {
      const captureGroup = sessionId ? await this.groupOfSession(id, sessionId) : undefined;
      const result = await this.consultationService.startRecording(id, {
        sttSessionId: sessionId,
        supersedeByDurableBinding,
        ...(captureGroup ? { captureGroup } : {}),
        ...captureLock,
      });
      return { result, captureGroup };
    });
    return {
      consultationId: id,
      status: consultation.status ?? 'RECORDING',
      recording: true,
      sessionId: request?.sessionId,
      sseUrl: `/consultations/${id}/live-summary/stream`,
      updatedAt: new Date().toISOString(),
      // The real lifecycle pair, so the old-vocabulary projection can keep it beside `status`.
      ...(consultation.lifecycle ? { lifecycle: consultation.lifecycle } : {}),
    };
  }

  // TASK-869 — the published contract says 200 and Nest's POST default is 201.
  // Without this the runtime and `openapi.json` disagreed, and every spec that
  // touched these routes had quietly widened to `[200, 201]` to cope. A
  // generated client (vox-node is generated FROM that document) expects 200.
  @ApiDeprecated({ ...LIFECYCLE_ALIAS_DEPRECATION, replacement: '/api/v1/consultations/{id}/stop' })
  @HttpCode(HttpStatus.OK)
  @ApiEndpoint({
    returnedModel: RecordingStateResponse,
    method: HttpMethod.POST,
    path: ':id/recording/stop',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiResponse({ status: 404, description: 'Consultation not found' })
  @ApiResponse({ status: 409, description: '`CONSULTATION_TRANSITION_ILLEGAL` — the consultation is neither recording nor paused.' })
  @RequiredSvcScopes('svc:consultation:session:write')
  async stopRecording(@Param('id') id: string, @Body() request: StopRecordingRequest): Promise<RecordingStateResponse> {
    await this.verifyConsultationOwnership(id);
    // The answer needs only the STOPPED write (the alias never waits for the final transcript).
    // The live-note drain and the loop signal finish in the background; completion is pushed (the
    // live-summary stream's `closed: true` frame, the harness progress stream). The handoff is
    // marked pending FIRST, so the durable run keeps waiting for that drain.
    await this.liveDocumentationService.markHandoffPending(id);
    let consultation: ConsultationResponse;
    try {
      consultation = await this.consultationService.stopRecording(id);
    } catch (error) {
      // The live session still stops, as it did when the drain ran first; the loop is not told.
      this.finishRecordingStop(id, request, { signalEnding: false });
      throw error;
    }
    this.finishRecordingStop(id, request, { signalEnding: true });
    return {
      consultationId: id,
      status: consultation.status ?? 'OPEN',
      recording: false,
      sseUrl: `/consultations/${id}/live-summary/stream`,
      updatedAt: new Date().toISOString(),
      ...(consultation.lifecycle ? { lifecycle: consultation.lifecycle } : {}),
    };
  }

  /**
   * The slow half of `recording/stop`, off the request path, in the order it always ran: drain the
   * live note (the terminal `closed` frame and the live handoff are written there), then tell the
   * consultation loop the recording stopped so it can run its ending actions and finalize. A second
   * stop while a drain runs joins it (`LiveDocumentationService.stop` is single-flight).
   *
   * Runs in a COPY of the request's CLS context (`ifNested: 'inherit'`, taken synchronously here),
   * so tenant-scoped reads and writes keep the caller's tenant and user after the response is sent,
   * whatever happens to the request's own context. Never rejects: each failure is logged.
   */
  private finishRecordingStop(id: string, request: StopRecordingRequest, opts: { signalEnding: boolean }): void {
    const tenantId = this.cls.get('tenantId');
    const work = async (): Promise<void> => {
      try {
        await this.liveDocumentationService.stop(id, { persistSnapshot: request?.persistSnapshot });
      } catch (error) {
        this.logger.error({
          message: 'recording/stop: the live-note drain failed after the response — the consultation is DRAINING without its final live note',
          consultationId: id,
          tenantId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (!opts.signalEnding) return;
      try {
        // Best-effort (a no-op when the tenant is not entitled to the loop or the platform
        // emergency stop is engaged). Accepted corrections ride along so `feedback.capture` has
        // something to promote; omitted, not empty, when the clinician accepted nothing.
        await this.loopContextSignalService.signalConsultationEnding(id, {
          reason: 'recording_stopped',
          persistSnapshot: request?.persistSnapshot ?? true,
          ...(request?.acceptedProposals?.length ? { acceptedProposals: request.acceptedProposals } : {}),
        });
      } catch (error) {
        this.logger.warn({
          message: 'recording/stop: the loop consultation-ending signal failed after the response',
          consultationId: id,
          tenantId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };
    void Promise.resolve(this.cls.run({ ifNested: 'inherit' }, work)).catch(() => undefined);
  }

  @Get(':id/live-summary/stream')
  @Sse()
  @TenantOwnedResource({ modelName: 'Consultation', paramName: 'id' })
  @StreamScope({ namespace: 'consultation_live_summary', param: 'id' })
  // TASK-933 — the four live planes REUSE the session write scope rather than minting a
  // read-only stream scope: every `svc:` scope is derived from a real API-key scope, so a new
  // one would widen the API-key surface too, and no read-only stream consumer exists. A machine
  // presents its own `X-Service-Account-Token` header here; the single-use `?ticket=` lane is a
  // JWT-side convenience it never needs.
  @RequiredSvcScopes('svc:consultation:session:write')
  @ApiOperation({
    summary: 'Stream the running live summary for an in-progress consultation via SSE',
    description:
      'Server-Sent Events stream relaying the Redis channel `consultation:live-summary:{id}`. This channel is MULTIPLEXED — three payload kinds ride it, told apart by the `event` field in the JSON body: a `section.patch` (one document section\'s new state) and a `presummary` (the background warm-start note) each arrive as a NAMED SSE frame matching their `event` value, so a client may `addEventListener(\'section.patch\', …)` / `addEventListener(\'presummary\', …)` instead of parsing every message. The legacy whole-document `LiveSummaryEventDto` snapshot carries no `event` field at all and stays on the default `message` frame type — which is also how a client distinguishes it from the two named kinds. Untagged heartbeat frames (`{ "type": "heartbeat", "ts": ... }`) also arrive on the default `message` type to keep idle connections alive through proxies. Accepts either `Authorization: Bearer <jwt>` or a single-use `?ticket=<ticket>` issued by `POST /auth/stream-ticket` with scope `consultation_live_summary:<id>`. The terminal event carries `closed: true` (untagged, default `message` type) when recording stops.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  streamLiveSummary(@Param('id') id: string): Observable<MessageEvent> {
    return this.liveDocumentationService.subscribeToLiveSummary(id);
  }

  // relays `consultation:live-assist:{id}` (published by the
  // internal POST /internal/harness/consultations/:id/live-assist route) so the
  // clinician surface can show interpreter suggestions and PROPOSED corrections
  // live.
  //
  // This plane is DECLARED PHI-CARRYING — a correction proposal quotes the span
  // it would replace, verbatim — so it gets the full sibling treatment of
  // `live-summary`: @TenantOwnedResource 404s a cross-tenant probe BEFORE the
  // stream opens, and it carries its OWN @StreamScope namespace so a
  // live-summary ticket can never be replayed to read correction proposals.
  //
  // Proposal-first by contract: nothing on this feed has been written to any
  // note. `corrections.applied` is the assertion, and the clinician decides.
  @Get(':id/live-assist/stream')
  @Sse()
  @TenantOwnedResource({ modelName: 'Consultation', paramName: 'id' })
  @StreamScope({ namespace: 'consultation_live_assist', param: 'id' })
  @RequiredSvcScopes('svc:consultation:session:write')
  @ApiOperation({
    summary: 'Stream interpreter suggestions and proposed corrections for a consultation via SSE',
    description:
      'Server-Sent Events stream relaying the Redis channel `consultation:live-assist:{id}`. Each event is a LiveAssistEventDto JSON carrying the current `suggestions` and `corrections` branches. CARRIES PHI: a correction proposal quotes the original span verbatim. Nothing on this feed has been applied to the note — `corrections.applied` is false and the clinician decides. Accepts either `Authorization: Bearer <jwt>` or a single-use `?ticket=<ticket>` issued by `POST /auth/stream-ticket` with scope `consultation_live_assist:<id>`. The feed has no terminal event; the client closes it.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiResponse({
    status: 404,
    description: 'Consultation not found — also the answer for a cross-tenant id (404-over-403), resolved BEFORE the stream opens',
  })
  streamLiveAssist(@Param('id') id: string): Observable<MessageEvent> {
    return this.harnessLiveAssistService.subscribeToAssist(id);
  }

  // Relays `consultation:harness-progress:{id}` (published by the internal
  // POST /internal/harness/consultations/:id/progress route) so the review
  // panel can show the live stage checklist while the draft generates.
  @Get(':id/harness-progress/stream')
  @Sse()
  @TenantOwnedResource({ modelName: 'Consultation', paramName: 'id' })
  @StreamScope({ namespace: 'consultation_harness_progress', param: 'id' })
  @RequiredSvcScopes('svc:consultation:session:write')
  @ApiOperation({
    summary: 'Stream live harness draft-generation progress for a consultation via SSE',
    description:
      'Server-Sent Events stream relaying the Redis channel `consultation:harness-progress:{id}`. Each event is a HarnessProgressEventDto JSON carrying the full accumulated stage list (no PHI). Accepts either `Authorization: Bearer <jwt>` or a single-use `?ticket=<ticket>` issued by `POST /auth/stream-ticket` with scope `consultation_harness_progress:<id>`. The terminal event carries `closed: true` when the draft is persisted.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  streamHarnessProgress(@Param('id') id: string): Observable<MessageEvent> {
    return this.harnessProgressService.subscribeToProgress(id);
  }

  // Relays `consultation:harness-assurance:{id}` (published per-claim by the
  // internal POST .../assurance-event route and closed by .../assurance) so
  // the review panel can stream each verdict live, enable sign-off when
  // assurance lands, and surface a safety flag / amendment alert. Its OWN
  // @StreamScope namespace: a progress ticket must not read verdicts.
  @Get(':id/harness-assurance/stream')
  @Sse()
  @TenantOwnedResource({ modelName: 'Consultation', paramName: 'id' })
  @StreamScope({ namespace: 'consultation_harness_assurance', param: 'id' })
  @ApiOperation({
    summary: 'Stream live harness assurance (per-claim verdicts) for a consultation via SSE',
    description:
      'Server-Sent Events stream relaying the Redis channel `consultation:harness-assurance:{id}`. Each event is a HarnessAssuranceEventDto JSON carrying the full accumulated claim-verdict list (no PHI — ids, sensor keys, verdict labels only). Accepts either `Authorization: Bearer <jwt>` or a single-use `?ticket=<ticket>` issued by `POST /auth/stream-ticket` with scope `consultation_harness_assurance:<id>`. The terminal `assurance_complete` event carries `closed: true` plus the aggregate gateDecision, safetyFlag, and postSignAlert.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  streamHarnessAssurance(@Param('id') id: string): Observable<MessageEvent> {
    return this.harnessAssuranceService.subscribeToAssurance(id);
  }

  // relays `consultation:trajectory:{id}` (each step is
  // republished there by AgentTrajectoryService.recordSteps) so an admin/review
  // surface can watch the ordered agentic session live. Ticket-scoped SSE,
  // mirroring the live-summary / harness-progress streams (@TenantOwnedResource
  // pre-stream 404 guard + @StreamScope one-shot ticket). Append-only feed: no
  // snapshot late-join (the admin read API serves history) and no terminal
  // `closed` event — the client closes when it navigates away.
  @Get(':id/trajectory/stream')
  @Sse()
  @TenantOwnedResource({ modelName: 'Consultation', paramName: 'id' })
  @StreamScope({ namespace: 'consultation_trajectory', param: 'id' })
  @ApiOperation({
    summary: 'Stream the ordered agentic-session trajectory for a consultation via SSE',
    description:
      'Server-Sent Events stream relaying the Redis channel `consultation:trajectory:{id}`. Each event is an AgentTrajectoryStepResponse JSON (stats-first; `payloadRef` is never included). Accepts either `Authorization: Bearer <jwt>` or a single-use `?ticket=<ticket>` issued by `POST /auth/stream-ticket` with scope `consultation_trajectory:<id>`.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  streamTrajectory(@Param('id') id: string): Observable<MessageEvent> {
    return sseFromRedisChannel(this.redisSubscriber, this.logger, {
      channel: `consultation:trajectory:${id}`,
      heartbeatMs: ConsultationController.TRAJECTORY_HEARTBEAT_MS,
      setupErrorPayload: JSON.stringify({ error: 'Failed to subscribe to trajectory', consultationId: id }),
      logContext: { consultationId: id },
    });
  }

  // relays `consultation:loop:{id}` (each event is published there by
  // ConsultationLoopEventService.publishEvent, POSTed by the future
  // ConsultationLoopWorkflow via `POST /internal/harness/consultations/:id/loop-event`).
  // Ticket-scoped SSE, mirroring the trajectory stream precisely
  // (@TenantOwnedResource pre-stream 404 guard + @StreamScope one-shot
  // ticket, same merged heartbeat). Append-only feed: no snapshot late-join
  // and no terminal `closed` event — the client closes when it navigates away.
  @Get(':id/loop/stream')
  @Sse()
  @TenantOwnedResource({ modelName: 'Consultation', paramName: 'id' })
  @StreamScope({ namespace: 'consultation_loop', param: 'id' })
  @RequiredSvcScopes('svc:consultation:session:write')
  @ApiOperation({
    summary: 'Stream consultation-loop workflow events for a consultation via SSE',
    description:
      'Server-Sent Events stream relaying the Redis channel `consultation:loop:{id}`. Each event is a LoopEventDto JSON. Accepts either `Authorization: Bearer <jwt>` or a single-use `?ticket=<ticket>` issued by `POST /auth/stream-ticket` with scope `consultation_loop:<id>`.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  streamLoop(@Param('id') id: string): Observable<MessageEvent> {
    return sseFromRedisChannel(this.redisSubscriber, this.logger, {
      channel: `consultation:loop:${id}`,
      heartbeatMs: ConsultationController.TRAJECTORY_HEARTBEAT_MS,
      setupErrorPayload: JSON.stringify({ error: 'Failed to subscribe to loop events', consultationId: id }),
      logContext: { consultationId: id },
    });
  }

  // ─── Timeline ────────────────────────────────────────────────────

  @ApiEndpoint({
    returnedModel: ConsultationTimelineResponse,
    path: ':id/timeline',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiQuery({ name: 'scope', required: false, enum: ['single', 'chain'] })
  @RequiredSvcScopes('svc:consultation:session:read')
  async getTimeline(@Param('id') id: string, @Query('scope') scope?: 'single' | 'chain'): Promise<ConsultationTimelineResponse> {
    await this.verifyConsultationAccess(id);
    return this.timelineService.getTimeline(id, scope ?? 'chain');
  }

  // ─── Context Items ───────────────────────────────────────────────

  @ApiEndpoint({
    returnedModel: ContextItemResponse,
    method: HttpMethod.POST,
    path: ':id/context',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiHeader({
    name: 'X-Context-Schema-Version',
    required: false,
    description:
      'the tenant-declared context-schema version the CALLER built against (a `ConsultationContextSchemaVersion` id, ' +
      'e.g. from the discovery bundle `contextSchemaVersionId` read at session open). When `request.kindKey` is present, the ' +
      "payload validates against THIS version rather than the tenant's current pin — a client on an older schema version is " +
      'never silently upgraded (or broken) by a publish that lands mid-consultation. Ignored when `kindKey` is absent.',
  })
  @RequiredSvcScopes('svc:consultation:session:write')
  async addContext(
    @Param('id') id: string,
    @Body() request: AddContextRequest,
    @Headers('x-context-schema-version') contextSchemaVersionId?: string,
  ): Promise<ContextItemResponse> {
    await this.verifyConsultationOwnership(id);
    return this.contextService.addContext(id, request, contextSchemaVersionId);
  }

  @ApiEndpoint({
    returnedModel: ContextItemResponse,
    multi: true,
    path: ':id/context',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @RequiredSvcScopes('svc:consultation:session:read')
  async getContextItems(@Param('id') id: string): Promise<ContextItemResponse[]> {
    await this.verifyConsultationAccess(id);
    return this.contextService.getContextItems(id);
  }

  @ApiEndpoint({
    returnedModel: ContextItemResponse,
    multi: true,
    path: ':id/context/shared',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async getSharedContext(@Param('id') id: string): Promise<ContextItemResponse[]> {
    await this.verifyConsultationAccess(id);
    return this.contextService.getSharedContext(id);
  }

  @ApiEndpoint({
    returnedModel: ContextItemResponse,
    multi: true,
    path: ':id/context/transcriptions',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @RequiredSvcScopes('svc:consultation:session:read')
  async getTranscriptions(@Param('id') id: string): Promise<ContextItemResponse[]> {
    await this.verifyConsultationAccess(id);
    return this.contextService.getTranscriptions(id);
  }

  @ApiEndpoint({
    returnedModel: ContextItemResponse,
    multi: true,
    path: ':id/context/case-notes',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @RequiredSvcScopes('svc:consultation:session:read')
  async getCaseNotes(@Param('id') id: string): Promise<ContextItemResponse[]> {
    await this.verifyConsultationAccess(id);
    return this.contextService.getContextItems(id, { type: 'CASE_NOTE' });
  }

  // ─── Audio Recordings (dual-capture) ────────────

  @ApiEndpoint({
    returnedModel: ContextItemResponse,
    method: HttpMethod.POST,
    path: ':id/recordings',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async addRecording(@Param('id') id: string, @Body() request: AddAudioRecordingRequest): Promise<ContextItemResponse> {
    await this.verifyConsultationOwnership(id);
    return this.contextService.addAudioRecording(id, request);
  }

  @ApiEndpoint({
    returnedModel: AudioRecordingResponse,
    multi: true,
    path: ':id/recordings',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async getRecordings(@Param('id') id: string): Promise<AudioRecordingResponse[]> {
    await this.verifyConsultationAccess(id);
    return this.contextService.getAudioRecordings(id);
  }

  @ApiEndpoint({
    returnedModel: ContextItemResponse,
    method: HttpMethod.PATCH,
    path: ':id/context/:contextId',
    by: ['id', 'contextId'],
  })
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Update context item content under optimistic concurrency',
    description:
      'Optimistic concurrency is enforced: the `If-Match` header (RFC 7232) is REQUIRED, and the server runs a ' +
      "Compare-And-Set against the row's `_version`. When the header is present, its value overrides the " +
      'body-field `expectedVersion`. On version drift the response is `412 Precondition Failed`; missing header is ' +
      '`428 Precondition Required`.',
  })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the version the client read (e.g. `"7"`).',
    required: true,
    example: '"7"',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'contextId', description: 'Context Item ID' })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and try again with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async updateContext(
    @Param('id') id: string,
    @Param('contextId') contextId: string,
    @Body() request: UpdateContextRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
  ): Promise<ContextItemResponse> {
    await this.verifyConsultationOwnership(id);
    // Header takes precedence over body when both are present (house
    // precedence, `department.controller.ts#update`).
    const effectiveRequest: UpdateContextRequest = expectedFromHeader !== undefined ? { ...request, expectedVersion: expectedFromHeader } : request;
    return this.contextService.updateContext(contextId, effectiveRequest);
  }

  // Soft-delete a context item (note / case-note / work-note / attachment).
  // Ownership-guarded like the other write routes; the service performs the
  // tenant-scoped soft-delete + ResourceDeleted broadcast.
  @ApiEndpoint({
    returnedModel: OkResponseDto,
    method: HttpMethod.DELETE,
    path: ':id/context/:contextId',
    by: ['id', 'contextId'],
    additionalData: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
        },
      },
    },
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'contextId', description: 'Context Item ID' })
  async deleteContext(@Param('id') id: string, @Param('contextId') contextId: string): Promise<OkResponseDto> {
    await this.verifyConsultationOwnership(id);
    await this.contextService.deleteContext(contextId);
    return new OkResponseDto();
  }

  // ─── Document Sections ───────────────────
  // The REST surface for `DocumentSection` — a clinical document
  // stored one section per row so that a flush writing `assessment` and a
  // clinician editing `plan` never contend.
  //
  // left the editing route to " or the console lane",
  // never took it, and declined it ("no section-level mutation
  // endpoint exists yet"), so until now `DocumentSectionStore.applyClinicianEdit`
  // had no caller outside its own tests and a clinician could not persist an edit
  // at all. These three routes are that caller.
  //
  // The GETs are not convenience: `_version` is the section's compare-and-set
  // token, it is NOT the `revision` the SSE `section.patch` carries, and the live
  // stream never publishes it. Without a read that emits the `ETag`, a client has
  // no way to obtain the `If-Match` the PATCH requires — the write route would be
  // unusable on its own.
  //
  // TASK-939 R4 added a FOURTH, and it comes first below: the aggregate read. The
  // three above all take a `documentKey`, which a client that reloads mid-encounter
  // does not have and had no way to obtain — see that route's own description.

  @ApiEndpoint({
    returnedModel: DocumentSectionResponse,
    multi: true,
    path: ':id/documents/sections',
    by: ['id'],
  })
  @ApiOperation({
    summary: "List every persisted section of every one of the consultation's clinical documents",
    description:
      'The DISCOVERY read. The route below can only be asked about a `documentKey` the caller already holds, and nothing else in this API ' +
      'enumerates them — so a client that reloads mid-encounter could not reach the durable view at all until a `section.patch` happened to ' +
      'name a key, which is exactly the window the SSE lane does not cover (it only emits while a flush is running). This returns the same ' +
      'items that route does, for EVERY document, ordered by `(documentKey, idx)`: alphabetical by document, render order within it. A ' +
      'consultation whose documents have not been written yet is an empty array, not a 404.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiQuery({
    name: 'encounter',
    required: false,
    type: Number,
    description:
      "The consultation encounter (1-based) whose sections to return. Absent ⇒ the consultation's CURRENT encounter — an earlier encounter's sections are never served as the document of the one now open.",
  })
  @ApiResponse({ status: 400, description: '`encounter` is not a positive integer.' })
  @ApiResponse({ status: 404, description: 'Consultation not found, or not visible to this caller.' })
  @RequiredSvcScopes('svc:consultation:report:read')
  async listAllDocumentSections(
    @Param('id') id: string,
    @Query('encounter', new ParseIntPipe({ optional: true })) encounter?: number,
  ): Promise<DocumentSectionResponse[]> {
    assertEncounterSeq(encounter);
    await this.verifyConsultationAccess(id);
    return encounter === undefined ? this.documentSectionService.listAllSections(id) : this.documentSectionService.listAllSections(id, encounter);
  }

  @ApiEndpoint({
    returnedModel: DocumentSectionResponse,
    multi: true,
    path: ':id/documents/:documentKey/sections',
    by: ['id', 'documentKey'],
  })
  @ApiOperation({
    summary: 'List the persisted sections of one clinical document',
    description:
      'Returns every section of `documentKey` for this consultation in render order (`idx` ascending), with decrypted content. ' +
      'This is the DURABLE view: the `section.patch` SSE lane only emits while a flush is running, so a client that reloads ' +
      'mid-encounter reads its state here. Each item carries `version` — the value that section requires as its `If-Match`.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'documentKey', description: "The tenant's `DocumentTemplate.slug` (e.g. `soap_note`, `discharge_summary`)" })
  @ApiQuery({
    name: 'encounter',
    required: false,
    type: Number,
    description:
      "The consultation encounter (1-based) whose sections to return. Absent ⇒ the consultation's CURRENT encounter — an earlier encounter's sections are never served as the document of the one now open.",
  })
  @ApiResponse({ status: 400, description: '`encounter` is not a positive integer.' })
  @ApiResponse({ status: 404, description: 'Consultation not found, or not visible to this caller.' })
  @RequiredSvcScopes('svc:consultation:report:read')
  async listDocumentSections(
    @Param('id') id: string,
    @Param('documentKey') documentKey: string,
    @Query('encounter', new ParseIntPipe({ optional: true })) encounter?: number,
  ): Promise<DocumentSectionResponse[]> {
    assertEncounterSeq(encounter);
    await this.verifyConsultationAccess(id);
    return encounter === undefined
      ? this.documentSectionService.listSections(id, documentKey)
      : this.documentSectionService.listSections(id, documentKey, encounter);
  }

  @ApiEndpoint({
    returnedModel: DocumentSectionResponse,
    path: ':id/documents/:documentKey/sections/:sectionKey',
    by: ['id', 'documentKey', 'sectionKey'],
  })
  @ApiOperation({
    summary: 'Read one section of a clinical document',
    description:
      'Returns the section with its content decrypted. The response carries `version`, which the `ETagInterceptor` also emits as a strong ' +
      '`ETag` — that validator is what the PATCH below requires as `If-Match`. Note `version` and `revision` are different numbers doing ' +
      'different jobs: `revision` orders the SSE stream, `version` is the concurrency precondition.',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'documentKey', description: "The tenant's `DocumentTemplate.slug`" })
  @ApiParam({ name: 'sectionKey', description: "The compiled template's section key (e.g. `assessment`)" })
  @ApiResponse({ status: 404, description: 'No such section for this consultation, or it is not visible to this caller.' })
  @RequiredSvcScopes('svc:consultation:report:read')
  async getDocumentSection(
    @Param('id') id: string,
    @Param('documentKey') documentKey: string,
    @Param('sectionKey') sectionKey: string,
  ): Promise<DocumentSectionResponse> {
    await this.verifyConsultationAccess(id);
    return this.documentSectionService.getSection(id, documentKey, sectionKey);
  }

  @ApiEndpoint({
    returnedModel: DocumentSectionResponse,
    method: HttpMethod.PATCH,
    path: ':id/documents/:documentKey/sections/:sectionKey',
    by: ['id', 'documentKey', 'sectionKey'],
  })
  @RequiresIfMatch()
  // AUTH-NOTE: the class-level `@Authorize()` UNDERSTATES this route. The real gate
  // is imperative — `verifyConsultationOwnership`, the same helper `updateContext`
  // uses: only the assigned doctor (or an admin holding `manage Consultation`) may
  // write. A shared-patient colleague passes the READ gate the two GETs above use
  // and must still fail here, because editing a colleague's note is not a read.
  // That distinction cannot be expressed declaratively — there is no "owner"
  // subject — so it lives in the helper and is pinned by
  // `consultation.controller.document-sections.test.ts`.
  @ApiOperation({
    summary: 'Persist a clinician edit to one document section',
    description:
      'Writes the clinician-authored body of one section and transitions it to `confirmed`, after which a flush may append but will never ' +
      'overwrite it. Optimistic concurrency is enforced per SECTION: `If-Match` (RFC 7232) is REQUIRED and is compare-and-set against that ' +
      "row's `_version`, so an edit composed against a stale render LOSES to a flush that landed in between. When the header is present it " +
      'OVERRIDES the body `expectedVersion`. A section the endpoint stage has finalized is `locked` and returns 409 — that is a state ' +
      'conflict, not a stale precondition, so re-reading and retrying cannot help. Unlike a flush, a clinician emptying a section needs no ' +
      'transcript contradiction.',
  })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the section `version` the client read (e.g. `"7"`).',
    required: true,
    example: '"7"',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'documentKey', description: "The tenant's `DocumentTemplate.slug`" })
  @ApiParam({ name: 'sectionKey', description: "The compiled template's section key" })
  @ApiResponse({ status: 404, description: 'No such section for this consultation, or it is not visible to this caller.' })
  @ApiResponse({ status: 409, description: 'The section is LOCKED — the encounter was finalized and no version of it is writable.' })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch the section and re-apply against the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  async updateDocumentSection(
    @Param('id') id: string,
    @Param('documentKey') documentKey: string,
    @Param('sectionKey') sectionKey: string,
    @Body() request: UpdateDocumentSectionRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
  ): Promise<DocumentSectionResponse> {
    await this.verifyConsultationOwnership(id);
    // Header wins over body (house precedence, `department.controller.ts#update`).
    // `@RequiresIfMatch()` guarantees the header is present, so this is the
    // operand in practice; the body field remains for non-browser callers.
    const effectiveRequest: UpdateDocumentSectionRequest =
      expectedFromHeader !== undefined ? { ...request, expectedVersion: expectedFromHeader } : request;
    return this.documentSectionService.updateSectionContent(id, documentKey, sectionKey, effectiveRequest);
  }

  // ─── Manual Highlights ───────────────────
  // Doctor-authored highlights anchored to a persisted surface (transcript /
  // case note / work note / summary) via W3C dual selectors. A SEPARATE
  // aggregate from NamedEntity so manual marks never pollute the AI NER
  // aggregation. Writes are ownership-guarded; reads use the broader access
  // guard, mirroring the Context Item routes above.

  @ApiEndpoint({
    returnedModel: HighlightResponse,
    method: HttpMethod.POST,
    path: ':id/highlights',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async createHighlight(@Param('id') id: string, @Body() request: CreateHighlightRequest): Promise<HighlightResponse> {
    await this.verifyConsultationOwnership(id);
    return this.highlightService.createHighlight(id, request);
  }

  @ApiEndpoint({
    returnedModel: HighlightResponse,
    multi: true,
    path: ':id/highlights',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async getHighlights(@Param('id') id: string): Promise<HighlightResponse[]> {
    await this.verifyConsultationAccess(id);
    return this.highlightService.getHighlights(id);
  }

  @ApiEndpoint({
    returnedModel: OkResponseDto,
    method: HttpMethod.DELETE,
    path: ':id/highlights/:highlightId',
    by: ['id', 'highlightId'],
    additionalData: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
        },
      },
    },
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'highlightId', description: 'Highlight ID' })
  async deleteHighlight(@Param('id') id: string, @Param('highlightId') highlightId: string): Promise<OkResponseDto> {
    await this.verifyConsultationOwnership(id);
    await this.highlightService.deleteHighlight(id, highlightId);
    return new OkResponseDto();
  }

  @ApiEndpoint({
    returnedModel: ContextItemVersionResponse,
    multi: true,
    path: ':id/context/:contextId/versions',
    by: ['id', 'contextId'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'contextId', description: 'Context Item ID' })
  @RequiredSvcScopes('svc:consultation:session:read')
  @ApiOperation({
    summary: 'The versions of one context item of this consultation, newest first.',
    description:
      'Each version carries `externalSync[]` (its EMR-sync status per target; empty when never synced). A summary is a context item, so this also serves note versions.',
  })
  @ApiResponse({ status: 403, description: 'The caller may not read this consultation.' })
  @ApiResponse({ status: 404, description: 'Unknown or cross-tenant consultation, or the item does not belong to this consultation.' })
  async getContextVersions(@Param('id') id: string, @Param('contextId') contextId: string): Promise<ContextItemVersionResponse[]> {
    await this.verifyConsultationAccess(id);
    // TASK-1103 (F-3) — bound to `:id`: an item of another consultation is a 404, not a read-across.
    return this.contextService.getVersionHistory(contextId, id);
  }

  @ApiEndpoint({
    returnedModel: ContextItemVersionResponse,
    path: ':id/context/:contextId/versions/:versionNumber',
    by: ['id', 'contextId', 'versionNumber'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'contextId', description: 'Context Item ID' })
  @ApiParam({ name: 'versionNumber', description: 'Version number', type: Number })
  @RequiredSvcScopes('svc:consultation:session:read')
  @ApiOperation({
    summary: 'One version of a context item of this consultation, with its full content.',
    description: 'The version carries `externalSync[]`. A summary is a context item, so this also serves one note version.',
  })
  @ApiResponse({ status: 403, description: 'The caller may not read this consultation.' })
  @ApiResponse({ status: 404, description: 'Unknown or cross-tenant consultation, or the item does not belong to this consultation.' })
  async getContextVersion(
    @Param('id') id: string,
    @Param('contextId') contextId: string,
    @Param('versionNumber') versionNumber: string,
  ): Promise<ContextItemVersionResponse | null> {
    await this.verifyConsultationAccess(id);
    // TASK-1103 (F-3) — bound to `:id`.
    return this.contextService.getVersion(contextId, Number(versionNumber), id);
  }

  // ─── Summary ─────────────────────────────────────────────────────
  //
  // A note is GENERATED only through the async/workflow plane (`:id/summary/async`,
  // `:id/summary/pre-summary/async`, workflow runs). The synchronous `POST :id/summary` and
  // `POST :id/summary/pre-summary`, which called TEXT directly and bypassed the tenant's agents
  // and workflows, were removed outright (TASK-1006, owner decision OD-2) and answer 404.

  @ApiEndpoint({
    returnedModel: SummaryResponse,
    multi: true,
    path: ':id/summary',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @RequiredScopes('consultation:report:read')
  @RequiredSvcScopes('svc:consultation:report:read')
  async getSummaries(@Param('id') id: string): Promise<SummaryResponse[]> {
    await this.verifyConsultationAccess(id);
    return this.summaryService.getSummaries(id);
  }

  @ApiEndpoint({
    returnedModel: SummaryResponse,
    path: ':id/summary/latest',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiResponse({
    status: 404,
    description:
      'Consultation not found (or cross-tenant). Or no summary has been generated yet: then the body carries `code: SUMMARY_NOT_READY` and `progressStreamPath`, the harness progress stream whose terminal event (`closed: true`) says the draft is persisted.',
  })
  @RequiredScopes('consultation:report:read')
  @RequiredSvcScopes('svc:consultation:report:read')
  async getLatestSummary(@Param('id') id: string): Promise<SummaryResponse> {
    await this.verifyConsultationAccess(id);
    const summary = await this.summaryService.getLatestSummary(id);
    if (!summary) {
      throw new NotFoundException({
        code: SUMMARY_NOT_READY_CODE,
        message: `No summary has been generated yet for consultation ${id}`,
        progressStreamPath: `/api/v1/consultations/${id}/harness-progress/stream`,
      });
    }
    return summary;
  }

  @ApiEndpoint({
    returnedModel: SummaryResponse,
    path: ':id/summary/pre-summary/latest',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiResponse({ status: 404, description: 'Consultation not found (or cross-tenant), or no pre-summary has been generated yet.' })
  @RequiredScopes('consultation:report:read')
  @RequiredSvcScopes('svc:consultation:report:read')
  async getLatestPreSummary(@Param('id') id: string): Promise<SummaryResponse> {
    await this.verifyConsultationAccess(id);
    const preSummary = await this.summaryService.getLatestPreSummary(id);
    if (!preSummary) throw new NotFoundException(`No pre-summary has been generated yet for consultation ${id}`);
    return preSummary;
  }

  @ApiEndpoint({
    returnedModel: SummaryResponse,
    method: HttpMethod.PATCH,
    path: ':id/summary/:summaryId',
    by: ['id', 'summaryId'],
  })
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Update summary content under optimistic concurrency',
    description:
      'Optimistic concurrency is enforced: the `If-Match` header (RFC 7232) is REQUIRED, and the server runs a ' +
      "Compare-And-Set against the row's `_version`. When the header is present, its value overrides the " +
      'body-field `expectedVersion`. On version drift the response is `412 Precondition Failed`; missing header is ' +
      '`428 Precondition Required`.',
  })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the version the client read (e.g. `"7"`).',
    required: true,
    example: '"7"',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'summaryId', description: 'Summary Context Item ID' })
  @ApiResponse({
    status: 400,
    description:
      'Bad request. `CLINICIAN_REQUIRED` — a machine credential named no clinician; `CLINICIAN_NOT_ALLOWED` — a human named ' +
      'another clinician without an administrative role, or an API key named someone other than the human it is bound to.',
  })
  @ApiResponse({
    status: 404,
    description: 'Consultation or summary not found (or cross-tenant), or the named clinician is not a user of this tenant.',
  })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and try again with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  @RequiredScopes('consultation:report:write')
  // AUTH-NOTE: TASK-972 Lane 4 — the clinician's EDIT, opened to the machine class on the
  // REPORT-tier write scope (the same one the summarization writes carry), because this route
  // writes note CONTENT rather than driving the session. `clinicianUserId` travels on the body
  // (`UpdateSummaryRequest`) and is resolved imperatively in `SummaryService.updateSummary` —
  // see the `close` AUTH-NOTE above for why a decorator cannot state that rule.
  @RequiredSvcScopes('svc:consultation:report:write')
  async updateSummary(
    @Param('id') id: string,
    @Param('summaryId') summaryId: string,
    @Body() request: UpdateSummaryRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
    @Req() req: RequestWithAuth,
  ): Promise<SummaryResponse> {
    await this.verifyConsultationOwnership(id);
    // Header takes precedence over body when both are present (house
    // precedence, `department.controller.ts#update`).
    const effectiveRequest: UpdateSummaryRequest = expectedFromHeader !== undefined ? { ...request, expectedVersion: expectedFromHeader } : request;
    return this.summaryService.updateSummary(summaryId, effectiveRequest, { caller: this.callerOf(req) });
  }

  @ApiEndpoint({
    returnedModel: ContextItemVersionResponse,
    multi: true,
    path: ':id/summary/:contextItemId/versions',
    by: ['id', 'contextItemId'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'contextItemId', description: 'Summary Context Item ID' })
  @RequiredSvcScopes('svc:consultation:report:read')
  @ApiOperation({
    summary: 'The revisions of a note of this consultation, newest first.',
    description:
      'Each revision carries its timestamp, editor and `externalSync[]` (EMR-sync status per target). Full content per revision: `GET :id/context/:contextId/versions/:versionNumber`.',
  })
  @ApiResponse({ status: 403, description: 'The caller may not read this consultation.' })
  @ApiResponse({ status: 404, description: 'Unknown or cross-tenant consultation, or the note does not belong to this consultation.' })
  async getSummaryVersions(@Param('id') id: string, @Param('contextItemId') contextItemId: string): Promise<ContextItemVersionResponse[]> {
    await this.verifyConsultationAccess(id);
    // TASK-1103 (F-3) — bound to `:id`.
    return this.contextService.getVersionHistory(contextItemId, id);
  }

  // Read-only harness provenance (citationsMap + sensor scores + modelName)
  // for a generated summary. Normal clinician auth (inherits the class-level
  // @Authorize() + verifyConsultationAccess read gate); NOT the
  // service-to-service HarnessServiceTokenGuard.
  @ApiEndpoint({
    returnedModel: SummaryProvenanceResponse,
    path: ':id/summary/:contextItemId/provenance',
    by: ['id', 'contextItemId'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'contextItemId', description: 'Summary Context Item ID' })
  async getSummaryProvenance(@Param('id') id: string, @Param('contextItemId') contextItemId: string): Promise<SummaryProvenanceResponse> {
    await this.verifyConsultationAccess(id);
    return this.summaryService.getSummaryProvenance(contextItemId);
  }

  // Diffs two summary versions; the UI version-diff-panel renders the result.
  @ApiEndpoint({
    returnedModel: VersionDiffResponse,
    path: ':id/summary/:contextItemId/diff',
    by: ['id', 'contextItemId'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'contextItemId', description: 'Summary Context Item ID' })
  @ApiQuery({ name: 'from', description: 'Earlier version number', type: Number })
  @ApiQuery({ name: 'to', description: 'Later version number', type: Number })
  @RequiredSvcScopes('svc:consultation:report:read')
  @ApiResponse({ status: 403, description: 'The caller may not read this consultation.' })
  @ApiResponse({
    status: 404,
    description: 'Unknown or cross-tenant consultation, the note does not belong to this consultation, or a version does not exist.',
  })
  async diffSummaryVersions(
    @Param('id') id: string,
    @Param('contextItemId') contextItemId: string,
    @Query('from') from: string,
    @Query('to') to: string,
  ): Promise<VersionDiffResponse> {
    await this.verifyConsultationAccess(id);
    // TASK-1103 (F-3) — bound to `:id`.
    return this.contextService.diffVersions(contextItemId, Number(from), Number(to), id);
  }

  // ─── Summary Tags ─────────────────────────────────────

  @ApiEndpoint({
    returnedModel: TagResponse,
    multi: true,
    path: ':id/summary/:contextItemId/tags',
    by: ['id', 'contextItemId'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'contextItemId', description: 'Summary Context Item ID' })
  @RequiredSvcScopes('svc:consultation:report:read')
  async getSummaryTags(@Param('id') id: string, @Param('contextItemId') contextItemId: string): Promise<TagResponse[]> {
    await this.verifyConsultationAccess(id);
    // TASK-1103 (W2 review) — bound to `:id`: an item of another consultation is a 404.
    await this.contextService.assertContextItemOfConsultation(contextItemId, id);
    const tags = await this.tagService.fetchByResource(ResourceType.ContextItem, contextItemId);
    return tags.map((tag) => TagDtoMapper.ToResponse(tag));
  }

  @ApiEndpoint({
    returnedModel: TagResponse,
    method: HttpMethod.POST,
    path: ':id/summary/:contextItemId/tags',
    by: ['id', 'contextItemId'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'contextItemId', description: 'Summary Context Item ID' })
  async tagSummary(@Param('id') id: string, @Param('contextItemId') contextItemId: string, @Body() body: CreateTagRequest): Promise<TagResponse> {
    await this.verifyConsultationOwnership(id);
    // TASK-1103 (W2 review) — bound to `:id`: an item of another consultation is a 404.
    await this.contextService.assertContextItemOfConsultation(contextItemId, id);
    // Server controls the polymorphic target + tenant; client-supplied values are ignored.
    const created = await this.tagService.create({
      ...body,
      resourceTypeName: ResourceType.ContextItem,
      resourceId: contextItemId,
      tenantId: this.cls.get('tenantId') ?? undefined,
    });
    return TagDtoMapper.ToResponse(created);
  }

  @ApiEndpoint({
    returnedModel: OkResponseDto,
    method: HttpMethod.DELETE,
    path: ':id/summary/:contextItemId/tags/:tagId',
    by: ['id', 'contextItemId', 'tagId'],
    additionalData: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
        },
      },
    },
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'contextItemId', description: 'Summary Context Item ID' })
  @ApiParam({ name: 'tagId', description: 'Tag ID' })
  async deleteSummaryTag(
    @Param('id') id: string,
    @Param('contextItemId') contextItemId: string,
    @Param('tagId') tagId: string,
  ): Promise<OkResponseDto> {
    await this.verifyConsultationOwnership(id);
    // TASK-1103 (W2 review) — the item must belong to `:id`, and the tag must be a `ContextItem`
    // tag of that item (tenant-scoped fetch). An EMR-sync tag lives on a `ContextItemVersion` and is
    // never deletable here.
    await this.contextService.assertContextItemOfConsultation(contextItemId, id);
    const tag = await this.tagService.fetchById(tagId);
    if (tag.resourceTypeName !== ResourceType.ContextItem || tag.resourceId !== contextItemId) {
      throw new NotFoundException('Tag not found for this summary');
    }
    await this.tagService.deleteById(tagId);
    return new OkResponseDto();
  }

  // ─── Note EMR sync (TASK-1103 AC-6, OD-5 a) ─────────────────────────

  @ApiEndpoint({
    returnedModel: ExternalSyncResponse,
    method: HttpMethod.PUT,
    path: ':id/summary/:contextItemId/versions/:versionNumber/external-sync',
    by: ['id', 'contextItemId', 'versionNumber'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'contextItemId', description: 'Summary Context Item ID' })
  @ApiParam({ name: 'versionNumber', description: 'The note version that was sent to the target system', type: Number })
  // AUTH-NOTE: TASK-1103 (AC-6) — the real gate is imperative: WRITE access on the consultation
  // (`verifyConsultationOwnership`: the assigned doctor, a `manage:Consultation` holder, or a service
  // account of the tenant), then the service 404s a note that is not this consultation's. The scope is
  // the report-write pair every note write on this plane carries.
  @RequiredScopes('consultation:report:write')
  @RequiredSvcScopes('svc:consultation:report:write')
  @ApiOperation({
    summary: 'Record whether a note version reached an external system (EMR).',
    description:
      'Stores `{ target, status, syncedAt, externalRef? }` on that version; a repeat for the same target replaces it (last write wins, not OCC-guarded). ' +
      'The status then appears on the version (`externalSync[]`) and, for the newest version, on list rows (`noteSync`). `externalRef` is the target`s own id and must never carry patient data.',
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed: bad `target` slug, unknown `status`, non-ISO `syncedAt`, `externalRef` over 128 chars, or a bad version number.',
  })
  @ApiResponse({ status: 403, description: 'The caller may not modify this consultation.' })
  @ApiResponse({
    status: 404,
    description: 'Unknown or cross-tenant consultation, a note that does not belong to it, or a version that does not exist.',
  })
  async setExternalSync(
    @Param('id') id: string,
    @Param('contextItemId') contextItemId: string,
    @Param('versionNumber', ParseIntPipe) versionNumber: number,
    @Body() body: SetExternalSyncRequest,
    @Req() req?: RequestWithAuth,
  ): Promise<ExternalSyncResponse> {
    await this.verifyConsultationOwnership(id);
    return this.wired(this.externalSyncService, 'ExternalSyncService').setExternalSync(id, contextItemId, versionNumber, body, {
      caller: this.callerOf(req),
    });
  }

  @ApiEndpoint({
    returnedModel: OkResponseDto,
    method: HttpMethod.POST,
    path: ':id/summary/:contextItemId/extract-entities',
    by: ['id', 'contextItemId'],
    additionalData: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
        },
      },
    },
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'contextItemId', description: 'Summary Context Item ID' })
  async extractEntities(@Param('id') id: string, @Param('contextItemId') contextItemId: string): Promise<OkResponseDto> {
    await this.verifyConsultationOwnership(id);
    await this.summaryService.extractEntities(contextItemId);
    return new OkResponseDto();
  }

  @ApiOperation({
    summary: 'Request the consultation note (async).',
    description:
      'Starts the governed note run and answers a job id (`GET consultations/jobs/:jobId`). The note is built from what the consultation already holds for the current encounter: ' +
      'transcript segments, TRANSCRIPT context items, work notes and attachments. The body takes no transcript text (`transcription` is a 400 `SUMMARY_TRANSCRIPTION_NOT_ACCEPTED`). ' +
      'A text-only consultation (no audio) is, in order: `POST consultations/open` -> `POST :id/start` with no `sessionId` (needs `AI_DOCUMENTATION` consent) -> ' +
      '`POST :id/context` with `{ type: TRANSCRIPT, kindKey: transcript, content }` -> `POST :id/stop` -> this route. `stop` on a consultation that was never started is a 409 `CONSULTATION_TRANSITION_ILLEGAL`.',
  })
  @ApiEndpoint({
    returnedModel: AsyncJobResponseDto,
    method: HttpMethod.POST,
    path: ':id/summary/async',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Retry-safe key (TASK-1038): the same key with the same body returns the same job; a different body under the same key is a 409.',
  })
  @RequiredScopes('consultation:report:write')
  @RequiredSvcScopes('svc:consultation:report:write')
  @ApiResponse({
    status: 400,
    description:
      'TASK-1102 — `TEMPLATE_NOT_SELECTABLE`: `documentTemplateSlug` is not in the allowed set. ' +
      'TASK-1127 — `SUMMARY_TRANSCRIPTION_NOT_ACCEPTED`: the body carries `transcription`, which this route never read; add the encounter text with `POST :id/context` (`type: TRANSCRIPT`, `kindKey: transcript`, `content`) and request the note again.',
  })
  @ApiResponse({ status: 403, description: "TASK-1102 — `TEMPLATE_CHOICE_NOT_ALLOWED`: only the consultation's doctor chooses its template." })
  @ApiResponse({
    status: 409,
    description:
      'TASK-1102 — `CONSULTATION_APPROVED`: the template is locked while the consultation is approved; `TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE`: `sectionKeys` with a template other than the note`s own. ' +
      'TASK-1101 — `CONSULTATION_NOT_STOPPED`: the note trigger is `manual` and the consultation is still OPEN, RECORDING or PAUSED; RECORDING / PAUSED: stop it first; OPEN: capture was never started, so `start` then `stop` (see the route description). ' +
      'TASK-1127 — `CONSULTATION_NO_ENCOUNTER_INPUT`: the trigger is `manual`, the consultation is STOPPED and holds no transcript, work note, case note or attachment for its current encounter; add the encounter text with `POST :id/context`.',
  })
  async generateSummaryAsync(
    @Param('id') consultationId: string,
    @Body() request: GenerateSummaryRequest,
    @Headers('Idempotency-Key') idempotencyKey?: string,
  ): Promise<AsyncJobResponseDto> {
    const owned = await this.verifyConsultationOwnership(consultationId);
    // TASK-1127 — the body's `transcription` was never read: refuse it (after the existence check, so
    // a foreign id stays 404) before anything is persisted or started.
    if (request?.transcription !== undefined && request.transcription !== null) throw summaryTranscriptionNotAccepted();
    const tenantId = this.cls.get('tenantId') ?? 'unknown';
    // TASK-1101 OD-4 — in manual mode a live capture is not summarised: 409 before anything is
    // persisted or started (not even the sticky template choice below).
    await this.wired(this.summaryTrigger, 'Summary trigger').assertRequestable({
      id: owned.id,
      tenantId,
      departmentId: owned.departmentId,
      status: owned.status,
      processing: owned.processing,
      currentEncounterSeq: owned.currentEncounterSeq,
      metadata: owned.metadata,
    });
    // A machine-initiated note is still the CLINICIAN's job (as on pre-summary/async): the row
    // names them, and a service-account id never becomes the job's `userId`.
    const userId = this.getServiceAccountId() ? owned.doctorId : this.getDoctorId();
    const initiatorId = this.getJobInitiatorId();

    // TASK-1038 B3a — `Idempotency-Key`: the start below runs at most once per (key, body), in the
    // CALLER's key space.
    const { value: started } = await this.consultationJobService.runIdempotent(
      { operation: 'summary', tenantId, principalId: initiatorId ?? userId, key: idempotencyKey },
      { consultationId, request },
      () => this.startHarnessSummaryJob(consultationId, request, tenantId, userId, initiatorId),
    );
    return new AsyncJobResponseDto({ jobId: started.jobId, status: 'pending', consultationId, createdAt: started.createdAt });
  }

  /** The summary START itself (see `generateSummaryAsync`): the harness seam + the job record. */
  private async startHarnessSummaryJob(
    consultationId: string,
    request: GenerateSummaryRequest,
    tenantId: string,
    userId: string,
    initiatorId?: string,
  ): Promise<{ jobId: string; createdAt: string }> {
    // TASK-1102 AC-7 — `documentTemplateSlug` is not forwarded either: it is PERSISTED as the
    // consultation's sticky choice (string sets, null clears, absent leaves), which every write
    // and conformance then resolve through. It runs before generation so a refusal starts nothing,
    // and inside the idempotent start so a replay does not re-apply it. A human must be the
    // consultation's doctor (OD-3); a service account acts as that doctor.
    if (request?.documentTemplateSlug !== undefined) {
      const actingHuman = this.getServiceAccountId() ? undefined : this.getDoctorId();
      await this.wired(this.documentTemplateOverride, 'Document template choice').applyChoice(consultationId, request.documentTemplateSlug, {
        setBy: initiatorId ?? userId,
        sectionKeys: request.sectionKeys,
        ...(actingHuman ? { actingUserId: actingHuman } : {}),
      });
    }

    // this route used to enqueue onto the legacy `GenerateSummary`
    // BullMQ queue (`ConsultationJobService.createSummaryJob`), which decided
    // harness-vs-legacy only later, inside `SummaryProcessor.process()`. That
    // processor (the seam-decision site for THIS trigger) was deleted along
    // with the rest of the signable generator path, so the controller is now
    // the only remaining caller who can make the decision — it calls the
    // seam directly (the same pattern the auto-pipeline handler already
    // uses for `TRANSCRIPTION_CREATED`). Per-request `dnaStyleId`/`template`/
    // `contextItemIds` overrides are NOT forwarded — the harness workflow
    // resolves its own prompt/DNA config, exactly as the auto-pipeline
    // trigger already does; this route deliberately gained no new capability
    // versus TRANSCRIPTION_CREATED's harness path.
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const contextItemId = (request as any)?.contextItemIds?.[0];
    /* eslint-enable @typescript-eslint/no-explicit-any */

    const decision = await this.noteGenerationService.generate(GenerationTrigger.SUMMARY_REGENERATE, {
      consultationId,
      tenantId,
      userId,
      contextItemId,
      ...(request?.sectionKeys?.length ? { sectionKeys: request.sectionKeys } : {}),
    });

    if (decision.generator !== 'harness') {
      // Unreachable on the seam's own contract since TASK-882 (no
      // `harnessEnabled` toggle routes a supported trigger elsewhere) — the
      // legacy generator that used to run here no longer exists. Per `design.md` handling this is a VISIBLE
      // queued failure, never a silent no-op and never a resurrection of the
      // legacy generator.
      this.logger.error({
        message: 'generateSummaryAsync: seam resolved to the legacy generator, which no longer exists',
        consultationId,
        reason: decision.reason,
      });
      throw new ServiceUnavailableException(`Note generation is temporarily unavailable for this consultation (seam reason: ${decision.reason})`);
    }

    // Publish the job-status record for the harness's own correlation id.
    // The seam dispatches straight to apps/harness without touching BullMQ, so
    // nothing else writes it — and without it the jobId returned below is
    // unresolvable: `GET /consultations/jobs/:jobId` (plus `/cancel` and
    // `/stream`) 404s inside `TenantOwnedResourceInterceptor`, which reads
    // `getJobStatus` for its tenancy check. The legacy queue path deleted in
    // used to create this record.
    await this.consultationJobService.registerHarnessNoteJob(decision.harnessJobId, consultationId, tenantId, userId, initiatorId);
    // TASK-1074 — no run carries this job (a governed regenerate, or a request that joined a note
    // being written): report what it is doing, so it never reads PENDING / 0 until the note lands.
    if (decision.progress) {
      await this.consultationJobService.notifyProgress(decision.harnessJobId, decision.progress.percent, decision.progress.currentStep);
    }

    return { jobId: decision.harnessJobId, createdAt: new Date().toISOString() };
  }

  @ApiEndpoint({
    returnedModel: AsyncJobResponseDto,
    method: HttpMethod.POST,
    path: ':id/summary/pre-summary/async',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @RequiredScopes('consultation:report:write')
  @RequiredSvcScopes('svc:consultation:report:write')
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Retry-safe key (TASK-1038): the same key with the same body returns the same job; a different body under the same key is a 409. Wins over the body field `idempotencyKey`.',
  })
  async generatePreSummaryAsync(
    @Param('id') consultationId: string,
    @Body() request: GeneratePreSummaryRequest,
    @Headers('Idempotency-Key') idempotencyKey?: string,
  ): Promise<AsyncJobResponseDto> {
    const owned = await this.verifyConsultationOwnership(consultationId);
    const tenantId = this.cls.get('tenantId') ?? 'unknown';
    // TASK-933 — the job's owner is the CLINICIAN from the row, so a machine-initiated
    // pre-summary is still the doctor's job (and `scope: 'creator'` on the job reads still
    // resolves to a person). Never the service-account id.
    const userId = owned.doctorId;
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const job = await this.consultationJobService.createPreSummaryJob(
      consultationId,
      tenantId,
      userId,
      {
        dnaStyleId: (request as any)?.dnaStyleId,
        caseNoteIds: (request as any)?.caseNoteIds,
        options: (request as any)?.options,
      },
      undefined,
      // TASK-1038 B3a — the `Idempotency-Key` header wins; the SDK's body field stays a fallback.
      idempotencyKey ?? (request as any)?.idempotencyKey,
      // Who started it (a service account may cancel only the jobs it started).
      this.getJobInitiatorId(),
    );
    /* eslint-enable @typescript-eslint/no-explicit-any */
    return new AsyncJobResponseDto({
      jobId: job.jobId,
      status: 'pending',
      consultationId,
      createdAt: new Date().toISOString(),
    });
  }

  @ApiEndpoint({
    returnedModel: ComprehensiveSummaryResponseDto,
    method: HttpMethod.POST,
    path: ':id/summary/comprehensive',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async generateComprehensiveSummary(
    @Param('id') consultationId: string,
    @Body() request: ComprehensiveSummaryRequest,
  ): Promise<{
    id: string;
    content: string;
    consultationIds: string[];
    createdAt: string;
    modelName?: string;
    processingTimeMs?: number;
    dnaStyleId?: string;
  }> {
    await this.verifyConsultationOwnership(consultationId);
    const result = await this.chainSummaryService.generateComprehensiveSummary(consultationId, request);

    return {
      id: result.id,
      content: result.content,
      consultationIds: result.sourceConsultationIds,
      createdAt: result.createdAt,
      modelName: result.structuredData?.modelName,
      processingTimeMs: result.structuredData?.processingTimeMs,
      dnaStyleId: request.dnaStyleId,
    };
  }

  // TASK-869 — same 201-vs-200 drift as the state-transition routes: the
  // published contract documents 200 and Nest's POST default is 201.
  @ApiDeprecated({ ...LIFECYCLE_ALIAS_DEPRECATION, replacement: '/api/v1/consultations/{id}/approve' })
  @HttpCode(HttpStatus.OK)
  @ApiEndpoint({
    returnedModel: SummaryApprovalResponseDto,
    method: HttpMethod.POST,
    path: ':id/summary/:contextItemId/approve',
    by: ['id', 'contextItemId'],
  })
  @RequiresIfMatch()
  @ApiOperation({
    summary: 'Approve a summary (deprecated: approves the whole consultation)',
    description:
      'Approves the CONSULTATION, exactly as `POST :id/approve` does, signing this summary as its note. The `If-Match` header ' +
      "(RFC 7232) is REQUIRED and carries the SUMMARY row's `_version`; when present it overrides the body-field `expectedVersion`. " +
      'On version drift the response is `412 Precondition Failed`; missing header is `428 Precondition Required`. Idempotent on an ' +
      'approved or closed-complete consultation.',
  })
  @ApiHeader({
    name: 'If-Match',
    description: 'RFC 7232 strong validator carrying the version the client read (e.g. `"7"`).',
    required: true,
    example: '"7"',
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'contextItemId', description: 'Summary Context Item ID' })
  @ApiResponse({
    status: 400,
    description:
      'Bad request. `CLINICIAN_REQUIRED` — a machine credential named no clinician (a machine is never the attesting clinician; ' +
      'it is recorded as the ACTOR beside them in the WORM `ATTEST` row); `CLINICIAN_NOT_ALLOWED` — a human named another ' +
      'clinician without `SUPER_ADMIN`/`TENANT_ADMIN`, or an API key named someone other than the human it is bound to.',
  })
  @ApiResponse({
    status: 404,
    description: 'Consultation or summary not found (or cross-tenant), or the named clinician is not a user of this tenant.',
  })
  @ApiResponse({
    status: 409,
    description: '`CONSULTATION_PROCESSING_IN_FLIGHT`, `CONSULTATION_TRANSITION_ILLEGAL`, or the safety-flag stop — as `POST :id/approve`.',
  })
  @ApiResponse({ status: 412, description: 'Optimistic concurrency conflict — re-fetch and try again with the new version.' })
  @ApiResponse({ status: 428, description: 'If-Match header is required for this operation.' })
  // AUTH-NOTE: TASK-972 Lane 4 — the clinical SIGN-OFF, opened to the machine class on the
  // SESSION-tier write scope (it drives the consultation to APPROVED). The attested clinician is
  // NAMED on the body and validated imperatively by the signing core; see the `close` AUTH-NOTE.
  @RequiredSvcScopes('svc:consultation:session:write')
  async approveSummary(
    @Param('id') id: string,
    @Param('contextItemId') contextItemId: string,
    // Optional one-click safety-flag override. The version is REQUIRED through
    // the `If-Match` header (`@RequiresIfMatch()`); a body `expectedVersion` is
    // optional and loses to it (TASK-1001).
    @Body() body: SummaryApprovalRequest,
    @ExpectedVersion() expectedFromHeader: number | undefined,
    @Req() req: RequestWithAuth,
  ): Promise<SummaryApprovalResponseDto> {
    await this.verifyConsultationOwnership(id);
    // Header takes precedence over body when both are present (house
    // precedence, `department.controller.ts#update`). It is the SUMMARY's version: the session
    // approve compares it against the note and compare-and-sets the consultation on its own read.
    const expectedVersion = expectedFromHeader !== undefined ? expectedFromHeader : body?.expectedVersion;
    const approved = await this.wired(this.lifecycleService, 'IConsultationLifecycleService').approve(id, {
      expectedVersion: requireExpectedVersion(expectedVersion),
      ...(body?.clinicianUserId !== undefined ? { clinicianUserId: body.clinicianUserId } : {}),
      ...(body?.overrideSafetyFlag !== undefined ? { overrideSafetyFlag: body.overrideSafetyFlag } : {}),
      caller: toLifecycleCaller(this.callerOf(req)),
      legacyContextItemId: contextItemId,
    });
    return new SummaryApprovalResponseDto({
      contextItemId,
      approvalStatus: 'APPROVED',
      approvedBy: approved.approval?.approvedBy ?? '',
      approvedAt: approved.approval?.approvedAt ?? '',
    });
  }

  // ─── Named Entities ──────────────────────────────────────────────

  @ApiEndpoint({
    returnedModel: AggregateNerResponse,
    path: ':id/named-entities',
    by: ['id'],
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiQuery({ name: 'scope', required: false, enum: ['single', 'chain'] })
  @RequiredSvcScopes('svc:consultation:session:read')
  async getNamedEntities(@Param('id') id: string, @Query('scope') scope?: 'single' | 'chain'): Promise<AggregateNerResponse> {
    await this.verifyConsultationAccess(id);
    return this.contextService.getAggregateNamedEntities(id, scope ?? 'single');
  }
}
