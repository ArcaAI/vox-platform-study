import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, Optional } from '@nestjs/common';
import { ITenantLockService } from '../../../tenant-checkpoint/contracts';
import { postponeIfTenantLocked } from '../../../../common/worker-session-lock';
import { Job, UnrecoverableError } from 'bullmq';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { ClsService } from 'nestjs-cls';
import {
  AiActivityKind,
  AiDeploymentKind,
  JobQueue,
  ContextItemRepository,
  ContextItemVersionRepository,
  ConsultationRepository,
  ContextItemFactory,
  ContextItemType,
} from '@arcaai/domains';
import { recordInitialAiVersion } from '../../summary/initial-version';
import { IConsultationJobService } from '../consultation-job.service';
import { GeneratePreSummaryJobPayload, PreSummaryJobResult } from '../dto';
import { PromptResolutionService, type PromptResolutionTier } from '../../prompt/prompt-resolution.service';
import { PromptAssemblyService, type AssembledPrompt } from '../../prompt/prompt-assembly.service';
import { clientCaseNoteRenderings, clientClinicalContextReaderFor } from '../../context/client-clinical-context';
import { JobMetricsService } from '../../../baseServices/observability/job-metrics.service';
import { SecretsService } from '../../../baseServices/_meta/secrets';
import { buildTextGeneratePayload, mapTextGenerateResponse, withoutCallerModelSelection } from '../../summary/text-generate';
import { HarnessPolicyService } from '../../../harness-policy/harness-policy.service';
import type { TextSelection } from '../../../harness-policy/harness-policy.service';
import { mayWalkPastTextFailure, walkTextFallbacks } from '../../../harness-policy/text-fallback-walk';
import { providerOverridesBody } from '../../../agent/text-generation-spec';
import { PlatformDefaultsOffException } from '../../../agent/platform-defaults-off.exception';
import { TextRequestEnrichmentService } from '../../../text-request/text-request-enrichment.service';
import { guardrailCorrelationHeaders, type GuardrailRegionItems } from '../../../text-request/guardrail-correlation';
import { caseNoteRegionItems } from '../../summary/case-note-region-items';
import { guardPreSummaryAllergies, recordedAllergies } from '../../summary/pre-summary-allergy-guard';
import { guardPreSummaryRecords, preSummaryToday } from '../../summary/pre-summary-stopped-medications';
import { resolveClinicalGuards } from '../../note-composition/resolve-clinical-guards';
import { guardPreSummaryStartedMedications, resolveStartedMedications } from '../../summary/pre-summary-started-medications';
import { resolveEarlierEncounters, resolveSameDayPrequelTimeZone } from '../../harness/same-day-prequel';
import { resolvePreSummaryHistory } from '../../summary/pre-summary-history';
import { markGeneratedItemFromNotices, textGenerationNotices } from '../../../guardrail-notice/guardrail-generated-item';
import type { GuardrailNotice } from '@arcaai/types';
import { ConfigResolver } from '../../../config-resolver';
import { IWritingStyleResolutionService } from '../../../personalization/contracts';
import { personalizationSubjectOf } from '../../../document-template/resolution/personalization-subject';
import { dnaStyleReportIdOf, writingStyleGatesOf } from '../../workflow-dispatch/refinalize-start-context';
import { IActiveUserContext } from '../../../../interfaces';
import {
  TENANTLESS,
  assertEqualTenants,
  createWorkerSession,
  encryptPhiFields,
  internalServiceHeaders,
  resolveInternalAccessToken,
} from '../../../../common';
import { INoteGenerationService, GenerationTrigger } from '../../note-generation';
import { DEFAULT_VISIT_TYPE_SERVICE, VisitTypeService, type VisitTypeDefinition } from '../../visit-type/visit-type.service';
import { readRecordedVisitType } from '../../consultation/open-markers';
import { QUEUE_CONCURRENCY } from '../../../baseServices/redis/queue-concurrency';
import { EffectiveSettingsService } from '../../../settings-registry/effective-settings.service';
import { resolvePlatformOutputLanguage } from '../../summary/platform-output-language';
import {
  markGeneratedItemFromOutputLanguage,
  noteOutputLanguageField,
  textOutputLanguageStatus,
  type OutputLanguageGuardStatus,
} from '../../shared/output-language-guard';
import { runJobInContext } from '../../../baseServices/observability/job-context';
import {
  ContextJudgeUnavailableError,
  IContextMedicalJudgeService,
  type ContextJudgeItem,
} from '../../../guardrail-context-judge/IContextMedicalJudgeService';
import { bullmqQueuePrefix } from '../../../baseServices/redis/connection/bullmq-prefix';
import {
  buildGuardrailUsageBatches,
  buildLlmUsageBatches,
  buildTextActivityRun,
  parseTextUsageDetail,
  resolveDeployment,
  toLedgerProvider,
  type TextUsageDetail,
} from '../../summary/text-usage';
import { IUsageLedgerService } from '../../../usageLedger/IUsageLedgerService';
import { IAiActivityRunService, IAiActivityRunServiceToken } from '../../../ai-activity-run/IAiActivityRunService';
import { IComputeDeviceResolver } from '../../../usageLedger/compute-device.resolver';
import type { ComputeAugmentedBatch } from '../../../usageLedger/compute-units';
import type { UsageEventBatchInput } from '../../../usageLedger/dto';
import { withUsageAttributes, type ComputeDevice, type UsageAttributes } from '../../../usageLedger/usage-attributes';
import { usageLegAttribute } from '../../../agent/inference-policy';

/** TASK-1059 — the judge id of the clinic's stated previous visits (the same id the note composer uses). */
const PREVIOUS_VISITS_JUDGE_ID = 'background:previous_visits';

// boundary (owner decision,: KEPT,
// un-gated, as an explicitly non-signable helper generator — never had a
// harness equivalent (`GenerationTrigger.PRE_SUMMARY` is not in
// `HARNESS_SUPPORTED_TRIGGERS`), and its output type (`PRE_SUMMARY`) never
// satisfies `ContextItemEntity.isFinalSummary`, so it structurally cannot
// reach `SummaryService.approveSummary` — confirmed by
// `jobs/processors/__tests__/kept-generators-signability.task732.test.ts`.
// TASK-993 lane D — concurrency is DECLARED, not inherited. Every processor
// ran at bullmq's default of 1 because no `@Processor` passed options; the
// number, and the Prisma-pool budget it fits inside, live in one table.
@Processor(JobQueue.GeneratePreSummary, {
  prefix: bullmqQueuePrefix(JobQueue.GeneratePreSummary),
  concurrency: QUEUE_CONCURRENCY[JobQueue.GeneratePreSummary],
})
export class PreSummaryProcessor extends WorkerHost {
  private readonly logger = new Logger(PreSummaryProcessor.name);
  private readonly textServiceUrl: string;

  constructor(
    @Inject(IConsultationJobService) private readonly jobService: IConsultationJobService,
    private readonly contextItemRepository: ContextItemRepository,
    private readonly consultationRepository: ConsultationRepository,
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
    private readonly promptResolutionService: PromptResolutionService,
    private readonly promptAssemblyService: PromptAssemblyService,
    private readonly jobMetrics: JobMetricsService,
    private readonly cls: ClsService<IActiveUserContext>,
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
    // Resolver for the tenant's effective TEXT {provider, model}.
    @Optional() @Inject(HarnessPolicyService) private readonly harnessPolicyService?: HarnessPolicyService,
    // Load the consulting doctor's preferred prompt id so the
    // pre-summary BullMQ path threads it (was previously dropped here, unlike
    // summary.processor). Optional + trailing so existing positional fixtures
    // keep compiling.
    @Optional() @Inject(ConfigResolver) private readonly configResolver?: ConfigResolver,
    // pre-summary has no harness equivalent today (the
    // ticket); this call exists purely to make the generator decision
    // happen through the single seam and get the decision logged — the
    // decision is always 'legacy'/'harness-not-supported-for-trigger' and
    // this processor's generation body always runs regardless. Optional +
    // trailing so existing positional fixtures keep compiling.
    @Optional() @Inject(INoteGenerationService) private readonly noteGenerationService?: INoteGenerationService,
    // the SHARED TEXT enrichment path. Since lane B
    // (`70eec34d5`) removed TEXT's per-provider env plane, a `/api/v1/generate`
    // body with no `provider_overrides` entry fails closed with 503
    // PROVIDER_CREDENTIALS_MISSING. Optional + trailing so existing positional
    // fixtures keep their arity.
    @Optional() @Inject(TextRequestEnrichmentService) private readonly textRequestEnrichment?: TextRequestEnrichmentService,
    // the tenant's VISIT-TYPE catalogue, which replaces the
    // `parentConsultationId ? 'revisit': 'new-patient'` literal below. Optional
    // + trailing so existing positional fixtures keep their arity; an unwired
    // resolver serves the two shipped visit types, whose keys and follow-up rule
    // are byte-identical to the ternary it replaces.
    @Optional() @Inject(VisitTypeService) private readonly visitTypes?: VisitTypeService,
    // TASK-1001 (OD-12) — resolves `consultation.summary.outputLanguage`, the platform-default
    // language the pre-summary is WRITTEN in. Optional + trailing so the positional fixtures keep
    // their arity; unwired ⇒ the descriptor's code default (English).
    @Optional() @Inject(EffectiveSettingsService) private readonly effectiveSettings?: EffectiveSettingsService,
    // Postpones the job while a restore holds the tenant's lock. Optional + trailing so positional fixtures keep their arity.
    @Optional() @Inject(ITenantLockService) private readonly tenantLock?: ITenantLockService,
    // TASK-1059 C-0 — the runtime medical judge over the NARRATIVE context (case notes, previous
    // visits) before it is combined with the prompt. Optional + trailing so positional fixtures keep
    // their arity; unwired ⇒ nothing is judged here.
    @Optional() @Inject(IContextMedicalJudgeService) private readonly contextJudge?: IContextMedicalJudgeService,
    // TASK-1079 (OD-3) — writes the stored PRE_SUMMARY's version-1 row. Optional + trailing so
    // positional fixtures keep their arity; unwired ⇒ no row (the history read synthesizes one).
    @Optional() @Inject(ContextItemVersionRepository) private readonly contextItemVersionRepository?: ContextItemVersionRepository,
    // TASK-1102 W4 (A2, AC-9) — the writing-style tier chain: WHICH profile supplies the pre-summary's
    // style text and rules. Optional + trailing so positional fixtures keep their arity; unwired ⇒
    // the pre-1102 gated pass-through of the caller's `dnaStyleId`.
    @Optional()
    @Inject(IWritingStyleResolutionService)
    private readonly writingStyles?: Pick<IWritingStyleResolutionService, 'resolveWritingStyle'>,
    // TASK-1188 J6 — meters the served call (`presummarize` + `guardrail.validate`), the rows the direct
    // path (`SummaryService.generatePreSummary`) writes. Optional + trailing so positional fixtures keep
    // their arity; unwired ⇒ unmetered, never a failed job.
    @Optional() @Inject(IUsageLedgerService) private readonly usageLedger?: IUsageLedgerService,
    // TASK-1188 J6 — which device a SELF-HOSTED engine ran on, for the compute row (TASK-959 §3.1).
    @Optional() @Inject(IComputeDeviceResolver) private readonly computeDevice?: IComputeDeviceResolver,
    // TASK-1188 H6 — the PRE_SUMMARY activity run the direct path records beside its ledger rows.
    // Optional + trailing so positional fixtures keep their arity; unwired ⇒ no run, never a failed job.
    @Optional() @Inject(IAiActivityRunServiceToken) private readonly activityRuns?: IAiActivityRunService,
  ) {
    super();
    this.textServiceUrl = this.configService.get<string>('TEXT_URL') ?? 'http://localhost:8862';
  }

  /**
   * Encrypt PHI on write through the shared env-gated guard: a soft
   * no-op in dev/test (SECRETS_PROVIDER!=vault) but FAIL-CLOSED (throws) in
   * staging/prod (SECRETS_PROVIDER=vault) instead of persisting plaintext-only.
   */
  private async encryptBestEffort(label: string, run: () => Promise<void>): Promise<void> {
    await encryptPhiFields(this.secretsService, label, run, this.logger);
  }

  async process(job: Job<GeneratePreSummaryJobPayload>, token?: string): Promise<PreSummaryJobResult> {
    const { jobId, consultationId, tenantId, userId } = job.data;
    // Fail-closed when tenantId is missing.
    if (!tenantId) {
      throw new Error(`Job ${jobId ?? job.id} is missing required tenantId`);
    }
    await postponeIfTenantLocked(this.tenantLock, job, token, tenantId, ['CLINICAL']);
    // Rebind tenantId + user into a fresh CLS scope so the
    // tenantScope Prisma extension sees the correct context.
    return runJobInContext(this.cls, job, async () => {
      this.cls.set('tenantId', tenantId);
      this.cls.set('user', createWorkerSession({ userId, tenantId, kind: 'pre-summary' }));

      const request = job.data.request;
      const endTimer = this.jobMetrics.recordJobStart(JobQueue.GeneratePreSummary);
      const waitMs = Date.now() - job.timestamp;
      this.jobMetrics.recordWaitingDuration(JobQueue.GeneratePreSummary, waitMs / 1000);

      this.logger.log({
        message: 'Processing pre-summary job',
        jobId,
        consultationId,
      });

      try {
        // route the generator decision through the single seam.
        // Pre-summary has no harness equivalent (the ticket) — the
        // decision is always 'legacy', logged, and this generation body
        // always runs. Never blocks/short-circuits generation.
        if (this.noteGenerationService) {
          await this.noteGenerationService.generate(GenerationTrigger.PRE_SUMMARY, { consultationId, tenantId, userId });
        }

        // Step 1: Gathering case notes (10%)
        await this.jobService.notifyProgress(jobId, 10, 'Gathering case notes');

        const consultation = await this.consultationRepository.findById(consultationId);
        if (!consultation) {
          throw new Error(`Consultation ${consultationId} not found`);
        }
        // Defense in depth against a poisoned / stale payload.
        assertEqualTenants(consultation, { tenantId });

        // Resolve the consulting doctor's preferred prompt id once so
        // BOTH the prompt resolution and assembly thread it (the pre-summary path
        // previously dropped it). Null-safe + no-op when the resolver isn't wired.
        const preferredPromptTemplateId = this.configResolver
          ? await this.configResolver.resolvePreferredPromptTemplateId(consultation.doctorId ?? null)
          : undefined;

        // TASK-1102 W4 (A2, AC-9) — the style text and rules come from the TIER CHAIN behind both
        // gates, as on the summary path; a caller-supplied `dnaStyleId` no longer selects the profile.
        // Unwired ⇒ TASK-1034 R3: the requested id applies only when the style is EFFECTIVE.
        const dna = this.writingStyles
          ? await this.resolveWritingStyleThroughChain(consultation)
          : { dnaStyleId: await this.resolveEffectiveDnaStyleId(consultation, request.dnaStyleId) };
        const dnaStyleId = dna.dnaStyleId;

        // Resolve prompt config for pre-summary
        // DNA style is per-doctor and resolved separately — not part of prompt resolution.
        const resolved = await this.promptResolutionService.resolve({
          departmentId: consultation.departmentId ?? undefined,
          // The pre-summary chain has no department axis: without the tenant a
          // job on a consultation with NO department skips the tenant tier and
          // lands on the SYSTEM default (or a 503).
          tenantId: consultation.tenantId,
          promptType: 'pre-summary',
          // The department-free fork. The v1-parity body (the resolver's `'v1'`
          // default) existed for the v1-compat surface, which is gone (TASK-1004).
          preSummaryVariant: 'dept-free',
          preferredPromptTemplateId: preferredPromptTemplateId ?? undefined,
        });

        this.logger.debug({
          message: 'Prompt config resolved for pre-summary job',
          jobId,
          resolvedFrom: resolved.resolvedFrom,
          template: resolved.template,
        });

        // Get case notes from the consultation chain. Kept as SEPARATE records rather than one
        // joined string: the prompt now carries them as a list, and the de-duplication below
        // compares whole notes — re-splitting a join would cut a note that contains a blank line.
        let caseNoteTexts: string[];
        // TASK-1050 — the records themselves, so the guardrail evaluation can name the items it screened.
        let caseNoteRecords: Array<{ id: string; content?: string | null; currentVersionNumber?: number } | null>;
        if (request.caseNoteIds?.length) {
          // Use specific case notes
          const caseNotes = await Promise.all(request.caseNoteIds.map((id) => this.contextItemRepository.findById(id)));
          caseNoteRecords = caseNotes.filter(Boolean);
          caseNoteTexts = caseNotes.filter(Boolean).map((c) => c!.content ?? '');
        } else {
          // Get all case notes from the consultation
          const caseNotes = await this.contextItemRepository.findByConsultation(consultationId, { type: ContextItemType.CASE_NOTE });
          caseNoteRecords = caseNotes;
          caseNoteTexts = caseNotes.map((c) => c.content ?? '');
        }

        // BUG-069 — the previous visits this call names: the visits chosen at open, or exactly the
        // caller's `previousConsultationIds` (`[]` = none). The same read the warm start makes
        // (`SummaryService.generatePreSummary`); a revisit has no case notes of its own (BUG-009).
        const prequelTimeZone = await resolveSameDayPrequelTimeZone(this.effectiveSettings, tenantId);
        const { history, namesPreviousVisit } = await resolvePreSummaryHistory(
          { consultationRepository: this.consultationRepository, contextItemRepository: this.contextItemRepository },
          tenantId,
          consultation,
          request,
          { timeZone: prequelTimeZone },
        );
        const hasHistory = history.prequel.hasSameDayPrequel || history.previousVisits.length > 0;
        const explicitSelection = Boolean(request.caseNoteIds?.length);

        if (!caseNoteTexts.join('\n\n').trim() && (explicitSelection || !hasHistory)) {
          throw new Error(
            namesPreviousVisit && !explicitSelection
              ? 'The previous visit has no saved note for pre-summary generation'
              : 'No case notes available for pre-summary generation',
          );
        }

        // What the CLIENT stated at `open` — measured vitals and a prior-visit history. Read
        // after the "is there anything to summarise" guard, which is still asked of the
        // case-note records as they stand.
        const client = await clientClinicalContextReaderFor(this.contextItemRepository, this.secretsService).read(consultationId);
        // A note the client sent under `previous_case_notes` is persisted twice at open — as the
        // structured kind AND as one `CASE_NOTE` per entry — and the prior-visit history already
        // carries it. Without this the same note reaches the model under two headings.
        const duplicated = client.previousVisits ? clientCaseNoteRenderings(client.raw.previousVisits) : null;
        let promptCaseNotes = caseNoteTexts.map((text) => text.trim()).filter((text) => text.length > 0 && !duplicated?.has(text));

        // TASK-1059 C-0 / OD-5 / OD-9 — the narrative context is judged BEFORE it is combined with the
        // prompt; an off-scope note or history is left out. The vitals are typed readings (OD-8).
        const excluded = await this.judgeContext(tenantId, consultationId, jobId, caseNoteRecords, duplicated, client.previousVisits);
        promptCaseNotes = promptCaseNotes.filter(
          (text) => !caseNoteRecords.some((record) => record && excluded.has(record.id) && (record.content ?? '').trim() === text),
        );
        caseNoteRecords = caseNoteRecords.filter((record) => !record || !excluded.has(record.id));
        const previousVisits = excluded.has(PREVIOUS_VISITS_JUDGE_ID) ? undefined : client.previousVisits;

        // TASK-1092 W4-B (N11) — the consultation's OWN earlier encounters (their recaps): a revisit's
        // briefing otherwise lists the clinic's record and leaves out what encounter 1 just started. The
        // direct path (`SummaryService.generatePreSummary`) carries the same block. Never throws.
        const earlierEncounters = await resolveEarlierEncounters(this.contextItemRepository, consultation, { timeZone: prequelTimeZone });
        const prequelSummary = [history.prequel.summary, earlierEncounters].filter((part) => part.trim().length > 0).join('\n\n');
        // The chain's records lead the history block (newest first), so the budget trim drops the
        // client's oldest record before a visit the integrator selected.
        const previousVisitsText = [...history.previousVisits, previousVisits ?? ''].filter((part) => part.trim().length > 0).join('\n\n');

        // TASK-1001 (OD-12) — the platform-default OUTPUT language, read once: the prompt states it and
        // TASK-1181's guard enforces it (`output_language` on the TEXT body).
        const outputLanguageTag = (await resolvePlatformOutputLanguage(this.effectiveSettings, tenantId, this.logger)).tag;
        const assembledPrompt = await this.promptAssemblyService.assemble({
          departmentId: consultation.departmentId ?? undefined,
          ...(prequelSummary.trim() ? { sameDayPrequelSummary: prequelSummary } : {}),
          vitals: client.vitals,
          previousVisits: previousVisitsText.length > 0 ? previousVisitsText : undefined,
          // Same reason as the resolve() above — assemble() runs its OWN
          // resolution, and that is the one whose body reaches the LLM.
          tenantId: consultation.tenantId,
          promptType: 'pre-summary',
          // The department-free fork. The v1-parity body (the resolver's `'v1'`
          // default) existed for the v1-compat surface, which is gone (TASK-1004).
          preSummaryVariant: 'dept-free',
          // v1 `{visit_type}`. `parentConsultationId` is the consultation's own
          // follow-up signal; the LABEL comes from the platform's visit types.
          visitType: this.visitType(consultation).label,
          // EMPTY on purpose: this chain has no recording. The case-note records travel as
          // `caseNotes`, under a section that says what they are — they used to arrive as the
          // transcript, which told the model that text from previous encounters was said today.
          transcript: '',
          caseNotes: promptCaseNotes,
          // TASK-1001 (OD-12) — the platform-default OUTPUT language; never a per-request option.
          conversationLanguage: outputLanguageTag,
          dnaStyleId,
          ...(dna.dnaStyleText ? { dnaStyleText: dna.dnaStyleText } : {}),
          ...(dna.dnaRedactionRulesText ? { dnaRedactionRulesText: dna.dnaRedactionRulesText } : {}),
          // Thread the doctor-preferred prompt id into assembly.
          preferredPromptTemplateId: preferredPromptTemplateId ?? undefined,
        });

        // Step 2: Calling AI service (30%)
        await this.jobService.notifyProgress(jobId, 30, 'Generating pre-summary with AI');

        const textResponse = await this.callTextService(
          assembledPrompt,
          {
            ...request,
            dnaStyleId,
            options: {
              ...request.options,
              promptResolvedFrom: assembledPrompt.resolvedFrom,
              promptHyperparameters: assembledPrompt.hyperparameters,
            },
          },
          tenantId,
          jobId,
          consultationId,
          caseNoteRegionItems(caseNoteRecords, duplicated),
          outputLanguageTag,
        );

        // TASK-1188 J6 — the model already ran: meter it before anything below can fail the job.
        await this.recordPreSummaryUsage(textResponse, {
          tenantId,
          consultationId,
          doctorId: consultation.doctorId ?? null,
          departmentId: consultation.departmentId ?? null,
        });

        // Step 3: Saving results (70%)
        await this.jobService.notifyProgress(jobId, 70, 'Saving results');

        // TASK-1079 r15 (lane K2) — SAFETY: the pre-summary never says "no known allergies" over a prior
        // record that states one; a recorded allergy the output never names is added. The same guard the
        // direct path (`SummaryService.generatePreSummary`) applies.
        const priorRecords = [...client.raw.previousVisits, ...caseNoteTexts.map((text) => ({ text }))];
        const allergyGuarded = guardPreSummaryAllergies(textResponse.summary, priorRecords);
        // TASK-1092 W4-B (N11) — a medicine an earlier encounter of this consultation started is never left out.
        // TASK-1122 — a drug those records stopped is marked with its stop date; what no input holds raises a warning.
        const preSummaryText = guardPreSummaryRecords(
          guardPreSummaryStartedMedications(allergyGuarded, await resolveStartedMedications(this.contextItemRepository, consultation)),
          priorRecords,
          [...priorRecords.map((record) => record.text ?? ''), JSON.stringify(client.raw)],
          preSummaryToday(),
          (await resolveClinicalGuards(this.effectiveSettings, tenantId, this.logger))?.medication,
        );

        const contextItem = ContextItemFactory.CreatePreSummary(tenantId, consultationId, preSummaryText, dnaStyleId, userId);
        // The pre-summary belongs to the encounter it was generated in.
        if (typeof consultation.currentEncounterSeq === 'number') contextItem.encounterSeq = consultation.currentEncounterSeq;

        // Encrypt the generated pre-summary text into `encryptedContent`
        // before persistence — the plaintext `content` column was dropped by the
        // PHI field-encryption migration, so an unencrypted create silently loses
        // the clinical text at rest (mirrors context.service.ts `encryptContent`).
        await this.encryptBestEffort('ContextItem content', () =>
          this.contextItemRepository.encryptContentIntoEntity(contextItem, this.secretsService!),
        );

        const savedContext = await this.contextItemRepository.create(contextItem);
        // TASK-1079 (OD-3) — the pre-summary's recorded version 1 (best-effort; the item is stored).
        await recordInitialAiVersion(
          {
            versions: this.contextItemVersionRepository,
            secretsService: this.secretsService,
            encrypt: (label, run) => this.encryptBestEffort(label, run),
            logger: this.logger,
          },
          { contextItemId: savedContext.id, tenantId, content: preSummaryText, changedBy: userId ?? 'system' },
        );
        // TASK-1188 H6 — the run record of the served call, naming the version it produced (v1).
        await this.recordPreSummaryRun(textResponse.usage, {
          tenantId,
          consultationId,
          encounterSeq: contextItem.encounterSeq ?? null,
          contextItemId: savedContext.id,
        });
        // TASK-1050 — the PRE_SUMMARY did not exist when its generation was screened: mark it from the
        // notices TEXT answered with (an outbound warning → WARNED). Best-effort — the note is stored.
        try {
          await markGeneratedItemFromNotices({ contextItems: this.contextItemRepository }, savedContext, textResponse.guardrailNotices);
        } catch (markError) {
          this.logger.warn({
            message: 'Could not mark the pre-summary from its guardrail notices',
            contextItemId: savedContext.id,
            error: markError instanceof Error ? markError.message : String(markError),
          });
        }
        // TASK-1181 (OD-3) — a pre-summary TEXT could not bring into its output language is stored as
        // generated and flagged WARNED, never dropped. Best-effort, like the notices marker above.
        try {
          await markGeneratedItemFromOutputLanguage({ contextItems: this.contextItemRepository }, savedContext, textResponse.outputLanguageStatus);
        } catch (markError) {
          this.logger.warn({
            message: 'Could not flag the pre-summary for its output language',
            contextItemId: savedContext.id,
            error: markError instanceof Error ? markError.message : String(markError),
          });
        }

        // Step 4: Complete (100%)
        const result: PreSummaryJobResult = {
          contextItemId: savedContext.id,
          content: savedContext.content,
          summaryMeta: {
            aiModelId: textResponse.modelName,
            processingTimeMs: textResponse.processingTimeMs,
            inputTokens: textResponse.inputTokens,
            outputTokens: textResponse.outputTokens,
          },
        };

        await this.jobService.notifyComplete(jobId, result);

        const duration = endTimer();
        this.jobMetrics.recordJobComplete(JobQueue.GeneratePreSummary, 'PreSummaryProcessor', duration);

        this.logger.log({
          message: 'Pre-summary job completed',
          jobId,
          contextItemId: savedContext.id,
          processingTimeMs: textResponse.processingTimeMs,
        });

        return result;
      } catch (error) {
        endTimer();
        this.jobMetrics.recordJobFailed(
          JobQueue.GeneratePreSummary,
          'PreSummaryProcessor',
          error instanceof Error ? error.constructor.name : 'UnknownError',
        );
        const errorMessage = error instanceof Error ? error.message : String(error);
        // TASK-1180 TS-7: the job wrapper (`runJobInContext`) writes the one failure line, with the Error.
        await this.jobService.notifyFailed(jobId, errorMessage, { failureLogged: true });
        throw error;
      }
    });
  }

  /**
   * TASK-1059 C-0 — judge the job's narrative context; returns the ids left out (OD-9). Nothing in
   * scope fails the job UNRECOVERABLY with `CONTENT_BLOCKED_NOT_MEDICAL` (the same verdict on every
   * retry); no verdict fails it with `GUARDRAIL_UNAVAILABLE`, which a retry may clear.
   */
  private async judgeContext(
    tenantId: string,
    consultationId: string,
    jobId: string | undefined,
    caseNoteRecords: ReadonlyArray<{ id: string; content?: string | null } | null>,
    duplicated: ReadonlySet<string> | null,
    previousVisits: string | undefined,
  ): Promise<Set<string>> {
    if (!this.contextJudge) return new Set();
    const items: ContextJudgeItem[] = [];
    for (const record of caseNoteRecords) {
      const text = (record?.content ?? '').trim();
      if (record && text && !duplicated?.has(text)) items.push({ id: record.id, kind: 'case_note', text });
    }
    if (previousVisits?.trim()) items.push({ id: PREVIOUS_VISITS_JUDGE_ID, kind: 'prior_visit', text: previousVisits });
    let result;
    try {
      result = await this.contextJudge.judge({ tenantId, consultationId, items, ...(jobId ? { requestId: jobId } : {}) });
    } catch (error) {
      if (error instanceof ContextJudgeUnavailableError) throw new Error(`${error.code}: the safety guardrail is temporarily unavailable`);
      throw error;
    }
    if (result.refused) {
      throw new UnrecoverableError(
        'CONTENT_BLOCKED_NOT_MEDICAL: the case notes were not classified as clinical content and were blocked by the guardrail',
      );
    }
    // TASK-1079 r15 (lane K2) — SAFETY: an earlier-visits block (or case note) that records an allergy
    // is never left out — a pre-summary generated without it says "no known allergies".
    const recordsAllergy = new Set(items.filter((item) => recordedAllergies([{ text: item.text }]).length > 0).map((item) => item.id));
    return new Set(result.excludedIds.filter((id) => !recordsAllergy.has(id)));
  }

  private async callTextService(
    assembledPrompt: {
      userPrompt: string;
      systemPrompt: string;
      hyperparameters: Record<string, number>;
      responseFormat: {
        type: string;
        json_schema: Record<string, unknown>;
        strict: boolean;
      } | null;
      resolvedFrom: PromptResolutionTier;
      /** TASK-1047 FC-2 / FC-3 — the assembly's governance of `systemPrompt` and the platform pieces it emitted. */
      governance?: AssembledPrompt['governance'];
      platformPieces?: AssembledPrompt['platformPieces'];
    },
    request: GeneratePreSummaryJobPayload['request'],
    // The tenant id `process` already fail-closed
    // validated (job.data.tenantId) is threaded through EXPLICITLY here
    // rather than trusting `resolveTextSelection()`'s own CLS fallback, so
    // this call can never silently serve the SYSTEM default model.
    tenantId: string,
    jobId?: string,
    // The consultation this pre-summary is for: its known PHI rides the egress enrichment.
    consultationId?: string,
    // TASK-1050 — the context items behind each data region of the assembled prompt.
    regionItems?: GuardrailRegionItems,
    // TASK-1181 — the note's resolved output language, enforced by TEXT's output-language guard.
    outputLanguageTag?: string,
  ): Promise<{
    summary: string;
    llmProvider?: string;
    modelName?: string;
    processingTimeMs?: number;
    inputTokens?: number;
    outputTokens?: number;
    /** TASK-1050 — the guardrail notices TEXT answered with, for marking the item the output becomes. */
    guardrailNotices: GuardrailNotice[];
    /** TASK-1181 — TEXT's output-language guard verdict (`stats.output_language.status`), when it answered one. */
    outputLanguageStatus: OutputLanguageGuardStatus | null;
    /** TASK-1188 J6 — TEXT's `usage_detail` / `guardrail_usage` for the call that served, and which candidate it was. */
    usage: TextUsageDetail | null;
    guardrailUsage: TextUsageDetail | null;
    candidateKind?: string;
  }> {
    try {
      const textStart = Date.now();
      // Resolve the tenant's effective {provider, model} (its TEXT_GENERATION agent). The caller's
      // `options` ride along, but NEVER select the engine (TASK-1012 item 11): model-selecting
      // keys are dropped before the resolved pair is merged in.
      const callerOptions = withoutCallerModelSelection(request.options);
      const generate = async (selection?: TextSelection) => {
        const options = selection ? { ...callerOptions, textProvider: selection.provider, textModel: selection.model } : callerOptions;
        const textPayload = buildTextGeneratePayload(assembledPrompt, options, {
          dnaStyleId: request.dnaStyleId,
          summaryType: 'pre-summary',
        });
        // TASK-1150 AC-13 — the selection's own connection. With none, the enrichment below looks the
        // provider up by name, which answers with the tenant's DEFAULT row.
        if (selection) Object.assign(textPayload, providerOverridesBody(selection));
        // TASK-1181 — a pre-summary is a NOTE: TEXT's output-language guard enforces its language.
        if (outputLanguageTag) textPayload.output_language = noteOutputLanguageField(outputLanguageTag);
        // inject the tenant's resolved provider credential through the
        // ONE shared implementation (tenant → SYSTEM cascade, `funding` label
        // carried so metering is derived from the supplying row). `process()`
        // rebinds `tenantId` into a fresh CLS scope above, which is where the
        // resolver reads it from.
        // layer the platform admin's runtime profile (hyperparameters + engine
        // extras such as `reasoning_effort`) BEFORE the credential fold, exactly as the
        // TEXT proxy does. Caller-set fields win; a resolver error injects nothing.
        // TASK-891 — `generation` carries the resolved agent's reasoning posture (OD-4) onto the
        // `extra` ride-along; an agent with no opinion injects nothing.
        await this.textRequestEnrichment?.applyTextRuntimeProfile(textPayload as { provider?: string; model?: string }, selection?.generation);
        await this.textRequestEnrichment?.applyTenantProviderOverrides(textPayload as { provider?: string }, {
          deploymentKind: selection?.deploymentKind ?? null,
          consultationId: consultationId ?? null,
          phase: 'pre-summary',
          candidateKind: selection?.candidateKind ?? null,
          // TASK-1050 — guardrail attribution. The PRE_SUMMARY item the output becomes is created only
          // after the response, so no `response_items` can be named here.
          agentSlug: selection?.agentSlug ?? null,
          regionItems: regionItems ?? null,
          // TASK-1047 FC-4 — the assembly's governance of the system message this body carries.
          systemGovernance: { governance: assembledPrompt.governance ?? null, platformPieces: assembledPrompt.platformPieces, tenantId },
        });
        // D-D: the ONE shared `INTERNAL_ACCESS_TOKEN` (the per-service `TEXT_SERVICE_TOKEN`
        // fallback was retired with its descriptor, TASK-888). `X-Tenant-Id` is MANDATORY — `tenantId` is the
        // fail-closed-validated `job.data.tenantId` already threaded in above and used
        // one line earlier for `resolveTextSelection`, then dropped before the HTTP call,
        // so Text resolved the platform default provider for a job that HAS a tenant.
        const serviceToken = await resolveInternalAccessToken(this.secretsService, 'INTERNAL_ACCESS_TOKEN');
        const response = await this.httpService.axiosRef.post(`${this.textServiceUrl}/api/v1/generate`, textPayload, {
          timeout: 120000,
          headers: internalServiceHeaders({
            serviceToken,
            tenantId,
            tenantlessReason: TENANTLESS.JOB_QUEUE,
            extra: { ...(jobId ? { 'X-Request-ID': jobId } : {}), ...guardrailCorrelationHeaders({ consultationId: consultationId ?? null }) },
          }),
        });
        this.jobMetrics.recordTextCallDuration(JobQueue.GeneratePreSummary, 'text', (Date.now() - textStart) / 1000);
        const data = response.data as { usage_detail?: unknown; guardrail_usage?: unknown } | null;
        return {
          ...mapTextGenerateResponse(response.data),
          guardrailNotices: textGenerationNotices(response.data),
          outputLanguageStatus: textOutputLanguageStatus(response.data),
          usage: parseTextUsageDetail(data?.usage_detail),
          guardrailUsage: parseTextUsageDetail(data?.guardrail_usage),
          ...(selection?.candidateKind ? { candidateKind: selection.candidateKind } : {}),
        };
      };

      const selection = this.harnessPolicyService ? await this.harnessPolicyService.resolveTextSelection(tenantId, 'finalize') : undefined;
      try {
        return await generate(selection);
      } catch (primaryError) {
        // TASK-1150 (AC-20) — the chain, as the finalize path walks it.
        if (!this.harnessPolicyService || !mayWalkPastTextFailure(primaryError)) throw primaryError;
        const served = await walkTextFallbacks({
          failed: selection,
          walk: await this.harnessPolicyService.resolveTextFallbackWalk(tenantId, 'finalize'),
          tenantId,
          startedAtMs: textStart,
          lane: 'pre-summary',
          logger: this.logger,
          attempt: generate,
          mayContinue: (error) => mayWalkPastTextFailure(error),
        });
        if (served) return served.value;
        throw primaryError;
      }
    } catch (error) {
      // TASK-1169 AC-25 — the stop names its cause; the job's failure path reports it as such.
      if (error instanceof PlatformDefaultsOffException) throw error;
      // Attach, do not log (TASK-1180 TS-7): the cause rides the thrown error to the one failure line.
      throw Object.assign(new Error('Failed to generate pre-summary from AI service'), { cause: error });
    }
  }

  /**
   * TASK-1188 J6 — record what the served TEXT call consumed: the SAME `presummarize` +
   * `guardrail.validate` rows, built by the same builders, as `SummaryService.persistSummaryMetaWithUsage`
   * writes for the direct pre-summary. Keyed on TEXT's task id, so a retried job converges on one event.
   * Only the attempt that SERVED reaches here — a failed candidate returned no usage block — so a walked
   * chain writes one set, marked with its `leg`. No usage block ⇒ nothing. Best-effort: the model
   * already ran, and a ledger outage must never fail the pre-summary.
   */
  private async recordPreSummaryUsage(
    textResponse: { usage: TextUsageDetail | null; guardrailUsage: TextUsageDetail | null; candidateKind?: string },
    attribution: { tenantId: string; consultationId: string; doctorId: string | null; departmentId: string | null },
  ): Promise<void> {
    if (!this.usageLedger || (!textResponse.usage && !textResponse.guardrailUsage)) return;
    try {
      // Every call through the egress enrichment is screened; with none wired, nothing is stamped.
      const guardrail = this.textRequestEnrichment ? ('screened' as const) : undefined;
      const llmPair = textResponse.usage
        ? buildLlmUsageBatches({
            usage: textResponse.usage,
            operation: 'presummarize',
            ...attribution,
            device: await this.llmDevice(attribution.tenantId, textResponse.usage),
          })
        : null;
      const guardrailPair = textResponse.guardrailUsage
        ? buildGuardrailUsageBatches({
            usage: textResponse.guardrailUsage,
            ...attribution,
            fallbackRequestId: textResponse.usage?.taskId ?? null,
            device: await this.llmDevice(attribution.tenantId, textResponse.guardrailUsage),
          })
        : null;
      const inputs = [
        ...stampedBatches(llmPair, {
          trigger: 'CONSULTATION',
          ...(guardrail ? { guardrail } : {}),
          ...usageLegAttribute(textResponse.candidateKind),
        }),
        ...stampedBatches(guardrailPair, { trigger: 'CONSULTATION' }),
      ];
      for (const input of inputs) await this.usageLedger.recordUsage(input);
    } catch (error) {
      this.logger.warn({
        message: 'Usage metering failed for a generated pre-summary; the pre-summary is stored unmetered',
        consultationId: attribution.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * TASK-1188 H6 — the PRE_SUMMARY `AiActivityRun` of the served call, built by the same
   * `buildTextActivityRun` the direct path uses, from the same usage block as the ledger rows, so the
   * run and the bill agree on provider, model, deployment and cost basis. Keyed on TEXT's task id (a
   * retried job converges on one run). No usage block ⇒ nothing to key it on ⇒ no run. Best-effort.
   */
  private async recordPreSummaryRun(
    usage: TextUsageDetail | null,
    target: { tenantId: string; consultationId: string; encounterSeq: number | null; contextItemId: string },
  ): Promise<void> {
    if (!this.activityRuns || !usage) return;
    const run = buildTextActivityRun({
      usage,
      tenantId: target.tenantId,
      activityKind: AiActivityKind.PRE_SUMMARY,
      consultationId: target.consultationId,
      encounterSeq: target.encounterSeq,
      contextItemId: target.contextItemId,
      outputVersionNumber: 1,
    });
    if (!run) return;
    try {
      await this.activityRuns.record(run);
    } catch (error) {
      this.logger.warn({
        message: 'Activity run record failed for a generated pre-summary; the pre-summary is stored without it',
        consultationId: target.consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** The device a SELF-HOSTED engine ran on (TASK-959 §3.1); `null` for cloud/BYOK, an unwired or failing resolver. */
  private async llmDevice(tenantId: string, usage: TextUsageDetail): Promise<ComputeDevice | null> {
    const provider = toLedgerProvider(usage.textProvider);
    if (resolveDeployment(provider, usage.byok) !== AiDeploymentKind.SELF_HOSTED) return null;
    try {
      return (await this.computeDevice?.resolve(tenantId, provider)) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * The consultation's visit type — one of the platform's two, through the one
   * vocabulary every caller shares rather than a literal repeated at each call site.
   *
   * TASK-951 §D-3 — the value the CALLER stated at open (`metadata.visitType`) ranks above the
   * consultation's own follow-up signal (`parentConsultationId`), which is what
   * `selectVisitType` has always done with a recorded value; until this ticket nothing on this
   * path ever supplied one. A consultation with no stated visit type derives exactly as before.
   */
  /**
   * TASK-1102 W4 (A2, AC-9, OD-13) — the consultation's writing style from the tier chain (doctor +
   * department → doctor general → department house style → tenant house style), behind the two
   * gates, each failing closed on its own. `dnaStyleId` names a doctor report only when one shaped
   * the text (it is stamped on the stored item); a house style shapes it without an id. Never
   * throws — DNA is additive — and never logs the style text or the rules.
   */
  private async resolveWritingStyleThroughChain(consultation: {
    id: string;
    tenantId: string;
    departmentId?: string | null;
    doctorId?: string | null;
    parentConsultationId?: string | null;
    metadata?: unknown;
  }): Promise<{ dnaStyleId?: string; dnaStyleText?: string; dnaRedactionRulesText?: string }> {
    try {
      const subject = personalizationSubjectOf(consultation);
      const gates = await writingStyleGatesOf(this.configResolver, {
        tenantId: subject.tenantId,
        departmentId: subject.departmentId,
        doctorId: subject.doctorId,
      });
      const style = await this.writingStyles!.resolveWritingStyle(subject, gates);
      return {
        dnaStyleId: dnaStyleReportIdOf(style),
        dnaStyleText: style.styleText?.trim() || undefined,
        dnaRedactionRulesText: style.rulesText?.trim() || undefined,
      };
    } catch (error) {
      this.logger.warn({
        message: 'Writing style could not be resolved for the pre-summary — generating without DNA style or rules',
        consultationId: consultation.id,
        error: error instanceof Error ? error.name : 'UnknownError',
      });
      return {};
    }
  }

  /**
   * TASK-1034 R3 — the requested DNA style id when the style is EFFECTIVE, else `undefined`.
   * Pass-through when nothing was requested or the resolver is unwired (positional fixtures);
   * FAIL-CLOSED (no style) when the gate read throws.
   */
  private async resolveEffectiveDnaStyleId(
    consultation: { tenantId: string; departmentId?: string | null; doctorId?: string | null },
    dnaStyleId: string | undefined,
  ): Promise<string | undefined> {
    if (!dnaStyleId || !this.configResolver) return dnaStyleId;
    try {
      const { effective } = await this.configResolver.resolveEffectiveDnaStyleEnabled({
        tenantId: consultation.tenantId,
        departmentId: consultation.departmentId ?? null,
        doctorId: consultation.doctorId ?? null,
      });
      return effective ? dnaStyleId : undefined;
    } catch (error) {
      this.logger.warn({
        message: 'Effective DNA style could not be resolved for the pre-summary — generating without it',
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  private visitType(consultation: { tenantId?: string | null; parentConsultationId?: string | null; metadata?: unknown }): VisitTypeDefinition {
    return (this.visitTypes ?? DEFAULT_VISIT_TYPE_SERVICE).forConsultation(consultation.tenantId ?? null, {
      recorded: readRecordedVisitType(consultation.metadata),
      isFollowUp: Boolean(consultation.parentConsultationId),
    });
  }
}

/** Both halves of an augmented pair, each stamped with the same dimensions (as `summary.service.ts`). */
function stampedBatches(pair: ComputeAugmentedBatch | null, attributes: UsageAttributes): UsageEventBatchInput[] {
  if (!pair) return [];
  const halves = pair.platformBatch ? [pair.batch, pair.platformBatch] : [pair.batch];
  return halves.map((batch) => withUsageAttributes(batch, attributes) ?? batch);
}
