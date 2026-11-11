import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import {
  AgentTask,
  AiActivityKind,
  AiActivityRunStatus,
  ConsultationEncounterRepository,
  ContextItemRepository,
  GuardrailNoticeRepository,
  ContextItemType,
  type ContextItemEntity,
} from '@arcaai/domains';
import { SecretsService } from '../../baseServices/_meta/secrets';
import { guardrailKeepFilter } from '../../guardrail-notice/guardrail-item-exclusion';
import { AgentResolverService } from '../../agent/agent-resolver.service';
import { AgentInvocationService, type AgentTextInvocationResult } from '../../agent/agent-invocation.service';
import { IAiActivityRunService, IAiActivityRunServiceToken, type AiActivityRunInput } from '../../ai-activity-run/IAiActivityRunService';
import { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import { ITranscriptRecordService, ITranscriptRecordServiceToken } from '../transcript-record/ITranscriptRecordService';
import { contextItemDecryptor } from '../context/client-clinical-context';
import {
  FACT_LEDGER_AGENT_SLUG,
  FACT_LEDGER_SCHEMA,
  computeInputDigest,
  isCriticalFact,
  modelFactSchema,
  modelOutputEnvelopeSchema,
  parseStoredLedger,
  type FactLedgerV1,
  type LedgerFact,
  type ModelFact,
} from './fact-ledger.schema';
import { applySupersession } from './fact-ledger-supersession';
import { reconcileDoseChanges } from './fact-ledger-dose-change';
import { withoutUnnamedMedications } from './fact-ledger-medication-name';
import { statedVitalFacts } from './fact-ledger-stated-vitals';
import { normaliseFactKey, normaliseFactKind, numbersFromStatement } from './fact-ledger-normalise';
import { ENCOUNTER_RECAP_RENDERER, ENCOUNTER_RECAP_SCHEMA, renderEncounterRecap } from './encounter-recap.renderer';
import type { GuardrailNotice } from '@arcaai/types';
import { markGeneratedItemFromNotices } from '../../guardrail-notice/guardrail-generated-item';

/** Per-call input budget (estimated tokens) for one extractor call; absent ⇒ one call per encounter. */
export const FACT_LEDGER_CHUNK_INPUT_TOKENS_KEY = 'consultation.note.ledger.chunkInputTokens';

/** Who the ledger and recap versions are attributed to. */
const LEDGER_ACTOR = 'system-fact-ledger';

const RUN_PRODUCER = 'fact-ledger';

/** The `metaData.origin` of a TRANSCRIPT item written for an uploaded audio file. */
const ATTACHMENT_AUDIO_ORIGIN = 'attachment_audio';

export type FactLedgerBuildResult =
  | {
      status: 'built';
      inputDigest: string;
      ledgerItemId: string;
      ledgerVersion: number;
      recapItemId: string;
      recapVersion: number;
      factCount: number;
    }
  | { status: 'skipped'; reason: 'unchanged' | 'empty'; inputDigest: string | null };

/** A transcript line as the extractor sees it, with the item it maps back to. */
interface LabelledLine {
  label: string;
  itemId: string;
  versionNumber: number;
  text: string;
  /** Index in render order — "later" for supersession. */
  position: number;
  /** Who said it (`Doctor`, `Patient`, …); absent for an uploaded document. */
  speaker?: string | null;
}

interface EncounterInput {
  segments: ContextItemEntity[];
  attachments: ContextItemEntity[];
  inputDigest: string | null;
}

interface CallOutcome {
  facts: ModelFact[];
  droppedInvalid: number;
  result: AgentTextInvocationResult;
  startedAt: Date;
  endedAt: Date;
}

/** The code a terminal extractor-output failure carries (on the run, the error and the failed job). */
export const FACT_LEDGER_OUTPUT_INVALID = 'FACT_LEDGER_OUTPUT_INVALID';

/**
 * TASK-1094 B2 — the extractor's answer is not the declared `{ facts: [...] }` object even after the
 * code salvage and the one repair call. Deterministic at temperature 0, so it is TERMINAL: the worker
 * never retries it and the composer never re-runs it (it stops waiting and the note says it was not
 * checked) — a retry only repeated the same answer for minutes.
 */
export class FactLedgerOutputError extends Error {
  readonly code = FACT_LEDGER_OUTPUT_INVALID;
}

/** The code a terminal extractor-agent failure carries (on the run, the error and the failed job). */
export const FACT_LEDGER_AGENT_UNAVAILABLE = 'FACT_LEDGER_AGENT_UNAVAILABLE';

/**
 * TASK-1177 AC-10 — the extractor agent the policy names is missing, inactive, unpublished or not a
 * TEXT_GENERATION agent in the tenant. Nothing a retry changes until an admin acts, so it is
 * TERMINAL like {@link FactLedgerOutputError}: never retried by the worker, never re-run by the
 * composer, and the composer stops waiting for it.
 */
export class FactLedgerAgentUnavailableError extends Error {
  readonly code = FACT_LEDGER_AGENT_UNAVAILABLE;
}

/** The failure reasons after which no ledger is coming for that input (the queue's terminal set). */
export const FACT_LEDGER_TERMINAL_CODES: readonly string[] = Object.freeze([FACT_LEDGER_OUTPUT_INVALID, FACT_LEDGER_AGENT_UNAVAILABLE]);

/**
 * TASK-1094 B2 — the ONE repair call's message: the same labelled lines, then the shape the answer
 * must take. The agent's declared `outputSchema` already rides on every call as a `json_schema`
 * constraint (`AgentInvocationService.invokeText`); this is for the engine/model that ignored it.
 */
const REPAIR_INSTRUCTION =
  'Your previous answer was not a valid JSON object. Answer again for the transcript above: return ONLY a JSON object ' +
  '{ "facts": [ { "key": "...", "kind": "...", "statement": "...", "numbers": [], "citations": ["S1"] } ] } — ' +
  'no prose, no code fences, nothing before or after it. Keep it short: one fact per distinct clinical statement.';

/**
 * Builds the FACT_LEDGER of one encounter from its latest segment versions (plus its uploaded-audio
 * transcripts), and renders the ENCOUNTER_RECAP from it.
 *
 * The extractor is the tenant's own `fact-ledger-extraction` agent, named by slug. Everything the
 * model is not trusted with is decided here: citations are mapped from the rendered labels to item
 * ids (a fact with none that resolves is dropped), criticality is set by kind, fact ids are
 * assigned in transcript order, and supersession is applied within the encounter and against the
 * earlier encounters' ledgers. A rebuild happens only when the input digest changes.
 */
@Injectable()
export class FactLedgerService {
  private readonly logger = new Logger(FactLedgerService.name);

  constructor(
    private readonly contextItemRepository: ContextItemRepository,
    private readonly agentResolver: AgentResolverService,
    private readonly agentInvocation: AgentInvocationService,
    @Inject(ITranscriptRecordServiceToken) private readonly transcriptRecord: ITranscriptRecordService,
    @Optional() private readonly secretsService?: SecretsService,
    @Optional() @Inject(IAiActivityRunServiceToken) private readonly activityRuns?: IAiActivityRunService,
    @Optional() @Inject(EffectiveSettingsService) private readonly effectiveSettings?: EffectiveSettingsService,
    // When the encounter ended — an uploaded-audio transcript created after it is the recap's
    // "Since then". Absent ⇒ no transcript is treated as late.
    @Optional() @Inject(ConsultationEncounterRepository) private readonly encounterRepository?: ConsultationEncounterRepository,
    // TASK-1050 — the resolved `item_excluded` holds: a WITHHELD item, or a BLOCKED one its hold
    // excluded, is never ledgered (nor recapped). The composer excludes the same items from the
    // digest it expects, so the two stay in agreement. Unwired ⇒ only WITHHELD items are skipped.
    @Optional() @Inject(GuardrailNoticeRepository) private readonly guardrailNotices?: Pick<GuardrailNoticeRepository, 'findAll'>,
  ) {}

  /** The digest the encounter's ledger would be built from now; `null` when there is nothing to ledger. */
  async computeEncounterDigest(consultationId: string, encounterSeq: number): Promise<string | null> {
    return (await this.readEncounterInput(consultationId, encounterSeq)).inputDigest;
  }

  /**
   * Encounters that already have a ledger whose digest no longer matches their input — what a
   * segment edit or a late uploaded-audio transcript makes stale.
   */
  async staleLedgerEncounters(consultationId: string): Promise<Array<{ encounterSeq: number; inputDigest: string }>> {
    const keep = await guardrailKeepFilter(this.guardrailNotices, null, consultationId);
    const segments = (await this.contextItemRepository.findSegments(consultationId)).filter(keep);
    const attachments = (await this.attachmentTranscripts(consultationId)).filter(keep);
    const seqs = new Set<number>();
    for (const item of [...segments, ...attachments]) if (typeof item.encounterSeq === 'number') seqs.add(item.encounterSeq);

    const stale: Array<{ encounterSeq: number; inputDigest: string }> = [];
    for (const encounterSeq of [...seqs].sort((a, b) => a - b)) {
      const ledger = await this.contextItemRepository.findEncounterArtifact(consultationId, ContextItemType.FACT_LEDGER, encounterSeq);
      if (!ledger) continue;
      const inputDigest = digestOf(
        segments.filter((s) => s.encounterSeq === encounterSeq),
        attachments.filter((a) => a.encounterSeq === encounterSeq),
      );
      if (inputDigest && storedDigest(ledger) !== inputDigest) stale.push({ encounterSeq, inputDigest });
    }
    return stale;
  }

  /**
   * `extractorAgentSlug` — TASK-1177: the agent the fact-ledger policy names (the governing workflow's
   * `factLedger.extractorAgentSlug`); absent ⇒ the built-in `fact-ledger-extraction`.
   */
  async buildForEncounter(input: {
    tenantId: string;
    consultationId: string;
    encounterSeq: number;
    extractorAgentSlug?: string | null;
  }): Promise<FactLedgerBuildResult> {
    const { tenantId, consultationId, encounterSeq } = input;
    const encounter = await this.readEncounterInput(consultationId, encounterSeq);
    if (!encounter.inputDigest) return { status: 'skipped', reason: 'empty', inputDigest: null };
    const inputDigest = encounter.inputDigest;

    const existing = await this.contextItemRepository.findEncounterArtifact(consultationId, ContextItemType.FACT_LEDGER, encounterSeq);
    if (existing && storedDigest(existing) === inputDigest) return { status: 'skipped', reason: 'unchanged', inputDigest };

    const decrypt = contextItemDecryptor(this.contextItemRepository, this.secretsService);
    const lines = await this.renderLines(encounter, decrypt);
    const chunks = chunkLines(lines, await this.chunkInputTokens(tenantId));

    const runKeyOf = (callIndex: number): string => `${RUN_PRODUCER}:${consultationId}:e${encounterSeq}-${inputDigest.slice(7, 23)}:${callIndex}`;
    const agent = await this.resolveExtractor({
      tenantId,
      consultationId,
      encounterSeq,
      agentSlug: input.extractorAgentSlug?.trim() || FACT_LEDGER_AGENT_SLUG,
      runKey: runKeyOf(0),
    });
    const runBase = {
      tenantId,
      consultationId,
      encounterSeq,
      activityKind: AiActivityKind.FACT_LEDGER,
      agentId: agent.agentId,
      agentSlug: agent.slug,
      agentVersion: agent.versionNumber,
      callCount: chunks.length,
    };

    const outcomes: CallOutcome[] = [];
    for (const [callIndex, chunk] of chunks.entries()) {
      const startedAt = new Date();
      try {
        // TASK-1050 — the guardrail attribution: the consultation, the items this chunk renders (the
        // `input` region) at their rendered version, and the run key the call's run is recorded under.
        // The FACT_LEDGER item the output becomes is written only after every chunk, so none is named.
        const message = chunk.map(renderLine).join('\n');
        const invoke = (text: string) =>
          this.agentInvocation.invokeText(agent, tenantId, { message: text }, 'blocking', {
            attribution: {
              consultationId,
              regionItems: { input: chunkItemRefs(chunk) },
              correlation: { runKey: runKeyOf(callIndex) },
              // TASK-1078 — the ledger is an internal extraction: its outbound classifier warnings are
              // recorded, not noticed; the note built from it is screened (and warns) on its own.
              responseUse: 'extraction',
            },
          });
        let result = await invoke(message);
        let parsed = readModelOutput(result.text);
        if (!parsed) {
          // TASK-1094 B2 — nothing salvageable: ONE repair call, then a terminal output failure.
          this.logger.warn({ message: 'Fact-ledger extractor output invalid — one repair call', consultationId, encounterSeq, callIndex });
          result = await invoke(`${message}\n\n${REPAIR_INSTRUCTION}`);
          parsed = readModelOutput(result.text);
        }
        if (!parsed) throw new FactLedgerOutputError('Fact-ledger extractor returned no JSON object with a facts array after one repair');
        outcomes.push({ ...parsed, result, startedAt, endedAt: new Date() });
      } catch (error) {
        const endedAt = new Date();
        await this.recordRun({
          ...runBase,
          runKey: runKeyOf(callIndex),
          callIndex,
          status: AiActivityRunStatus.ERROR,
          errorCode: error instanceof FactLedgerOutputError ? error.code : 'FACT_LEDGER_INVOCATION_FAILED',
          startedAt,
          endedAt,
          durationMs: endedAt.getTime() - startedAt.getTime(),
        });
        throw error;
      }
    }

    const { facts, droppedUncited } = mapFacts(encounterSeq, chunks, outcomes);
    const earlier = await this.earlierLedgers(consultationId, encounterSeq, decrypt);
    // TASK-1079 r14 — a dose confirmed or clarified is a medication, never a dose change.
    const reconciled = reconcileDoseChanges(facts, earlier, citedContext(chunks));
    // TASK-1079 r15 — a medication names a drug its cited lines say (not a patient answer, not an ASR
    // garble). Dropped before supersession, so a dropped fact never supersedes a real one.
    const named = withoutUnnamedMedications(reconciled, citedText(chunks), citedContext(chunks));
    const finalFacts = applySupersession(renumbered(named.facts, encounterSeq), earlier);
    const criticalCount = finalFacts.filter((fact) => fact.critical).length;

    const encounterEndedAt = await this.encounterEndedAt(consultationId, encounterSeq);
    const ledger: FactLedgerV1 = {
      schema: FACT_LEDGER_SCHEMA,
      consultationId,
      encounterSeq,
      inputDigest,
      sources: encounter.segments.map((s) => ({
        segmentId: s.id,
        versionNumber: s.currentVersionNumber,
        label: segmentLabel(s),
        ...(typeof s.t0Ms === 'number' ? { t0Ms: s.t0Ms } : {}),
      })),
      attachmentSources: encounter.attachments.map((a, index) => ({
        itemId: a.id,
        versionNumber: a.currentVersionNumber,
        label: `A${index + 1}`,
        arrivedAfterEncounterEnd: encounterEndedAt !== null && new Date(a.createdAt).getTime() > encounterEndedAt.getTime(),
      })),
      agent: { slug: agent.slug, version: agent.versionNumber },
      model: outcomes.find((o) => o.result.model)?.result.model ?? null,
      createdAt: new Date().toISOString(),
      facts: finalFacts,
      stats: {
        segmentCount: encounter.segments.length,
        attachmentCount: encounter.attachments.length,
        factCount: finalFacts.length,
        criticalCount,
        droppedUncited,
        droppedInvalid: outcomes.reduce((sum, o) => sum + o.droppedInvalid, 0),
        droppedUnnamedMedication: named.dropped,
        callCount: chunks.length,
      },
    };

    const stored = await this.transcriptRecord.upsertEncounterArtifact({
      consultationId,
      encounterSeq,
      type: 'FACT_LEDGER',
      content: JSON.stringify(ledger),
      source: 'AI',
      changedBy: LEDGER_ACTOR,
      metaData: {
        schema: FACT_LEDGER_SCHEMA,
        encounterSeq,
        inputDigest,
        factCount: finalFacts.length,
        criticalCount,
        droppedUncited,
        agentSlug: agent.slug,
        agentVersion: agent.versionNumber,
        activityRunKey: runKeyOf(0),
      },
    });

    // TASK-1050 — the ledger item is written after every extraction call answered, so it is marked from
    // the notices those calls returned (an outbound warning → WARNED).
    await this.markLedgerFromNotices(
      stored.contextItemId,
      outcomes.flatMap((outcome) => outcome.result.guardrailNotices ?? []),
    );

    const recap = await this.transcriptRecord.upsertEncounterArtifact({
      consultationId,
      encounterSeq,
      type: 'ENCOUNTER_RECAP',
      content: JSON.stringify(renderEncounterRecap(ledger)),
      source: 'SYSTEM',
      changedBy: LEDGER_ACTOR,
      metaData: {
        schema: ENCOUNTER_RECAP_SCHEMA,
        ledgerItemId: stored.contextItemId,
        ledgerVersion: stored.versionNumber,
        renderer: ENCOUNTER_RECAP_RENDERER,
      },
    });

    for (const [callIndex, outcome] of outcomes.entries()) {
      await this.recordRun({
        ...runBase,
        runKey: runKeyOf(callIndex),
        callIndex,
        status: AiActivityRunStatus.OK,
        model: outcome.result.model,
        provider: outcome.result.provider,
        startedAt: outcome.startedAt,
        endedAt: outcome.endedAt,
        durationMs: outcome.endedAt.getTime() - outcome.startedAt.getTime(),
        tokensIn: outcome.result.usage?.promptTokens ?? null,
        tokensOut: outcome.result.usage?.completionTokens ?? null,
        contextItemId: stored.contextItemId,
        outputVersionNumber: stored.versionNumber,
      });
    }

    return {
      status: 'built',
      inputDigest,
      ledgerItemId: stored.contextItemId,
      ledgerVersion: stored.versionNumber,
      recapItemId: recap.contextItemId,
      recapVersion: recap.versionNumber,
      factCount: finalFacts.length,
    };
  }

  private async readEncounterInput(consultationId: string, encounterSeq: number): Promise<EncounterInput> {
    const keep = await guardrailKeepFilter(this.guardrailNotices, null, consultationId);
    const segments = [...(await this.contextItemRepository.findSegments(consultationId, { encounterSeq }))]
      .filter(keep)
      .sort((a, b) => (a.segmentSeq ?? 0) - (b.segmentSeq ?? 0));
    const attachments = (await this.attachmentTranscripts(consultationId)).filter((item) => item.encounterSeq === encounterSeq && keep(item));
    return { segments, attachments, inputDigest: digestOf(segments, attachments) };
  }

  private async encounterEndedAt(consultationId: string, encounterSeq: number): Promise<Date | null> {
    if (!this.encounterRepository) return null;
    try {
      const endedAt = (await this.encounterRepository.findBySeq(consultationId, encounterSeq))?.endedAt;
      return endedAt ? new Date(endedAt) : null;
    } catch (error) {
      this.logger.warn({
        message: 'Encounter end unreadable — no uploaded transcript is treated as arriving after it',
        consultationId,
        encounterSeq,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** Uploaded-audio TRANSCRIPT items, oldest first (their `A<n>` labels follow this order). */
  private async attachmentTranscripts(consultationId: string): Promise<ContextItemEntity[]> {
    const transcripts = await this.contextItemRepository.findTranscripts(consultationId);
    return transcripts
      .filter((item) => (item.metaData as Record<string, unknown> | null | undefined)?.origin === ATTACHMENT_AUDIO_ORIGIN)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() || a.id.localeCompare(b.id));
  }

  private async renderLines(encounter: EncounterInput, decrypt: (entity: ContextItemEntity) => Promise<string | null>): Promise<LabelledLine[]> {
    const lines: LabelledLine[] = [];
    for (const segment of encounter.segments) {
      const text = (await decrypt(segment))?.trim();
      if (!text) continue;
      const label = `${segmentLabel(segment)} E${segment.encounterSeq} ${segment.speaker?.trim() || 'Unknown'} ${mmss(segment.t0Ms ?? 0)}`;
      lines.push({
        label,
        itemId: segment.id,
        versionNumber: segment.currentVersionNumber,
        text: oneLine(text),
        position: lines.length,
        speaker: segment.speaker ?? null,
      });
    }
    for (const [index, attachment] of encounter.attachments.entries()) {
      const text = (await decrypt(attachment))?.trim();
      if (!text) continue;
      lines.push({
        label: `A${index + 1}`,
        itemId: attachment.id,
        versionNumber: attachment.currentVersionNumber,
        text: oneLine(text),
        position: lines.length,
      });
    }
    return lines;
  }

  /**
   * TASK-1050 — mark the FACT_LEDGER item from its extraction calls' notices. The item's current marker
   * is read first (never downgraded). Best-effort: the ledger is already stored.
   */
  private async markLedgerFromNotices(contextItemId: string, notices: readonly GuardrailNotice[]): Promise<void> {
    if (notices.length === 0) return;
    try {
      const item = await this.contextItemRepository.findById(contextItemId);
      if (!item) return;
      await markGeneratedItemFromNotices({ contextItems: this.contextItemRepository }, item, notices);
    } catch (error) {
      this.logger.warn({
        message: 'Could not mark the fact ledger from its guardrail notices',
        contextItemId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Earlier encounters' ledgers, for cross-encounter supersession. Unreadable ones are skipped. */
  private async earlierLedgers(
    consultationId: string,
    encounterSeq: number,
    decrypt: (entity: ContextItemEntity) => Promise<string | null>,
  ): Promise<FactLedgerV1[]> {
    const ledgers: FactLedgerV1[] = [];
    for (let seq = 1; seq < encounterSeq; seq++) {
      const item = await this.contextItemRepository.findEncounterArtifact(consultationId, ContextItemType.FACT_LEDGER, seq);
      if (!item) continue;
      const parsed = parseStoredLedger(await decrypt(item));
      if (parsed) ledgers.push(parsed);
      else this.logger.warn({ message: 'Earlier fact ledger unreadable — supersession skips it', consultationId, encounterSeq: seq });
    }
    return ledgers;
  }

  private async chunkInputTokens(tenantId: string): Promise<number | null> {
    if (!this.effectiveSettings) return null;
    try {
      const { value } = await this.effectiveSettings.resolveEffective(FACT_LEDGER_CHUNK_INPUT_TOKENS_KEY, { tenantId });
      return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
    } catch (error) {
      this.logger.warn({
        message: 'Fact-ledger chunk budget unresolved — one call per encounter',
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** A run record must never fail the ledger it describes. */
  /**
   * TASK-1177 AC-10 — the extractor, by slug in the job's tenant. A missing / inactive / wrong-task
   * agent is a terminal {@link FactLedgerAgentUnavailableError} (recorded on an ERROR run so the
   * console's activity view shows why the encounter has no ledger); any other failure stays
   * retryable.
   */
  private async resolveExtractor(input: { tenantId: string; consultationId: string; encounterSeq: number; agentSlug: string; runKey: string }) {
    const { tenantId, consultationId, encounterSeq, agentSlug, runKey } = input;
    try {
      return await this.agentResolver.resolve({ tenantId, task: AgentTask.TEXT_GENERATION, agentSlug });
    } catch (error) {
      if (!(error instanceof NotFoundException) && !(error instanceof BadRequestException)) throw error;
      const at = new Date();
      await this.recordRun({
        tenantId,
        consultationId,
        encounterSeq,
        runKey,
        activityKind: AiActivityKind.FACT_LEDGER,
        status: AiActivityRunStatus.ERROR,
        agentSlug,
        errorCode: FACT_LEDGER_AGENT_UNAVAILABLE,
        callIndex: 0,
        startedAt: at,
        endedAt: at,
        durationMs: 0,
      });
      throw new FactLedgerAgentUnavailableError(`Fact-ledger extractor agent '${agentSlug}' is not available in this tenant: ${error.message}`);
    }
  }

  private async recordRun(input: AiActivityRunInput): Promise<void> {
    if (!this.activityRuns) return;
    try {
      await this.activityRuns.record(input);
    } catch (error) {
      this.logger.warn({
        message: 'Fact-ledger run record failed',
        consultationId: input.consultationId,
        encounterSeq: input.encounterSeq,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

// ----------------------------------------------------------------------------------------------
// Pure helpers
// ----------------------------------------------------------------------------------------------

function digestOf(segments: ReadonlyArray<ContextItemEntity>, attachments: ReadonlyArray<ContextItemEntity>): string | null {
  if (segments.length === 0 && attachments.length === 0) return null;
  return computeInputDigest(
    segments.map((s) => ({ id: s.id, versionNumber: s.currentVersionNumber })),
    attachments.map((a) => ({ id: a.id, versionNumber: a.currentVersionNumber })),
  );
}

function storedDigest(item: ContextItemEntity): string | null {
  const digest = (item.metaData as Record<string, unknown> | null | undefined)?.inputDigest;
  return typeof digest === 'string' ? digest : null;
}

function segmentLabel(segment: ContextItemEntity): string {
  return `S${segment.segmentSeq}`;
}

function mmss(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ');
}

/** The distinct items a chunk renders, in render order, at the version rendered. */
function chunkItemRefs(chunk: readonly LabelledLine[]): Array<{ itemId: string; itemVersion: number }> {
  const seen = new Set<string>();
  const refs: Array<{ itemId: string; itemVersion: number }> = [];
  for (const line of chunk) {
    if (seen.has(line.itemId)) continue;
    seen.add(line.itemId);
    refs.push({ itemId: line.itemId, itemVersion: line.versionNumber });
  }
  return refs;
}

/** Lines before each cited line that still count as its context ("let us increase it" / "so 1000 mg"). */
const CONTEXT_LINES_BEFORE = 2;

/**
 * TASK-1079 r14 — a fact's transcript context: the text of every line it cites and of the
 * {@link CONTEXT_LINES_BEFORE} lines before each, in transcript order.
 */
function citedContext(chunks: ReadonlyArray<ReadonlyArray<LabelledLine>>): (fact: Pick<LedgerFact, 'citations'>) => string {
  const lines = chunks.flat();
  const indexOf = new Map<string, number>();
  lines.forEach((line, index) => {
    if (!indexOf.has(line.itemId)) indexOf.set(line.itemId, index);
  });
  return (fact) => {
    const shown = new Set<number>();
    for (const id of fact.citations) {
      const index = indexOf.get(id);
      if (index === undefined) continue;
      for (let at = Math.max(0, index - CONTEXT_LINES_BEFORE); at <= index; at++) shown.add(at);
    }
    return [...shown]
      .sort((a, b) => a - b)
      .map((index) => lines[index]!.text)
      .join('\n');
  };
}

/** TASK-1079 r15 — the text of exactly the lines a fact cites, in transcript order. */
function citedText(chunks: ReadonlyArray<ReadonlyArray<LabelledLine>>): (fact: Pick<LedgerFact, 'citations'>) => string {
  const textOf = new Map<string, string>();
  for (const line of chunks.flat()) if (!textOf.has(line.itemId)) textOf.set(line.itemId, line.text);
  return (fact) => fact.citations.flatMap((id) => (textOf.has(id) ? [textOf.get(id)!] : [])).join('\n');
}

/** Fact ids re-assigned in order after a drop, so they stay `E<n>-F1…F<count>` with no gap. */
function renumbered(facts: ReadonlyArray<LedgerFact>, encounterSeq: number): LedgerFact[] {
  return facts.map((fact, index) => ({ ...fact, factId: `E${encounterSeq}-F${index + 1}` }));
}

function renderLine(line: LabelledLine): string {
  return `[${line.label}] ${line.text}`;
}

/** Conservative estimate (over-counts only): `ceil(utf8Bytes / 2)`. */
function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 2);
}

/**
 * Contiguous windows of lines whose estimated size fits the budget. A line larger than the budget
 * forms its own window — a line is never split or truncated. No budget ⇒ one window.
 */
export function chunkLines<T extends { label: string; text: string }>(lines: ReadonlyArray<T>, budgetTokens: number | null): T[][] {
  if (lines.length === 0) return [];
  if (!budgetTokens) return [[...lines]];
  const chunks: T[][] = [];
  let current: T[] = [];
  let used = 0;
  for (const line of lines) {
    const cost = estimateTokens(`[${line.label}] ${line.text}\n`);
    if (current.length > 0 && used + cost > budgetTokens) {
      chunks.push(current);
      current = [];
      used = 0;
    }
    current.push(line);
    used += cost;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * The extractor's answer as facts, or `null` when no `{ facts: [...] }` object can be read from it.
 * TASK-1094 B2 — read in code before any repair call: the JSON object inside surrounding prose, and
 * a TRUNCATED answer (the token budget ran out mid-array) keeps every fact that was complete.
 */
function readModelOutput(text: string): { facts: ModelFact[]; droppedInvalid: number } | null {
  const body = stripFences(text);
  for (const candidate of [body, objectSpan(body), completeFactsPrefix(body)]) {
    if (candidate === null) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(candidate);
    } catch {
      continue;
    }
    const envelope = modelOutputEnvelopeSchema.safeParse(raw);
    if (!envelope.success) continue;
    const facts: ModelFact[] = [];
    let droppedInvalid = 0;
    for (const fact of envelope.data.facts) {
      const parsed = modelFactSchema.safeParse(normaliseDrift(fact));
      if (parsed.success) facts.push(parsed.data);
      else droppedInvalid++;
    }
    return { facts, droppedInvalid };
  }
  return null;
}

/** The text from its first `{` to its last `}` — a JSON object a model wrapped in prose. */
function objectSpan(text: string): string | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  return start >= 0 && end > start ? text.slice(start, end + 1) : null;
}

/**
 * A truncated `{ "facts": [ {...}, {...}, {"key": "x", "sta` as `{ "facts": [ <the complete
 * elements> ] }`: the array is scanned (strings and nesting respected) and cut after its last
 * complete element. `null` when there is no facts array or no complete element in it.
 */
function completeFactsPrefix(text: string): string | null {
  const key = /"facts"\s*:\s*\[/.exec(text);
  if (!key) return null;
  const open = key.index + key[0].length;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let lastEnd = -1;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      if (depth === 0) break; // the array closed: the answer was not truncated
      depth--;
      if (depth === 0) lastEnd = i + 1;
    }
  }
  return lastEnd > 0 ? `{"facts":[${text.slice(open, lastEnd)}]}` : null;
}

/**
 * The two shape drifts a small model shows even under the instruction, repaired only where the
 * reading is unambiguous: a singular `citation` string (with no `citations`) is the one citation,
 * and a `numbers` entry given as a string becomes `{ value, unit }` when it is a number followed by
 * one unit token, else `{ value: <the string> }`. Nothing is invented — a missing `kind` stays missing.
 */
function normaliseDrift(candidate: unknown): unknown {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return candidate;
  const fact = { ...(candidate as Record<string, unknown>) };
  if (fact.citations === undefined && typeof fact.citation === 'string') fact.citations = [fact.citation];
  if (Array.isArray(fact.numbers)) {
    fact.numbers = fact.numbers.flatMap((entry) => (typeof entry === 'string' ? numberFromString(entry) : [entry]));
  }
  return fact;
}

const NUMBER_WITH_UNIT = /^(-?\d+(?:\.\d+)?)\s*([a-zA-Z%°µ]\S*)?$/;

function numberFromString(raw: string): Array<{ value: string; unit?: string }> {
  const text = raw.trim();
  if (!text) return [];
  const match = NUMBER_WITH_UNIT.exec(text);
  if (!match) return [{ value: text }];
  return [match[2] ? { value: match[1], unit: match[2] } : { value: match[1] }];
}

function stripFences(text: string): string {
  const fenced = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i.exec(text);
  return fenced ? fenced[1] : text.trim();
}

const CITED_LABEL = /\b([SA]\d+)\b/g;

/** A rendered transcript label, as the model sometimes copies it whole: `S12 E1 Doctor 03:41`. */
const RENDERED_LABEL = /^([SA]\d+)\s+E\d+\b/;

/**
 * The labels one citation names. A copied rendered label (bracketed or not) names only its leading
 * `S<n>` — the speaker and time after it are never read as labels; anything else is scanned for
 * every `S<n>` / `A<n>` token, so `S12, S13` names both.
 */
function citedLabels(citation: string): string[] {
  const text = citation.toUpperCase().replace(/[[\]]/g, ' ').trim();
  const rendered = RENDERED_LABEL.exec(text);
  if (rendered) return [rendered[1]];
  return [...text.matchAll(CITED_LABEL)].map((match) => match[1]);
}

/**
 * Map each fact's cited labels to the items of the call that saw them, drop facts with no
 * resolvable citation, order by transcript position (the line a fact last cites), and assign ids.
 */
function mapFacts(
  encounterSeq: number,
  chunks: ReadonlyArray<ReadonlyArray<LabelledLine>>,
  outcomes: ReadonlyArray<CallOutcome>,
): { facts: LedgerFact[]; droppedUncited: number } {
  const resolved: Array<{ fact: Omit<LedgerFact, 'factId'>; position: number; order: number }> = [];
  let droppedUncited = 0;
  let order = 0;
  for (const [callIndex, outcome] of outcomes.entries()) {
    const byLabel = new Map<string, LabelledLine>();
    for (const line of chunks[callIndex]) byLabel.set(line.label.split(' ')[0], line);
    for (const fact of outcome.facts) {
      const cited: LabelledLine[] = [];
      for (const citation of fact.citations) {
        for (const label of citedLabels(citation)) {
          const line = byLabel.get(label);
          if (line && !cited.includes(line)) cited.push(line);
        }
      }
      if (cited.length === 0) {
        droppedUncited++;
        continue;
      }
      // The model's key prefix and kind drift apart, its keys lose their term, and it leaves the
      // numbers of a dose or reading empty: reconcile them here, from the fact's own words.
      const kind = normaliseFactKind(fact.key, fact.kind);
      const numbers = fact.numbers && fact.numbers.length > 0 ? fact.numbers : numbersFromStatement(kind, fact.statement);
      resolved.push({
        fact: {
          key: normaliseFactKey(fact.key, kind, fact.statement),
          kind,
          statement: fact.statement,
          critical: isCriticalFact(kind, fact.statement),
          numbers,
          aliases: fact.aliases ?? [],
          citations: cited.map((line) => line.itemId),
          ...(fact.sectionHint ? { sectionHint: fact.sectionHint } : {}),
        },
        position: Math.max(...cited.map((line) => line.position)),
        order: order++,
      });
    }
  }
  // TASK-1092 w6c (F7) — a reading the clinician states that the extractor left out is recorded by code.
  for (const added of statedVitalFacts(
    chunks.flat(),
    resolved.map((entry) => entry.fact),
  )) {
    resolved.push({ fact: added.fact, position: added.position, order: order++ });
  }
  resolved.sort((a, b) => a.position - b.position || a.order - b.order);
  return {
    facts: resolved.map((entry, index) => ({ factId: `E${encounterSeq}-F${index + 1}`, ...entry.fact })),
    droppedUncited,
  };
}
