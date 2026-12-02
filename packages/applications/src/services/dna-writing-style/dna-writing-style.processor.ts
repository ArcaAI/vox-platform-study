import { Counter } from 'prom-client';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { ClsService } from 'nestjs-cls';
import { ITenantLockService } from '../tenant-checkpoint/contracts';
import { postponeIfTenantLocked } from '../../common/worker-session-lock';
import { Job } from 'bullmq';
import {
  AiDeploymentKind,
  DnaWritingStyleReportRepository,
  DnaWritingStyleVersionRepository,
  DnaUsageRecordRepository,
  DnaWritingSampleRepository,
  PromptUsageRecordRepository,
  DnaWritingStyleReportFactory,
  DnaWritingStyleVersionFactory,
  DnaUsageRecordFactory,
  PromptUsageRecordFactory,
  ContextItemRepository,
  ContextItemVersionRepository,
  PromptTemplateRepository,
  AgentRepository,
  AgentTask,
  CoreDatabaseService,
  CorePrisma,
  CoreUnitOfWorkService,
  JobQueue,
  SYSTEM_TENANT_ID,
} from '@arcaai/domains';
import type { ResolvedTextGenerationSpec } from '../agent/text-generation-spec';
import { AgentResolverService } from '../agent/agent-resolver.service';
import { TextAgentResolverService } from '../agent/text-agent-resolver.service';
import { DNA_WRITING_STYLE_ANALYST_SLUG } from '../agent/platform-hidden-agents';
import { runInTenantContext } from '../agentPromotion/tenant-context';
import { PromptManagementService } from '../prompt-management/prompt-management.service';
import { TENANTLESS, encryptPhiFields, internalServiceHeaders, resolveInternalAccessToken } from '../../common';
import { HarnessPolicyService } from '../harness-policy/harness-policy.service';
import { TextRequestEnrichmentService } from '../text-request/text-request-enrichment.service';
import { ConfigResolver } from '../config-resolver';
import { IConsultationJobService } from '../consultation/jobs/consultation-job.service';
import { IAppSettingsService } from '../baseServices/_meta/appSettings/IAppSettingsService';
import { SecretsService } from '../baseServices/_meta/secrets';
import { IPhiRedactor } from '../gate-edit-mining/IPhiRedactor';
import { GenerateDnaReportJobPayload, DnaReportJobResult } from './dna-writing-style.service';
import { DnaMemoryStore } from './dna-memory.store';
import {
  LAB_REPRESENTATION_LABELS,
  measureStyleFeatures,
  type LabRepresentation,
  type MeasuredStyle,
  type StyleMeasurementConfig,
} from './dna-style-measurement';
import { DNA_STYLE_DEFAULTS, DNA_STYLE_KEYS } from '../settings-registry/descriptors/dna-style-measurement.descriptors';
import { TenantSettingsService } from '../settings-registry/tenant-settings.service';
import { JobMetricsService } from '../baseServices/observability/job-metrics.service';
import { IMetricsService } from '../baseServices/metrics/IMetricsService';
import { USAGE_EMISSION_FAILED_METRIC } from '../agent-trajectory/agent-trajectory.service';
import {
  buildGuardrailUsageBatches,
  buildLlmUsageBatches,
  parseTextUsageDetail,
  resolveDeployment,
  toLedgerProvider,
  type TextUsageDetail,
} from '../consultation/summary/text-usage';
import { IComputeDeviceResolver, IUsageLedgerService, type ComputeAugmentedBatch, type ComputeDevice } from '../usageLedger';
import type { UsageEventBatchInput } from '../usageLedger/dto';
import type { UsageOrigin } from '../usageLedger/usage-attributes';
import { IActiveUserContext } from '../../interfaces';
import { QUEUE_CONCURRENCY } from '../baseServices/redis/queue-concurrency';
import { runJobInContext } from '../baseServices/observability/job-context';
import { bullmqQueuePrefix } from '../baseServices/redis/connection/bullmq-prefix';

const CONTEXT_DEFAULTS = {
  maxSamples: 50,
  maxContextChars: 100_000,
} as const;

/** TASK-974 §4.3 — what an ingested batch CONTAINED, persisted on `reportData.ingest`. Never the text. */
export interface DnaIngestSummary {
  itemCount: number;
  /** ISO `writtenAt` of the OLDEST contributing item (post-truncation, so the window is what actually shaped the profile). */
  from: string;
  /** ISO `writtenAt` of the NEWEST contributing item. */
  to: string;
  kinds: Record<string, number>;
}

/**
 * The `provider_overrides` ENTRY for one candidate: the credential minus the `provider` key,
 * which is the map key rather than part of the value (the `live-documentation.service.ts` shape).
 */
function stripProvider(override: Record<string, unknown>): Record<string, unknown> {
  const { provider: _provider, ...entry } = override;
  return entry;
}

// TASK-993 lane D — concurrency is DECLARED, not inherited. Every processor
// ran at bullmq's default of 1 because no `@Processor` passed options; the
// number, and the Prisma-pool budget it fits inside, live in one table.
@Processor(JobQueue.GenerateDnaReport, {
  prefix: bullmqQueuePrefix(JobQueue.GenerateDnaReport),
  concurrency: QUEUE_CONCURRENCY[JobQueue.GenerateDnaReport],
})
export class DnaWritingStyleProcessor extends WorkerHost {
  private readonly logger = new Logger(DnaWritingStyleProcessor.name);
  private readonly textServiceUrl: string;
  /**
   * TASK-974 §9.2 — the ALERTABLE half of "this DNA analysis was not billed".
   *
   * A `warn` line alone is what TASK-957 F-5 found to be invisible; this is the counter that
   * lane registered (`AgentTrajectoryService`, same name and same label set, so the two are one
   * `sum by (reason)`). `null` when no metrics service is composed — the warn line beside every
   * increment is then the only record, which is the pre-metering situation and not a regression.
   */
  private readonly emissionFailedCounter: Counter<string> | null;

  constructor(
    @Inject(IConsultationJobService) private readonly jobService: IConsultationJobService,
    @Inject(IAppSettingsService) private readonly appSettingsService: IAppSettingsService,
    private readonly contextItemRepository: ContextItemRepository,
    // Used to filter the learning corpus to APPROVED summaries only.
    private readonly contextItemVersionRepository: ContextItemVersionRepository,
    private readonly dnaReportRepository: DnaWritingStyleReportRepository,
    private readonly dnaVersionRepository: DnaWritingStyleVersionRepository,
    private readonly dnaUsageRecordRepository: DnaUsageRecordRepository,
    private readonly promptUsageRecordRepository: PromptUsageRecordRepository,
    private readonly promptManagementService: PromptManagementService,
    private readonly httpService: HttpService,
    private readonly configService: ConfigService,
    private readonly jobMetrics: JobMetricsService,
    private readonly clsService: ClsService<IActiveUserContext>,
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
    // Resolver for the tenant's effective TEXT {provider, model}.
    @Optional() @Inject(HarnessPolicyService) private readonly harnessPolicyService?: HarnessPolicyService,
    // Gate the AUTOMATIC learning corpus on the
    // effective DNA flag (tenant AND doctor): a doctor who has opted out (or whose
    // tenant disabled DNA) is never learned-from. Optional + trailing so existing
    // positional fixtures keep their arity; production DI supplies it via
    // ConfigResolverModule. When unset, gating is a no-op (pre-Phase-6 behaviour).
    @Optional() @Inject(ConfigResolver) private readonly configResolver?: ConfigResolver,
    // reads the resolved DNA_ANALYSIS template's
    // `metaData.promptConfig.outputSchema` (entity-level access — the
    // `PromptTemplateResponse` DTO from `promptManagementService` does not
    // surface `metaData`; mirrors the `live-agent-resolution.service.ts`
    // precedent). Optional + trailing so existing positional fixtures keep
    // their arity. Nest ALWAYS supplies it in production, and once supplied a
    // resolvable schema is MANDATORY — see the fail-closed guard in
    // `processWithContext`. Only the pre-schema positional test fixtures ever
    // leave it unset, and only they still reach the permissive parser.
    @Optional() @Inject(PromptTemplateRepository) private readonly promptTemplateRepository?: PromptTemplateRepository,
    // PHI redaction seam (hop 2: approved-notes corpus → TEXT).
    // FULL redaction — the DNA profile is a retained, cross-patient artifact
    // (see IPhiRedactor's mode doc), not pseudonymization.
    //
    // NO LONGER `@Optional()` (owner directive D-A, 2026-08-17). It was, and
    // the call site below correspondingly guarded with `if (this.phiRedactor)`
    // — meaning a module graph that lost `PhiRedactionServiceModule` would
    // have posted the raw cross-patient corpus to TEXT SILENTLY. That is
    // precisely how hop 1 regressed when deleted `ner.processor.ts`,
    // so the same shape is closed here: Nest now REQUIRES the provider (a
    // missing import fails at boot) and the call site throws rather than
    // skipping. The TypeScript `?` marker is retained only so the positional
    // `new DnaWritingStyleProcessor(...)` fixtures keep compiling.
    @Inject(IPhiRedactor) private readonly phiRedactor?: IPhiRedactor,
    // the SHARED TEXT enrichment path. Since lane B
    // (`70eec34d5`) removed TEXT's per-provider env plane, a `/api/v1/generate`
    // body with no `provider_overrides` entry fails closed with 503
    // PROVIDER_CREDENTIALS_MISSING. Optional + trailing so existing positional
    // fixtures keep their arity.
    @Optional() @Inject(TextRequestEnrichmentService) private readonly textRequestEnrichment?: TextRequestEnrichmentService,
    // ─── TASK-974 D-1: the PLATFORM ANALYST seam ──────────────────────────────────────────
    //
    // These four together resolve the ONE SYSTEM agent that extracts a writing style, replacing
    // the tenant's FINALIZE agent this job used to borrow. `@Optional()` and TRAILING for the
    // reason every dependency above it is: the positional `new DnaWritingStyleProcessor(...)`
    // fixtures keep their arity. Production DI supplies all four
    // (`DnaWritingStyleServiceModule` imports `AgentServiceModule`), and once it does the
    // platform agent is MANDATORY — see `resolveAnalyst`, which fails the job with
    // `DNA_ANALYST_AGENT_UNAVAILABLE` rather than substituting a model. The legacy
    // `harnessPolicyService` branch below survives ONLY for those fixtures.
    @Optional() @Inject(AgentRepository) private readonly agentRepository?: AgentRepository,
    @Optional() @Inject(AgentResolverService) private readonly agentResolver?: AgentResolverService,
    @Optional() @Inject(TextAgentResolverService) private readonly textAgents?: TextAgentResolverService,
    @Optional() @Inject('CORE_DATABASE_SERVICE') private readonly databaseService?: CoreDatabaseService,
    // ─── TASK-974 §9.2 (D-5): the METERING seam ───────────────────────────────────────────
    //
    // The analyst call is the most expensive single LLM call the platform makes — a whole
    // learning corpus in — and it recorded nothing at all before this ticket. These four are
    // `@Optional()` and TRAILING for the same reason everything above them is: the positional
    // `new DnaWritingStyleProcessor(...)` fixtures keep their arity, and with none of them wired
    // the persistence path is byte-identical to what it was (four plain creates, no transaction).
    // Production DI supplies all four — `DnaWritingStyleServiceModule` imports
    // `UsageLedgerServiceModule`, and `CoreUnitOfWorkService` comes from `CoreDatabaseModule`.
    @Optional() @Inject(IUsageLedgerService) private readonly usageLedgerService?: IUsageLedgerService,
    @Optional() @Inject(IComputeDeviceResolver) private readonly computeDevice?: IComputeDeviceResolver,
    // The DOMAINS unit of work — `runInTransaction` is the form production callers actually use
    // (the outbox drainer, `sttInternal.service.ts`, `AgentTrajectoryService`), NOT the
    // identically-named unwired class under `services/baseServices`.
    @Optional() private readonly unitOfWorkService?: CoreUnitOfWorkService,
    @Optional() @Inject(IMetricsService) metrics?: IMetricsService,
    // Postpones the job while a restore holds the tenant's lock. Optional + trailing so positional fixtures keep their arity.
    @Optional() @Inject(ITenantLockService) private readonly tenantLock?: ITenantLockService,
    // TASK-1034 — DNA memory samples (edits, sign-offs, ingested history) join the corpus.
    // Optional + trailing for fixture arity; absent ⇒ the summaries-only corpus of before.
    @Optional() @Inject(DnaWritingSampleRepository) private readonly sampleRepository?: DnaWritingSampleRepository,
    // TASK-1034 — `dna-regen.max-samples` / `max-context-chars` are tenant-overridable.
    @Optional() @Inject(TenantSettingsService) private readonly tenantSettings?: TenantSettingsService,
  ) {
    super();
    this.emissionFailedCounter = DnaWritingStyleProcessor.registerEmissionFailedCounter(metrics, this.logger);
    this.textServiceUrl = this.configService.get<string>('TEXT_URL') ?? 'http://localhost:8862';
  }

  async process(job: Job<GenerateDnaReportJobPayload>, token?: string): Promise<DnaReportJobResult> {
    await postponeIfTenantLocked(this.tenantLock, job, token, job.data.tenantId, ['CLINICAL']);
    return runJobInContext(this.clsService, job, async () => {
      return this.processWithContext(job);
    });
  }

  /**
   * Encrypt PHI on write through the shared env-gated guard: a soft
   * no-op in dev/test (SECRETS_PROVIDER!=vault) but FAIL-CLOSED (throws) in
   * staging/prod (SECRETS_PROVIDER=vault) instead of persisting plaintext-only.
   */
  private async encryptBestEffort(label: string, run: () => Promise<void>): Promise<void> {
    await encryptPhiFields(this.secretsService, label, run, this.logger);
  }

  private async processWithContext(job: Job<GenerateDnaReportJobPayload>): Promise<DnaReportJobResult> {
    const { doctorId, tenantId, userId, textSamples, sourceIds, samples: ingestedSamples, sampleIds: carriedSampleIds } = job.data;
    // TASK-1102 (OD-9) — the owner this job builds: the doctor's department profile, or (null) general.
    const departmentId = job.data.departmentId ?? null;

    this.clsService.set('tenantId', tenantId);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    this.clsService.set('user', { id: userId } as any);

    const maxSamples = this.readSetting(tenantId, 'dna-regen.max-samples', CONTEXT_DEFAULTS.maxSamples);
    const maxContextChars = this.readSetting(tenantId, 'dna-regen.max-context-chars', CONTEXT_DEFAULTS.maxContextChars);
    const endTimer = this.jobMetrics.recordJobStart(JobQueue.GenerateDnaReport);
    const waitMs = Date.now() - job.timestamp;
    this.jobMetrics.recordWaitingDuration(JobQueue.GenerateDnaReport, waitMs / 1000);

    try {
      await job.updateProgress(10);
      this.jobService.notifyProgress(job.data.jobId, 10, 'Gathering text samples');
      let samples: string;
      // Explainability: track which context items contributed.
      let sourceContextItemIds: string[] = [];
      // TASK-974 §4.3 — the ingest window, when the batch came in through the ingest API.
      let ingestSummary: DnaIngestSummary | null = null;
      // TASK-1034 — the memory samples this report is built from; stamped consumed once it is saved.
      let consumedSampleIds: string[] = carriedSampleIds ?? [];
      // BUG-063 — the clinician's own text only: `samples` also holds `AI DRAFT:` blocks.
      let doctorTexts: string[] = [];

      // Gate BOTH paths on the effective DNA flag (tenant AND doctor). A
      // doctor who has opted out (or whose tenant disabled DNA) must never be
      // learned-from — this now applies to the automatic corpus AND an
      // explicit `textSamples` request (admin/migration): the opt-out is a
      // patient-privacy control, not merely a "don't auto-learn" toggle, so an
      // admin/migration caller cannot use `textSamples` to override it. Only
      // the approved-notes-only corpus filter below stays scoped to the
      // automatic path (see its own comment). No-op when ConfigResolver is
      // unwired (legacy fixtures).
      if (this.configResolver) {
        const { effective } = await this.configResolver.resolveEffectiveDnaStyleEnabled({ tenantId, doctorId });
        if (!effective) {
          this.jobService.notifyFailed(job.data.jobId, 'DNA writing style is disabled for this doctor', { failureLogged: true });
          throw new Error('DNA writing style is disabled for this doctor (opt-out or tenant flag off)');
        }
      }

      if (ingestedSamples && ingestedSamples.length > 0) {
        // TASK-974 §4.3 — the INGESTED time series. Rendered chronologically and bounded by
        // WHOLE items (see `renderIngestedSeries`), then redacted by the same hop every other
        // corpus goes through.
        const rendered = DnaWritingStyleProcessor.renderIngestedSeries(ingestedSamples, maxContextChars);
        samples = rendered.corpus;
        ingestSummary = rendered.summary;
        doctorTexts = rendered.texts;
      } else if (textSamples && textSamples.length > 0) {
        samples = textSamples.join('\n\n---\n\n');
        doctorTexts = textSamples;
        // Generate-from-history passes samples directly plus the
        // selected source IDs; record them so the report stays explainable.
        if (sourceIds && sourceIds.length > 0) {
          sourceContextItemIds = sourceIds;
        }
      } else {
        // The doctor lives on the parent consultation, NOT on the context item, and the
        // type bound has to ride the same query as the row budget — a top-`maxSamples`
        // slice of everything the doctor ever produced is transcripts and audio, so
        // filtering to summaries afterwards would leave an empty corpus. Both bounds are
        // the repository's (`findFinalSummariesByDoctor`); this call is now type-checked.
        const contextItems = (await this.contextItemRepository.findFinalSummariesByDoctor(doctorId, maxSamples)) ?? [];
        // TASK-1034 — the clinician's DNA memory (captured edits / sign-offs, ingested history).
        const memory = await this.loadMemorySamples(tenantId, doctorId, maxSamples);

        if (contextItems.length === 0 && memory.length === 0) {
          this.jobService.notifyFailed(job.data.jobId, 'No text samples available', { failureLogged: true });
          throw new Error('No text samples available for DNA analysis');
        }

        // Corpus filter:
        //   1. Only RAW_SUMMARY or MODIFIED_SUMMARY (final summaries) — now enforced by
        //      the query above; kept here as a cheap restatement of the rule.
        //   2. Only items with at least one ContextItemVersion whose
        //      changeReason is 'approved' (see SummaryService.approveSummary).
        // This prevents the DNA writing-style model from learning from
        // unreviewed AI output or from non-summary content (transcripts,
        // pre-summaries, case notes).
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const finalSummaries = (contextItems as any[]).filter(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (item: any) => item?.type === 'RAW_SUMMARY' || item?.type === 'MODIFIED_SUMMARY',
        );

        // Build draft↔approved PAIRS: for each approved
        // summary also fetch its immutable `ai_draft_v1` snapshot so the DNA model
        // learns the doctor's EDIT behaviour (draft → approved), not just the final
        // prose. Back-compat: a legacy summary with no v1 snapshot
        // falls back to final-only.
        const pairs: Array<{ id: string; draft: string | null; approved: string; at: number; memory: boolean }> = [];
        for (const item of finalSummaries) {
          if (!item?.id) continue;
          const approvedVersions = await this.contextItemVersionRepository.getVersionsByChangeReason(item.id, 'approved');
          if (approvedVersions && approvedVersions.length > 0) {
            const approvedContent: string = item.content ?? item.text ?? '';
            const draftVersions = await this.contextItemVersionRepository.getVersionsByChangeReason(item.id, 'ai_draft_v1');
            const draftContent: string | null = draftVersions?.[0]?.content ?? null;
            const at = new Date(item.updatedAt ?? item.createdAt ?? 0).getTime();
            pairs.push({ id: item.id, draft: draftContent, approved: approvedContent, at, memory: false });
          }
        }

        // A memory sample whose text IS an approved summary already in the corpus (the SIGNOFF
        // capture of that very note) is not read twice — it is still consumed by this report.
        const summaryHashes = new Set(pairs.map((p) => DnaMemoryStore.contentHash(p.approved)));
        const duplicateMemoryIds: string[] = [];
        for (const sample of memory) {
          if (summaryHashes.has(DnaMemoryStore.contentHash(sample.text))) {
            duplicateMemoryIds.push(sample.id);
            continue;
          }
          pairs.push({ id: sample.id, draft: sample.draft, approved: sample.text, at: sample.at, memory: true });
        }

        if (pairs.length === 0) {
          this.jobService.notifyFailed(job.data.jobId, 'No approved samples available', { failureLogged: true });
          throw new Error('No approved text samples available for DNA analysis');
        }

        // ONE corpus, newest first, capped by `max-samples` across both sources.
        const kept = pairs.sort((a, b) => b.at - a.at).slice(0, maxSamples);
        sourceContextItemIds = kept.filter((p) => !p.memory).map((p) => p.id);
        consumedSampleIds = [...kept.filter((p) => p.memory).map((p) => p.id), ...duplicateMemoryIds];
        samples = DnaWritingStyleProcessor.buildCorpus(kept);
        doctorTexts = kept.map((p) => p.approved);
      }

      if (samples.length > maxContextChars) {
        samples = samples.substring(0, maxContextChars);
      }

      // hop 2: FULL redaction before the corpus reaches TEXT — the DNA
      // profile is a retained, cross-patient artifact (see IPhiRedactor's mode
      // doc), unlike hop 1's pseudonymize-for-NER posture. Scoped to inserting
      // the call regardless of which branch (textSamples bypass vs. the
      // automatic corpus) populated `samples` — the branch itself is
      // territory, not touched here. Fail-closed by propagation: a throwing
      // redactor falls into the existing outer catch below and aborts the job.
      if (!this.phiRedactor) {
        throw new Error('PHI redactor is not available; refusing to send an unredacted DNA corpus to TEXT');
      }
      // BUG-063 (OD-5) — measured here because redaction can alter the text it reads. Only the two
      // enum values in `measured` are held past this point.
      const measured = measureStyleFeatures(doctorTexts, this.readMeasurementConfig(tenantId, maxContextChars));
      samples = await this.phiRedactor.redact(samples, 'full');

      await job.updateProgress(20);
      this.jobService.notifyProgress(job.data.jobId, 20, 'Loading DNA analysis prompt');

      // TASK-974 D-1 — the PLATFORM analyst. Resolved BEFORE the instruction, because it is the
      // fallback tier of both cascades below: the tenant may override the instruction (and with
      // it the schema), and the platform supplies everything else — model, hyper-parameters,
      // and the general prompt every tenant with no opinion runs on.
      const analyst = await this.resolveAnalyst(tenantId, job.data.jobId);

      const templates = await this.promptManagementService.listPromptTemplates({ category: 'DNA_ANALYSIS' });
      const resolvedTemplate = templates[0] ?? null;
      // D-2 — instruction cascade: the tenant's newest DNA_ANALYSIS template, else the platform
      // agent's own compiled prompt. The literal below is NOT a third tier: it is reachable only
      // by a fixture that wires neither, and once the analyst is wired an unresolved instruction
      // FAILS the job (see the guard under the schema cascade).
      const systemPrompt =
        resolvedTemplate?.content ??
        analyst?.spec.primary.resolvedPrompt?.content ??
        'Analyze the following text samples and extract the writing style patterns.';

      // The `PromptTemplateResponse` DTO does not surface `metaData` (it is
      // internal prompt config, not part of the admin-console-facing
      // contract), so read the entity directly — same pattern as
      // `live-agent-resolution.service.ts`'s `systemPromptFor`.
      //
      // FAIL-CLOSED (owner directive D-A, 2026-08-17). This read previously
      // degraded to `null` on any failure, and a null schema then selected a
      // permissive parsing branch that persisted the model's RAW prose as
      // `styleText` — the very defect this containment exists to close, still
      // reachable whenever a template carried no schema, no template resolved
      // at all, the repository was unwired, or this read threw. That branch
      // was justified as backward compatibility for un-migrated tenants; with
      // no production data there are none, so it was a fail-OPEN hole wearing
      // a compat label. Schema resolution is now treated like provider/model
      // SELECTION (`failMode: closed`, rule 09): unresolved ⇒ raise, never
      // substitute a permissive default.
      let outputSchema: Record<string, unknown> | null = null;
      if (resolvedTemplate && this.promptTemplateRepository) {
        try {
          const templateEntity = await this.promptTemplateRepository.findById(resolvedTemplate.id);
          outputSchema = DnaWritingStyleProcessor.extractOutputSchema(templateEntity?.metaData);
        } catch (error) {
          this.logger.warn(`Failed to resolve DNA output schema for template ${resolvedTemplate.id}: ${error}`);
        }
      }
      // D-2 — the platform agent's AUTHORED schema is the second tier.
      //
      // Read off the SYSTEM ROW, deliberately NOT off `compiledConfig.outputSchema`: compilation
      // substitutes the TEXT_GENERATION task default (`{ text: string }`) when an agent declares
      // none, so reading the compiled value would turn "nobody authored a schema" into
      // "constrain the writing-style profile to a free-text field" — a fail-OPEN wearing a
      // fail-closed label, and exactly the hole owner directive D-A closed on the template tier.
      if (!outputSchema && analyst) {
        outputSchema = DnaWritingStyleProcessor.asSchema(analyst.row.outputSchema);
      }

      // Once the platform analyst is wired, an INSTRUCTION is mandatory too. A DNA job that runs
      // on the improvised literal above would learn a style from a prompt nobody authored.
      if (analyst && !resolvedTemplate && !analyst.spec.primary.resolvedPrompt?.content) {
        const reason =
          'No DNA analysis instruction could be resolved: this tenant has authored no DNA_ANALYSIS prompt template and the platform analyst agent carries no compiled prompt.';
        // TASK-1180 TS-7: no log here — the job wrapper (`runJobInContext`) writes the one failure line.
        this.jobService.notifyFailed(job.data.jobId, reason, { failureLogged: true });
        throw new Error(reason);
      }

      // Once this processor is CAPABLE of resolving a schema, one is MANDATORY.
      // `promptTemplateRepository` is a required provider in
      // `DnaWritingStyleServiceModule`, so in production this branch always
      // applies; the `@Optional()` marker exists only so the positional
      // `new DnaWritingStyleProcessor(...)` fixtures that predate schema
      // resolution keep their arity. That leaves exactly three ways a real
      // deployment could reach the permissive parser below — a tenant-authored
      // DNA template with no `promptConfig`, no DNA_ANALYSIS template at all
      // (fallback prompt), or a throwing schema read — and all three now fail
      // the job instead.
      if ((this.promptTemplateRepository || analyst) && !outputSchema) {
        const reason = 'DNA analysis output schema could not be resolved; refusing to generate an unconstrained writing-style profile';
        this.jobService.notifyFailed(job.data.jobId, reason, { failureLogged: true });
        throw Object.assign(new Error(reason), { templateId: resolvedTemplate?.id ?? 'none' });
      }

      await job.updateProgress(40);
      this.jobService.notifyProgress(job.data.jobId, 40, 'Generating DNA analysis');
      const textResponse = await this.callText(samples, systemPrompt, outputSchema, analyst?.spec ?? null);

      await job.updateProgress(80);
      this.jobService.notifyProgress(job.data.jobId, 80, 'Storing results');

      let reportData: Record<string, unknown> = {};
      let styleText = '';

      let parsed: unknown;
      try {
        parsed = JSON.parse(textResponse.content);
      } catch {
        this.jobService.notifyFailed(job.data.jobId, 'DNA analysis returned an unparseable or non-conforming response', { failureLogged: true });
        throw new Error('DNA analysis returned an unparseable or non-conforming response');
      }

      if (outputSchema) {
        // Never trust `strict: true` alone — validate the parsed shape against
        // the schema's `required` list, closed `additionalProperties`, and
        // per-property `enum`/`maxLength` constraints before accepting it. A
        // schema-mismatched response (missing key, extra key, or a value
        // outside its closed vocabulary — e.g. a free sentence smuggled into
        // `sectionOrderPreference`) hard-fails the job; no partial recovery.
        DnaWritingStyleProcessor.normaliseSectionOrder(parsed, outputSchema);
        if (!DnaWritingStyleProcessor.conformsToSchema(parsed, outputSchema)) {
          this.jobService.notifyFailed(job.data.jobId, 'DNA analysis returned an unparseable or non-conforming response', { failureLogged: true });
          throw new Error('DNA analysis returned an unparseable or non-conforming response');
        }
        // After validation, so a tenant's closed schema cannot reject a value code measured.
        reportData = DnaWritingStyleProcessor.withMeasuredStyle(parsed, measured);
        // The persisted `styleText` is rendered DETERMINISTICALLY from the
        // validated closed-vocabulary fields — never the model's raw prose —
        // so nothing outside the schema's enum/length-capped values can ever
        // reach the text injected into a future summary's system prompt.
        styleText = DnaWritingStyleProcessor.buildStyleTextFromSchema(reportData);
      } else if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        // Legacy path: no schema attached to the resolved template (an
        // un-migrated tenant/template, or the fallback prompt with no
        // resolved template at all). Preserves earlier permissive
        // mapping for backward compatibility.
        const obj = parsed as Record<string, unknown>;
        reportData = (obj.reportData as Record<string, unknown> | undefined) ?? obj;
        styleText = typeof obj.styleText === 'string' ? obj.styleText : textResponse.content;
      } else {
        // Valid JSON but not an object (e.g. a bare string/number/array) and
        // no schema to validate against — nothing safe to persist.
        this.jobService.notifyFailed(job.data.jobId, 'DNA analysis returned an unparseable or non-conforming response', { failureLogged: true });
        throw new Error('DNA analysis returned an unparseable or non-conforming response');
      }

      // Explainability: persist the corpus source IDs alongside
      // the analytic report. Consumers can audit which approved summaries
      // shaped this DNA writing-style snapshot.
      if (sourceContextItemIds.length > 0) {
        reportData = { ...reportData, sourceContextItemIds };
      }
      // TASK-974 §4.3 — what the ingest batch CONTAINED, never what it said. Counts, kinds and a
      // window are enough to explain a profile; the text is PHI and `sourceRef` is the caller's
      // own record locator, so both stay in the job payload and neither is persisted.
      if (ingestSummary) {
        reportData = { ...reportData, ingest: ingestSummary };
      }
      // §4.4 — which agent version wrote this profile, so a report is attributable after the
      // platform admin changes the model.
      if (analyst) {
        reportData = {
          ...reportData,
          generator: {
            agentSlug: analyst.spec.primary.agent.slug,
            agentVersionId: analyst.spec.primary.agent.versionId,
            provider: analyst.spec.primary.provider,
            model: analyst.spec.primary.model,
          },
        };
      }

      // TASK-1102 (W0 Q1) — the OWNER's previous latest (doctor + department). Its demotion is
      // written by `persistReportWithUsage` in the SAME transaction as the new report (and is
      // re-issued by the metering-failure re-persist), so one owner never holds two latest
      // reports — which the partial unique index on the owner now refuses outright.
      const previousLatest = await this.dnaReportRepository.findLatestForDoctor(doctorId, departmentId);

      const reportEntity = DnaWritingStyleReportFactory.CreateDnaWritingStyleReport({
        tenantId,
        doctorId,
        departmentId,
        reportData,
        styleText,
        isLatest: true,
        currentVersionNumber: 1,
        createdBy: userId,
      });

      // Encrypt reportData/styleText into the ciphertext columns before the
      // first persist. Best-effort: a Vault outage must not fail DNA generation.
      await this.encryptBestEffort('DnaWritingStyleReport', () =>
        this.dnaReportRepository.encryptFieldsIntoEntity(reportEntity, this.secretsService!),
      );

      const saved = await this.persistReportWithUsage({ reportEntity, reportData, styleText, resolvedTemplate, previousLatest }, textResponse, {
        tenantId,
        doctorId,
        userId,
        jobId: job.data.jobId,
        origin: job.data.origin,
      });

      // TASK-1034 — stamp the memory samples this report consumed. Best-effort: a failure here
      // leaves them eligible for the next run, never fails a delivered profile.
      if (consumedSampleIds.length > 0 && this.sampleRepository) {
        try {
          await this.sampleRepository.markConsumed(tenantId, consumedSampleIds, saved.id);
        } catch (error) {
          this.logger.warn(`Failed to mark DNA memory samples consumed for report ${saved.id}: ${error}`);
        }
      }

      const duration = endTimer();
      this.jobMetrics.recordJobComplete(JobQueue.GenerateDnaReport, 'DnaWritingStyleProcessor', duration);

      await job.updateProgress(100);
      this.jobService.notifyProgress(job.data.jobId, 100, 'Complete');
      this.jobService.notifyComplete(job.data.jobId, { reportId: saved.id });

      return {
        reportId: saved.id,
        reportData,
        styleText,
      };
    } catch (error) {
      endTimer();
      this.jobMetrics.recordJobFailed(
        JobQueue.GenerateDnaReport,
        'DnaWritingStyleProcessor',
        error instanceof Error ? error.constructor.name : 'UnknownError',
      );
      // TASK-1180 TS-7: the job wrapper logs the failure once, with the Error.
      this.jobService.notifyFailed(job.data.jobId, `DNA generation failed: ${error}`, { failureLogged: true });
      throw error;
    }
  }

  /**
   * Persist the report, its first version and the two explainability rows — and, in the SAME
   * transaction, record what the analyst call consumed (TASK-974 §9.2, design D-5).
   *
   * ============================================================================
   * WHY ONE TRANSACTION, AND WHY IT DEGRADES IN TWO DIRECTIONS
   * ============================================================================
   * `recordUsage(input, tx)` writes an outbox row, and passing `tx` is the whole reason the
   * ledger has that parameter: usage can then never be lost by a crash between "the model ran"
   * and "the usage was recorded", and can never be recorded for a report that rolled back. Both
   * halves are money — the first is a revenue leak, the second is a charge for something that
   * never happened. The four business writes were four separate `create` calls before this
   * ticket; they are one unit of work now so the outbox row has something to commit WITH.
   *
   * TWO deliberate degradations, both copied from `ComprehensiveSummaryProcessor`:
   *   - **Nothing to meter, or no ledger composed** ⇒ four plain creates, no transaction,
   *     byte-identical to the pre-metering path. Metering is additive; it must never become a
   *     precondition for saving a clinician's profile.
   *   - **A metering failure is SWALLOWED**, the transaction rolls back, and the four rows are
   *     re-persisted on their own. The model already ran and the job is about to notify
   *     completion: "not metered" is recoverable from the provider's own usage API and is
   *     counted on {@link USAGE_EMISSION_FAILED_METRIC}; a failed job over a delivered profile
   *     is not recoverable at all.
   */
  private async persistReportWithUsage(
    content: {
      reportEntity: Parameters<DnaWritingStyleReportRepository['create']>[0];
      reportData: Record<string, unknown>;
      styleText: string;
      resolvedTemplate: { id: string; currentVersionNumber?: number | null } | null;
      /** TASK-1102 — the owner's current latest report, demoted in the same unit of work. */
      previousLatest?: Parameters<DnaWritingStyleReportRepository['update']>[1] | null;
    },
    textResponse: { usageDetail: TextUsageDetail | null; guardrailUsage: TextUsageDetail | null },
    attribution: { tenantId: string; doctorId: string; userId: string; jobId: string; origin?: UsageOrigin },
  ): Promise<{ id: string }> {
    // The `*Batches` siblings, not the single-batch forms: the BUILDER appends the compute and
    // byte rows, and only these hand back the platform CPU leg of a BYOK call (the SYSTEM
    // analyst served through a tenant's own key is exactly that case). `device` is resolved
    // here because the builders are pure modules and the cascade is asynchronous.
    const analyzePair = textResponse.usageDetail
      ? buildLlmUsageBatches({
          usage: textResponse.usageDetail,
          tenantId: attribution.tenantId,
          operation: 'dna.analyze',
          doctorId: attribution.doctorId,
          device: await this.llmDevice(attribution.tenantId, textResponse.usageDetail),
        })
      : null;
    const guardrailPair = textResponse.guardrailUsage
      ? buildGuardrailUsageBatches({
          usage: textResponse.guardrailUsage,
          tenantId: attribution.tenantId,
          doctorId: attribution.doctorId,
          fallbackRequestId: textResponse.usageDetail?.taskId ?? null,
          // The guard call is its OWN provider call: a tenant may screen on one engine and
          // analyse on another, so its device is resolved from ITS provider.
          device: await this.llmDevice(attribution.tenantId, textResponse.guardrailUsage),
        })
      : null;

    // The two dimensions the builders know nothing about, because they belong to the JOB rather
    // than to the provider call: which DNA job produced these rows, and which surface asked for
    // it. `buildLlmUsageBatches` takes neither, so they are stamped on `common` afterwards —
    // the shape `withUsageAttributes` uses for `trigger` on the other lanes.
    const inputs = [
      ...DnaWritingStyleProcessor.stampJob(analyzePair, attribution.jobId, attribution.origin),
      ...DnaWritingStyleProcessor.stampJob(guardrailPair, attribution.jobId, attribution.origin),
    ];

    const previousLatest = content.previousLatest && content.previousLatest.id !== content.reportEntity.id ? content.previousLatest : null;
    const persist = async (tx?: CorePrisma.TransactionClient): Promise<{ id: string }> => {
      // Demote BEFORE create: the one-latest-per-owner index would refuse the new row otherwise.
      if (previousLatest) {
        previousLatest.isLatest = false;
        if (tx) await this.dnaReportRepository.update(previousLatest.id, previousLatest, tx);
        else await this.dnaReportRepository.update(previousLatest.id, previousLatest);
      }
      const saved = await this.dnaReportRepository.create(content.reportEntity, tx);

      const versionEntity = DnaWritingStyleVersionFactory.CreateDnaWritingStyleVersion({
        tenantId: attribution.tenantId,
        dnaReportId: saved.id,
        versionNumber: 1,
        reportData: content.reportData,
        styleText: content.styleText,
        changeReason: 'AI-generated initial analysis',
        changedBy: attribution.userId,
      });
      await this.encryptBestEffort('DnaWritingStyleVersion', () =>
        this.dnaVersionRepository.encryptFieldsIntoEntity(versionEntity, this.secretsService!),
      );
      await this.dnaVersionRepository.create(versionEntity, tx);

      const usageEntity = DnaUsageRecordFactory.CreateDnaUsageRecord({
        tenantId: attribution.tenantId,
        doctorId: attribution.doctorId,
        dnaReportId: saved.id,
        dnaVersionNumber: 1,
      });
      await this.dnaUsageRecordRepository.create(usageEntity, tx);

      if (content.resolvedTemplate) {
        const promptUsageEntity = PromptUsageRecordFactory.CreatePromptUsageRecord({
          tenantId: attribution.tenantId,
          doctorId: attribution.doctorId,
          promptTemplateId: content.resolvedTemplate.id,
          promptVersionNumber: content.resolvedTemplate.currentVersionNumber ?? 1,
        });
        await this.promptUsageRecordRepository.create(promptUsageEntity, tx);
      }

      return saved;
    };

    // Nothing to meter ⇒ no ledger transaction. A demotion still needs one of its own (TASK-1102):
    // with no previous report the four plain creates stay byte-identical to the pre-metering path.
    const persistAtomically = (): Promise<{ id: string }> =>
      previousLatest && this.unitOfWorkService
        ? this.unitOfWorkService.runInTransaction((tx: CorePrisma.TransactionClient) => persist(tx))
        : persist();

    if (!this.usageLedgerService || !this.unitOfWorkService || inputs.length === 0) {
      return persistAtomically();
    }

    try {
      return await this.unitOfWorkService.runInTransaction(async (tx: CorePrisma.TransactionClient) => {
        const saved = await persist(tx);
        for (const input of inputs) {
          await this.usageLedgerService!.recordUsage(input, tx);
        }
        return saved;
      });
    } catch (error) {
      this.emissionFailedCounter?.inc({ operation: 'dna.analyze', trigger: attribution.origin ?? 'none', reason: 'dropped' });
      this.logger.warn({
        message: 'Usage metering failed for a generated DNA writing-style report; persisting the report unmetered',
        jobId: attribution.jobId,
        doctorId: attribution.doctorId,
        error: error instanceof Error ? error.message : String(error),
      });
      // The transaction rolled back, so NOTHING was written — the demotion included. Re-persist
      // on its own — losing a clinician's profile over a metering problem is strictly worse than
      // losing the meter.
      return persistAtomically();
    }
  }

  /**
   * Stamp the JOB's own dimensions onto both halves of a built pair.
   *
   * `sessionId` is the DNA job, which is what lets every row one job produced — the analysis,
   * its compute leg, and the guardrail call TEXT forwarded — be read back together;
   * `attributesJson.origin` is which surface asked, the first facet a doubled DNA bill is
   * grouped by. `platformBatch` is the BYOK split (`ComputeAugmentedBatch`): a caller that
   * recorded only `batch` would lose the platform CPU leg of a tenant-funded call.
   */
  private static stampJob(pair: ComputeAugmentedBatch | null, jobId: string, origin?: UsageOrigin): UsageEventBatchInput[] {
    if (!pair) return [];
    const stamp = (batch: UsageEventBatchInput): UsageEventBatchInput => ({
      ...batch,
      common: {
        ...batch.common,
        sessionId: jobId,
        attributesJson: { ...(batch.common.attributesJson ?? {}), ...(origin ? { origin } : {}) },
      },
    });
    return pair.platformBatch ? [stamp(pair.batch), stamp(pair.platformBatch)] : [stamp(pair.batch)];
  }

  /**
   * Which device this analysis's seconds were spent on — `null` when this job has no business
   * naming one.
   *
   * A CLOUD or BYOK call is not the vendor's hardware: those seconds are the platform's own CPU
   * spent CALLING the vendor, which the appender meters as `cpu` whatever is passed. The
   * provider is read off TEXT's OWN usage block — the engine that actually served.
   *
   * Never raises: an unresolvable device costs one compute row, and losing the whole batch —
   * tokens included — to protect a device label is the expensive direction to be wrong in.
   */
  private async llmDevice(tenantId: string, usage: TextUsageDetail): Promise<ComputeDevice | null> {
    const provider = toLedgerProvider(usage.textProvider);
    if (resolveDeployment(provider, usage.byok) !== AiDeploymentKind.SELF_HOSTED) return null;
    try {
      return (await this.computeDevice?.resolve(tenantId, provider)) ?? null;
    } catch (error) {
      this.logger.warn({
        message: 'Compute device unresolved; metering this DNA analysis without a compute row',
        provider,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** See {@link USAGE_EMISSION_FAILED_METRIC} — the same name and label set the trajectory lane registers. */
  private static registerEmissionFailedCounter(metrics: IMetricsService | undefined, logger: Logger): Counter<string> | null {
    if (!metrics) return null;
    try {
      return metrics.createCounter({
        name: USAGE_EMISSION_FAILED_METRIC,
        help: 'Usage-ledger emissions that never reached the ledger. Non-zero means metered work was NOT billed.',
        labelNames: ['operation', 'trigger', 'reason'],
      });
    } catch (error) {
      logger.warn({
        message: 'Could not register the usage-emission failure counter — lost DNA emissions will only be visible in logs',
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Render the learning corpus from draft↔approved pairs.
   * A pair whose captured AI draft DIFFERS from the approved text is rendered as
   * an explicit `AI DRAFT` → `DOCTOR APPROVED` block so the model learns the
   * doctor's edit behaviour. Pairs with no draft snapshot (legacy) or an unchanged
   * draft fall back to the raw approved text only — byte-identical to the
   * pre-Phase-6 final-only corpus (so empty approvals still contribute nothing).
   */
  /** TASK-1034 — tenant → SYSTEM → default when the cascade is composed; the platform value otherwise. */
  private readSetting(tenantId: string, key: string, fallback: number): number {
    if (this.tenantSettings) {
      const value = Number(this.tenantSettings.resolve<number>(key, tenantId).value);
      return Number.isFinite(value) && value > 0 ? value : fallback;
    }
    return this.appSettingsService.getValueWithDefault<number>(key, fallback);
  }

  /** BUG-063 — the `dna-style.*` keys, tenant → SYSTEM → default. An unset list turns its measurement off. */
  private readMeasurementConfig(tenantId: string, maxChars: number): StyleMeasurementConfig {
    return {
      abbreviationTerms: this.readTerms(tenantId, DNA_STYLE_KEYS.abbreviationTerms),
      abbreviationMediumAt: this.readSetting(tenantId, DNA_STYLE_KEYS.abbreviationMediumAt, DNA_STYLE_DEFAULTS.abbreviationMediumAt),
      abbreviationHighAt: this.readSetting(tenantId, DNA_STYLE_KEYS.abbreviationHighAt, DNA_STYLE_DEFAULTS.abbreviationHighAt),
      abbreviationMinWords: this.readSetting(tenantId, DNA_STYLE_KEYS.abbreviationMinWords, DNA_STYLE_DEFAULTS.abbreviationMinWords),
      labTerms: this.readTerms(tenantId, DNA_STYLE_KEYS.labTerms),
      labSlashMinCount: this.readSetting(tenantId, DNA_STYLE_KEYS.labSlashMinCount, DNA_STYLE_DEFAULTS.labSlashMinCount),
      maxChars,
    };
  }

  private readTerms(tenantId: string, key: string): string[] {
    const value = this.tenantSettings
      ? this.tenantSettings.resolve<string[]>(key, tenantId).value
      : this.appSettingsService.getValueWithDefault<string[]>(key, []);
    return Array.isArray(value) ? value : [];
  }

  /**
   * TASK-1034 — the clinician's DNA memory, decrypted, newest first. Empty when the repository or
   * the secrets backend is not composed (the text exists only as ciphertext). A sample that fails to
   * decrypt is skipped with a warn (ids only).
   */
  private async loadMemorySamples(
    tenantId: string,
    doctorId: string,
    limit: number,
  ): Promise<Array<{ id: string; text: string; draft: string | null; at: number }>> {
    if (!this.sampleRepository || !this.secretsService) return [];
    const rows = await this.sampleRepository.findForCorpus(tenantId, doctorId, limit);
    const out: Array<{ id: string; text: string; draft: string | null; at: number }> = [];
    for (const row of rows ?? []) {
      try {
        const text = await this.sampleRepository.decryptText(this.secretsService, row.textCiphertext);
        if (!text || text.trim().length === 0) continue;
        const draft = row.aiDraftCiphertext ? await this.sampleRepository.decryptText(this.secretsService, row.aiDraftCiphertext) : null;
        out.push({ id: row.id, text, draft, at: new Date(row.writtenAt ?? 0).getTime() });
      } catch (error) {
        this.logger.warn(`Skipping undecryptable DNA memory sample ${row.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return out;
  }

  private static buildCorpus(pairs: Array<{ draft: string | null; approved: string }>): string {
    return pairs
      .map(({ draft, approved }) => {
        const hasDraftDelta = !!draft && draft.trim().length > 0 && draft !== approved;
        return hasDraftDelta ? `AI DRAFT:\n${draft}\n\nDOCTOR APPROVED:\n${approved}` : approved;
      })
      .filter((s) => s.length > 0)
      .join('\n\n---\n\n');
  }

  private async callText(
    textSamples: string,
    systemPrompt: string,
    outputSchema?: Record<string, unknown> | null,
    analystSpec?: ResolvedTextGenerationSpec | null,
  ): Promise<{
    content: string;
    usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
    latency_ms?: number;
    /** TEXT's stable per-generation id — the ledger's idempotency key is derived from it. */
    task_id?: string;
    /**
     * TASK-974 §9.2 — TEXT's OWN usage blocks, parsed.
     *
     * They were DROPPED here before this ticket: the response was typed as `{ content, usage?,
     * latency_ms? }`, so the most expensive LLM call on the platform recorded nothing. `null`
     * means TEXT reported no block (an older service, or an `endpoint_kind` the normalizer does
     * not know) — nothing is guessed, because choosing between inclusive and exclusive input
     * arithmetic on a hunch is a coin flip that lands on an invoice.
     */
    usageDetail: TextUsageDetail | null;
    guardrailUsage: TextUsageDetail | null;
  }> {
    const textStart = Date.now();
    // TEXT is a stateless gateway with no model default; resolve the
    // tenant's effective {provider, model} (CLS tenant set by processWithContext)
    // and pass both explicitly on the generate call.
    let provider: string | undefined;
    let model: string | undefined;
    // `generation` is the RESOLVED agent's authored `parameters.generation` (TASK-891 C2). It is
    // destructured here — and not thrown away, as it was — because discarding it is precisely the
    // defect that ticket fixed on the live and finalize paths: the reasoning posture was selected
    // during the cascade and then never reached the wire, leaving this job on the engine's own
    // default. Selection stays the `finalize` task (`resolveTextSelection`'s default): this is a
    // durable, offline job, and nothing about which agent serves it changes here.
    let generation: Record<string, unknown> | undefined;
    let deploymentKind: string | undefined;
    // TASK-974 §4.4 — the PLATFORM analyst decides provider, model and hyper-parameters. The
    // `resolveTextSelection` branch is the pre-974 path and survives ONLY for the positional
    // fixtures that wire no agent plane; production always takes the branch above it.
    // TASK-1050 — the serving agent, for the guardrail evaluation's `agent_slug`. No consultation is
    // named: the corpus spans the doctor's approved notes across many consultations.
    let agentSlug: string | undefined;
    if (analystSpec) {
      provider = analystSpec.primary.provider;
      model = analystSpec.primary.model;
      generation = DnaWritingStyleProcessor.asRecord(analystSpec.primary.parameters.generation);
      deploymentKind = analystSpec.primary.deploymentKind;
      agentSlug = analystSpec.primary.agent?.slug;
    } else if (this.harnessPolicyService) {
      ({ provider, model, generation, deploymentKind, agentSlug } = await this.harnessPolicyService.resolveTextSelection());
    }
    // the payload is HOISTED out of the call argument (it used to be
    // an inline object literal) so the shared credential enrichment below has
    // something to fold `provider_overrides` into. The fields are unchanged.
    const textPayload = {
      prompt: textSamples,
      system_prompt: systemPrompt,
      stream: false,
      provider,
      model,
      // TASK-974 §4.4 — the agent's authored hyper-parameters, mapped the way
      // `buildTextGeneratePayload` maps them (both spellings accepted, `0` travels). Present
      // ONLY on the analyst branch: the legacy branch's payload stays byte-identical, which is
      // what keeps the pre-974 fixtures honest about what they are asserting.
      ...(analystSpec ? DnaWritingStyleProcessor.hyperparameters(generation) : {}),
      // The RESOLVED candidate's own credential is authoritative for this request: without it
      // `applyTenantProviderOverrides` below would recompute one from the CLS tenant, and a call
      // served by the platform's row would be forwarded on the tenant's key and metered
      // `funding: 'tenant'` — the opposite of the tier that actually served.
      ...(analystSpec?.primary.providerOverride
        ? { provider_overrides: { [analystSpec.primary.provider]: stripProvider(analystSpec.primary.providerOverride) } }
        : {}),
      // constrain DNA output to the closed-vocabulary schema
      // (the same `response_format: { type: 'json_schema', json_schema,
      // strict: true }` binding the v1-compat SOAP route used — that
      // `text-compat.controller.ts` was deleted by TASK-1004). Omitted entirely
      // (not even as `undefined`) when the resolved template carries no
      // schema, so the outgoing payload shape is unchanged for legacy
      // templates/fixtures.
      ...(outputSchema ? { response_format: { type: 'json_schema' as const, json_schema: outputSchema, strict: true } } : {}),
    };
    // inject the tenant's resolved provider credential through the
    // ONE shared implementation. Without it TEXT fails closed with 503
    // PROVIDER_CREDENTIALS_MISSING: lane B (`70eec34d5`) removed its
    // per-provider env plane, so the endpoint and key must arrive per request.
    // `processWithContext` puts the job's tenant in CLS, which is where the
    // resolver reads it from.
    // layer the resolved agent's engine ride-alongs (`extra.reasoning_effort`) BEFORE the
    // credential fold, exactly as the TEXT proxy does. Caller-set fields win; an agent that
    // authored no posture injects nothing.
    await this.textRequestEnrichment?.applyTextRuntimeProfile(textPayload as { provider?: string; model?: string }, generation);
    await this.textRequestEnrichment?.applyTenantProviderOverrides(textPayload as { provider?: string }, {
      deploymentKind: deploymentKind ?? null,
      phase: 'dna',
      agentSlug: agentSlug ?? null,
    });
    const response = await this.httpService.axiosRef.post(`${this.textServiceUrl}/api/v1/generate`, textPayload, {
      timeout: 120000,
      // the tenant is MANDATORY on this hop: `apps/text /generate`
      // answers 428 without it. `processWithContext` puts the job's tenant in
      // CLS (see `process`), so it is always present for real work; the
      // JOB_QUEUE marker is the declared fallback rather than an absent header,
      // which would be indistinguishable from one dropped in transit.
      headers: internalServiceHeaders({
        serviceToken: await resolveInternalAccessToken(this.secretsService, 'INTERNAL_ACCESS_TOKEN'),
        tenantId: this.clsService.get<string>('tenantId'),
        tenantlessReason: TENANTLESS.JOB_QUEUE,
      }),
    });
    this.jobMetrics.recordTextCallDuration(JobQueue.GenerateDnaReport, 'text', (Date.now() - textStart) / 1000);
    // TASK-974 §9.2 — read the usage blocks HERE, in the one place that sees the raw response,
    // exactly as `ComprehensiveSummaryProcessor` does. The rest of `response.data` is unchanged.
    const data = (response.data ?? {}) as { usage_detail?: unknown; guardrail_usage?: unknown };
    return {
      ...response.data,
      usageDetail: parseTextUsageDetail(data.usage_detail),
      guardrailUsage: parseTextUsageDetail(data.guardrail_usage),
    };
  }

  /**
   * TASK-974 §4.4 — resolve the ONE platform agent that extracts a writing style.
   *
   * Three steps, in this order and for these reasons:
   *
   *  1. the ALLOW-LISTED unscoped read (`findPlatformHiddenBySlug`), which is the only read in
   *     this job that crosses a tenant boundary and says so explicitly. Absent ⇒ FAIL CLOSED
   *     with a named reason: selection is `failMode: closed` (rule 09), so a missing platform
   *     agent stops the job rather than falling back to whatever the tenant assigned.
   *  2. resolution UNDER SYSTEM (`runInTenantContext`), because the agent's models and its
   *     `AgentModelFallback` chain are SYSTEM's rows — resolved in the caller's tenant they read
   *     as absent, which is a silently fallback-less agent rather than an error (TASK-890 H-6).
   *     `allowPlatformHidden` is the named opt-in every other caller of that resolver lacks.
   *  3. funding for the JOB tenant (`resolveFromAgent(resolved, tenantId)`), so a tenant that
   *     brought its own key spends its own account and the funding tier is DERIVED from the row
   *     that served, never stamped here.
   *
   * `null` only when the agent plane is unwired — a positional fixture, never production.
   */
  private async resolveAnalyst(
    tenantId: string,
    jobId: string,
  ): Promise<{ row: { outputSchema?: unknown }; spec: ResolvedTextGenerationSpec } | null> {
    if (!this.agentRepository || !this.agentResolver || !this.textAgents || !this.databaseService) return null;

    const row = await this.agentRepository.findPlatformHiddenBySlug(this.databaseService.baseClient, DNA_WRITING_STYLE_ANALYST_SLUG);
    if (!row) {
      const reason = `DNA_ANALYST_AGENT_UNAVAILABLE: no published '${DNA_WRITING_STYLE_ANALYST_SLUG}' agent exists on the SYSTEM tenant. A platform administrator must publish (or promote) it before any tenant can build a writing-style profile.`;
      this.jobService.notifyFailed(jobId, reason, { failureLogged: true });
      throw new ServiceUnavailableException({ code: 'DNA_ANALYST_AGENT_UNAVAILABLE', message: reason });
    }

    const resolved = await runInTenantContext(this.clsService, SYSTEM_TENANT_ID, () =>
      this.agentResolver!.resolve({
        tenantId: SYSTEM_TENANT_ID,
        task: AgentTask.TEXT_GENERATION,
        agentSlug: DNA_WRITING_STYLE_ANALYST_SLUG,
        allowPlatformHidden: true,
        // `fail-closed` (the resolver's DEFAULT), stated explicitly because the alternative is
        // tempting and wrong here. `mark` returns the agent with NO `providerOverride` when the
        // primary model names a connection that cannot serve, and `applyTenantProviderOverrides`
        // below then folds by provider NAME — spending the tenant's DEFAULT vendor account, which
        // this binding did not name, and metering the call against it (TASK-958 D-3).
        //
        // `mark` belongs to the CHAIN planes, which resolve a credential per candidate and walk
        // on. This job does not walk: `callText` dispatches `spec.primary` and nothing else, so
        // there is no fallback for `mark` to protect. Making the DNA job walk the chain is a
        // follow-up; until then an unusable binding stops the job instead of quietly spending
        // somebody else's account.
        primaryBinding: 'fail-closed',
      }),
    );

    return { row, spec: await this.textAgents.resolveFromAgent(resolved, tenantId) };
  }

  /**
   * TASK-974 §4.3 — render an ingested time series, bounded by WHOLE items.
   *
   * Two decisions worth stating:
   *
   *  · CHRONOLOGICAL, ascending. A writing style is a trajectory, and a model shown the same
   *    notes in arrival order learns the order of the caller's database instead.
   *  · when the budget binds, the OLDEST items go. A style is what the clinician writes NOW, and
   *    a mid-item cut would teach a half-sentence nobody writes — so items are dropped whole,
   *    except that the NEWEST item is always kept (a single over-budget item is clipped by the
   *    shared truncation downstream rather than leaving an empty corpus).
   */
  private static renderIngestedSeries(
    items: ReadonlyArray<{ text: string; writtenAt: string; kind?: string; sourceRef?: string }>,
    maxContextChars: number,
  ): { corpus: string; summary: DnaIngestSummary; texts: string[] } {
    // L5/F3 — a `writtenAt` that `Date.parse` cannot read sorts unpredictably here and renders a
    // window of `Invalid Date` that is then persisted as the profile's provenance. The service
    // refuses one at enqueue; this is the second lock, for a payload that reached the queue
    // another way (an older build's job still in flight, a hand-enqueued replay). Named, not
    // silently dropped: a job that learns from a corpus the caller did not send is worse than one
    // that stops.
    const unreadable = items.findIndex((item) => Number.isNaN(Date.parse(item.writtenAt)));
    if (unreadable !== -1) {
      throw new Error(
        `DNA_INGEST_WRITTEN_AT_INVALID: samples[${unreadable}].writtenAt is '${items[unreadable]!.writtenAt}', which is not a date-time this ` +
          'platform can order a time series by.',
      );
    }

    const ordered = [...items].sort((a, b) => Date.parse(a.writtenAt) - Date.parse(b.writtenAt));

    // Drop from the FRONT (oldest) until the rendered corpus fits. Measured on the RENDERED
    // text, headers and separators included, so the shared `substring` truncation below never
    // fires and cuts an item in half.
    let start = 0;
    let corpus = DnaWritingStyleProcessor.renderBlocks(ordered);
    while (start < ordered.length - 1 && corpus.length > maxContextChars) {
      start += 1;
      corpus = DnaWritingStyleProcessor.renderBlocks(ordered.slice(start));
    }

    const kept = ordered.slice(start);
    const kinds: Record<string, number> = {};
    for (const item of kept) {
      const kind = item.kind ?? 'OTHER';
      kinds[kind] = (kinds[kind] ?? 0) + 1;
    }

    return {
      corpus,
      texts: kept.map((item) => item.text),
      summary: { itemCount: kept.length, from: kept[0]!.writtenAt, to: kept[kept.length - 1]!.writtenAt, kinds },
    };
  }

  /** `[i/n] <YYYY-MM-DD> · <kind>` headers, joined by the same separator every other corpus uses. */
  private static renderBlocks(items: ReadonlyArray<{ text: string; writtenAt: string; kind?: string }>): string {
    return items
      .map((item, index) => `[${index + 1}/${items.length}] ${item.writtenAt.slice(0, 10)} · ${item.kind ?? 'OTHER'}\n${item.text}`)
      .join('\n\n---\n\n');
  }

  /**
   * The agent's `parameters.generation` as the fields `apps/text` reads — the three sampling
   * parameters plus (TASK-1001 OD-10) the two repetition penalties.
   *
   * Both spellings are accepted for the same reason `buildTextGeneratePayload` accepts both: the
   * authored block is camelCase (`maxTokens`) and the wire is snake_case. A key is emitted only
   * when the agent authored a NUMBER — `0` travels (it is a deliberate temperature, not a
   * falsy absence), and an absent value leaves the key off entirely rather than sending `null`.
   */
  private static hyperparameters(generation?: Record<string, unknown>): Record<string, number> {
    const pick = (...keys: string[]): number | undefined => {
      for (const key of keys) {
        const value = generation?.[key];
        if (typeof value === 'number' && Number.isFinite(value)) return value;
      }
      return undefined;
    };
    const temperature = pick('temperature');
    const maxTokens = pick('maxTokens', 'max_tokens');
    const topP = pick('topP', 'top_p');
    const frequencyPenalty = pick('frequencyPenalty', 'frequency_penalty');
    const presencePenalty = pick('presencePenalty', 'presence_penalty');
    return {
      ...(temperature !== undefined ? { temperature } : {}),
      ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
      ...(topP !== undefined ? { top_p: topP } : {}),
      ...(frequencyPenalty !== undefined ? { frequency_penalty: frequencyPenalty } : {}),
      ...(presencePenalty !== undefined ? { presence_penalty: presencePenalty } : {}),
    };
  }

  /** A plain object, or `undefined`. */
  private static asRecord(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  }

  /** A JSON-schema-shaped object, or `null` — the schema cascade's fail-closed cue. */
  private static asSchema(value: unknown): Record<string, unknown> | null {
    return DnaWritingStyleProcessor.asRecord(value) ?? null;
  }

  /**
   * Defensive extraction of `metaData.promptConfig.outputSchema`. `metaData`
   * is JSON with no DB-enforced shape, so every level is validated: not an
   * object, an array, missing, or the wrong type at any step ⇒ `null` (the
   * caller's cue to fall back to the legacy unconstrained parse). Mirrors
   * `live-agent-resolution.service.ts`'s `extractCustomSystemPrompt`.
   */
  private static extractOutputSchema(metaData: unknown): Record<string, unknown> | null {
    if (!metaData || typeof metaData !== 'object' || Array.isArray(metaData)) return null;
    const promptConfig = (metaData as Record<string, unknown>).promptConfig;
    if (!promptConfig || typeof promptConfig !== 'object' || Array.isArray(promptConfig)) return null;
    const outputSchema = (promptConfig as Record<string, unknown>).outputSchema;
    if (!outputSchema || typeof outputSchema !== 'object' || Array.isArray(outputSchema)) return null;
    return outputSchema as Record<string, unknown>;
  }

  /**
   * BUG-063: repair `sectionOrderPreference` in place so it is a comma-separated HEADING list, or
   * blank it. Never rejects the report: a value with no usable heading is stored as ''.
   *
   * The model is told "headings only" but writes sentences; the constrained decoder then cuts the
   * value at `maxLength`, and the renderer's trailing "." produced "(." / "followed by a.". Repair:
   * take a list held in parentheses when the text before them is not a list, otherwise drop
   * parenthetical asides and any unbalanced "(" tail; cut at the first sentence end, turn arrows
   * into commas, strip markup characters, and keep only heading-shaped segments (start with a
   * letter in any script, at most 5 words; case is kept as written). Parenthesis contents pass the
   * same heading filter. A value longer than `maxLength` is left untouched so `conformsToSchema`
   * still rejects it (PHI channel, TASK-700).
   *
   * OD-7: a value exactly at `maxLength` whose list runs to its very end drops the last segment,
   * because the cap may have cut that heading. Accepted cost: a complete list of exactly that
   * length loses one heading. A list that ended earlier (sentence or parenthesis tail removed) is
   * whole, so it keeps every heading.
   */
  private static normaliseSectionOrder(parsed: unknown, schema: Record<string, unknown>): void {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const obj = parsed as Record<string, unknown>;
    const raw = obj.sectionOrderPreference;
    if (typeof raw !== 'string' || raw.trim() === '') return;
    const props = DnaWritingStyleProcessor.asRecord(schema.properties);
    const maxLength = DnaWritingStyleProcessor.asRecord(props?.sectionOrderPreference)?.maxLength;
    if (typeof maxLength === 'number' && raw.length > maxLength) return;
    const { text, reachesEnd } = DnaWritingStyleProcessor.stripSectionOrderSyntax(raw);

    const segments = text
      .split(/[,;\n]/)
      .map((segment) =>
        segment
          .replace(/\s+/g, ' ')
          .replace(/[.:\s]+$/, '')
          .trim(),
      )
      .filter((segment) => segment.length > 0);
    if (reachesEnd && raw.length === maxLength) segments.pop();
    const headings = segments.filter((segment) => /^\p{L}/u.test(segment) && segment.split(' ').length <= 5);
    // Nothing usable ⇒ store an empty value (the renderer omits the line) rather than reject the report.
    obj.sectionOrderPreference = [...new Set(headings)].join(', ');
  }

  /**
   * Repair step of `normaliseSectionOrder`: asides, sentence tails, arrows and markup out.
   * `reachesEnd` is false when a tail was removed, so the list did not run into the end of `raw`.
   */
  private static stripSectionOrderSyntax(raw: string): { text: string; reachesEnd: boolean } {
    const isList = (value: string): boolean => /->|=>|→|[,;]/.test(value);
    const firstParenthesis = /^([^(]*)\(([^()]*)(\)?)/.exec(raw);
    let text: string;
    let reachesEnd = true;
    if (firstParenthesis && !isList(firstParenthesis[1]) && isList(firstParenthesis[2])) {
      text = firstParenthesis[2];
      reachesEnd = firstParenthesis[3] === '';
    } else {
      text = raw.replace(/\([^()]*\)/g, ' ');
      const open = text.indexOf('(');
      if (open !== -1) {
        text = text.slice(0, open);
        reachesEnd = false;
      }
    }
    const sentenceEnd = text.search(/\.\s/);
    if (sentenceEnd !== -1) {
      text = text.slice(0, sentenceEnd);
      reachesEnd = false;
    }
    return {
      text: text
        .replace(/->|=>|→/g, ',')
        .replace(/[*_#`|"[\]{}<>]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
      reachesEnd,
    };
  }

  /**
   * Validate a parsed TEXT response against a (JSON-Schema-shaped) DNA output
   * schema — client-side, never trusting that TEXT/the model honored
   * `strict: true`. Checks, in order:
   *   1. `parsed` is a plain object.
   *   2. every `required` top-level key is present (not `undefined`/`null`).
   *   3. when `additionalProperties === false`, no key outside `properties`.
   *   4. every property with a declared `enum` has a value inside it.
   *   5. every property with a declared `maxLength` has a value within it —
   *      the specific defense against a free-text/quoted-sentence value
   *      smuggled into an otherwise-permitted string field (e.g.
   *      `sectionOrderPreference`).
   */
  private static conformsToSchema(parsed: unknown, schema: Record<string, unknown>): parsed is Record<string, unknown> {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const obj = parsed as Record<string, unknown>;

    const required = Array.isArray(schema.required) ? (schema.required as unknown[]).filter((k): k is string => typeof k === 'string') : [];
    for (const key of required) {
      if (obj[key] === undefined || obj[key] === null) return false;
    }

    const properties = (
      schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties) ? schema.properties : {}
    ) as Record<string, { enum?: unknown[]; maxLength?: number }>;

    if (schema.additionalProperties === false) {
      const allowed = new Set(Object.keys(properties));
      for (const key of Object.keys(obj)) {
        if (!allowed.has(key)) return false;
      }
    }

    for (const [key, propSchema] of Object.entries(properties)) {
      const value = obj[key];
      if (value === undefined) continue;
      if (Array.isArray(propSchema.enum) && typeof value === 'string' && !propSchema.enum.includes(value)) return false;
      if (typeof propSchema.maxLength === 'number' && typeof value === 'string' && value.length > propSchema.maxLength) return false;
    }

    return true;
  }

  /**
   * BUG-063 (OD-5, OD-9) — a measured value replaces the model's. `labRepresentation` has one
   * writer, this code, so a value from a tenant schema that happens to declare the key is dropped.
   */
  private static withMeasuredStyle(profile: Record<string, unknown>, measured: MeasuredStyle): Record<string, unknown> {
    const { labRepresentation: _modelValue, ...rest } = profile;
    return {
      ...rest,
      ...(measured.abbreviationFrequency ? { abbreviationFrequency: measured.abbreviationFrequency } : {}),
      ...(measured.labRepresentation ? { labRepresentation: measured.labRepresentation } : {}),
    };
  }

  /**
   * Deterministically render the persisted `styleText` from a
   * schema-validated DNA profile. Every value used here has already passed
   * `conformsToSchema` (a closed enum or a length-capped string), so this can
   * never emit anything the model wrote freely — the structural PHI
   * containment guarantee lives here, not in a post-hoc scan of the text.
   */
  private static buildStyleTextFromSchema(profile: Record<string, unknown>): string {
    const str = (value: unknown, fallback: string): string => (typeof value === 'string' && value.trim().length > 0 ? value : fallback);

    const sentenceStructure = str(profile.sentenceStructure, 'mixed');
    const verbosity = str(profile.verbosity, 'moderate');
    const listVsNarrative = str(profile.listVsNarrative, 'mixed');
    const sectionOrderPreference = str(profile.sectionOrderPreference, '');
    const abbreviationFrequency = str(profile.abbreviationFrequency, 'medium');
    const toneFormality = str(profile.toneFormality, 'neutral');
    const labRepresentation = LAB_REPRESENTATION_LABELS[profile.labRepresentation as LabRepresentation];

    return [
      `Sentence structure: ${sentenceStructure}.`,
      `Verbosity: ${verbosity}.`,
      `Lists vs narrative: ${listVsNarrative}.`,
      sectionOrderPreference ? `Preferred section order: ${sectionOrderPreference}.` : null,
      `Abbreviation frequency: ${abbreviationFrequency}.`,
      labRepresentation ? `Lab Representation: ${labRepresentation}.` : null,
      `Tone: ${toneFormality}.`,
    ]
      .filter((part): part is string => part !== null)
      .join(' ');
  }
}
