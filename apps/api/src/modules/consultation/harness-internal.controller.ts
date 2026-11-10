import {
  CaptureFeedbackRequest,
  CaptureFeedbackResponse,
  ConsultationEndpointService,
  ComputeSampleInput,
  ConsultationLoopEventService,
  CreateAgentTrajectoryStepInput,
  FinalizeDocumentsRequest,
  FinalizeDocumentsResponse,
  HarnessAssembleRequest,
  HarnessAssuranceAck,
  HarnessAssuranceEventRequest,
  HarnessAssuranceService,
  HarnessDraftRequest,
  HarnessEntitiesResponse,
  HarnessEscalationRequest,
  HarnessFinalizeAssuranceRequest,
  HarnessGateDecisionRequest,
  HarnessInternalService,
  HarnessLiveDocAck,
  HarnessLiveAssistRequest,
  HarnessLiveAssistService,
  HarnessLiveDocStartRequest,
  HarnessLiveDocStopRequest,
  LiveHandoffResponse,
  HarnessLoopEventAck,
  HarnessLiveSummaryRequest,
  HarnessLoopEventRequest,
  HarnessPersistEntitiesRequest,
  HarnessPolicyResponse,
  HarnessPolicyService,
  HarnessProgressAck,
  HarnessProgressRequest,
  HarnessProviderCredentialResponse,
  HarnessRealtimeDeliveryAck,
  HarnessResolvedModelResponse,
  IActiveUserContext,
  IAgentTrajectoryService,
  ILoopConfigService,
  ILoopContextTextService,
  IPromptManagementService,
  LiveDocumentationService,
  LoopConfigResponse,
  RecordSessionEndpointRequest,
  RecordSessionEndpointResponse,
  TranscriptionJobService,
  TranscriptionRealtimeService,
  AsrAgentResolverService,
  IConsultationService,
  normalizeLanguageMode,
  requestedLanguageMode,
  type LanguageModeSource,
} from '@arcaai/applications';
import type { ResolvedTextFallback } from '@arcaai/applications';
import { AgentSessionKind, AgentStepStatus, AgentStepType, JsonValue, TranscriptionJobStatus, TranscriptionJobType } from '@arcaai/domains';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController, ApiOperation, ApiParam, ApiProperty, ApiPropertyOptional, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ClsService } from 'nestjs-cls';
import { uuidv7 } from 'uuidv7';
import { Public } from '../../decorators';
import { HarnessServiceTokenGuard } from './harness-service-token.guard';
import { InternalTenantLockGuard } from '../../guards/internal-tenant-lock.guard';

/**
 * the harness batch-trigger activity's request/response shapes.
 *
 * A workflow's speech-to-text `core.agent` node names the ASR AGENT it runs; batch execution
 * dispatches through ONE harness Temporal activity that calls the EXISTING
 * `TranscriptionJobService`/`TranscriptionRealtimeService` write path — the SAME two
 * calls `TranscriptionJobController`'s own batch handlers already make
 * (`apps/api/src/modules/streaming/transcription-job.controller.ts`) — never a second,
 * hand-rolled job-processing path. The gateway resolves the named agent into the
 * `ResolvedAsrSpec` the job runs on (TASK-1006: there is no pipeline id any more).
 */
export class HarnessCreateSttBatchJobRequest {
  @ApiProperty({ description: 'Tenant the harness is acting on behalf of.' })
  @IsString()
  @IsNotEmpty()
  tenantId: string;

  @ApiProperty({ description: 'The speech-to-text agent the workflow node runs (lineage slug of a published SPEECH_TO_TEXT agent).' })
  @IsString()
  @IsNotEmpty()
  agentSlug: string;

  @ApiProperty({ description: 'Storage URI of the already-uploaded batch audio (s3://bucket/key).' })
  @IsString()
  @IsNotEmpty()
  audioUri: string;

  @ApiPropertyOptional({ description: 'Consultation this batch job belongs to; also the idempotency correlation key.' })
  @IsOptional()
  @IsUUID(7)
  consultationId?: string;

  @ApiPropertyOptional({ description: 'Source media id; generated when omitted.' })
  @IsOptional()
  @IsUUID(7)
  mediaId?: string;

  @ApiPropertyOptional({
    description: 'Language hint forwarded to the worker (normalized to a spoken-language mode; 400 LANGUAGE_MODE_UNKNOWN otherwise).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  language?: string;

  @ApiPropertyOptional({
    description:
      "TASK-1004 — spoken-language mode id (`en`, `ml`, `ml-en`, `vi`, `vi-en`, `auto`); wins over `language`. Omit both to inherit the consultation's declared mode. The workflow node names only the agent; this never chooses the engine.",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  languageMode?: string;
}

class HarnessSttBatchJobResponse {
  @ApiProperty()
  jobId: string;

  @ApiProperty({ enum: TranscriptionJobStatus })
  status: TranscriptionJobStatus;
}

class HarnessSttBatchJobStatusResponse extends HarnessSttBatchJobResponse {
  @ApiProperty()
  progress: number;

  @ApiPropertyOptional({ nullable: true })
  errorMessage?: string | null;

  @ApiPropertyOptional({ nullable: true })
  errorCode?: string | null;
}

/** Statuses a poller must keep waiting on; anything else is terminal. */
const NON_TERMINAL_JOB_STATUSES: ReadonlySet<TranscriptionJobStatus> = new Set([TranscriptionJobStatus.QUEUED, TranscriptionJobStatus.PROCESSING]);

/**
 * one ordered trajectory step in the harness `report_trajectory`
 * batch contract. Whitelisted by the global `forbidNonWhitelisted` pipe, so a
 * malformed/oversized batch fails cleanly (4xx) and never 5xxs the clinical loop.
 * `payloadRef` is a claim-check / encrypted pointer only — never plaintext PHI.
 */
class HarnessTrajectoryStepInput {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  tenantId: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  consultationId?: string;

  @ApiProperty({ enum: AgentSessionKind })
  @IsEnum(AgentSessionKind)
  sessionKind: AgentSessionKind;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  sessionId: string;

  @ApiPropertyOptional({ description: 'Temporal runId; "" sentinel otherwise (default).' })
  @IsOptional()
  @IsString()
  runId?: string;

  @ApiProperty({ description: 'Per-(sessionId, runId) monotonic sequence.' })
  @IsInt()
  @Min(0)
  seq: number;

  @ApiProperty({ enum: AgentStepType })
  @IsEnum(AgentStepType)
  stepType: AgentStepType;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiProperty({ enum: AgentStepStatus })
  @IsEnum(AgentStepStatus)
  status: AgentStepStatus;

  @ApiProperty({ description: 'Step start (ISO-8601).' })
  @IsISO8601()
  startedAt: string;

  @ApiPropertyOptional({ description: 'Step end (ISO-8601).' })
  @IsOptional()
  @IsISO8601()
  endedAt?: string;

  // Accept any number (emitters may compute fractional ms); the mapping floors
  // it into the `Int` column. Rejecting a fractional value here would 400 the
  // whole batch, which the harness fire-and-forget then silently drops.
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsNumber()
  durationMs?: number;

  @ApiPropertyOptional({ nullable: true, description: 'AD-1 GenerationStats on LLM_CALL steps.' })
  @IsOptional()
  @IsObject()
  stats?: Record<string, unknown>;

  @ApiPropertyOptional({ nullable: true, description: 'Claim-check ref / encrypted pointer — never plaintext content.' })
  @IsOptional()
  @IsObject()
  payloadRef?: Record<string, unknown>;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  errorCode?: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  correlationId?: string;

  // ── TASK-957 F-8: clinician + node identity ────────────────────────────────
  // ADDITIVE-OPTIONAL, and declared here BEFORE any worker sends them: the
  // global pipe runs `forbidNonWhitelisted`, so an undeclared key 400s the
  // WHOLE batch — every step in it — and the harness POST is fire-and-forget,
  // which turns that into a warn line and a permanently missing ledger row.
  // The harness prunes each one it does not know rather than sending null.

  @ApiPropertyOptional({ nullable: true, description: "The clinician the run acts for (the interpreter's RunSubject.userId)." })
  @IsOptional()
  @IsString()
  doctorId?: string;

  @ApiPropertyOptional({ nullable: true, description: 'The interpreter node this step belongs to.' })
  @IsOptional()
  @IsString()
  nodeId?: string;

  @ApiPropertyOptional({ nullable: true, description: 'The published workflow-definition version that node belongs to.' })
  @IsOptional()
  @IsString()
  workflowVersionId?: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "The node's type (e.g. core.agent). Accepted so a sender is never 400'd; not a ledger dimension.",
  })
  @IsOptional()
  @IsString()
  nodeType?: string;
}

/**
 * TASK-959 §3.4 — one Temporal activity execution's compute, as the durable
 * worker's metering interceptor measured it.
 *
 * This is NOT a trajectory step. A step is the inference a node performed; this
 * is what `hope-harness-worker` itself burned orchestrating it. It rides the
 * same POST only because the worker already had a channel to the gateway.
 *
 * `cpuMs` / `wallMs` are `@IsNumber()`, deliberately NOT `@IsInt()`: a fast
 * activity burns well under a millisecond of CPU, so an integer field would
 * reject — under `forbidNonWhitelisted`, 400 the WHOLE batch, steps included —
 * or round away the majority of this worker's samples.
 */
class HarnessComputeSampleInput {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  tenantId: string;

  @ApiProperty({ description: 'Temporal workflow_id.' })
  @IsString()
  @IsNotEmpty()
  sessionId: string;

  @ApiProperty({ description: 'Temporal workflow_run_id.' })
  @IsString()
  @IsNotEmpty()
  runId: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  activityId: string;

  @ApiProperty({ description: 'Temporal attempt number — a RETRY is a second execution and bills separately.' })
  @IsInt()
  @Min(0)
  attempt: number;

  @ApiProperty({ description: 'Temporal activity name, e.g. core.agent.' })
  @IsString()
  @IsNotEmpty()
  activityType: string;

  @ApiProperty({ description: 'Fair-shared thread CPU in milliseconds (fractional).' })
  @IsNumber()
  @Min(0)
  cpuMs: number;

  @ApiProperty({ description: 'Exact wall clock in milliseconds (fractional). Carried for reconciliation, not billed.' })
  @IsNumber()
  @Min(0)
  wallMs: number;

  @ApiPropertyOptional({ description: "OD-E's closed usage-trigger vocabulary, when the activity input carried one." })
  @IsOptional()
  @IsString()
  trigger?: string;

  // TASK-957 F-8 — the same identity the steps carry, for the worker-CPU rows.
  // Accepted ahead of a sender for the reason above: under
  // `forbidNonWhitelisted` the receiving side must land first, or the first
  // flush that carries them 400s entirely.

  @ApiPropertyOptional({ description: 'The interpreter node whose activity burned this CPU.' })
  @IsOptional()
  @IsString()
  nodeId?: string;

  @ApiPropertyOptional({ description: 'The published definition version that node belongs to.' })
  @IsOptional()
  @IsString()
  workflowVersionId?: string;

  @ApiPropertyOptional({ description: 'The clinician the run acts for.' })
  @IsOptional()
  @IsString()
  doctorId?: string;
}

/**
 * the `POST /internal/harness/trajectory` batch body.
 *
 * BOTH arrays are optional and a POST may carry either or both (TASK-959
 * §10.2): the worker flushes trajectory steps at phase boundaries and compute
 * samples on their own timer, so a flush often has only one kind to send.
 * A body carrying NEITHER key is rejected — there is nothing it could mean, and
 * the harness guards against sending one, so a 400 names a caller bug rather
 * than absorbing it. An explicitly EMPTY `steps: []` keeps its long-standing
 * no-op ack.
 */
export class ReportTrajectoryRequest {
  @ApiPropertyOptional({ type: [HarnessTrajectoryStepInput] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => HarnessTrajectoryStepInput)
  steps?: HarnessTrajectoryStepInput[];

  @ApiPropertyOptional({ type: [HarnessComputeSampleInput] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => HarnessComputeSampleInput)
  computeSamples?: HarnessComputeSampleInput[];
}

/** Compute samples grouped by their own `tenantId`, in first-seen order. */
function groupSamplesByTenant(samples: ComputeSampleInput[]): Map<string, ComputeSampleInput[]> {
  const groups = new Map<string, ComputeSampleInput[]>();
  for (const sample of samples) {
    const group = groups.get(sample.tenantId);
    if (group) group.push(sample);
    else groups.set(sample.tenantId, [sample]);
  }
  return groups;
}

/** best-effort ingest ack. */
class ReportTrajectoryAck {
  @ApiProperty({ description: 'Number of steps AND compute samples accepted for idempotent persistence.' })
  accepted: number;
}

/** The loop's `document.extract_text` read. Empty string, never 404. */
class HarnessExtractedTextResponse {
  @ApiProperty({ description: "The context item's extracted text, or '' when there is none." })
  text: string;
}

/**
 * The summarization palette's `prompt.template_ref` node read — the pinned
 * APPROVED `PromptVersion` snapshot, never the mutable `PromptTemplate.content` column
 * (`prompt-template.prisma:65-70` — resolution serves the version an approval pinned, not the
 * latest edit). `found: false` covers a missing/cross-tenant id (404-over-403: the tenant-scope
 * extension already makes a foreign-tenant row read as "not found", so this never needs a 403);
 * `found: true, approved: false` covers a template that exists but has never been approved
 * (`approvedVersionNumber === null`) — both are legitimate "no prompt to resolve" outcomes the
 * node activity must fail closed on, not exceptions.
 */
class ResolvedPromptTemplateResponse {
  @ApiProperty({ description: 'Whether a PromptTemplate with this id exists for the requesting tenant.' })
  found: boolean;

  @ApiProperty({ description: 'Whether the template has ever been approved (approvedVersionNumber is set).' })
  approved: boolean;

  @ApiPropertyOptional({ description: 'The approved PromptVersion content. Present only when approved is true.' })
  content?: string;

  @ApiPropertyOptional({ description: 'The approved version number this content was pinned at.' })
  versionNumber?: number;
}

/**
 * HarnessInternalController.
 *
 * The inbound half of the apps/api <-> apps/harness gate adapter. Service-to-service
 * only (guarded by HarnessServiceTokenGuard / `X-Service-Token`), so it is excluded
 * from public Swagger. With the global `api/v1` prefix the effective paths are
 * `/api/v1/internal/harness/consultations/:id/{entities,assemble,draft,gate-decision}`.
 *
 * The harness calls these out-of-band of the API edge ClsModule middleware, so each
 * request carries `tenantId` in the body and the service re-establishes CLS from it.
 *
 * `@Public()` exempts these routes from the user-JWT/permission auth chain (and the
 * boot-time route-permission audit): they are authenticated service-to-service by the
 * class-level `HarnessServiceTokenGuard`, NOT by an end-user token. `@Public()` only
 * sets the skip-auth label — it does not disable the explicitly-applied token guard.
 */
@ApiExcludeController()
@Public()
@UseGuards(HarnessServiceTokenGuard, InternalTenantLockGuard)
@Controller('internal/harness')
export class HarnessInternalController {
  constructor(
    private readonly harnessInternalService: HarnessInternalService,
    // The durable worker's `fetch_policy` activity reads the effective
    // harness policy here; HarnessPolicyService comes from the
    // HarnessPolicyServiceModule imported by ConsultationModule.
    private readonly harnessPolicyService: HarnessPolicyService,
    private readonly cls: ClsService<IActiveUserContext>,
    // Live per-claim assurance feed; ephemeral Redis publish, no CLS needed
    // (carries no PHI, only ids/sensor keys/verdict labels).
    private readonly harnessAssuranceService: HarnessAssuranceService,
    // ordered-trajectory batch ingest (idempotent, tenant-scoped).
    @Inject(IAgentTrajectoryService) private readonly agentTrajectoryService: IAgentTrajectoryService,
    // Live loop-output feed; ephemeral Redis publish, no CLS needed.
    private readonly consultationLoopEventService: ConsultationLoopEventService,
    // Deterministic loop-configuration resolution for the (future)
    // ConsultationLoopWorkflow's first activity.
    @Inject(ILoopConfigService) private readonly loopConfigService: ILoopConfigService,
    // The loop's `document.extract_text` action reads the text the
    // gateway's OCR pipeline already extracted, rather than the harness
    // acquiring a second extraction path of its own.
    @Inject(ILoopContextTextService) private readonly loopContextTextService: ILoopContextTextService,
    // The loop's `livedoc.start`/`livedoc.stop` actions call
    // through these two routes rather than importing service internals
    // directly (the harness is a separate deployable).
    private readonly liveDocumentationService: LiveDocumentationService,
    // The summarization palette's `prompt.template_ref` node resolves a
    // template's pinned APPROVED version through this worker callback — the harness has no DB
    // client of its own (rule 06 — gateway-resolved injection is the default for a stateless
    // Python service).
    @Inject(IPromptManagementService) private readonly promptManagementService: IPromptManagementService,
    // live clinician-assist feed (suggestions + correction
    // proposals). Ephemeral Redis publish; DECLARED PHI-carrying, which is why it
    // is its OWN channel and not a rider on the loop event plane.
    private readonly harnessLiveAssistService: HarnessLiveAssistService,
    // the ENDPOINT STAGE. The loop's `session.timeout` / `summary.finalize` /
    // `feedback.capture` actions call through the three routes below rather than importing
    // service internals, exactly as `livedoc.start`/`livedoc.stop` already do.
    private readonly consultationEndpointService: ConsultationEndpointService,
    // batch-trigger binding. `@Optional()` so existing
    // positional test construction keeps its arity and a stack without the
    // STT batch modules wired still boots; the two new routes below throw a
    // clear 500 (never a silent no-op) if these are absent when called.
    @Optional() private readonly transcriptionJobService?: TranscriptionJobService,
    @Optional() private readonly transcriptionRealtimeService?: TranscriptionRealtimeService,
    // TASK-1004 — the consultation's declared spoken-language mode, for a workflow run's batch job
    // that declares none. Optional + TRAILING for the same arity reason as the two above; absent,
    // the job simply carries no mode and STT applies the agent's own.
    @Optional() @Inject(IConsultationService) private readonly consultationService?: IConsultationService,
    // TASK-1006 — resolves the node's ASR agent into the `ResolvedAsrSpec` the batch job runs on.
    // Optional + TRAILING for the same arity reason as the three above; absent, the batch route
    // refuses (400) rather than guessing an engine.
    @Optional() private readonly asrResolver?: AsrAgentResolverService,
  ) {}

  @Get('policy')
  @ApiOperation({ summary: 'Effective harness policy for a tenant (worker fetch_policy activity)' })
  @ApiQuery({ name: 'tenantId', required: true, description: 'Tenant whose effective policy to resolve.' })
  // Optional consultationId lets the worker request the effective
  // policy WITH the consultation's department-default DepartmentAgent tenant-tier
  // harnessOverrides layered on top. Omitted ⇒ byte-identical to the the previous implementation
  // policy (other callers exist).
  @ApiQuery({
    name: 'consultationId',
    required: false,
    description: 'Optional — overlay the consultation department default agent tenant-tier harnessOverrides.',
  })
  // the `generate.text` interpreter node passes its
  // `config.taskKey` so the assigned TEXT_GENERATION agent (tenant → department → SYSTEM)
  // selects `textProvider`/`textModel`. Before this, every workflow node
  // resolved the same model regardless of task key and the seeded rows were
  // inert on the Python path. Omitted ⇒ byte-identical prior behaviour.
  @ApiQuery({
    name: 'taskKey',
    required: false,
    description:
      'Optional — accepted for compatibility; textProvider/textModel resolve from the assigned TEXT_GENERATION agent regardless of the key (TASK-876).',
  })
  // `modelSlug` (the executing node's `llmBinding.modelSlug`) used to be a third query parameter
  // here. TASK-882 removed it from the wire: the node `llmBinding` is gone from the schemas and
  // `getEffectivePolicy` has consulted none of these options since TASK-876.
  async getEffectivePolicy(
    @Query('tenantId') tenantId?: string,
    @Query('consultationId') consultationId?: string,
    @Query('taskKey') taskKey?: string,
  ): Promise<HarnessPolicyResponse & { textFallback: ResolvedTextFallback | null }> {
    if (!tenantId) {
      throw new BadRequestException('tenantId query parameter is required');
    }

    // These requests run outside the API-edge ClsModule middleware (like the
    // BullMQ workers + the POST callbacks above), so re-establish a CLS context
    // pinned to the requested tenant BEFORE the read. The tenant-scope extension
    // then resolves the tenant policy row, the SYSTEM-shared GLOBAL-DEFAULT
    // fallback, AND the tenant-scoped consultation → department-agent overlay
    // correctly (S-3 recurrence class: a service-token route has an empty CLS —
    // set-before-read is mandatory; the effective-config controller F-026 fix is
    // the precedent for getting this wrong first).
    return this.cls.run(async () => {
      this.cls.set('tenantId', tenantId);
      // TASK-876 — the durable lane gets the SAME platform-HA capability the realtime lane and
      // `core.agent` already have: the resolved fallback chain rides on the worker's policy read,
      // the workflow snapshots it as plain activity input, and `generate` walks it. Composed
      // HERE, not on `HarnessPolicyResponse`: that DTO is the public admin-policy shape, while a
      // chain candidate is worker-plane data (it can carry a one-hop provider override). This
      // controller is `@ApiExcludeController()`, so the extra field is not part of the documented
      // surface. `null` ⇒ nothing to switch to; the run keeps the primary alone.
      const [policy, textFallback] = await Promise.all([
        this.harnessPolicyService.getEffectivePolicy(tenantId, { consultationId, taskKey }),
        this.harnessPolicyService.resolveTextFallbackChain(tenantId),
      ]);
      return { ...policy, textFallback };
    });
  }

  @Get('prompt-templates/:id/resolved')
  @ApiOperation({ summary: "Resolve a PromptTemplate's pinned APPROVED version (worker prompt.template_ref node)" })
  @ApiParam({ name: 'id', description: 'PromptTemplate id' })
  @ApiQuery({ name: 'tenantId', required: true, description: 'Tenant whose template to resolve.' })
  async getResolvedPromptTemplate(@Param('id') id: string, @Query('tenantId') tenantId: string): Promise<ResolvedPromptTemplateResponse> {
    if (!tenantId) {
      throw new BadRequestException('tenantId query parameter is required');
    }

    // Same set-before-read CLS posture as `getEffectivePolicy` above (S-3 recurrence class) —
    // this route runs outside the API-edge ClsModule middleware, so the tenant-scope extension
    // needs a CLS context pinned to the requested tenant BEFORE the read, or a cross-tenant id
    // would read as unscoped rather than 404-over-403.
    return this.cls.run(async () => {
      this.cls.set('tenantId', tenantId);
      const template = await this.promptManagementService.getPromptTemplate(id);
      if (!template) {
        return { found: false, approved: false };
      }
      if (template.approvedVersionNumber == null) {
        return { found: true, approved: false };
      }
      const versions = await this.promptManagementService.getVersions(id);
      const approved = versions.find((v) => v.versionNumber === template.approvedVersionNumber);
      if (!approved) {
        // Data-integrity edge case (the pinned version row is missing) — same "no prompt to
        // resolve" outcome as "never approved", never an exception the worker has to special-case.
        return { found: true, approved: false };
      }
      return { found: true, approved: true, content: approved.content, versionNumber: approved.versionNumber };
    });
  }

  /**
   * F11 — resolve ONE registry model by slug for the durable
   * `core.classify` node, tenant BYO → SYSTEM catalogue.
   *
   * The node has called this path since TASK-864 and it did not exist: the
   * gateway carried `/internal/agents/resolve` and
   * `/internal/harness/prompt-templates/:id/resolved`, and nothing that
   * resolves a registry model by slug — so every classify node degraded on a
   * 404 at model resolution (and, since J5-F7 made a non-408/429 4xx terminal,
   * did so without a retry storm to hide it).
   *
   * Same boundary rule as `mcp-token` / `provider-credential` above: the
   * harness holds no DB handle, so the row a node REFERENCES by slug is
   * resolved here and injected. `tenantId` is REQUIRED — a tenant-less resolve
   * could only mean "read SYSTEM unconditionally", the widen-without-absence
   * bug the two-tier rule exists to prevent. `taskType` is an OPTIONAL filter:
   * `core.classify`'s own schema accepts a TEXT_CLASSIFICATION *or*
   * TOKEN_CLASSIFICATION slug, so the row's task rides on the response instead
   * of being pinned by the caller.
   *
   * With `taskKey` instead of `slug`, the route answers with the model the
   * platform's routing election for that task names — for a worker activity
   * that runs a fixed task (the document workflow's clinical NER, `nlp.ner`)
   * rather than a node that names a model. Same response shape. Only
   * platform-only keys the worker is allowed to resolve are served (400
   * otherwise), and an election that names no enabled model is a 503 naming
   * the key: selection fails closed.
   */
  @Get('models/resolve')
  @ApiOperation({
    summary: 'Resolve a registry model by slug (tenant BYO → SYSTEM), or the model a routing task key elects, for a harness worker activity',
  })
  @ApiQuery({ name: 'slug', required: false, description: 'The `AiModel.slug` the node references. Exactly one of `slug` or `taskKey`.' })
  @ApiQuery({
    name: 'taskKey',
    required: false,
    description: 'A platform-only routing task key (e.g. `nlp.ner`) whose SYSTEM election to resolve. Exactly one of `slug` or `taskKey`.',
  })
  @ApiQuery({ name: 'tenantId', required: true, description: 'Tenant the harness is acting on behalf of. Never optional.' })
  @ApiQuery({
    name: 'taskType',
    required: false,
    description: 'Optional ModelTaskType filter for a `slug` resolve; a mismatch answers 404 rather than a row the caller cannot use.',
  })
  @ApiResponse({ status: 400, description: 'tenantId missing, not exactly one of slug/taskKey, or a taskKey the worker may not resolve.' })
  @ApiResponse({ status: 404, description: 'The slug is unknown, disabled, foreign to the tenant, or of another task type.' })
  @ApiResponse({ status: 503, description: 'The task key’s election names no enabled model (selection fails closed).' })
  async resolveRegistryModel(
    @Query('slug') slug?: string,
    @Query('tenantId') tenantId?: string,
    @Query('taskType') taskType?: string,
    @Query('taskKey') taskKey?: string,
  ): Promise<HarnessResolvedModelResponse> {
    if (!tenantId) {
      throw new BadRequestException('tenantId query parameter is required');
    }
    if (Boolean(slug) === Boolean(taskKey)) {
      throw new BadRequestException('exactly one of the slug or taskKey query parameters is required');
    }
    if (taskKey) {
      return this.harnessInternalService.resolveTaskModel(taskKey, tenantId);
    }
    return this.harnessInternalService.resolveRegistryModel(slug as string, tenantId, taskType);
  }

  /**
   * Resolve an MCP server credential for the worker.
   *
   * The harness has no Vault client by design: secret material stays
   * on the gateway side of the boundary. The worker calls this INSIDE the activity
   * that performs the MCP call, uses the token, and discards it — it is never put
   * into workflow state, activity inputs, or heartbeats, because Temporal history
   * is durable storage.
   *
   * `authRef` is allowlisted in the service against registered, ENABLED `McpServer`
   * rows, so this is not an arbitrary secret-path read. An unknown ref returns
   * `{ token: null }` rather than 404: the worker's contract is "no token ⇒ call
   * the server unauthenticated (it must be public / in-boundary)", and a distinct
   * status here would let a caller probe which paths exist.
   */
  @Get('mcp-token')
  @ApiOperation({ summary: 'Resolve an MCP server credential by its registered authRef (worker tool-call activity)' })
  @ApiQuery({ name: 'authRef', required: true, description: 'Vault PATH registered on an enabled McpServer row.' })
  async resolveMcpToken(@Query('authRef') authRef?: string): Promise<{ token: string | null }> {
    if (!authRef) {
      throw new BadRequestException('authRef query parameter is required');
    }
    return { token: await this.harnessInternalService.resolveMcpToken(authRef) };
  }

  /**
   * lane B — resolve ONE BYO provider credential for the harness worker.
   *
   * The SAME reasoning as `mcp-token` above, generalised to the
   * `AiProviderConnection` plane: the worker's judge and retriever run inside a
   * Temporal ACTIVITY, so there is no inbound request to fold a
   * `provider_overrides` envelope into, and the worker holds no DB handle to
   * resolve the cascade itself. It therefore calls this route INSIDE the
   * activity, uses the credential, and discards it. The value never reaches a
   * workflow input, an activity result or a heartbeat — Temporal history is
   * durable storage, so a credential in an input is a credential on disk.
   *
   * `(service, provider)` is validated against `PROVIDER_SERVICES` in the
   * service; the cascade, the veto and the entitlement gate are the shared ones
   * in `AiProviderConnectionService`, never reimplemented here. `tenantId` is
   * REQUIRED: a tenant-less credential resolve could only mean "read SYSTEM
   * unconditionally", which is the widen-without-absence bug the two-tier rule
   * exists to prevent.
   */
  @Get('provider-credential')
  @ApiOperation({ summary: 'Resolve a BYO AiProviderConnection credential (tenant → SYSTEM) for a harness worker activity' })
  @ApiQuery({ name: 'service', required: true, description: 'Capability the connection serves: llm | stt | tts | embeddings | rerank | vector.' })
  @ApiQuery({ name: 'provider', required: true, description: 'Serving provider identifier, e.g. azure / openai-compat / qdrant.' })
  @ApiQuery({ name: 'tenantId', required: true, description: 'Tenant the harness is acting on behalf of. Never optional.' })
  async resolveProviderCredential(
    @Query('service') service?: string,
    @Query('provider') provider?: string,
    @Query('tenantId') tenantId?: string,
  ): Promise<HarnessProviderCredentialResponse> {
    if (!service || !provider || !tenantId) {
      throw new BadRequestException('service, provider and tenantId query parameters are all required');
    }
    return this.harnessInternalService.resolveProviderCredential(service, provider, tenantId);
  }

  // The harness sends a deterministic `Idempotency-Key`
  // (`{run_id}:{activity_id}`) on the WORM/draft callbacks so apps/api can dedup a
  // Temporal activity retry (which would otherwise re-append). The header is
  // forwarded into the service, which caches-and-replays the prior response.
  @Post('consultations/:id/entities')
  @ApiOperation({ summary: 'Persist NamedEntity rows extracted by the harness NLP step' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async persistEntities(@Param('id') id: string, @Body() dto: HarnessPersistEntitiesRequest, @Headers('Idempotency-Key') idempotencyKey?: string) {
    return this.harnessInternalService.persistEntities(id, dto, idempotencyKey);
  }

  // The read counterpart of persistEntities: the harness
  // `load_entity_priors` activity GETs the persisted NamedEntity rows to reuse them as
  // NER priors (skip the redundant cold transcript re-extraction). `tenantId` rides the
  // query (like `GET /policy`), and the service re-establishes CLS + 404-over-403 from it.
  @Get('consultations/:id/entities')
  @ApiOperation({ summary: 'Read persisted NamedEntity rows the harness reuses as NER priors' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiQuery({ name: 'tenantId', required: true, description: 'Tenant the harness is acting on behalf of.' })
  async getEntities(@Param('id') id: string, @Query('tenantId') tenantId?: string): Promise<HarnessEntitiesResponse> {
    if (!tenantId) {
      throw new BadRequestException('tenantId query parameter is required');
    }
    return this.harnessInternalService.getEntities(id, tenantId);
  }

  @Post('consultations/:id/assemble')
  @ApiOperation({ summary: 'Resolve prompt tier + assemble the TEXT payload (NER-injected, SOAP responseFormat)' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async assemble(@Param('id') id: string, @Body() dto: HarnessAssembleRequest) {
    return this.harnessInternalService.assemble(id, dto);
  }

  @Post('consultations/:id/draft')
  @ApiOperation({ summary: 'Persist the generated draft (ContextItem + SummaryMeta + PENDING_REVIEW + WORM audit)' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async persistDraft(@Param('id') id: string, @Body() dto: HarnessDraftRequest, @Headers('Idempotency-Key') idempotencyKey?: string) {
    return this.harnessInternalService.persistDraft(id, dto, idempotencyKey);
  }

  @Post('consultations/:id/gate-decision')
  @ApiOperation({ summary: 'Record the clinician GATE_DECISION (append-only WORM audit) after sign-off' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async recordGateDecision(@Param('id') id: string, @Body() dto: HarnessGateDecisionRequest, @Headers('Idempotency-Key') idempotencyKey?: string) {
    return this.harnessInternalService.recordGateDecision(id, dto, idempotencyKey);
  }

  // The harness `escalate_gate` activity POSTs here when an
  // un-signed gate passes its SLA; the service records a WORM audit event
  // (GATE_ESCALATED, or GATE_ABANDONED for the terminal `gate_sla_abandoned`).
  @Post('consultations/:id/escalation')
  @ApiOperation({ summary: 'Record a harness gate SLA-breach escalation (WORM audit; terminal = gate abandon)' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async recordEscalation(@Param('id') id: string, @Body() dto: HarnessEscalationRequest, @Headers('Idempotency-Key') idempotencyKey?: string) {
    return this.harnessInternalService.recordEscalation(id, dto, idempotencyKey);
  }

  // Optimistic delivery, second phase — the harness calls this
  // AFTER the inferential assurance pass: backfill the early-persisted SummaryMeta
  // with the verdict + assuranceCompletedAt, flip DRAFT_PENDING_SENSORS →
  // PENDING_REVIEW, record the deferred SENSOR_RUN WORM audit, and publish the
  // terminal `assurance_complete` SSE event that closes the live feed.
  @Post('consultations/:id/assurance')
  @ApiOperation({ summary: 'Finalize optimistic delivery: backfill the draft verdict + close the assurance feed' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async finalizeAssurance(
    @Param('id') id: string,
    @Body() dto: HarnessFinalizeAssuranceRequest,
    @Headers('Idempotency-Key') idempotencyKey?: string,
  ) {
    return this.harnessInternalService.finalizeAssurance(id, dto, idempotencyKey);
  }

  // Mid-pass live feed — the workflow's
  // `run_inferential_sensors` activity posts ONE resolved claim verdict here as
  // each claim settles; the service folds it into the full-state snapshot and
  // publishes to `consultation:harness-assurance:{id}` for the browser SSE relay.
  // Best-effort by contract (like progress): always acks ({ ok: boolean }), never
  // 5xxs the workflow over a live-feed hiccup.
  @Post('consultations/:id/assurance-event')
  // Nothing is created — the ack is best-effort and can be `{ ok: false }`, so the
  // default POST 201 would misreport the outcome (mirrors the progress route).
  @HttpCode(200)
  @ApiOperation({ summary: 'Publish one resolved claim verdict to the live assurance feed (ephemeral, best-effort)' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async reportAssuranceClaim(@Param('id') id: string, @Body() dto: HarnessAssuranceEventRequest): Promise<HarnessAssuranceAck> {
    return this.harnessAssuranceService.reportClaim(id, dto);
  }

  // The workflow's `report_progress` activity posts one stage event
  // here per phase; the service folds it into the full-state snapshot and
  // publishes to `consultation:harness-progress:{id}` for the browser SSE
  // relay. Best-effort by contract: always acks ({ ok: boolean }), never 5xxs
  // the workflow over a progress hiccup.
  // ── / RC-2 — the realtime DELIVERY plane ────────────────────
  //
  // enumerated all 18 routes on this controller and found none that
  // accepts clinical summary text: the only text-accepting write is
  // `.../draft`, which creates a `RAW_SUMMARY` ContextItem — the FINAL note, the
  // wrong kind for a mid-consultation snapshot, and the very row the
  // substrate-exclusivity gate governs. So an interpreter graph could produce a
  // realtime summary, suggestions or correction proposals and none of it could
  // reach a clinician. These two routes are that missing plane.
  //
  // Both ack best-effort (`{ ok: boolean }`, HTTP 200) exactly like `progress`,
  // `assurance-event` and `loop-event`: a live-feed hiccup must never 5xx an
  // interpreter run.

  // RC-1 — publishes VERBATIM onto the EXISTING `consultation:live-summary:{id}`
  // channel, so the existing SSE route, `useArcaLiveSummary` and the existing
  // console panel all work unchanged. Zero new consumer surface is the point.
  @Post('consultations/:id/live-summary')
  @HttpCode(200)
  @ApiOperation({ summary: 'Publish an interpreter-produced running summary to the live-summary feed (ephemeral, best-effort)' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async publishLiveSummary(@Param('id') id: string, @Body() dto: HarnessLiveSummaryRequest): Promise<HarnessRealtimeDeliveryAck> {
    return this.liveDocumentationService.publishInterpreterSummary(id, dto);
  }

  // RC-2 — a NEW channel, because this one is DECLARED PHI-CARRYING: a correction
  // proposal quotes the span it would replace, verbatim. That makes it a sibling
  // of `live-summary` (same tenancy posture, same ticket-scoped SSE guard) and
  // NOT a use of `loop-event`, whose payload contract is `extra="forbid"` and
  // states it carries ids/keys/labels only, never note or transcript text.
  @Post('consultations/:id/live-assist')
  @HttpCode(200)
  @ApiOperation({ summary: 'Publish interpreter suggestions or correction proposals to the live-assist feed (ephemeral, best-effort)' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async publishLiveAssist(@Param('id') id: string, @Body() dto: HarnessLiveAssistRequest): Promise<HarnessRealtimeDeliveryAck> {
    return this.harnessLiveAssistService.publishAssist(id, dto);
  }

  @Post('consultations/:id/progress')
  // Nothing is created — the ack is best-effort and can be
  // `{ ok: false }`, so the default POST 201 would misreport the outcome.
  @HttpCode(200)
  @ApiOperation({ summary: 'Publish a harness workflow progress stage to the live UI feed (ephemeral, best-effort)' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async reportProgress(@Param('id') id: string, @Body() dto: HarnessProgressRequest): Promise<HarnessProgressAck> {
    // TASK-1014: through HarnessInternalService — it feeds the same live channel AND settles the
    // summary ConsultationJob FAILED when the doc workflow reports its `failed` terminal stage.
    return this.harnessInternalService.reportProgress(id, dto);
  }

  // The (future) ConsultationLoopWorkflow posts one event
  // here per action/output; the service publishes it verbatim to
  // `consultation:loop:{id}` for the browser SSE relay. Best-effort by
  // contract: always acks ({ ok: boolean }), never 5xxs the loop over a
  // live-feed hiccup. Ephemeral append-only feed — no Idempotency-Key: unlike
  // the WORM callbacks above, nothing durable is written here.
  @Post('consultations/:id/loop-event')
  // Nothing is created — the ack is best-effort and can be
  // `{ ok: false }`, so the default POST 201 would misreport the outcome.
  @HttpCode(200)
  @ApiOperation({ summary: 'Publish a consultation-loop workflow event to the live UI feed (ephemeral, best-effort)' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async reportLoopEvent(@Param('id') id: string, @Body() dto: HarnessLoopEventRequest): Promise<HarnessLoopEventAck> {
    return this.consultationLoopEventService.publishEvent(id, dto);
  }

  // the harness `report_trajectory` activity POSTs the
  // ordered step batch here (fire-and-forget, batched at phase boundaries).
  // `recordSteps` is IDEMPOTENT on the composite unique
  // `(tenantId, sessionId, runId, seq)`, so a re-delivered batch (or the
  // optional `Idempotency-Key` retry) persists nothing new — the header is
  // accepted for wire-compat but the dedup is built into the write.
  //
  // Resilient by contract (a trajectory outage must never break the clinical
  // loop): a malformed/oversized batch is rejected by the global ValidationPipe
  // (4xx, never 5xx) and an empty batch is a no-op ack. 202 Accepted — the write
  // is idempotent async telemetry, not a created resource.
  @Post('trajectory')
  @HttpCode(202)
  @ApiOperation({ summary: 'Batch-ingest ordered agentic-trajectory steps from the harness (idempotent, tenant-scoped)' })
  async reportTrajectory(@Body() dto: ReportTrajectoryRequest, @Headers('Idempotency-Key') _idempotencyKey?: string): Promise<ReportTrajectoryAck> {
    // A body carrying NEITHER key means nothing — see `ReportTrajectoryRequest`.
    // `steps: []` is a different statement ("an empty batch") and keeps its
    // long-standing no-op ack below, so nothing that works today starts 400ing.
    if (dto.steps === undefined && dto.computeSamples === undefined) {
      throw new BadRequestException('A trajectory report must carry steps, computeSamples, or both');
    }

    const steps = dto.steps ?? [];
    const samples = dto.computeSamples ?? [];
    if (steps.length === 0 && samples.length === 0) {
      return { accepted: 0 };
    }

    // Single-tenant STEP batch (recordSteps enforces this too). Re-establish CLS
    // from the batch tenantId — these service-token routes run outside the API-edge
    // ClsModule middleware, so the tenant-scope extension needs the context.
    //
    // TASK-959 — the samples carry their own tenantId (the interceptor reads it
    // off each activity's input) and are recorded per tenant below.
    const tenantId = steps[0]?.tenantId;
    const mapped: CreateAgentTrajectoryStepInput[] = steps.map((step) => ({
      tenantId: step.tenantId,
      consultationId: step.consultationId ?? undefined,
      sessionKind: step.sessionKind,
      sessionId: step.sessionId,
      runId: step.runId ?? undefined,
      seq: step.seq,
      stepType: step.stepType,
      name: step.name,
      status: step.status,
      startedAt: new Date(step.startedAt),
      endedAt: step.endedAt ? new Date(step.endedAt) : undefined,
      durationMs: step.durationMs != null ? Math.floor(step.durationMs) : undefined,
      stats: (step.stats ?? undefined) as JsonValue | undefined,
      payloadRef: (step.payloadRef ?? undefined) as JsonValue | undefined,
      errorCode: step.errorCode ?? undefined,
      correlationId: step.correlationId ?? undefined,
      // TASK-957 F-8 — attribution for the usage row this ingest also emits.
      // `?? undefined` and never `?? null`: the mapper spreads each one only
      // when truthy, and a null here would read identically but say something
      // different to anyone reading the mapping.
      doctorId: step.doctorId ?? undefined,
      nodeId: step.nodeId ?? undefined,
      workflowVersionId: step.workflowVersionId ?? undefined,
      nodeType: step.nodeType ?? undefined,
    }));

    // The trigger is narrowed against the ledger's closed vocabulary inside the
    // service, so an unknown value is dropped rather than rejected here — the
    // whole batch must not 400 over one attribute the worker could not resolve.
    const mappedSamples: ComputeSampleInput[] = samples.map((sample) => ({
      tenantId: sample.tenantId,
      sessionId: sample.sessionId,
      runId: sample.runId,
      activityId: sample.activityId,
      attempt: sample.attempt,
      activityType: sample.activityType,
      cpuMs: sample.cpuMs,
      wallMs: sample.wallMs,
      trigger: sample.trigger as ComputeSampleInput['trigger'],
      nodeId: sample.nodeId ?? undefined,
      workflowVersionId: sample.workflowVersionId ?? undefined,
      doctorId: sample.doctorId ?? undefined,
    }));

    if (mapped.length > 0) {
      await this.cls.run(async () => {
        this.cls.set('tenantId', tenantId);
        await this.agentTrajectoryService.recordSteps(mapped);
      });
    }

    // TASK-1099 — samples are NOT a single-tenant batch. The worker's sample buffer is
    // process-wide, so one flush carries every tenant whose activities ran in that window.
    // Each tenant's samples are recorded under that tenant's own CLS: under the first
    // sample's tenant alone, the tenant-scope extension refused every other tenant's ledger
    // write and that CPU was silently never billed.
    for (const [sampleTenantId, tenantSamples] of groupSamplesByTenant(mappedSamples)) {
      await this.cls.run(async () => {
        this.cls.set('tenantId', sampleTenantId);
        await this.agentTrajectoryService.recordComputeSamples(tenantSamples);
      });
    }

    return { accepted: steps.length + samples.length };
  }

  /**
   * The (future) `ConsultationLoopWorkflow`'s first activity reads
   * the deterministic loop configuration for a consultation: which
   * `DepartmentAgent`/config-version/context-schema-version govern it, and
   * the resolved per-kind action subscriptions + start/ending action lists.
   * Every resolution failure (missing/cross-tenant consultation, no
   * department, no default agent, no servable schema) degrades to a disabled
   * config rather than throwing — see `LoopConfigService.resolveForConsultation`.
   */
  @Get('loop-config')
  @ApiOperation({ summary: 'Resolve the deterministic loop configuration for a consultation (worker first-activity read)' })
  @ApiQuery({ name: 'tenantId', required: true, description: 'Tenant the loop is acting on behalf of.' })
  @ApiQuery({ name: 'consultationId', required: true, description: 'The consultation to resolve loop configuration for.' })
  async getLoopConfig(@Query('tenantId') tenantId?: string, @Query('consultationId') consultationId?: string): Promise<LoopConfigResponse> {
    if (!tenantId || !consultationId) {
      throw new BadRequestException('tenantId and consultationId query parameters are required');
    }

    // Same S-3 recurrence-class guard as `getEffectivePolicy` above: this
    // service-token route runs outside the API-edge ClsModule middleware, so
    // CLS must be re-established BEFORE the tenant-scoped read.
    return this.cls.run(async () => {
      this.cls.set('tenantId', tenantId);
      return this.loopConfigService.resolveForConsultation(tenantId, consultationId);
    });
  }

  /**
   * The loop's `document.extract_text` action.
   *
   * Returns the text the gateway's `OcrEnrichmentProcessor` already extracted
   * onto `ContextItem.metaData.extractedText`. Deliberately a READ rather than
   * an extraction trigger: one extraction path in the platform, not two that
   * can disagree about what a document says.
   *
   * Answers `{ text: '' }` — never a 404 — for a missing, cross-tenant or
   * not-yet-extracted item, so the loop reads it as "nothing derived" and ends
   * that cascade branch instead of treating it as an error.
   */
  @Get('consultations/:id/context-items/:contextItemId/extracted-text')
  @ApiOperation({ summary: 'Extracted text of a context item (loop document.extract_text action)' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiParam({ name: 'contextItemId', description: 'Context item ID' })
  @ApiQuery({ name: 'tenantId', required: true, description: 'Tenant the loop is acting on behalf of.' })
  async getExtractedText(
    @Param('id') id: string,
    @Param('contextItemId') contextItemId: string,
    @Query('tenantId') tenantId?: string,
  ): Promise<HarnessExtractedTextResponse> {
    if (!tenantId) {
      throw new BadRequestException('tenantId query parameter is required');
    }
    // Same S-3 recurrence-class guard as `getLoopConfig`: this service-token
    // route runs outside the API-edge ClsModule middleware, so CLS must be
    // re-established BEFORE the tenant-scoped read.
    return this.cls.run(async () => {
      this.cls.set('tenantId', tenantId);
      const text = await this.loopContextTextService.resolveExtractedText(tenantId, id, contextItemId);
      return { text: text ?? '' };
    });
  }

  /**
   * The loop's `livedoc.start` action. Delegates to the existing
   * `LiveDocumentationService.start()` (synchronous, fire-and-forget setup)
   * verbatim; this route is the ONLY thing that changes about that service.
   */
  @Post('consultations/:id/live-documentation/start')
  @HttpCode(200)
  @ApiOperation({ summary: 'Start the live-documentation watcher for a consultation (loop livedoc.start action)' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async startLiveDocumentation(@Param('id') id: string, @Body() dto: HarnessLiveDocStartRequest): Promise<HarnessLiveDocAck> {
    return this.cls.run(async () => {
      this.cls.set('tenantId', dto.tenantId);
      this.liveDocumentationService.start({
        consultationId: id,
        tenantId: dto.tenantId,
        userId: dto.userId,
        sessionId: dto.sessionId,
      });
      return { ok: true };
    });
  }

  /**
   * The loop's `livedoc.stop` action. Delegates to the existing
   * `LiveDocumentationService.stop()` verbatim.
   */
  @Post('consultations/:id/live-documentation/stop')
  @HttpCode(200)
  @ApiOperation({ summary: 'Stop the live-documentation watcher for a consultation (loop livedoc.stop action)' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async stopLiveDocumentation(@Param('id') id: string, @Body() dto: HarnessLiveDocStopRequest): Promise<HarnessLiveDocAck> {
    return this.cls.run(async () => {
      this.cls.set('tenantId', dto.tenantId);
      await this.liveDocumentationService.stop(id, { persistSnapshot: dto.persistSnapshot });
      return { ok: true };
    });
  }

  /**
   * TASK-932 R-16a — the LIVE HANDOFF the durable interpreter polls at the close of a
   * consultation (`interpreter.load_live_outputs`).
   *
   * A consultation-bound interpreter run SKIPS every `realtime` node so exactly one runtime
   * executes it (`_has_live_owner`), and until this route existed the durable half had no way to
   * see what that runtime produced: `n_finalize` resolved `bound_inputs: {}` and degraded
   * "core.agent: nothing bound on `in`/`context` to generate from" on EVERY consultation.
   *
   * A GET, and a POLL, on purpose. `ended: false` means "the clinician has not stopped yet" and
   * is answered from durable state, so it converges whether or not any single delivery
   * succeeded — a signal that went missing while the harness restarted would strand a clinical
   * run holding an unfinalized note.
   *
   * `tenantId` rides the query exactly like `GET /policy` and `GET .../entities`; `runId` scopes
   * the remembered note plan to the run asking (TASK-1075 — a superseding regenerate composes its
   * own) and `nodeIds` narrows the answer to the nodes this run actually
   * skipped, so a graph is never told about a lane it does not have.
   */
  @Get('consultations/:id/live-handoff')
  @ApiOperation({
    summary: "Read the live lane's final per-node outputs for a consultation (interpreter live handoff)",
    description:
      "Polled by the durable interpreter before it dispatches an `onEnd` node that consumes a realtime node's output. `ended: false` means the live session has not handed off yet. **PHI-carrying**: the response includes the running clinical note and the clinician's effective DNA writing style.",
  })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  @ApiQuery({ name: 'tenantId', required: true, description: 'Tenant the harness is acting on behalf of.' })
  @ApiQuery({ name: 'runId', required: false, description: 'The interpreter run asking, for correlation.' })
  @ApiQuery({
    name: 'nodeIds',
    required: false,
    description: 'Comma-separated graph node ids the caller skipped as `realtime_lane`. Omitted ⇒ every recorded node.',
  })
  async liveHandoff(
    @Param('id') id: string,
    @Query('tenantId') tenantId?: string,
    @Query('nodeIds') nodeIds?: string,
    @Query('runId') runId?: string,
  ): Promise<LiveHandoffResponse> {
    if (!tenantId) {
      throw new BadRequestException('tenantId query parameter is required');
    }
    return this.cls.run(async () => {
      this.cls.set('tenantId', tenantId);
      const requested = (nodeIds ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter((value) => value.length > 0);
      // TASK-1075 — the run asking: a superseding run (a regenerate) gets a note plan of its own.
      return this.liveDocumentationService.readLiveHandoff(id, requested, runId?.trim() || undefined);
    });
  }

  // =========================================================================
  // the ENDPOINT STAGE (three routes, one per `trigger: 'on-end'` node type)
  //
  // None of the three takes an `Idempotency-Key`, and that is deliberate. Each is idempotent by
  // CONSTRUCTION in the service (a converging upsert, a state transition, a deterministic
  // promotion key), which is what keeps it correct under a Temporal retry whose key the caller
  // cannot reproduce. An idempotency header here would make a domain property look like a
  // transport one, and would quietly stop working the day the harness retried from a fresh
  // activity attempt.
  //
  // Each re-establishes CLS from the body `tenantId`, exactly like the live-documentation pair
  // above: the harness runs outside the API edge's ClsModule middleware.
  // =========================================================================

  /** The loop's `session.timeout` action — stamp HOW the consultation session ended. */
  @Post('consultations/:id/endpoint/session')
  @HttpCode(200)
  @ApiOperation({ summary: 'Record the consultation endpoint disposition (loop session.timeout action)' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async recordSessionEndpoint(@Param('id') id: string, @Body() dto: RecordSessionEndpointRequest): Promise<RecordSessionEndpointResponse> {
    return this.cls.run(async () => {
      this.cls.set('tenantId', dto.tenantId);
      return this.consultationEndpointService.recordSessionEndpoint(dto.tenantId, id, dto);
    });
  }

  /**
   * The loop's `summary.finalize` action — DD-3, lock EVERY document of the consultation.
   *
   * The route carries no document identifier in its path or its body, which is the point: a
   * finalize that can be narrowed to the SOAP note leaves a discharge summary editable after
   * signature.
   */
  @Post('consultations/:id/endpoint/finalize')
  @HttpCode(200)
  @ApiOperation({ summary: 'Lock every document of a consultation (loop summary.finalize action)' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async finalizeDocuments(@Param('id') id: string, @Body() dto: FinalizeDocumentsRequest): Promise<FinalizeDocumentsResponse> {
    return this.cls.run(async () => {
      this.cls.set('tenantId', dto.tenantId);
      return this.consultationEndpointService.finalizeDocuments(dto.tenantId, id, dto);
    });
  }

  /**
   * The loop's `feedback.capture` action — DD-8, the ONLY path that promotes an advisory
   * transcript correction over the raw channel.
   */
  @Post('consultations/:id/endpoint/feedback')
  @HttpCode(200)
  @ApiOperation({ summary: 'Capture consultation endpoint feedback and promote accepted corrections (loop feedback.capture action)' })
  @ApiParam({ name: 'id', description: 'Consultation ID' })
  async captureFeedback(@Param('id') id: string, @Body() dto: CaptureFeedbackRequest): Promise<CaptureFeedbackResponse> {
    return this.cls.run(async () => {
      this.cls.set('tenantId', dto.tenantId);
      return this.consultationEndpointService.captureFeedback(dto.tenantId, id, dto);
    });
  }

  /**
   * the harness batch-trigger activity's dispatch call.
   *
   * Calls the EXACT SAME two application-layer calls
   * `TranscriptionJobController`'s own batch/upload handlers already make —
   * `TranscriptionJobService.createBatchJob` then
   * `TranscriptionRealtimeService.dispatchDramatiqJob` — no duplicate
   * job-processing logic. The node's `agentSlug` resolves through
   * `AsrAgentResolverService` (404 for an agent the tenant cannot see) into the
   * `ResolvedAsrSpec` the job is keyed to. Idempotent: a retried Temporal
   * activity attempt (same `consultationId` + resolved agent version) finds and
   * returns the existing non-terminal BATCH job instead of dispatching a second one, per the
   * ticket's own documented fallback — platform-wide
   * envelope, once a caller here threads one through, supersedes this
   * consultation-scoped check without changing the route's shape).
   */
  @Post('stt/batch-jobs')
  @HttpCode(201)
  @ApiOperation({ summary: 'Create (or reuse, idempotently) a batch transcription job for a harness activity' })
  async createSttBatchJob(@Body() dto: HarnessCreateSttBatchJobRequest): Promise<HarnessSttBatchJobResponse> {
    if (!this.transcriptionJobService || !this.transcriptionRealtimeService || !this.asrResolver) {
      throw new BadRequestException('STT batch-transcription services are not wired on this deployment');
    }
    const jobService = this.transcriptionJobService;
    const realtimeService = this.transcriptionRealtimeService;
    const asrResolver = this.asrResolver;
    // TASK-1004 — the explicit mode, normalized; 400 LANGUAGE_MODE_UNKNOWN before any I/O.
    const requestedMode = requestedLanguageMode(dto);
    return this.cls.run(async () => {
      this.cls.set('tenantId', dto.tenantId);

      // The node NAMED its agent, so this is the explicit tier — the consultation's governing
      // workflow and the assignment cascade are never consulted. A slug the tenant cannot see is
      // a 404 before anything is written.
      const resolved = await asrResolver.resolve({ tenantId: dto.tenantId, agentSlug: dto.agentSlug, departmentId: null });
      const { spec } = resolved;

      if (dto.consultationId) {
        const existing = await jobService.getByConsultation(dto.consultationId);
        const inFlight = existing.find(
          (job) =>
            job.jobType === TranscriptionJobType.BATCH && job.agentVersionId === spec.agent.versionId && NON_TERMINAL_JOB_STATUSES.has(job.status),
        );
        if (inFlight) {
          return { jobId: inFlight.id, status: inFlight.status };
        }
      }

      const job = await jobService.createBatchJob({
        agentVersionId: spec.agent.versionId,
        resolvedSpec: spec as unknown as Record<string, unknown>,
        mediaId: dto.mediaId ?? uuidv7(),
        consultationId: dto.consultationId,
      });
      await realtimeService.dispatchDramatiqJob({
        jobId: job.id,
        tenantId: dto.tenantId,
        resolvedSpec: spec,
        audioUri: dto.audioUri,
        consultationId: dto.consultationId,
        mediaId: job.mediaId ?? undefined,
        language: dto.language,
        ...(await this.batchLanguage(dto.consultationId, requestedMode)),
        ...(resolved.platformDefaultsOff ? { platformDefaultsOff: true as const } : {}),
      });
      return { jobId: job.id, status: job.status };
    });
  }

  /**
   * TASK-1004 — a workflow run's batch job mode: the request's, else the consultation's declared
   * one (read through the consultation service, tenant-scoped in the CLS set above — a foreign id
   * is 404), else none (STT applies the agent's own). Engine-blind: the node named the agent.
   */
  private async batchLanguage(
    consultationId: string | undefined,
    requestedMode: string | null,
  ): Promise<{ languageMode?: string; languageModeSource?: LanguageModeSource }> {
    if (requestedMode) return { languageMode: requestedMode, languageModeSource: 'request' };
    if (!consultationId || !this.consultationService) return {};
    const consultation = await this.consultationService.getById(consultationId);
    const inherited = normalizeLanguageMode(consultation?.language);
    return inherited ? { languageMode: inherited, languageModeSource: 'consultation' } : {};
  }

  /**
   * the harness batch-trigger activity's poll call. Bounded,
   * terminal-state polling (never SSE — a Temporal activity is not a
   * long-lived stream); the activity itself owns the poll interval/timeout.
   */
  @Get('stt/batch-jobs/:id')
  @ApiOperation({ summary: 'Poll a batch transcription job the harness dispatched (terminal-state check)' })
  @ApiParam({ name: 'id', description: 'TranscriptionJob id' })
  @ApiQuery({ name: 'tenantId', required: true, description: 'Tenant the harness is acting on behalf of.' })
  async getSttBatchJobStatus(@Param('id') id: string, @Query('tenantId') tenantId?: string): Promise<HarnessSttBatchJobStatusResponse> {
    if (!tenantId) {
      throw new BadRequestException('tenantId query parameter is required');
    }
    if (!this.transcriptionJobService) {
      throw new BadRequestException('STT batch-transcription services are not wired on this deployment');
    }
    const jobService = this.transcriptionJobService;
    return this.cls.run(async () => {
      this.cls.set('tenantId', tenantId);
      const job = await jobService.getById(id);
      if (!job) {
        throw new NotFoundException(`Transcription job ${id} not found`);
      }
      return {
        jobId: job.id,
        status: job.status,
        progress: job.progress,
        errorMessage: job.errorMessage,
        errorCode: job.errorCode,
      };
    });
  }
}

/**
 * The composed note plan the harness executes — a SIBLING mount of the harness prefix, at exactly
 * `GET /api/v1/internal/consultations/:consultationId/note-plans/:planId` (the executor's route).
 *
 * Same posture as `HarnessInternalController`: service-to-service only (`HarnessServiceTokenGuard`),
 * `@Public()` merely skips the end-user auth chain. The tenant is the mandatory `X-Tenant-Id`
 * header (the `tenantId` query is accepted as the house fallback). The body is
 * `{ plan, preservedSections }` — a `section_regen` plan needs the preserved sections' text — and
 * **carries PHI**. A cache miss is recomposed under the same plan id and recorded; a plan id of
 * another consultation or tenant is a 404.
 */
@ApiExcludeController()
@Public()
@UseGuards(HarnessServiceTokenGuard, InternalTenantLockGuard)
@Controller('internal/consultations')
export class HarnessNotePlanController {
  constructor(private readonly harnessInternalService: HarnessInternalService) {}

  @Get(':consultationId/note-plans/:planId')
  @ApiOperation({ summary: 'Read the composed note plan a harness run executes (recomposed on a cache miss)' })
  @ApiParam({ name: 'consultationId', description: 'Consultation ID' })
  @ApiParam({ name: 'planId', description: 'Note plan id from the run’s note_plan_ref' })
  @ApiQuery({ name: 'tenantId', required: false, description: 'Fallback for the X-Tenant-Id header.' })
  async getNotePlan(
    @Param('consultationId') consultationId: string,
    @Param('planId') planId: string,
    @Headers('x-tenant-id') tenantHeader?: string,
    @Query('tenantId') tenantQuery?: string,
  ) {
    const tenantId = tenantHeader?.trim() || tenantQuery?.trim();
    if (!tenantId) {
      throw new BadRequestException('X-Tenant-Id is required');
    }
    return this.harnessInternalService.getNotePlan(consultationId, planId, tenantId);
  }
}
