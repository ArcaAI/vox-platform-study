import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, Optional, ServiceUnavailableException, UnprocessableEntityException } from '@nestjs/common';
import {
  AiModelRepository,
  AiTaskKind,
  ConsultationEncounterRepository,
  ConsultationRepository,
  ContextItemRepository,
  ContextItemType,
  ContextItemVersionRepository,
  GuardrailNoticeRepository,
  ModelTaskType,
  SYSTEM_TENANT_ID,
  generateId,
  type AiModelEntity,
  type ContextItemEntity,
} from '@arcaai/domains';
import { ExpectedNoteTemplateService } from './expected-note-template.service';
import { FactLedgerPolicyService } from '../fact-ledger/fact-ledger-policy';
import { composeMessages, type SystemGovernance } from '@arcaai/workflow-contract';
import { stripCarriedCitations } from '../harness/prior-visit-summary';
import { IGovernedPromptRegistry, type GovernedPieceInput } from '../../governed-prompt/IGovernedPromptRegistry';
import { governedSystemWire, type SystemGovernanceWire } from '../../text-request/system-governance';
import { SecretsService } from '../../baseServices/_meta/secrets';
import { IRedisCacheService } from '../../baseServices/redis';
import { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import { IDocumentTemplateService } from '../../document-template/IDocumentTemplateService';
import { HarnessPolicyService } from '../../harness-policy/harness-policy.service';
import { declaredContextLengthOf } from '../../ai-model/serving-profile.util';
import {
  NOTE_BUDGET_MAX_CALL_OUTPUT_TOKENS_KEY,
  NOTE_BUDGET_MAX_SECTION_GROUPS_KEY,
  NOTE_BUDGET_OUTPUT_OVERHEAD_TOKENS_KEY,
  NOTE_BUDGET_OUTPUT_TOKENS_PER_SECTION_KEY,
  NOTE_BUDGET_SAFETY_TOKENS_KEY,
  NOTE_BUDGET_SINGLE_PASS_RATIO_KEY,
  NOTE_COMPOSITION_DEFAULTS,
  NOTE_COVERAGE_REPAIR_PASSES_KEY,
  NOTE_LATERALITY_FLAGS_KEY,
  NOTE_LEDGER_WAIT_SECONDS_KEY,
  NOTE_PARALLEL_ENABLED_KEY,
  NOTE_PARALLEL_MAX_GROUPS_KEY,
  NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_KEY,
  NOTE_VITAL_LIMITS_KEY,
  NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_MAX,
  NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_MIN,
  NOTE_TOKENIZER_ALLOW_ESTIMATE_KEY,
  lateralityVocabularyProblem,
  vitalLimitsProblem,
  type NoteClinicalGuards,
  type NoteLateralityVocabulary,
  type NoteVitalLimits,
} from '../../settings-registry/descriptors/consultation-note-composition.descriptors';
import {
  LM_STUDIO_FINALIZE_KV_FRACTION_DEFAULT,
  LM_STUDIO_FINALIZE_KV_FRACTION_KEY,
  lmStudioKvBudgets,
} from '../../settings-registry/descriptors/lmstudio-serving.descriptors';
import { CLIENT_INVESTIGATIONS_KIND_KEY, CLIENT_VITALS_KIND_KEY, contextItemDecryptor } from '../context/client-clinical-context';
import {
  ContextJudgeUnavailableError,
  IContextMedicalJudgeService,
  type ContextJudgeItem,
} from '../../guardrail-context-judge/IContextMedicalJudgeService';
import { isGuardrailExcludedItem, loadGuardrailExcludedItemIds } from '../../guardrail-notice/guardrail-item-exclusion';
import { computeInputDigest, parseStoredLedger, type FactLedgerV1, type LedgerFact } from '../fact-ledger/fact-ledger.schema';
import { normaliseFactKind } from '../fact-ledger/fact-ledger-normalise';
import { FactLedgerJobProbeToken, type FactLedgerJobProbe } from '../fact-ledger/fact-ledger-job-probe';
import { HARNESS_DRAFT_SUBTYPE } from '../harness/harness-draft.constants';
import { CUT_OFF_NOTE, cutOffLineId } from './cut-off-line';
import { noteSections, renderDraftSections, splitDraft } from './draft-split';
import {
  attachmentTranscriptLabel,
  oneLine,
  renderLabelledLine,
  renderLedgerFact,
  renderSegmentLine,
  resultLabel,
  segmentLabel,
} from './labelled-transcript.renderer';
import { groupAllergies, groupMedicationLines, isMeasuredVital, type MedicationLine, type SubstanceGroup } from './medication-currency';
import { allergyLineIsClear, hasEvidence, medicationLineIsClear, type FactLineEvidence } from './fact-line-clarity';
import { resolveClinicalGuards } from './resolve-clinical-guards';
import { datedRecordsOf, drugVocabulary, stoppedMedicationRegister, type StoppedMedication } from './medication-status';
import {
  clinicValuesWithout,
  contradictingReadings,
  readingsStatedIn,
  visitReadings,
  withSupersedingReadings,
  type StatedReading,
} from './stated-vitals';
import { formatElapsed } from './elapsed-minutes';
import {
  HISTORY_LABEL_PREFIX,
  PRE_SUMMARY_HISTORY_LABEL,
  TODAY_BLOCK_KEY,
  TODAY_BLOCK_LABEL,
  clinicReadingTexts,
  collapseRepeatedSegments,
  dedupeHistoryTexts,
  renderTodayVitals,
  withoutClinicReadingLines,
  withoutRecordedFactsSection,
} from './prompt-hygiene';
import {
  planNoteBudget,
  planSectionGroups,
  type BudgetPlan,
  type NoteBudgetSettings,
  type NoteDirectiveKind,
  type NoteParallelSettings,
  type PlannerPriorEncounter,
} from './note-budget-planner';
import {
  NOTE_INPUT_EXCEEDS_CONTEXT,
  NOTE_PLAN_EXCLUDED_ITEM_TYPES,
  NOTE_PLAN_REDIS_PREFIX,
  NOTE_PLAN_SCHEMA,
  NOTE_PLAN_TTL_SECONDS,
  SAFETY_CHECK_UNAVAILABLE,
  notePlanEnvelopeSchema,
  type NoteBlock,
  type NoteBlockItem,
  type NoteBlockRole,
  type NoteCriticalFact,
  type NoteEncounterSource,
  type NoteHeading,
  type NotePlanMode,
  type NotePlanModel,
  type NotePlanEnvelope,
  type NotePlanV1,
  type NotePreservedSection,
  type NoteSourceId,
} from './note-plan.types';
import { NoteTokenCounterToken, estimateTokens, type NoteTokenCounter, type TokenCountResult } from './text-token-count.client';

/**
 * The note input composer: decides what the summarizer sees across a whole multi-encounter
 * consultation, in what order, and how the budget is spent — so no clinical statement is lost to a
 * cut. It reads only the record model, and it is the ONE implementation both the harness and the
 * Prompt Inspector go through.
 *
 * Inputs, in their fixed block order (stable prefix first, for KV-cache reuse across calls):
 *   HISTORY — the pre-summary of earlier case notes and the other earlier-visit background, each
 *   labelled `History (not this consultation) — …`, with every passage that repeats one already
 *   given (and any restatement of the dated clinic vitals line) carried once → every encounter
 *   before the last (verbatim, or its fact ledger + the segments the ledger cites) → results →
 *   uploaded audio transcripts → the last encounter, always verbatim → the latest note split into
 *   the clinician's edited sections and the AI's untouched draft → TODAY, last, beside the
 *   directive: the consultation's current allergies, medications and dose changes from its fact
 *   ledgers and the vitals its transcript states, each cited — the one place those are restated.
 *   The clinician's sections are always carried; the AI draft only while warm start
 *   (`HarnessPolicy.warmStartEnabled`) is not off — a withheld AI draft shows as
 *   `sources.draft.aiSections` with no `draft_ai` block. A run of transcript lines that repeats an
 *   earlier run of its encounter word for word (an ingest duplicate) is carried once.
 *
 * Never an input: the encounter recap (display-only) and the live SOAP snapshot (retired as a
 * source). Every transcript line carries its label (`[S12 E1 Doctor 03:10]`), results `[R1]`, audio
 * `[A1]`, and the plan's `coverage` lists every active critical fact the note must state.
 *
 * `composeFromSnapshot` is the DB-free half (the golden-set runner composes from fixtures with it);
 * `NoteInputComposerService` gathers the snapshot from the database, plans, and caches the plan for
 * the harness under `note-plan:{planId}`.
 */

// ------------------------------------------------------------------------------------------------
// Snapshot — everything a plan is composed from, already read and decrypted
// ------------------------------------------------------------------------------------------------

export interface NoteSnapshotSegment {
  id: string;
  versionNumber: number;
  segmentSeq: number;
  speaker: string | null;
  t0Ms: number | null;
  text: string;
}

export interface NoteSnapshotEncounter {
  seq: number;
  visitType: string | null;
  /** Latest versions, in `segmentSeq` order. */
  segments: NoteSnapshotSegment[];
  /** The encounter's fact ledger, only when CURRENT (its input digest matches the segments now). */
  ledger: { itemId: string; versionNumber: number; ledger: FactLedgerV1 } | null;
  /** TASK-1073 — when the encounter started (ISO), from its encounter row; absent ⇒ no time is named. */
  startedAt?: string | null;
}

export interface NoteSnapshotText {
  itemId: string;
  versionNumber: number;
  text: string;
}

/**
 * One cited `R<n>` result. `clinicianNote` marks the clinician's own case / work note; its `encounterSeq`
 * is the encounter it was written in (TASK-1092 w6c — the current encounter's notes ride the Today block).
 */
export type NoteSnapshotResult = NoteSnapshotText & { clinicVitals?: boolean; encounterSeq?: number | null; clinicianNote?: boolean };

/**
 * TASK-1092 w6c (R20-8) — the encounter metadata the template's metadata sections use (SOURCE: encounter
 * metadata only). Each field is stated only when the consultation carries it; none is ever constructed.
 */
export interface NoteIdentity {
  /** The hospital registration / visit number the client supplied at open. */
  patientRegNo?: string | null;
  /**
   * The HOPE user the consultation is attributed to. TASK-1094 D4 (owner decision): never written as the
   * note's preparer or signatory — that is {@link consultantName}.
   */
  clinicianName?: string | null;
  /**
   * TASK-1094 D4 — the consultant name the CLIENT (ALaaS) sent for this encounter at open. The only name
   * the note's "Prepared by" uses; absent ⇒ no preparer is stated.
   */
  consultantName?: string | null;
}

export interface NoteSourceSnapshot {
  consultationId: string;
  tenantId: string;
  model: NotePlanModel;
  headings: NoteHeading[];
  encounters: NoteSnapshotEncounter[];
  /** The pre-segment TRANSCRIPT items — read only when the consultation has no segment items. */
  legacyTranscripts: NoteSnapshotText[];
  preSummary: NoteSnapshotText | null;
  /** Earlier-visit history (prior visit summary, client-stated visits, same-day prequel): uncited background. */
  background: Array<{ key: string; label: string; text: string }>;
  /**
   * Cited `R<n>` sources: lab/exam documents and the clinician's own notes and readings, oldest first.
   * `clinicVitals` marks the clinic's typed vitals set, which the readings the latest encounter
   * states supersede for that encounter. `encounterSeq` is the encounter whose `open` stored that
   * set (TASK-1079 r9 D5): a reading spoken in an EARLIER encounter is older and never supersedes it.
   */
  results: NoteSnapshotResult[];
  /** Uploaded-audio transcripts (`A<n>`), oldest first, with the encounter they were attached in. */
  attachmentTranscripts: Array<NoteSnapshotText & { encounterSeq: number | null }>;
  /** The latest note and its latest AI version, for the clinician / AI split. */
  draft: { itemId: string; versionNumber: number; latestText: string; aiText: string | null } | null;
  /**
   * The consultation day (`YYYY-MM-DD`, UTC) — the latest encounter's start. A results block whose
   * every line is dated before it is labelled as history. Absent ⇒ never relabelled.
   */
  consultationDay?: string | null;
  /** TASK-1119 AC-11 — the NER's medication spans, when the caller read them. Absent: no line is marked unclear. */
  medicationSpans?: readonly string[];
  /** `consultation.note.clinicalGuards`, as resolved for this tenant. Absent: no drug is read as stopped, and the harness's guards remove nothing. */
  clinicalGuards?: NoteClinicalGuards | null;
  /** TASK-1092 w6c (R20-8) — the encounter metadata (registration number, clinician); absent ⇒ none supplied. */
  identity?: NoteIdentity | null;
  /**
   * TASK-1177 — the fact ledger is OFF for this consultation: coverage is not checked (`ledger:
   * 'disabled'`), even where an earlier encounter carries a ledger built on demand to fit the window.
   */
  ledgerOff?: boolean;
}

export interface NoteCompositionSettings extends NoteBudgetSettings {
  repairPasses: number;
}

export interface ComposeFromSnapshotOptions {
  mode: NotePlanMode;
  /** Required for `section_regen`; ignored for `final`. */
  sectionKeys?: readonly string[];
  system: string;
  settings: NoteCompositionSettings;
  counter: (texts: readonly string[]) => Promise<TokenCountResult>;
  /** TASK-1124 — the side check's words; absent or null leaves the check off. */
  lateralityVocabulary?: NoteLateralityVocabulary | null;
  /** TASK-1154 — the readings no person can have; absent or null leaves the check off. */
  vitalLimits?: NoteVitalLimits | null;
  planId: string;
  /** Carry the previous AI draft (`draft_ai`); absent ⇒ carried. The clinician's sections always are. */
  carryAiDraft?: boolean;
  /**
   * TASK-1047 FC-4 — the verified `system_governance` for `system`, stamped on every planned call
   * (the harness sends `system` on each); `null`/absent ⇒ no call carries one.
   */
  systemGovernance?: SystemGovernanceWire | null;
}

// ------------------------------------------------------------------------------------------------
// Errors — each carries a stable code the gateway maps to a refusal
// ------------------------------------------------------------------------------------------------

export class NoteInputExceedsContextError extends Error {
  readonly code = NOTE_INPUT_EXCEEDS_CONTEXT;
  constructor(
    message: string,
    readonly contextWindow: number,
    readonly requiredTokens: number,
  ) {
    super(message);
    this.name = 'NoteInputExceedsContextError';
  }
}

export class NoteModelUnavailableError extends Error {
  constructor(
    readonly code: 'NOTE_MODEL_UNRESOLVED' | 'NOTE_MODEL_CONTEXT_UNDECLARED',
    message: string,
  ) {
    super(message);
    this.name = 'NoteModelUnavailableError';
  }
}

export class NoteTemplateUnresolvedError extends Error {
  readonly code = 'NOTE_TEMPLATE_UNRESOLVED';
  constructor(message: string) {
    super(message);
    this.name = 'NoteTemplateUnresolvedError';
  }
}

export class NoteCompositionRequestError extends Error {
  constructor(
    readonly code: 'NOTE_SECTION_REGEN_NO_DRAFT' | 'NOTE_SECTION_UNKNOWN',
    message: string,
  ) {
    super(message);
    this.name = 'NoteCompositionRequestError';
  }
}

// ------------------------------------------------------------------------------------------------
// Pure composition
// ------------------------------------------------------------------------------------------------

/** A block before counting: its content is `lines.join('\n')`. */
interface BlockDraft {
  key: string;
  role: NoteBlockRole;
  label: string;
  lines: string[];
  /** TASK-1050 — the context items (at their composed version) the lines come from. */
  items?: NoteBlockItem[];
}

function ref(itemId: string, versionNumber: number): NoteBlockItem {
  return { itemId, itemVersion: versionNumber };
}

interface EncounterModel {
  seq: number;
  visitType: string;
  segmentCount: number;
  verbatim: BlockDraft | null;
  reduced: { cited: BlockDraft | null; ledger: BlockDraft; itemId: string; versionNumber: number } | null;
  /** Uploaded-audio items this encounter's ledger covers (dropped from the audio block when reduced). */
  coveredAttachmentIds: Set<string>;
}

interface InputModel {
  head: BlockDraft[];
  priors: EncounterModel[];
  last: EncounterModel | null;
  /** Encounters with no speech at all — listed in `sources`, never a block. */
  silent: EncounterModel[];
  results: BlockDraft | null;
  /** The consultation's own authoritative facts, placed last (beside the directive); `null` when there are none. */
  today: BlockDraft | null;
  attachments: { label: string; lines: Array<{ itemId: string; versionNumber: number; line: string }> };
  drafts: BlockDraft[];
  sourceIds: Record<string, NoteSourceId>;
  /** `null` when any spoken encounter has no current ledger — coverage cannot be checked. */
  criticalFacts: NoteCriticalFact[] | null;
  /** TASK-1073 — the Today block states at least one allergy. */
  statesAllergy: boolean;
  /** TASK-1074 item 1 — the previous encounter's plan, beside the Today block; `null` when there is none. */
  previousPlan: BlockDraft | null;
  /** TASK-1074 item 5 — the first date the history blocks carry (`''` when none), or `null` when there is no history block. */
  historyDate: string | null;
}

// A date, or the date of a timestamp: `2026-11-02T09:10:00+05:30`.
const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})(?!\d)/g;
const STATES_A_DATE = /\b\d{4}-\d{2}-\d{2}(?!\d)/;
const DAY_MS = 86_400_000;

/**
 * True when every result line carries an ISO date and each line's latest date is more than a day
 * before the consultation day (one day of slack: the day is the encounter's UTC start, a reading's
 * date is the clinic's local one). An undated line may be today's, so it keeps the block current.
 */
function resultLinesAllBefore(lines: readonly string[], consultationDay: string | null | undefined): boolean {
  const day = consultationDay ? Date.parse(`${consultationDay}T00:00:00Z`) : Number.NaN;
  if (Number.isNaN(day) || lines.length === 0) return false;
  return lines.every((line) => {
    const dates = [...line.matchAll(ISO_DATE)].map((m) => Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`)).filter((t) => !Number.isNaN(t));
    return dates.length > 0 && Math.max(...dates) < day - DAY_MS;
  });
}

const ATTACHMENT_BLOCK = { key: 'attachment_audio', label: 'Uploaded audio transcripts' } as const;

function visitTypeOf(raw: string | null | undefined): string {
  return raw?.trim() || 'unknown';
}

/** Facts later facts supersede: `oldFactId → newFactId`, across every ledger. */
function supersessionMap(ledgers: readonly FactLedgerV1[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const ledger of ledgers) {
    for (const fact of ledger.facts) {
      for (const old of fact.supersedes ?? []) map.set(old, fact.factId);
      if (fact.supersededBy) map.set(fact.factId, fact.supersededBy);
    }
  }
  return map;
}

function anchorsOf(fact: LedgerFact): string[] {
  const term = (fact.key.includes(':') ? fact.key.slice(fact.key.indexOf(':') + 1) : fact.key).replace(/[_-]+/g, ' ').trim();
  const anchors: string[] = [];
  const seen = new Set<string>();
  for (const candidate of [term, ...fact.aliases]) {
    const anchor = candidate.trim();
    if (!anchor || seen.has(anchor.toLowerCase())) continue;
    seen.add(anchor.toLowerCase());
    anchors.push(anchor);
  }
  return anchors;
}

/** Earlier-visit background keys: history, labelled and de-duplicated with the pre-summary. */
const HISTORY_BACKGROUND_KEYS: ReadonlySet<string> = new Set(['prior_visit_summary', 'previous_visits', 'same_day_prequel']);

const TODAY_FACT_KINDS: ReadonlySet<string> = new Set(['allergy', 'medication', 'dose_change', 'vital']);

interface TodayFact {
  fact: LedgerFact;
  ledgerItemId: string;
  ledgerVersion: number;
  encounterSeq: number;
  /** `segmentSeq` of the first transcript line the fact cites. */
  position: number;
}

/**
 * One Today line per drug / allergen: the current statement, then any undosed remark about the drug
 * as "note: …", then any earlier statement of it as "previously: …", each cited (`medication-currency`).
 */
function renderTodayGroup(
  group: SubstanceGroup<TodayFact> | MedicationLine<TodayFact>,
  earlierLabel: string,
  labelsFor: (citations: readonly string[]) => string[],
): string {
  const labelsOf = (restatements: readonly TodayFact[]) => [
    ...new Set([...restatements].reverse().flatMap((entry) => labelsFor(entry.fact.citations))),
  ];
  const stated = (restatements: readonly TodayFact[]) => {
    const labels = labelsOf(restatements);
    return `${restatements[0]!.fact.factId} ${oneLine(restatements[0]!.fact.statement)}${labels.length > 0 ? ` [${labels.join(', ')}]` : ''}`;
  };
  const head = renderLedgerFact(group.current[0]!.fact, labelsOf(group.current), null);
  const notes = 'notes' in group && group.notes.length > 0 ? ` — note: ${group.notes.map(stated).join('; ')}` : '';
  const earlier = group.earlier.length > 0 ? ` — ${earlierLabel}: ${group.earlier.map(stated).join('; ')}` : '';
  return `${head}${notes}${earlier}`;
}

/**
 * The facts the Today block restates: every current (not superseded) allergy, medication and dose
 * change of the consultation's ledgers, and a ledger vital only when it is a reading (an ECG filed
 * as a vital is not) and none of its values — in `numbers` or in its statement — is one the
 * transcript's stated readings already carry.
 */
function currentSafetyFacts(
  encounters: readonly NoteSnapshotEncounter[],
  superseded: ReadonlyMap<string, string>,
  readings: ReadonlyArray<{ text: string }>,
  cutOff: ReadonlySet<string> = new Set(),
): TodayFact[] {
  // `BP 152/94 mmHg` → 152/94, 152, 94: a ledger vital naming any of them restates a stated reading.
  const statedValues = new Set(
    readings.flatMap((reading) => (reading.text.match(/\d+(?:\.\d+)?(?:\/\d+)?/g) ?? []).flatMap((v) => [v, ...v.split('/')])),
  );
  const out: TodayFact[] = [];
  for (const encounter of encounters) {
    if (!encounter.ledger || encounter.segments.length === 0) continue;
    for (const fact of encounter.ledger.ledger.facts) {
      if (!TODAY_FACT_KINDS.has(fact.kind) || superseded.has(fact.factId) || citesOnly(fact, cutOff)) continue;
      if (fact.kind === 'vital') {
        if (!isMeasuredVital(fact)) continue;
        const values = [...fact.numbers.map((n) => n.value), ...(fact.statement.match(/\d+(?:\.\d+)?/g) ?? [])];
        if (values.some((value) => statedValues.has(value))) continue;
      }
      const positions = fact.citations.map((id) => encounter.segments.find((segment) => segment.id === id)?.segmentSeq ?? Number.MAX_SAFE_INTEGER);
      out.push({
        fact,
        ledgerItemId: encounter.ledger.itemId,
        ledgerVersion: encounter.ledger.versionNumber,
        encounterSeq: encounter.seq,
        position: Math.min(Number.MAX_SAFE_INTEGER, ...positions),
      });
    }
  }
  return out;
}

/** TASK-1077 item 5 — every line the fact cites is one of `lines` (a fact read off a cut-off line alone). */
function citesOnly(fact: Pick<LedgerFact, 'citations'>, lines: ReadonlySet<string>): boolean {
  return lines.size > 0 && fact.citations.length > 0 && fact.citations.every((id) => lines.has(id));
}

/** TASK-1077 item 5 — each encounter's last line, when Stop cut it off ({@link cutOffLineId}). */
function cutOffSegmentIds(encounters: readonly NoteSnapshotEncounter[]): Set<string> {
  const ids = new Set<string>();
  for (const encounter of encounters) {
    const id = cutOffLineId(encounter.segments.map((segment) => ({ id: segment.id, order: segment.segmentSeq, text: segment.text })));
    if (id) ids.add(id);
  }
  return ids;
}

/** TASK-1077 item 5 — the plan kinds of the current encounter the Today block restates (the follow-up). */
const TODAY_PLAN_KINDS: ReadonlySet<string> = new Set(['follow_up', 'plan']);
/**
 * BUG-068 — on a revisit, what today's conversation said beyond the safety and plan lines. Behind an
 * earlier record the model kept what the Today block states and dropped these. Prompt input only:
 * coverage still reads critical facts, so none of them raises a gap or is restored.
 */
const TODAY_REVISIT_KINDS: ReadonlySet<string> = new Set(['complaint', 'history', 'exam', 'result']);

function buildInputModel(snapshot: NoteSourceSnapshot, carryAiDraft = true): InputModel {
  const sourceIds: Record<string, NoteSourceId> = {};
  const labelOf = new Map<string, string>();

  const encounters = [...snapshot.encounters].sort((a, b) => a.seq - b.seq);
  for (const encounter of encounters) {
    for (const segment of encounter.segments) {
      const label = segmentLabel(segment.segmentSeq);
      sourceIds[label] = { id: segment.id, v: segment.versionNumber, kind: 'segment' };
      labelOf.set(segment.id, label);
    }
  }
  snapshot.results.forEach((result, index) => {
    sourceIds[resultLabel(index)] = { id: result.itemId, v: result.versionNumber, kind: 'result' };
    labelOf.set(result.itemId, resultLabel(index));
  });
  snapshot.attachmentTranscripts.forEach((attachment, index) => {
    sourceIds[attachmentTranscriptLabel(index)] = { id: attachment.itemId, v: attachment.versionNumber, kind: 'attachment_transcript' };
    labelOf.set(attachment.itemId, attachmentTranscriptLabel(index));
  });

  const ledgers = encounters.flatMap((encounter) => (encounter.ledger ? [encounter.ledger.ledger] : []));
  const superseded = supersessionMap(ledgers);
  const labelsFor = (citations: readonly string[]) => [
    ...new Set(citations.map((id) => labelOf.get(id)).filter((label): label is string => !!label)),
  ];
  const citedSegmentIds = new Set(ledgers.flatMap((ledger) => ledger.facts.flatMap((fact) => fact.citations)));

  // The visit's spoken readings (each vital from the most recent encounter that states it).
  const spokenSeqsAll = new Set(encounters.filter((encounter) => encounter.segments.length > 0).map((encounter) => encounter.seq));
  const statedReadings = visitReadings(
    encounters
      .filter((encounter) => spokenSeqsAll.has(encounter.seq))
      .map((encounter) => ({
        seq: encounter.seq,
        lines: encounter.segments.map((segment) => ({ label: `${segmentLabel(segment.segmentSeq)} E${encounter.seq}`, text: segment.text })),
      })),
  );
  const cutOff = cutOffSegmentIds(encounters);
  const todayFacts = currentSafetyFacts(encounters, superseded, statedReadings, cutOff);
  // TASK-1077 item 5 — the current encounter's follow-up and plan, so a note that leaves the follow-up
  // out can have it restored from its ledger line (e2e r6: absent from the Today block, it could not be).
  const currentEncounter = [...encounters].reverse().find((encounter) => encounter.segments.length > 0);
  const todayPlanFacts = (currentEncounter?.ledger?.ledger.facts ?? []).filter(
    (fact) => TODAY_PLAN_KINDS.has(normaliseFactKind(fact.key, fact.kind)) && !superseded.has(fact.factId) && !citesOnly(fact, cutOff),
  );
  const todayRevisitFacts = (currentEncounter?.ledger?.ledger.facts ?? []).filter(
    (fact) =>
      TODAY_REVISIT_KINDS.has(normaliseFactKind(fact.key, fact.kind)) && !fact.critical && !superseded.has(fact.factId) && !citesOnly(fact, cutOff),
  );
  const todayFactIds = new Set([...todayFacts.map((entry) => entry.fact.factId), ...todayPlanFacts.map((fact) => fact.factId)]);

  const roleOf = encounterRoles(encounters);
  const encounterModels: EncounterModel[] = encounters.map((encounter) => {
    const visitType = visitTypeOf(encounter.visitType);
    const role = roleOf.get(encounter.seq);
    const lines = encounter.segments.map((segment) =>
      renderSegmentLine({
        segmentSeq: segment.segmentSeq,
        encounterSeq: encounter.seq,
        speaker: segment.speaker,
        t0Ms: segment.t0Ms,
        text: cutOff.has(segment.id) ? `${segment.text.trimEnd()} ${CUT_OFF_NOTE}` : segment.text,
      }),
    );
    const collapsed = collapseRepeatedSegments(encounter.segments, encounter.seq, (index) => citedSegmentIds.has(encounter.segments[index].id));
    const verbatimLines = encounter.segments.flatMap((_, index) => [
      ...(collapsed.markers.has(index) ? [collapsed.markers.get(index)!] : []),
      ...(collapsed.kept.has(index) ? [lines[index]] : []),
    ]);
    const verbatim: BlockDraft | null =
      lines.length > 0
        ? {
            key: `encounter_${encounter.seq}`,
            role: 'encounter_transcript',
            label: role
              ? `Encounter ${encounter.seq} transcript (${visitType}${role.time ? `, ${role.time}` : ''}) — ${role.text}`
              : `Encounter ${encounter.seq} transcript (${visitType})`,
            lines: verbatimLines,
            items: encounter.segments.filter((_, index) => collapsed.kept.has(index)).map((segment) => ref(segment.id, segment.versionNumber)),
          }
        : null;

    let reduced: EncounterModel['reduced'] = null;
    const coveredAttachmentIds = new Set<string>();
    const ledger = encounter.ledger;
    if (ledger && ledger.ledger.facts.length > 0) {
      const cited = new Set(ledger.ledger.facts.flatMap((fact) => fact.citations));
      const citedLines = encounter.segments.flatMap((segment, index) => (cited.has(segment.id) ? [lines[index]] : []));
      const citedItems = encounter.segments.filter((segment) => cited.has(segment.id)).map((segment) => ref(segment.id, segment.versionNumber));
      // A fact the Today block carries is stated there, not here as well.
      const ledgerLines = ledger.ledger.facts
        .filter((fact) => !todayFactIds.has(fact.factId))
        .map((fact) => renderLedgerFact(fact, labelsFor(fact.citations), superseded.get(fact.factId) ?? null));
      reduced = {
        cited:
          citedLines.length > 0
            ? {
                key: `encounter_${encounter.seq}`,
                role: 'encounter_transcript',
                label: role ? `Encounter ${encounter.seq} — cited segments — ${role.text}` : `Encounter ${encounter.seq} — cited segments`,
                lines: citedLines,
                items: citedItems,
              }
            : null,
        ledger: {
          key: `ledger_${encounter.seq}`,
          role: 'encounter_ledger',
          label: `Encounter ${encounter.seq} fact ledger`,
          lines: ledgerLines.length > 0 ? ledgerLines : ["(this encounter's allergies, medications and vitals are in the Today block)"],
          items: [ref(ledger.itemId, ledger.versionNumber)],
        },
        itemId: ledger.itemId,
        versionNumber: ledger.versionNumber,
      };
      for (const source of ledger.ledger.attachmentSources) {
        const attachment = snapshot.attachmentTranscripts.find((a) => a.itemId === source.itemId);
        if (attachment && attachment.versionNumber === source.versionNumber && attachment.encounterSeq === encounter.seq)
          coveredAttachmentIds.add(attachment.itemId);
      }
    }
    return { seq: encounter.seq, visitType, segmentCount: encounter.segments.length, verbatim, reduced, coveredAttachmentIds };
  });

  // D-12 — the pre-segment TRANSCRIPT only when the consultation has no segment items at all.
  const spoken = encounterModels.filter((encounter) => encounter.verbatim !== null);
  if (spoken.length === 0 && snapshot.legacyTranscripts.length > 0) {
    const text = snapshot.legacyTranscripts
      .map((item) => item.text.trim())
      .filter(Boolean)
      .join('\n\n');
    if (text) {
      const legacy: EncounterModel = {
        seq: 1,
        visitType: visitTypeOf(encounters.find((encounter) => encounter.seq === 1)?.visitType),
        segmentCount: 0,
        verbatim: {
          key: 'encounter_1',
          role: 'encounter_transcript',
          label: `Encounter 1 transcript (${visitTypeOf(encounters.find((e) => e.seq === 1)?.visitType)})`,
          lines: [text],
          items: snapshot.legacyTranscripts.filter((item) => item.text.trim()).map((item) => ref(item.itemId, item.versionNumber)),
        },
        reduced: null,
        coveredAttachmentIds: new Set(),
      };
      const others = encounterModels.filter((encounter) => encounter.seq !== 1);
      encounterModels.splice(0, encounterModels.length, legacy, ...others);
      spoken.push(legacy);
    }
  }
  const silent = encounterModels.filter((encounter) => encounter.verbatim === null);

  // HISTORY — earlier records, labelled as such, each passage carried once. The clinic vitals set
  // is carried once too: as its dated, cited result line, never again inside the history.
  const head: BlockDraft[] = [];
  const history: Array<{ key: string; label: string; text: string; items?: NoteBlockItem[] }> = [];
  const clinicReadings = clinicReadingTexts(snapshot.results.filter((result) => result.clinicVitals).map((result) => result.text));
  // TASK-1079 r10 (#3) — the pre-summary is generated WITH the clinic vitals set as an input: its
  // restatement of that set is not an earlier record (the set is carried once, as its result line).
  const preSummary = snapshot.preSummary ? withoutClinicReadingLines(snapshot.preSummary.text.trim(), clinicReadings) : '';
  if (preSummary && snapshot.preSummary)
    history.push({
      key: 'pre_summary',
      label: PRE_SUMMARY_HISTORY_LABEL,
      text: preSummary,
      items: [ref(snapshot.preSummary.itemId, snapshot.preSummary.versionNumber)],
    });
  const others: BlockDraft[] = [];
  for (const entry of snapshot.background) {
    const text = entry.text.trim();
    if (!text) continue;
    // BUG-413 — earlier-visit history is uncited (OD-1): its labels name another consultation's segments.
    if (HISTORY_BACKGROUND_KEYS.has(entry.key)) {
      const uncited = stripCarriedCitations(text).trim();
      if (uncited) history.push({ key: entry.key, label: `${HISTORY_LABEL_PREFIX}${entry.label}`, text: uncited });
    } else others.push({ key: entry.key, role: 'pre_summary', label: entry.label, lines: [text] });
  }
  const historyTexts = dedupeHistoryTexts(
    history.map((entry) => withoutRecordedFactsSection(entry.text)),
    clinicReadings,
  );
  history.forEach((entry, index) => {
    if (historyTexts[index])
      head.push({
        key: entry.key,
        role: 'pre_summary',
        label: entry.label,
        lines: [historyTexts[index]],
        ...(entry.items ? { items: entry.items } : {}),
      });
  });
  head.push(...others);

  // The clinic's typed vitals may be days or months old; a reading this visit's transcript states
  // is today's. The clinic line keeps its date and says it is superseded; the spoken readings are
  // stated once, cited, in the Today block.
  // TASK-1079 r14 — a set measured at the current encounter's start is this visit's: only a reading of
  // another value supersedes one of its vitals.
  const visitSet = visitVitalsSetIndex(snapshot, encounters);
  const resultLines = snapshot.results.flatMap((result, index) =>
    result.text.trim()
      ? [
          renderLabelledLine(
            resultLabel(index),
            result.clinicVitals
              ? withSupersedingReadings(result.text, supersedingReadings(result, statedReadings), { measuredThisVisit: index === visitSet })
              : result.text,
          ),
        ]
      : [],
  );
  const resultItems = snapshot.results.filter((result) => result.text.trim()).map((result) => ref(result.itemId, result.versionNumber));
  const resultsLabel = resultLinesAllBefore(resultLines, snapshot.consultationDay) ? `${HISTORY_LABEL_PREFIX}Results` : 'Results';
  const results: BlockDraft | null =
    resultLines.length > 0 ? { key: 'results', role: 'results', label: resultsLabel, lines: resultLines, items: resultItems } : null;

  const attachments = {
    label: ATTACHMENT_BLOCK.label,
    lines: snapshot.attachmentTranscripts.flatMap((attachment, index) =>
      attachment.text.trim()
        ? [
            {
              itemId: attachment.itemId,
              versionNumber: attachment.versionNumber,
              line: renderLabelledLine(attachmentTranscriptLabel(index), attachment.text),
            },
          ]
        : [],
    ),
  };

  const drafts: BlockDraft[] = [];
  if (snapshot.draft) {
    const split = splitDraft(snapshot.draft.latestText, snapshot.draft.aiText, snapshot.headings);
    if (split.clinician.length > 0)
      drafts.push({
        key: 'draft_clinician',
        role: 'draft_clinician',
        label: 'Clinician-edited sections (keep their meaning)',
        lines: [renderDraftSections(split.clinician)],
        items: [ref(snapshot.draft.itemId, snapshot.draft.versionNumber)],
      });
    if (carryAiDraft && split.ai.length > 0)
      drafts.push({
        key: 'draft_ai',
        role: 'draft_ai',
        label: 'Previous AI draft',
        lines: [renderDraftSections(split.ai)],
        items: [ref(snapshot.draft.itemId, snapshot.draft.versionNumber)],
      });
  }

  // TODAY — last, beside the directive: allergies, current medications and dose changes from the
  // ledgers (superseded ones left out, an earlier statement of a drug folded onto its current line),
  // and the vitals the transcript states. Each cited.
  // One line per drug (the latest statement current, an undosed remark as "note", earlier ones as
  // "previously") and per allergen.
  const todayLines = [
    ...groupAllergies(todayFacts.filter((entry) => entry.fact.kind === 'allergy')).map(
      (group) => `${renderTodayGroup(group, 'also recorded', labelsFor)}${unclearMark(group.current, snapshot, true)}`,
    ),
    ...groupMedicationLines(todayFacts.filter((entry) => entry.fact.kind === 'medication' || entry.fact.kind === 'dose_change')).map(
      (group) => `${renderTodayGroup(group, 'previously', labelsFor)}${unclearMark(group.current, snapshot, false)}`,
    ),
    // TASK-1077 item 3 — this visit's readings, and an earlier encounter's apart, as that encounter's.
    ...(renderTodayVitals(currentReadings(encounters, statedReadings)) ? [renderTodayVitals(currentReadings(encounters, statedReadings))!] : []),
    ...(visitVitalsLine(snapshot, encounters, statedReadings) ? [visitVitalsLine(snapshot, encounters, statedReadings)!] : []),
    ...earlierReadingsLines(encounters, statedReadings),
    ...todayFacts.filter((entry) => entry.fact.kind === 'vital').map((entry) => renderLedgerFact(entry.fact, labelsFor(entry.fact.citations), null)),
    ...todayPlanFacts.map((fact) => renderLedgerFact(fact, labelsFor(fact.citations), null)),
    ...(head.some((block) => block.role === 'pre_summary') ? todayRevisitFacts : []).map((fact) =>
      renderLedgerFact(fact, labelsFor(fact.citations), null),
    ),
  ];
  // TASK-1074 item 2 — no vital stated: say so, or the clinic's dated exam reads as today's (L3: PR 84,
  // B.P 100/80, SpO2 97 written under Physical Examination). Only when there IS an earlier record.
  const noVitalsLine =
    statedReadings.length === 0 && visitSet < 0
      ? noVitalsStatedLine(
          snapshot,
          head.some((block) => historyStatesVital(block.lines.join('\n'))),
        )
      : null;
  if (noVitalsLine) todayLines.push(noVitalsLine);
  const stoppedLine = stoppedMedicationsLine(medicationRegisterOf(snapshot));
  if (stoppedLine) todayLines.push(stoppedLine);
  // TASK-1076 item 1 — the Today vitals line names every reading of the consultation; one an EARLIER
  // encounter stated was copied under the current visit's examination as today's (e2e r5 L2 enc 2).
  const earlierReadingLine = earlierEncounterReadingLine(encounters, statedReadings);
  if (earlierReadingLine) todayLines.push(earlierReadingLine);
  // TASK-1077 item 3 — e2e r6 L2 enc 2 wrote "(Encounter 2)" after each sentence and cited nothing.
  const citeLine = citationLine(encounters);
  if (citeLine) todayLines.push(citeLine);
  // TASK-1076 item 4 — the interval since the last visit, as its own line: carried only in a
  // transcript label, the final note wrote the doctor's follow-up interval ("4 weeks") in its place.
  const intervalLine =
    intervalSinceLastVisitLine(encounters, snapshot.headings) ??
    sameDayIntervalLine(encounters, snapshot.background, snapshot.consultationDay, snapshot.headings);
  if (intervalLine) todayLines.unshift(intervalLine);
  // TASK-1092 w6c (R20-8) — the encounter metadata the template's metadata sections are sourced from.
  todayLines.push(...encounterMetadataLines(snapshot.identity, snapshot.consultationDay, snapshot.headings));
  // TASK-1092 w6c (R20-5) — the clinician's own notes of the CURRENT encounter are this visit's facts.
  todayLines.push(...currentClinicianNoteLines(snapshot.results, currentEncounter?.seq ?? Math.max(1, ...encounters.map((e) => e.seq)), labelOf));
  const todayItems = [...new Map(todayFacts.map((entry) => [entry.ledgerItemId, ref(entry.ledgerItemId, entry.ledgerVersion)])).values()];
  const today: BlockDraft | null =
    todayLines.length > 0
      ? {
          key: TODAY_BLOCK_KEY,
          role: 'encounter_ledger',
          label: TODAY_BLOCK_LABEL,
          lines: todayLines,
          ...(todayItems.length > 0 ? { items: todayItems } : {}),
        }
      : null;

  const criticalFacts: NoteCriticalFact[] = [];
  for (const encounter of encounters) {
    for (const fact of encounter.ledger?.ledger.facts ?? []) {
      if (!fact.critical || superseded.has(fact.factId) || citesOnly(fact, cutOff)) continue;
      criticalFacts.push({
        factId: fact.factId,
        encounterSeq: encounter.seq,
        key: fact.key,
        kind: fact.kind,
        anchors: anchorsOf(fact),
        numbers: fact.numbers.map((n) => (n.unit ? { value: n.value, unit: n.unit } : { value: n.value })),
        citations: labelsFor(fact.citations),
        ...(fact.sectionHint ? { sectionHint: fact.sectionHint } : {}),
      });
    }
  }

  const ordered = spoken.sort((a, b) => a.seq - b.seq);
  // Coverage is only checkable when every encounter that has speech has a current ledger. TASK-1177
  // follow-up: speech is live segments OR an uploaded-audio transcript of the encounter — an encounter
  // heard only through an uploaded file has a ledger too, and used to leave coverage `unchecked`.
  const audioSeqs = new Set(
    snapshot.attachmentTranscripts.flatMap((attachment) => (attachment.encounterSeq === null ? [] : [attachment.encounterSeq])),
  );
  const heard = encounters.filter((encounter) => encounter.segments.length > 0 || audioSeqs.has(encounter.seq));
  const ledgersComplete = heard.length > 0 && heard.every((encounter) => encounter.ledger !== null);
  return {
    head,
    // Every encounter before the latest, then results and uploads, then the latest encounter.
    priors: ordered.slice(0, -1),
    last: ordered.length > 0 ? ordered[ordered.length - 1] : null,
    silent,
    results,
    today,
    attachments,
    drafts,
    sourceIds,
    criticalFacts: ledgersComplete && !snapshot.ledgerOff ? criticalFacts : null,
    statesAllergy: todayFacts.some((entry) => entry.fact.kind === 'allergy'),
    previousPlan: previousPlanBlock(encounters, roleOf, superseded, labelsFor, snapshot.headings),
    historyDate: head.some((block) => block.label.startsWith(HISTORY_LABEL_PREFIX))
      ? (head
          .filter((block) => block.label.startsWith(HISTORY_LABEL_PREFIX))
          .map((block) => /\b\d{4}-\d{2}-\d{2}\b/.exec(block.lines.join('\n'))?.[0])
          .find(Boolean) ?? '')
      : null,
  };
}

/** TASK-1074 item 1 — the ledger kinds that make up an encounter's PLAN (the recap's `sent_for` + `still_open`). */
const PREVIOUS_PLAN_KINDS: ReadonlySet<string> = new Set(['order', 'plan', 'follow_up', 'red_flag']);
/** The heading that reviews the previous plan (BREN: "Review of Previous Plan & Adherence"). */
const PLAN_REVIEW_HEADING = /\breview\b.*\b(?:plan|adherence)\b|\bprevious plan\b|\badherence\b/i;

/**
 * TASK-1074 item 1 — the PREVIOUS encounter's plan, compiled by code from its ledger: what it ordered
 * and left open, each fact with its labels, then which heading reviews exactly those items.
 *
 * TASK-1073 named encounter 1 "the PREVIOUS VISIT … its orders and plan are the previous plan" in its
 * block label, and the e2e r3 final note still reviewed encounter 2's own changes (metformin up,
 * amlodipine started) under "Review of Previous Plan & Adherence" while the live draft — whose prompt
 * carries the recap's "Previous plan to review" list — got it right. So the final prompt now carries
 * the list too. `null` for one encounter, a previous encounter with no current ledger, or one whose
 * ledger states no plan item.
 */
function previousPlanBlock(
  encounters: readonly NoteSnapshotEncounter[],
  roleOf: ReadonlyMap<number, { time: string | null; text: string }>,
  superseded: ReadonlyMap<string, string>,
  labelsFor: (citations: readonly string[]) => string[],
  headings: readonly NoteHeading[],
): BlockDraft | null {
  const spoken = encounters.filter((encounter) => encounter.segments.length > 0).sort((a, b) => a.seq - b.seq);
  if (spoken.length < 2) return null;
  const previous = spoken[spoken.length - 2]!;
  const current = spoken[spoken.length - 1]!;
  const ledger = previous.ledger;
  if (!ledger) return null;
  const facts = ledger.ledger.facts.filter((fact) => PREVIOUS_PLAN_KINDS.has(normaliseFactKind(fact.key, fact.kind)) && !superseded.has(fact.factId));
  if (facts.length === 0) return null;
  const time = roleOf.get(previous.seq)?.time ?? null;
  const reviewer = headings.find((heading) => PLAN_REVIEW_HEADING.test(heading.title) && !/\binterval\b/i.test(heading.title));
  return {
    key: PREVIOUS_PLAN_BLOCK_KEY,
    role: 'encounter_ledger',
    label: `Previous plan (Encounter ${previous.seq}${time ? `, ${time}` : ''}) — what the current visit reviews`,
    lines: [
      ...facts.map((fact) => renderLedgerFact(fact, labelsFor(fact.citations), null)),
      `${reviewer ? `Under ${reviewer.title}` : 'Where the note reviews the previous plan'}, review exactly these items of Encounter ${previous.seq} — whether each was done, and its result or adherence as Encounter ${current.seq} states it — and nothing else.`,
      `Encounter ${current.seq}'s own new orders, dose changes and plan are the current plan, never the previous plan.`,
    ],
    items: [ref(ledger.itemId, ledger.versionNumber)],
  };
}

const PREVIOUS_PLAN_BLOCK_KEY = 'previous_plan';

/**
 * TASK-1074 item 2 — the Today line for a consultation whose transcript states no vital, when the input
 * carries an earlier record (the clinic's typed set, or a history block) that does. The example is the
 * clinic line's own first reading and date, so the instruction is concrete.
 */
function noVitalsStatedLine(snapshot: NoteSourceSnapshot, historyHasVitals: boolean): string | null {
  const clinic = snapshot.results.find((result) => result.clinicVitals && result.text.trim())?.text ?? '';
  if (!clinic && !historyHasVitals) return null;
  const date = /recorded (\d{4}-\d{2}-\d{2})/.exec(clinic)?.[1];
  const reading = /\b(?:BP|HR|RR|Temp|SpO2) [^·]+?(?=\s*·|\s*$)/.exec(clinic.replace(/^[^:]*:\s*/, ''))?.[0];
  const example = date && reading ? ` (for example "Earlier record (${date}): ${reading.trim()}")` : '';
  return `Vitals stated in this consultation: none. Every vital in the history and results blocks is an earlier record: an examination heading writes one only with its date, as that record${example}, never as this visit's reading.`;
}

/** TASK-1119 AC-11 — what the recorded-facts block calls unclear is marked here too, so the model is not handed it as fact. */
const UNCLEAR_TODAY_MARK = ' — unclear, check the recording: not a stated fact';

function unclearMark(statements: readonly TodayFact[], snapshot: NoteSourceSnapshot, allergy: boolean): string {
  if (!snapshot.medicationSpans) return '';
  const evidence: FactLineEvidence = {
    knownDrugs: drugVocabulary(datedRecordsOf(snapshot.background, null), snapshot.clinicalGuards?.medication),
    medicationSpans: snapshot.medicationSpans,
  };
  if (!hasEvidence(evidence)) return '';
  const text = new Map(snapshot.encounters.flatMap((encounter) => encounter.segments.map((segment) => [segment.id, segment.text] as const)));
  const cited = statements.flatMap((entry) => entry.fact.citations.flatMap((id) => text.get(id) ?? []));
  const clear = allergy ? allergyLineIsClear(cited) : medicationLineIsClear(statements[0]!.fact.statement, cited, evidence);
  return clear ? '' : UNCLEAR_TODAY_MARK;
}

/** The register of drugs the dated earlier records stopped, read against today's transcript. */
function medicationRegisterOf(snapshot: NoteSourceSnapshot): StoppedMedication[] {
  return stoppedMedicationRegister({
    records: datedRecordsOf(snapshot.background, snapshot.consultationDay ?? null),
    todayLines: [
      ...[...snapshot.encounters].sort((a, b) => a.seq - b.seq).flatMap((encounter) => encounter.segments.map((segment) => segment.text)),
      ...snapshot.legacyTranscripts.map((item) => item.text),
    ],
    consultationDay: snapshot.consultationDay ?? null,
    vocabulary: snapshot.clinicalGuards?.medication,
  });
}

/** TASK-1119 — the Today line for the drugs an earlier record stopped: what no section may state as current. */
function stoppedMedicationsLine(register: readonly StoppedMedication[]): string | null {
  const stopped = register.filter((entry) => entry.status === 'stopped');
  if (stopped.length === 0) return null;
  const named = stopped.map((entry) => `${entry.drug} (${entry.route ? `${entry.route}, ` : ''}stopped ${entry.stoppedOn})`).join(', ');
  return `Stopped in an earlier record and not restarted: ${named}. Never write one as current, continued or planned; write it only as history, with its stop date.`;
}

/** A history passage that states a vital reading (`B.P 100/80`, `PR 84`, `SpO2 97`) — an earlier exam a note could pass off as today's. */
function historyStatesVital(text: string): boolean {
  if (readingsStatedIn([{ label: '', text }]).length > 0) return true;
  return /(?<![a-z])(?:pr|p\.r\.?|spo2|sp02)(?![a-z])\s*[:\-]?\s*\d{2,3}(?!\d)/i.test(text);
}

/** The spoken encounters of a consultation, oldest first. */
function spokenEncounters(encounters: readonly NoteSnapshotEncounter[]): NoteSnapshotEncounter[] {
  return encounters.filter((encounter) => encounter.segments.length > 0).sort((a, b) => a.seq - b.seq);
}

/**
 * TASK-1076 item 4 — `Interval since last visit: 6 minutes — from Encounter 1 (…) to Encounter 2 (…)`,
 * the heading to write it under, and that the follow-up interval is a different one. `null` for a
 * single encounter or an unknown start time.
 */
function intervalSinceLastVisitLine(encounters: readonly NoteSnapshotEncounter[], headings: readonly NoteHeading[]): string | null {
  const spoken = spokenEncounters(encounters);
  if (spoken.length < 2) return null;
  const previous = spoken[spoken.length - 2]!;
  const current = spoken[spoken.length - 1]!;
  const elapsed = elapsedBetween(previous.startedAt, current.startedAt);
  if (!elapsed) return null;
  const at = (encounter: NoteSnapshotEncounter) => {
    const time = utcMinuteOf(encounter.startedAt);
    return `Encounter ${encounter.seq}${time ? ` (${time})` : ''}`;
  };
  const heading = headings.find((entry) => /\binterval\b/i.test(entry.title));
  // TASK-1092 w6c (R20-8) — the template asks for the date the interval runs from, never its clock time.
  const day = /^\d{4}-\d{2}-\d{2}/.exec(previous.startedAt ?? '')?.[0];
  const written = day ? `${elapsed} since the previous visit on ${day}` : elapsed;
  return (
    `Interval since last visit: ${elapsed} — from ${at(previous)} to ${at(current)} of this consultation. ` +
    `${heading ? `Under ${heading.title} write` : 'Write the interval as'} "${written}". ` +
    'A review or follow-up interval the doctor states (for example "review in four weeks") is when the next visit is due: write it under the follow-up or plan heading, never as this interval.'
  );
}

/** The background key of the same-day prequel (earlier consultations of the patient today). */
const SAME_DAY_PREQUEL_KEY = 'same_day_prequel';
const FOLLOW_UP_NOT_INTERVAL =
  'A review or follow-up interval the doctor states (for example "review in four weeks") is when the next visit is due: write it under the follow-up or plan heading, never as this interval.';

/**
 * TASK-1094 R2 — a same-day return visit is a NEW consultation chained to this morning's (TASK-1020), so it
 * holds one spoken encounter and {@link intervalSinceLastVisitLine} wrote nothing: the e2e revisit filled
 * "Interval Since Last Visit" with the doctor's "Review in 4 weeks". The previous visit was earlier today
 * (the same-day prequel background): the interval is "same day", dated, and that visit is today's care,
 * never an earlier clinic record. `null` without a prequel, a day, or with more than one spoken encounter.
 */
function sameDayIntervalLine(
  encounters: readonly NoteSnapshotEncounter[],
  background: NoteSourceSnapshot['background'],
  consultationDay: string | null | undefined,
  headings: readonly NoteHeading[],
): string | null {
  if (spokenEncounters(encounters).length > 1) return null;
  if (!background.some((block) => block.key === SAME_DAY_PREQUEL_KEY && block.text.trim())) return null;
  const day = /^\d{4}-\d{2}-\d{2}/.exec(consultationDay ?? '')?.[0];
  if (!day) return null;
  const heading = headings.find((entry) => /\binterval\b/i.test(entry.title));
  const written = `Same day (previous visit earlier on ${day})`;
  return (
    `Interval since last visit: same day — the previous visit was earlier today (${day}), in the "Earlier visit(s) today" background. ` +
    `${heading ? `Under ${heading.title} write` : 'Write the interval as'} "${written}". ` +
    `That earlier visit today is part of today's care, not an earlier clinic record: never label what it states "Earlier record" or give it another record's date. ` +
    FOLLOW_UP_NOT_INTERVAL
  );
}

/** The headings a template gives its metadata sections (SOURCE: encounter metadata). */
const IDENTIFIER_HEADING = /\bidentifiers?\b|\bdemographics?\b|\bpatient (?:details|information)\b/i;
const PREPARER_HEADING = /\bprepared by\b|\bsignator(?:y|ies)\b|\bsigned by\b/i;

/**
 * TASK-1092 w6c (R20-8) — the encounter metadata, stated and routed to the heading that is sourced from
 * it. Only what the consultation carries is stated; "Not discussed" stays right for the rest.
 */
function encounterMetadataLines(
  identity: NoteIdentity | null | undefined,
  consultationDay: string | null | undefined,
  headings: readonly NoteHeading[],
): string[] {
  if (!identity) return [];
  const lines: string[] = [];
  const regNo = identity.patientRegNo?.trim();
  if (regNo) {
    const owner = headings.find((heading) => IDENTIFIER_HEADING.test(heading.title));
    lines.push(
      `Encounter metadata (supplied when the consultation opened, not from the transcript) — Hospital/visit number: ${regNo}${consultationDay ? `; Date of review: ${consultationDay}` : ''}. ` +
        `${owner ? `Under ${owner.title} write` : 'Where the note states the patient identifiers, write'} these exactly, and no identifier this metadata does not supply.`,
    );
  }
  // TASK-1094 D4 (owner decision) — the preparer is the consultant the client sent for the encounter,
  // never the HOPE user's display name (the round-1 e2e signed "Sophia Lee" where ALaaS showed the consultant).
  const consultant = identity.consultantName?.trim();
  if (consultant) {
    const owner = headings.find((heading) => PREPARER_HEADING.test(heading.title));
    lines.push(
      `Prepared by: ${consultant} (the consultant of this encounter, from the encounter metadata). ` +
        `${owner ? `Under ${owner.title} write` : 'Where the note names who prepared it, write'} "${consultant}" as the preparer; it is not a signature.`,
    );
  }
  return lines;
}

const NOTE_SOURCE_PREFIX = /^(?:case|work) note:\s*/i;

/**
 * TASK-1092 w6c (R20-5) — the clinician's own case / work notes written in the CURRENT encounter (a note
 * with no encounter stamp is the current one's), each cited to its `R<n>`. Round 20's encounter 2 note
 * ("stress test referral to cardiology; diet counselling booked") sat as one more line of the Results
 * block and reached no version of the AI note.
 */
function currentClinicianNoteLines(results: readonly NoteSnapshotResult[], current: number, labelOf: ReadonlyMap<string, string>): string[] {
  return results.flatMap((result) => {
    if (!result.clinicianNote || !result.text.trim()) return [];
    if (typeof result.encounterSeq === 'number' && result.encounterSeq !== current) return [];
    const label = labelOf.get(result.itemId);
    const text = result.text.trim().replace(NOTE_SOURCE_PREFIX, '');
    return [
      `Clinician's note for this visit (Encounter ${current})${label ? ` [${label}]` : ''}: ${text} — part of this visit's record; write it under the heading it belongs to.`,
    ];
  });
}

/** TASK-1076 item 1 — how to write a stated reading an earlier encounter of the consultation carries. `null` when none. */
function earlierEncounterReadingLine(encounters: readonly NoteSnapshotEncounter[], readings: readonly StatedReading[]): string | null {
  const spoken = spokenEncounters(encounters);
  if (spoken.length < 2) return null;
  const current = spoken[spoken.length - 1]!.seq;
  const earlier = readings.filter((reading) => reading.encounterSeq !== undefined && reading.encounterSeq < current);
  if (earlier.length === 0) return null;
  const first = earlier[0]!;
  const time = utcMinuteOf(spoken.find((encounter) => encounter.seq === first.encounterSeq)?.startedAt);
  return `A reading cited to an earlier encounter is that encounter's, not the current visit's: an examination heading writes it as "Encounter ${first.encounterSeq}${time ? ` (${time})` : ''}: ${first.text}".`;
}

/** TASK-1077 item 3 — the readings of the current encounter (every reading when there is one encounter). */
function currentReadings(encounters: readonly NoteSnapshotEncounter[], readings: readonly StatedReading[]): StatedReading[] {
  const spoken = spokenEncounters(encounters);
  if (spoken.length < 2) return [...readings];
  const current = spoken[spoken.length - 1]!.seq;
  return readings.filter((reading) => reading.encounterSeq === undefined || reading.encounterSeq === current);
}

/**
 * TASK-1079 r9 (D5) — the readings that supersede a clinic vitals set: every reading of the visit,
 * except one spoken in an encounter BEFORE the encounter whose `open` stored the set (older than it).
 * An unknown encounter keeps every reading (the earlier behaviour).
 */
function supersedingReadings(result: { encounterSeq?: number | null }, readings: readonly StatedReading[]): StatedReading[] {
  const stored = result.encounterSeq;
  if (typeof stored !== 'number') return [...readings];
  return readings.filter((reading) => reading.encounterSeq === undefined || reading.encounterSeq >= stored);
}

/**
 * TASK-1079 r9 (D5) — the Today line for a clinic vitals set stored at the CURRENT encounter's open,
 * when that is a later encounter of the consultation (the set was stored again because it changed)
 * less any vital a reading of that encounter contradicts: this visit's measured readings. e2e r9 encounter 2
 * sent BP 142/90 at its open; the plan named only encounter 1's spoken 150/95, and the note wrote
 * "Not discussed" under the examination heading. `null` otherwise — and for a set dated before the
 * consultation day, whatever encounter stored it.
 */
function visitVitalsLine(
  snapshot: NoteSourceSnapshot,
  encounters: readonly NoteSnapshotEncounter[],
  readings: readonly StatedReading[],
): string | null {
  const index = visitVitalsSetIndex(snapshot, encounters);
  if (index < 0) return null;
  const spoken = spokenEncounters(encounters);
  const current = spoken[spoken.length - 1]!;
  const result = snapshot.results[index]!;
  // TASK-1079 r14 — the row keeps every vital the encounter does not contradict: one it never speaks,
  // and one it speaks with the measured value (e2e r14: "146/90, and your pulse is 82" against the
  // open's 146/90 · 82 dropped the whole row). Only a vital spoken with another value leaves it.
  const contradicted = [...new Set(contradictingReadings(result.text, supersedingReadings(result, readings)).map((reading) => reading.vital))];
  const values = clinicValuesWithout(oneLine(result.text.replace(/^[^:]*:\s*/, '')), contradicted);
  if (!values) return null;
  const label = resultLabel(index);
  const time = utcMinuteOf(current.startedAt);
  // TASK-1079 r10 (#3) — named by the template's own examination heading, and never an earlier record
  // because a History block repeats them (e2e r10: "Earlier record: … 142/90 mmHg [R1]", or nothing).
  const exam = snapshot.headings.find((heading) => EXAMINATION_HEADING.test(heading.title));
  return (
    `Vitals measured for the current visit (Encounter ${current.seq}${time ? `, ${time}` : ''}), sent by the clinic at its start: ${values} [${label}] — ` +
    `this visit's readings, also where a History block repeats them: write them under ${exam ? exam.title : 'the examination heading'} as today's, ` +
    `citing [${label}], never as an earlier record.`
  );
}

/**
 * The index of the clinic vitals set that is this visit's measured readings, decided by date (TASK-1119,
 * TASK-1118 F-17c: a first encounter's set was never this visit's, and the note called it an earlier
 * record). `-1` for a set dated more than a day before the consultation, whatever encounter stored it,
 * or dated with no consultation day to compare it to.
 * Otherwise the set stored at the CURRENT encounter's open, a first encounter's set, or a set dated this
 * visit that stays stored on an earlier encounter. An undated set stored on an earlier encounter has
 * nothing that ties it to the current one.
 */
function visitVitalsSetIndex(snapshot: NoteSourceSnapshot, encounters: readonly NoteSnapshotEncounter[]): number {
  const spoken = spokenEncounters(encounters);
  const current = spoken[spoken.length - 1];
  if (!current) return -1;
  const sets = snapshot.results.map((result, index) => ({ result, index })).filter(({ result }) => result.clinicVitals && result.text.trim());
  const found =
    sets.find(({ result }) => result.encounterSeq === current.seq) ??
    (spoken.length === 1 ? sets[0] : sets.find(({ result }) => STATES_A_DATE.test(result.text)));
  if (!found) return -1;
  if (STATES_A_DATE.test(found.result.text) && (!snapshot.consultationDay || resultLinesAllBefore([found.result.text], snapshot.consultationDay)))
    return -1;
  return found.index;
}

/** The template heading that holds this visit's examination ("Physical Examination", "Clinical Examination Updates"). */
const EXAMINATION_HEADING = /\bexam(?:ination)?\b/i;

/** TASK-1077 item 3 — one line per earlier encounter's readings, named as that encounter's. */
function earlierReadingsLines(encounters: readonly NoteSnapshotEncounter[], readings: readonly StatedReading[]): string[] {
  const spoken = spokenEncounters(encounters);
  if (spoken.length < 2) return [];
  const current = spoken[spoken.length - 1]!.seq;
  const bySeq = new Map<number, StatedReading[]>();
  for (const reading of readings) {
    if (reading.encounterSeq === undefined || reading.encounterSeq === current) continue;
    bySeq.set(reading.encounterSeq, [...(bySeq.get(reading.encounterSeq) ?? []), reading]);
  }
  return [...bySeq.entries()]
    .sort(([a], [b]) => a - b)
    .map(([seq, stated]) => {
      const time = utcMinuteOf(spoken.find((encounter) => encounter.seq === seq)?.startedAt);
      return `Vitals stated in Encounter ${seq}${time ? ` (${time})` : ''}, earlier in this consultation — not the current visit's: ${stated
        .map((reading) => `${reading.text} [${reading.label}]`)
        .join(', ')}`;
    });
}

/** TASK-1077 item 3 — a multi-encounter note cites its lines; an encounter's name is never its citation. */
function citationLine(encounters: readonly NoteSnapshotEncounter[]): string | null {
  const spoken = spokenEncounters(encounters);
  if (spoken.length < 2) return null;
  const current = spoken[spoken.length - 1]!;
  const first = [...current.segments].sort((a, b) => a.segmentSeq - b.segmentSeq)[0];
  const example = first ? `${segmentLabel(first.segmentSeq)} E${current.seq}` : `S1 E${current.seq}`;
  return `Every statement ends with the label of the line it comes from, such as [${example}], whichever encounter it is from; "(Encounter ${current.seq})" is never written in place of that label.`;
}

/**
 * TASK-1079 N2-B — the note-content rule every plan call's directive ends with. The directive is the
 * last, un-fenced text of the user message (the small model reads it last) and is code-owned, so a
 * rule here reaches every tenant's note at once — the agent's governed instruction only changes on a
 * republish. Each clause answers an e2e r8 regenerate: "Good Morning" under Patient Education, LaTeX
 * kept, a meta remark, a spoken ECG result and "come back with the ECG/troponin results" dropped, and
 * "Not discussed" written under Treatment History and Diagnosis the transcript covered. TASK-1079
 * decision 4 (owner-approved): the marker is reserved for a heading no source STATES A FACT for —
 * "nothing speaks to it" let the small model fill a heading from a tangential mention.
 */
export const NOTE_CONTENT_RULE =
  'Section text is clinical note text only: no greeting or small talk, no LaTeX, HTML or other markup (units as plain text), and no remark about the sources, these instructions or yourself. ' +
  'Keep every investigation result and every order or instruction to return (such as to come back with the results) that the consultation states, and write "Not discussed" only when no source states a fact for this heading. ' +
  // TASK-1079 r15 — e2e r15 encounter 2 cited ledger row ids ("[E2-F63]") eight times, none resolvable.
  'Cite only the bracketed source labels the inputs carry (a transcript line, uploaded audio or result label); the id that starts a fact-ledger row is not a citation and is never written in the note. ' +
  // TASK-1121 — a neighbour's diabetes and TB, named, under Family History in 6 of 10 TASK-1118 runs.
  "Someone else's condition is not this patient's history. Family history is blood relatives only; a contact's illness is written only if the clinician takes it up, without the name.";

/** TASK-1074 item 5 — the directive sentence for a plan with history blocks. */
function historyRuleSentence(date: string): string {
  // TASK-1079 r10 (#2) — scoped to the History blocks, each record by its own date: e2e r10 wrote
  // encounter 1's metformin as "Earlier record (2026-03-03): …", encounter 1's complaint as "Earlier
  // record (2026-10-19 05:51 UTC): …", and "Earlier record: No family history documented."
  return (
    `A statement taken from a History block is the earlier record: write it as history with the date of the record it comes from (for example "Earlier record${date ? ` (${date})` : ''}: …"), never as this visit's finding, plan, order or consent. ` +
    'Only the History blocks are earlier records: a fact of this consultation — its encounters, the Previous plan and the Today block, its vitals included — is never written as "Earlier record"; it keeps its own label. ' +
    'A History line that only says nothing was documented is not a record: leave it out.'
  );
}

/** A heading that already holds a patient's past history (the new-visit template's own homes). */
const PAST_HISTORY_HOME = /\bpast\b|medical history|history of (?:present(?:ing)? )?illness|\bbackground\b/i;
/** A history heading that is not about the patient's own earlier care. */
const NOT_EARLIER_CARE = /\b(?:family|social|personal|reproductive)\b/i;

/**
 * TASK-1079 r9 (D4) — the heading the earlier records are written under when the template has no
 * past-history heading (the BREN follow-up template): its first other "history" heading
 * ("Treatment History & Response"). `undefined` when the template has a home already, or none.
 */
function earlierRecordOwner(headings: readonly NoteHeading[]): NoteHeading | undefined {
  if (headings.some((heading) => PAST_HISTORY_HOME.test(heading.title))) return undefined;
  return headings.find((heading) => /\bhistory\b/i.test(heading.title) && !NOT_EARLIER_CARE.test(heading.title));
}

/**
 * TASK-1079 r9 (D4) — e2e r9 encounter 2 carried both history blocks (pre-summary and the clinic's
 * previous visits) but the follow-up template has no past-history heading, and the note carried no
 * earlier record at all.
 */
function earlierRecordSentence(owner: NoteHeading): string {
  // TASK-1079 r10 (#2) — "earlier medications" read as encounter 1's: what the RECORDS record, by their own date.
  return (
    "The History blocks are this patient's earlier records: write what they record that bears on this visit (known conditions, the medications and allergies they record, their investigations and plans) " +
    `under ${owner.title}, each as "Earlier record (<that record's date>): …"; never leave them out.`
  );
}

/** `YYYY-MM-DD HH:MM UTC` of an ISO timestamp, or `null`. */
function utcMinuteOf(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  return `${at.toISOString().slice(0, 10)} ${at.toISOString().slice(11, 16)} UTC`;
}

/** `6 minutes` / `3 hours` / `2 days` between two ISO timestamps, or `null`. */
function elapsedBetween(from: string | null | undefined, to: string | null | undefined): string | null {
  if (!from || !to) return null;
  const ms = new Date(to).getTime() - new Date(from).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  return formatElapsed(ms);
}

/**
 * TASK-1073 D-1 — what each SPOKEN encounter of a multi-encounter consultation is to the note: the
 * latest is the current visit; the one before it is the PREVIOUS visit (the interval runs from it,
 * and its orders and plan are the plan the current visit reviews); any older one is an earlier visit.
 * Every encounter of a consultation is the same case, so the earlier encounter — minutes or days
 * before — is the patient's most recent previous visit, not the clinic's older records. Empty for a
 * single encounter, whose block keeps its plain label.
 */
function encounterRoles(encounters: readonly NoteSnapshotEncounter[]): Map<number, { time: string | null; text: string }> {
  const spoken = encounters.filter((encounter) => encounter.segments.length > 0).sort((a, b) => a.seq - b.seq);
  const roles = new Map<number, { time: string | null; text: string }>();
  if (spoken.length < 2) return roles;
  const last = spoken[spoken.length - 1]!;
  const previous = spoken[spoken.length - 2]!;
  for (const encounter of spoken) {
    const time = utcMinuteOf(encounter.startedAt);
    if (encounter === last) {
      const elapsed = elapsedBetween(previous.startedAt, last.startedAt);
      roles.set(encounter.seq, { time, text: `the CURRENT visit${elapsed ? `, ${elapsed} after Encounter ${previous.seq}` : ''}` });
    } else if (encounter === previous) {
      roles.set(encounter.seq, {
        time,
        text: `the PREVIOUS VISIT of this patient (an earlier encounter of this consultation): the interval since last visit runs from it, and its orders and plan are the previous plan the current visit reviews`,
      });
    } else {
      roles.set(encounter.seq, { time, text: 'an earlier visit of this consultation' });
    }
  }
  return roles;
}

const ALLERGY_SECTION = /allerg/i;
const MEDICATION_SECTION = /medication|medicine|drug|prescri/i;
/** A heading a model already files an allergy under (the coverage checker's own allergy homes). */
const ALLERGY_HOME = /allerg|medication|medicine|drug|prescri|subjective/i;

/**
 * TASK-1073 item 5 — where the allergies go when the template has NO heading that holds them (the
 * BREN follow-up template: no allergy, medication or subjective heading). The first heading that
 * opens with, else names, "treatment" and then "history" — the system prompt's "the heading that
 * holds the history" made concrete, and the same section the coverage checker files a missing
 * allergy under (`coverage.py` `_KIND_HEADINGS`) — else the first heading. `undefined` when the
 * template has a home for them, which then needs no instruction.
 */
function fallbackAllergyOwner(headings: readonly NoteHeading[]): NoteHeading | undefined {
  if (headings.length === 0 || headings.some((heading) => ALLERGY_HOME.test(heading.key) || ALLERGY_HOME.test(heading.title))) return undefined;
  for (const word of ['treatment', 'history']) {
    const opening = headings.find((heading) => heading.title.toLowerCase().startsWith(word));
    if (opening) return opening;
    const naming = headings.find((heading) => new RegExp(`\\b${word}`).test(heading.title.toLowerCase()));
    if (naming) return naming;
  }
  return headings[0];
}

/** The owner sentence a call writing `owner` carries, or a do-not-repeat one for a call that does not. */
function allergyOwnerSentence(owner: NoteHeading, writesOwner: boolean): string {
  return writesOwner
    ? `Every allergy the input states is written under ${owner.title}, which begins with \`Allergies:\` and each allergen with its reaction.`
    : `Allergies are stated only under ${owner.title}, which another call writes; do not repeat them here.`;
}

/**
 * TASK-1069 S4 — the directive of one LATENCY group. Every group shares the same inputs, so each is
 * told which sections it writes, that the rest are written separately and must not be restated, and —
 * when the note has one — which section owns allergies and current medications, so the patient-safety
 * facts are stated once, in their own section, never duplicated across groups.
 */
function latencyDirective(group: readonly NoteHeading[], sections: readonly NoteHeading[], allergyOwner?: NoteHeading): string {
  const keys = new Set(group.map((section) => section.key));
  const others = sections.filter((section) => !keys.has(section.key)).map((section) => section.title);
  const lines = [
    `Write only these sections: ${group.map((section) => section.title).join(', ')}.`,
    `The other sections of this note (${others.join(', ')}) are written separately. Do not write or restate them.`,
  ];
  const allergy = sections.find((section) => ALLERGY_SECTION.test(section.key) || ALLERGY_SECTION.test(section.title));
  const medication = sections.find((section) => MEDICATION_SECTION.test(section.key) || MEDICATION_SECTION.test(section.title));
  const owners = [
    allergy && !keys.has(allergy.key) ? `Allergies are stated only under ${allergy.title}` : null,
    medication && !keys.has(medication.key) ? `current medications only under ${medication.title}` : null,
  ].filter((part): part is string => part !== null);
  if (owners.length > 0) lines.push(`${owners.join('; ')}, which another call writes; do not repeat them here.`);
  if (allergyOwner) lines.push(allergyOwnerSentence(allergyOwner, keys.has(allergyOwner.key)));
  return lines.join(' ');
}

/** TASK-1069 S4 — each section's expected output: its length in the earlier draft, else the planner default. */
function sectionWeightsOf(snapshot: NoteSourceSnapshot, sections: readonly NoteHeading[]): number[] | undefined {
  if (!snapshot.draft) return undefined;
  const written = noteSections(snapshot.draft.latestText, snapshot.headings);
  return sections.map((section) => {
    const text = written.get(section.key)?.text ?? '';
    return text.trim() ? estimateTokens(text) : 0;
  });
}

/** The provider names an LM Studio model is routed under (the KV-pooled engine). */
const LM_STUDIO_PROVIDERS: ReadonlySet<string> = new Set(['lm-studio', 'lmstudio']);

function directiveFor(mode: NotePlanMode, grouped: boolean, titles: readonly string[]): string {
  if (titles.length === 0) return 'Write the complete clinical note.';
  if (mode === 'section_regen')
    return titles.length === 1 ? `Rewrite only this section: ${titles[0]}.` : `Rewrite only these sections: ${titles.join(', ')}.`;
  return grouped ? `Write only these sections: ${titles.join(', ')}.` : `Write all sections: ${titles.join(', ')}.`;
}

function targetSections(snapshot: NoteSourceSnapshot, mode: NotePlanMode, sectionKeys: readonly string[] | undefined): NoteHeading[] {
  if (mode === 'final') return [...snapshot.headings];
  if (!snapshot.draft) {
    throw new NoteCompositionRequestError('NOTE_SECTION_REGEN_NO_DRAFT', 'There is no note to regenerate a section of.');
  }
  const known = new Map<string, NoteHeading>(snapshot.headings.map((heading) => [heading.key, heading]));
  const keys = [...new Set(sectionKeys ?? [])];
  const unknown = keys.filter((key) => !known.has(key));
  if (keys.length === 0 || unknown.length > 0) {
    throw new NoteCompositionRequestError(
      'NOTE_SECTION_UNKNOWN',
      keys.length === 0 ? 'Name at least one section to regenerate.' : `The note has no section ${unknown.map((k) => `'${k}'`).join(', ')}.`,
    );
  }
  // Template order, whatever order the caller named them in.
  return [...known.values()].filter((heading) => keys.includes(heading.key));
}

/**
 * TASK-1094 R3-B — the headings a FULL regenerate keeps exactly as the clinician wrote them (owner:
 * a regenerate builds on the clinician's edits). Every section the latest note version changed from
 * its AI version is carried word for word, citations included, and is not rewritten; only a section
 * regenerate that names one rewrites it (its `preserve` is already every heading it does not name).
 *
 * A section the clinician deleted is written again rather than kept empty, and when every heading
 * would be kept (no AI baseline: every section reads as the clinician's) nothing is kept — a plan
 * must write at least one section, so the regenerate then rewrites the whole note as before.
 */
function clinicianKeptSections(snapshot: NoteSourceSnapshot, mode: NotePlanMode): string[] {
  if (mode !== 'final' || !snapshot.draft) return [];
  const split = splitDraft(snapshot.draft.latestText, snapshot.draft.aiText, snapshot.headings);
  const edited = new Set(split.clinician.filter((section) => !section.removed && section.text.trim()).map((section) => section.key));
  const kept = snapshot.headings.map((heading) => heading.key).filter((key) => edited.has(key));
  return kept.length < snapshot.headings.length ? kept : [];
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function digestOf(snapshot: NoteSourceSnapshot, mode: NotePlanMode, sections: readonly NoteHeading[], system: string, carryAiDraft: boolean): string {
  const stoppedMedications = medicationRegisterOf(snapshot);
  const lines: string[] = [];
  for (const encounter of snapshot.encounters) {
    for (const segment of encounter.segments) lines.push(`S:${segment.id}:${segment.versionNumber}`);
    if (encounter.ledger) lines.push(`L:${encounter.ledger.itemId}:${encounter.ledger.versionNumber}`);
  }
  for (const item of snapshot.legacyTranscripts) lines.push(`T:${item.itemId}:${item.versionNumber}`);
  for (const item of snapshot.results) lines.push(`R:${item.itemId}:${item.versionNumber}`);
  for (const item of snapshot.attachmentTranscripts) lines.push(`A:${item.itemId}:${item.versionNumber}`);
  if (snapshot.preSummary) lines.push(`P:${snapshot.preSummary.itemId}:${snapshot.preSummary.versionNumber}`);
  if (snapshot.draft) lines.push(`D:${snapshot.draft.itemId}:${snapshot.draft.versionNumber}`);
  lines.sort();
  lines.push(
    `mode:${mode}`,
    `sections:${sections.map((s) => s.key).join(',')}`,
    // TASK-1107 F2 — the section instructions the schema states; only when one is carried, so a
    // plan without them keeps its digest.
    ...(sections.some((s) => s.instruction) ? [`instructions:${sha256(JSON.stringify(sections.map((s) => [s.key, s.instruction ?? null])))}`] : []),
    // BUG-098 — only when one is carried, so a plan without one keeps its digest.
    ...(sections.some((s) => s.form) ? [`forms:${sha256(JSON.stringify(sections.map((s) => [s.key, s.form ?? null])))}`] : []),
    `model:${snapshot.model.slug}:${snapshot.model.contextWindow}`,
    `background:${sha256(JSON.stringify(snapshot.background))}`,
    `results:${sha256(JSON.stringify(snapshot.results.map((r) => r.text)))}`,
    // Only when supplied, so a plan composed without identity keeps its digest.
    ...(snapshot.identity ? [`identity:${sha256(JSON.stringify(snapshot.identity))}`] : []),
    ...(snapshot.medicationSpans ? [`medication_spans:${sha256(JSON.stringify(snapshot.medicationSpans))}`] : []),
    // Only when one is stopped, so a plan with none keeps its digest. The transcript's text can clear an entry at the same segment version.
    ...(stoppedMedications.length > 0 ? [`stopped:${sha256(JSON.stringify(stoppedMedications))}`] : []),
    ...(snapshot.clinicalGuards ? [`clinical_guards:${sha256(JSON.stringify(snapshot.clinicalGuards))}`] : []),
    `system:${sha256(system)}`,
    // Only when withheld, so a carried plan's digest is unchanged.
    ...(carryAiDraft ? [] : ['ai_draft:withheld']),
  );
  return `sha256:${sha256(lines.join('\n'))}`;
}

function contentOf(block: BlockDraft): string {
  return block.lines.join('\n');
}

/**
 * The user-message prefix every call of a plan shares: its blocks, in order, in the house
 * `composeMessages` data-block wrapping — byte-identical to what the harness executor sends.
 */
export function renderNotePlanUserPrefix(plan: Pick<NotePlanV1, 'blocks'>): string {
  return wrapBlocks(plan.blocks.map((block) => ({ key: block.key, label: block.label, content: block.content })));
}

function wrapBlocks(blocks: ReadonlyArray<{ key: string; label: string; content: string }>): string {
  return composeMessages({ platformRules: '', resolvedPrompt: null, scope: {}, dataBlocks: blocks }).user;
}

function wrappedOf(block: BlockDraft): string {
  return wrapBlocks([{ key: block.key, label: block.label, content: contentOf(block) }]);
}

/** The current text of every section a plan preserves — a `section_regen`'s untouched headings, a regenerate's clinician-edited ones (`''` for one the note lacks). */
export function preservedSectionsOf(snapshot: NoteSourceSnapshot, plan: Pick<NotePlanV1, 'preserve'>): NotePreservedSection[] {
  if (!plan.preserve || !snapshot.draft) return [];
  const sections = noteSections(snapshot.draft.latestText, snapshot.headings);
  return plan.preserve.sectionKeys.map((key) => ({ key, content: sections.get(key)?.text ?? '' }));
}

/**
 * TASK-1079 N2-C — the latest note version cut into its sections (the platform's recorded-facts box
 * left out), for the harness's regenerate regression guard. Never prompt input: whether the model
 * sees the earlier AI draft is still the warm-start switch's decision. `[]` with no note yet.
 */
export function previousSectionsOf(snapshot: Pick<NoteSourceSnapshot, 'draft' | 'headings'>): NotePreservedSection[] {
  if (!snapshot.draft) return [];
  return [...noteSections(snapshot.draft.latestText, snapshot.headings)].map(([key, section]) => ({ key, content: section.text }));
}

/** The verbatim blocks in their fixed order, uncounted — what the system message is composed beside. */
export function previewNoteBlocks(snapshot: NoteSourceSnapshot, carryAiDraft = true): NoteBlock[] {
  return orderedBlocks(buildInputModel(snapshot, carryAiDraft), new Set()).map((block) => ({
    key: block.key,
    role: block.role,
    label: block.label,
    content: contentOf(block),
    tokens: 0,
    ...itemsOf(block),
  }));
}

/** `items` only when the block has some — a plan without guardrail-mappable sources is unchanged. */
function itemsOf(block: BlockDraft): { items?: NoteBlockItem[] } {
  return block.items && block.items.length > 0 ? { items: block.items } : {};
}

function orderedBlocks(model: InputModel, reduced: ReadonlySet<number>): BlockDraft[] {
  const blocks: BlockDraft[] = [...model.head];
  const coveredByReduction = new Set<string>();
  for (const encounter of model.priors) {
    if (reduced.has(encounter.seq) && encounter.reduced) {
      if (encounter.reduced.cited) blocks.push(encounter.reduced.cited);
      blocks.push(encounter.reduced.ledger);
      for (const id of encounter.coveredAttachmentIds) coveredByReduction.add(id);
    } else if (encounter.verbatim) {
      blocks.push(encounter.verbatim);
    }
  }
  if (model.results) blocks.push(model.results);
  const attachmentEntries = model.attachments.lines.filter((entry) => !coveredByReduction.has(entry.itemId));
  if (attachmentEntries.length > 0)
    blocks.push({
      key: ATTACHMENT_BLOCK.key,
      role: 'attachment_transcript',
      label: model.attachments.label,
      lines: attachmentEntries.map((entry) => entry.line),
      items: attachmentEntries.map((entry) => ref(entry.itemId, entry.versionNumber)),
    });
  if (model.last?.verbatim) blocks.push(model.last.verbatim);
  blocks.push(...model.drafts);
  if (model.previousPlan) blocks.push(model.previousPlan);
  if (model.today) blocks.push(model.today);
  return blocks;
}

export async function composeFromSnapshot(snapshot: NoteSourceSnapshot, options: ComposeFromSnapshotOptions): Promise<NotePlanV1> {
  const { mode, settings } = options;
  if (snapshot.headings.length === 0) {
    throw new NoteTemplateUnresolvedError('The note template declares no section headings; a note plan needs at least one.');
  }
  // TASK-1094 R3-B — a full regenerate builds on the clinician's edits: those sections are kept.
  const keptByClinician = clinicianKeptSections(snapshot, mode);
  const sections = targetSections(snapshot, mode, options.sectionKeys).filter((section) => !keptByClinician.includes(section.key));
  const carryAiDraft = options.carryAiDraft !== false;
  const model = buildInputModel(snapshot, carryAiDraft);

  const groups = planSectionGroups(sections, settings);
  const grouped = groups.length > 1;
  // TASK-1073 item 5 — a template with no home for allergies names one, when there is one to state.
  const allergyOwner = model.statesAllergy ? fallbackAllergyOwner(snapshot.headings) : undefined;
  // TASK-1074 item 5 — with history in the input, every call is told history stays history;
  // TASK-1079 N2-B — and every call ends with the note-content rule.
  // TASK-1079 r9 (D4) — and a template with no past-history heading is told which heading holds them.
  const earlierOwner = model.historyDate === null ? undefined : earlierRecordOwner(snapshot.headings);
  const withTrailingRules = (text: string, keys: readonly string[]) => {
    if (model.historyDate === null) return `${text} ${NOTE_CONTENT_RULE}`;
    const owner = earlierOwner && keys.includes(earlierOwner.key) ? ` ${earlierRecordSentence(earlierOwner)}` : '';
    return `${text} ${historyRuleSentence(model.historyDate)}${owner} ${NOTE_CONTENT_RULE}`;
  };
  const withAllergyOwner = (text: string, keys: readonly string[]) => {
    if (!allergyOwner) return withTrailingRules(text, keys);
    const writesOwner = keys.includes(allergyOwner.key);
    // Only a call writing beside the owner's call needs the do-not-repeat half.
    if (!writesOwner && !grouped) return withTrailingRules(text, keys);
    return withTrailingRules(`${text} ${allergyOwnerSentence(allergyOwner, writesOwner)}`, keys);
  };
  const directives = groups.map((group) =>
    withAllergyOwner(
      directiveFor(
        mode,
        grouped || keptByClinician.length > 0,
        group.map((section) => section.title),
      ),
      group.map((section) => section.key),
    ),
  );

  // One count call for every distinct text a block or directive is made of.
  const allBlocks: BlockDraft[] = [
    ...model.head,
    ...[...model.priors, ...(model.last ? [model.last] : [])].flatMap((encounter) => [
      ...(encounter.verbatim ? [encounter.verbatim] : []),
      ...(encounter.reduced?.cited ? [encounter.reduced.cited] : []),
      ...(encounter.reduced ? [encounter.reduced.ledger] : []),
    ]),
    ...(model.results ? [model.results] : []),
    ...model.drafts,
    ...(model.previousPlan ? [model.previousPlan] : []),
    ...(model.today ? [model.today] : []),
  ];
  // Each block is counted exactly as it is sent — in its data-block wrapping — plus one for the join.
  // The uploaded-audio block is counted whole and each of its lines alone, so a reduced variant
  // (lines its encounter's ledger covers removed) is the whole minus those lines: never under.
  const attachmentAll: BlockDraft | null =
    model.attachments.lines.length > 0
      ? {
          key: ATTACHMENT_BLOCK.key,
          role: 'attachment_transcript',
          label: model.attachments.label,
          lines: model.attachments.lines.map((e) => e.line),
        }
      : null;
  const texts = new Set<string>([options.system, ...directives]);
  for (const block of allBlocks) texts.add(wrappedOf(block));
  if (attachmentAll) texts.add(wrappedOf(attachmentAll));
  for (const entry of model.attachments.lines) texts.add(entry.line);
  const textList = [...texts];
  const counted = await options.counter(textList);
  const countOf = new Map<string, number>(textList.map((text, index) => [text, counted.counts[index] ?? estimateTokens(text)]));
  const tok = (text: string) => countOf.get(text) ?? estimateTokens(text);
  const blockTokens = (block: BlockDraft) => tok(wrappedOf(block)) + 1;
  const attachmentLineTokens = (itemIds: ReadonlySet<string>) =>
    model.attachments.lines.filter((entry) => itemIds.has(entry.itemId)).reduce((sum, entry) => sum + tok(entry.line) + 1, 0);
  const attachmentBlockTokens = (dropped: ReadonlySet<string>) =>
    attachmentAll ? (dropped.size === 0 ? blockTokens(attachmentAll) : Math.max(0, blockTokens(attachmentAll) - attachmentLineTokens(dropped))) : 0;

  const reducibleCover = new Set(model.priors.flatMap((encounter) => (encounter.reduced ? [...encounter.coveredAttachmentIds] : [])));
  const fixedBlocks: BlockDraft[] = [
    ...model.head,
    ...(model.results ? [model.results] : []),
    ...(model.last?.verbatim ? [model.last.verbatim] : []),
    ...model.drafts,
    ...(model.previousPlan ? [model.previousPlan] : []),
    ...(model.today ? [model.today] : []),
  ];
  const attachmentsPresent = model.attachments.lines.length > 0;
  const fixed = {
    tokens: fixedBlocks.reduce((sum, block) => sum + blockTokens(block), 0) + (attachmentsPresent ? attachmentBlockTokens(reducibleCover) : 0),
    blocks: fixedBlocks.length + (attachmentsPresent ? 1 : 0),
  };
  const priorEncounters: PlannerPriorEncounter[] = model.priors
    .filter((encounter) => encounter.verbatim)
    .map((encounter) => ({
      seq: encounter.seq,
      verbatimTokens: blockTokens(encounter.verbatim!) + attachmentLineTokens(encounter.coveredAttachmentIds),
      verbatimBlocks: 1,
      reduced: encounter.reduced
        ? {
            tokens: (encounter.reduced.cited ? blockTokens(encounter.reduced.cited) : 0) + blockTokens(encounter.reduced.ledger),
            blocks: encounter.reduced.cited ? 2 : 1,
          }
        : null,
    }));

  const directiveByKeys = new Map(groups.map((group, index) => [group.map((section) => section.key).join('\u0000'), directives[index]]));
  const plan = planNoteBudget({
    contextWindow: snapshot.model.contextWindow,
    settings,
    systemTokens: tok(options.system),
    fixed,
    priorEncounters,
    sections,
    directive: (sectionKeys, titles, kind?: NoteDirectiveKind) => {
      if (kind === 'latency') {
        const text = withTrailingRules(
          latencyDirective(
            sections.filter((section) => sectionKeys.includes(section.key)),
            sections,
            allergyOwner,
          ),
          sectionKeys,
        );
        // Not in the counted set (the groups are chosen inside the planner): the conservative estimate.
        return { text, tokens: tok(text) };
      }
      const text =
        directiveByKeys.get(sectionKeys.join('\u0000')) ??
        withAllergyOwner(directiveFor(mode, grouped || keptByClinician.length > 0, titles), sectionKeys);
      return { text, tokens: tok(text) };
    },
    tokenizer: { mode: counted.mode, id: counted.id },
    sectionWeights: sectionWeightsOf(snapshot, sections),
    callIdPrefix: mode === 'section_regen' ? 'r' : 'c',
  });
  if (!plan.ok) {
    const refused = plan as Extract<BudgetPlan, { ok: false }>;
    throw new NoteInputExceedsContextError(refused.reason, refused.contextWindow, refused.requiredTokens);
  }

  const reducedSet = new Set(plan.reducedSeqs);
  const dropped = new Set(
    model.priors.filter((encounter) => reducedSet.has(encounter.seq)).flatMap((encounter) => [...encounter.coveredAttachmentIds]),
  );
  const blocks: NoteBlock[] = orderedBlocks(model, reducedSet).map((block) => ({
    key: block.key,
    role: block.role,
    label: block.label,
    content: contentOf(block),
    tokens: block.key === ATTACHMENT_BLOCK.key ? attachmentBlockTokens(dropped) : blockTokens(block),
    ...itemsOf(block),
  }));

  const encounterSources: NoteEncounterSource[] = [...model.priors, ...(model.last ? [model.last] : []), ...model.silent]
    .sort((a, b) => a.seq - b.seq)
    .map((encounter) =>
      reducedSet.has(encounter.seq) && encounter.reduced
        ? {
            seq: encounter.seq,
            visitType: encounter.visitType,
            segmentCount: encounter.segmentCount,
            ledgerItemId: encounter.reduced.itemId,
            ledgerVersion: encounter.reduced.versionNumber,
            rendered: 'ledger_cited' as const,
          }
        : { seq: encounter.seq, visitType: encounter.visitType, segmentCount: encounter.segmentCount, rendered: 'verbatim' as const },
    );

  const draftSplit = snapshot.draft ? splitDraft(snapshot.draft.latestText, snapshot.draft.aiText, snapshot.headings) : null;
  const preserve =
    (mode === 'section_regen' || keptByClinician.length > 0) && snapshot.draft
      ? {
          contextItemId: snapshot.draft.itemId,
          versionNumber: snapshot.draft.versionNumber,
          // Every heading the call does not rewrite: calls + preserve always cover the template.
          sectionKeys: snapshot.headings.map((heading) => heading.key).filter((key) => !sections.some((section) => section.key === key)),
        }
      : null;

  const stoppedMedications = medicationRegisterOf(snapshot);
  const result: NotePlanV1 = {
    schema: NOTE_PLAN_SCHEMA,
    planId: options.planId,
    consultationId: snapshot.consultationId,
    tenantId: snapshot.tenantId,
    inputDigest: digestOf(snapshot, mode, sections, options.system, carryAiDraft),
    mode,
    model: { ...snapshot.model },
    budget: plan.budget,
    sources: {
      encounters: encounterSources,
      results: snapshot.results.map((item) => ({ contextItemId: item.itemId, versionNumber: item.versionNumber })),
      attachmentTranscripts: snapshot.attachmentTranscripts.map((item) => ({ contextItemId: item.itemId, versionNumber: item.versionNumber })),
      draft:
        snapshot.draft && draftSplit
          ? {
              contextItemId: snapshot.draft.itemId,
              versionNumber: snapshot.draft.versionNumber,
              clinicianSections: draftSplit.clinicianSections,
              aiSections: draftSplit.aiSections,
            }
          : null,
      preSummary: snapshot.preSummary?.text.trim()
        ? { contextItemId: snapshot.preSummary.itemId, versionNumber: snapshot.preSummary.versionNumber }
        : null,
    },
    system: options.system,
    blocks,
    headings: [...snapshot.headings],
    calls: options.systemGovernance ? plan.calls.map((call) => ({ ...call, systemGovernance: options.systemGovernance })) : plan.calls,
    coverage: {
      criticalFacts: model.criticalFacts,
      sourceIds: model.sourceIds,
      repairPasses: settings.repairPasses,
      ...(options.vitalLimits ? { vitalLimits: options.vitalLimits } : {}),
      ...(snapshot.ledgerOff ? { ledger: 'disabled' as const } : {}),
    },
    preserve,
    ...(stoppedMedications.length > 0 ? { stoppedMedications } : {}),
    ...(options.lateralityVocabulary ? { lateralityVocabulary: options.lateralityVocabulary } : {}),
    ...(snapshot.clinicalGuards
      ? {
          clinicalGuards: {
            thirdParty: snapshot.clinicalGuards.thirdParty,
            denial: snapshot.clinicalGuards.denial,
            keyChanges: snapshot.clinicalGuards.keyChanges,
          },
        }
      : {}),
  };
  return result;
}

// ------------------------------------------------------------------------------------------------
// The service
// ------------------------------------------------------------------------------------------------

export interface NoteComposeRequest {
  tenantId: string;
  consultationId: string;
  mode: NotePlanMode;
  sectionKeys?: readonly string[];
  /** The model the harness will generate with (`AiModel` slug or wire id); absent ⇒ the platform default text model. */
  model?: string | null;
  /**
   * The document template the note follows: the one the consultation's governing workflow FROZE
   * for its live session (the department's note shape — the same headings the finalizer is told
   * to keep). Absent ⇒ the tenant's default template.
   */
  documentTemplateSlug?: string | null;
  /** Inputs the caller has already rendered: background history and extra cited items. */
  extras?: {
    background?: NoteSourceSnapshot['background'];
    results?: NoteSnapshotResult[];
    identity?: NoteIdentity | null;
    medicationSpans?: readonly string[];
  };
  /**
   * The system message, or a function composing it beside the (uncounted) verbatim blocks. The
   * function may also return the composer's governance of it (TASK-1047 FC-2).
   */
  system: string | ((blocks: NoteBlock[]) => Promise<string | NoteComposedSystem>);
  /** TASK-1047 FC-2 — the composer's governance of a STRING `system`. */
  systemGovernance?: SystemGovernance | null;
  /** Recompose under a known id (a cache miss for a plan the harness was already handed). */
  planId?: string;
  /** `false` for a preview: nothing is cached. */
  cache?: boolean;
  /** `false` for a preview: never wait for a fact ledger to catch up. */
  waitForLedgers?: boolean;
}

/** TASK-1047 — a system message together with the composer's governance of it. */
export interface NoteComposedSystem {
  system: string;
  governance?: SystemGovernance | null;
  /** The PLATFORM / LANGUAGE / CONTRACT pieces the assembly emitted; registered before the plan is verified. */
  platformPieces?: readonly GovernedPieceInput[];
}

/** What a plan was composed FROM — ids only, so a cache miss can recompose the same plan. */
export interface NotePlanRecipe {
  consultationId: string;
  tenantId: string;
  mode: NotePlanMode;
  sectionKeys: string[];
  model: string | null;
  /** Absent on a recipe recorded before the field existed (the tenant default then applies). */
  documentTemplateSlug?: string | null;
}

export const NOTE_PLAN_RECIPE_REDIS_PREFIX = 'note-plan-recipe:';

/** TASK-1092 D1 — where a consultation's guardrail-judge outage start (epoch ms) is remembered. */
function safetyCheckOutageKey(tenantId: string, consultationId: string): string {
  return `note-safety-check:outage:${tenantId}:${consultationId}`;
}
/** A quiet gap this much longer than the bound (no composition saw the judge fail) starts a new outage. */
const SAFETY_CHECK_OUTAGE_GAP_SECONDS = 600;
/** The recipe outlives the plan so a late fetch can still recompose the plan it was handed. */
export const NOTE_PLAN_RECIPE_TTL_SECONDS = NOTE_PLAN_TTL_SECONDS * 12;

const ATTACHMENT_AUDIO_ORIGIN = 'attachment_audio';
const AI_DRAFT_CHANGE_REASON = 'ai_draft_v1';
const LEDGER_POLL_INTERVAL_MS = 2000;

function meta(item: ContextItemEntity): Record<string, unknown> {
  const value = item.metaData as unknown;
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** The hard exclusion list: these items never reach a plan, whichever finder returned them. */
function isExcluded(item: ContextItemEntity): boolean {
  const excluded: readonly string[] = NOTE_PLAN_EXCLUDED_ITEM_TYPES;
  return excluded.includes(String(item.type)) || excluded.includes(String(meta(item).subType ?? ''));
}

function byCreated(a: ContextItemEntity, b: ContextItemEntity): number {
  return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() || a.id.localeCompare(b.id);
}

// ------------------------------------------------------------------------------------------------
// TASK-1059 C-0 — the narrative context the runtime medical judge sees (OD-8)
// ------------------------------------------------------------------------------------------------

/** The refusal code when no narrative context is in scope (the code TEXT's 422 has always carried). */
export const CONTENT_BLOCKED_NOT_MEDICAL = 'CONTENT_BLOCKED_NOT_MEDICAL';

/** Background keys that are earlier-visit history; every other background entry (the style reference) is not context. */
const PRIOR_VISIT_BACKGROUND_KEYS: ReadonlySet<string> = HISTORY_BACKGROUND_KEYS;

const encounterJudgeId = (seq: number) => `encounter:${seq}`;
const backgroundJudgeId = (key: string) => `background:${key}`;

/**
 * The snapshot's NARRATIVE context as judge items: each encounter's transcript, legacy transcripts,
 * uploaded-audio transcripts, attachment text, the caller's case / work notes and highlights, and
 * earlier-visit history. Never judged: typed readings (vitals, test results), the pre-summary and the
 * draft (generated content), and the style reference.
 */
export function noteContextJudgeItems(
  snapshot: NoteSourceSnapshot,
  options: { callerResultIds: ReadonlySet<string>; typedReadingIds: ReadonlySet<string> },
): ContextJudgeItem[] {
  const items: ContextJudgeItem[] = [];
  const add = (id: string, kind: ContextJudgeItem['kind'], text: string) => {
    if (text.trim()) items.push({ id, kind, text });
  };
  for (const encounter of snapshot.encounters)
    add(encounterJudgeId(encounter.seq), 'transcript', encounter.segments.map((segment) => segment.text).join('\n'));
  for (const entry of snapshot.legacyTranscripts) add(entry.itemId, 'transcript', entry.text);
  for (const entry of snapshot.attachmentTranscripts) add(entry.itemId, 'attachment_text', entry.text);
  for (const entry of snapshot.results) {
    if (options.typedReadingIds.has(entry.itemId)) continue;
    add(entry.itemId, options.callerResultIds.has(entry.itemId) ? 'case_note' : 'attachment_text', entry.text);
  }
  for (const entry of snapshot.background)
    if (PRIOR_VISIT_BACKGROUND_KEYS.has(entry.key)) add(backgroundJudgeId(entry.key), 'prior_visit', entry.text);
  return items;
}

/** The snapshot without the items the judge excluded (an excluded encounter keeps its row, empty). */
export function withoutExcludedContext(snapshot: NoteSourceSnapshot, excluded: ReadonlySet<string>): NoteSourceSnapshot {
  if (excluded.size === 0) return snapshot;
  // An encounter's fact ledger is built from its segments AND its uploaded audio: either one left
  // out makes the ledger carry facts the plan no longer shows, so it is dropped (the encounter
  // then stays verbatim, exactly like one whose ledger is not current).
  const staleLedgers = new Set(
    snapshot.attachmentTranscripts.filter((entry) => excluded.has(entry.itemId) && entry.encounterSeq !== null).map((entry) => entry.encounterSeq),
  );
  return {
    ...snapshot,
    encounters: snapshot.encounters.map((encounter) =>
      excluded.has(encounterJudgeId(encounter.seq))
        ? { ...encounter, segments: [], ledger: null }
        : staleLedgers.has(encounter.seq)
          ? { ...encounter, ledger: null }
          : encounter,
    ),
    legacyTranscripts: snapshot.legacyTranscripts.filter((entry) => !excluded.has(entry.itemId)),
    attachmentTranscripts: snapshot.attachmentTranscripts.filter((entry) => !excluded.has(entry.itemId)),
    results: snapshot.results.filter((entry) => !excluded.has(entry.itemId)),
    background: snapshot.background.filter((entry) => !excluded.has(backgroundJudgeId(entry.key))),
  };
}

/** TASK-1177 — how a composition reads the fact ledgers (see `NoteInputComposerService.composeWith`). */
type LedgerReadMode = 'read' | 'skip' | 'on-demand';

@Injectable()
export class NoteInputComposerService {
  private readonly logger = new Logger(NoteInputComposerService.name);

  constructor(
    private readonly contextItemRepository: ContextItemRepository,
    private readonly aiModelRepository: AiModelRepository,
    @Inject(NoteTokenCounterToken) private readonly tokenCounter: NoteTokenCounter,
    @Optional() private readonly secretsService?: SecretsService,
    @Optional() @Inject(EffectiveSettingsService) private readonly effectiveSettings?: EffectiveSettingsService,
    @Optional() @Inject(ConsultationEncounterRepository) private readonly encounterRepository?: ConsultationEncounterRepository,
    @Optional() @Inject(IRedisCacheService) private readonly redisCache?: IRedisCacheService,
    // The template's headings decide the sections and the calls; absent ⇒ the latest note's own headings.
    @Optional() @Inject(IDocumentTemplateService) private readonly documentTemplates?: Pick<IDocumentTemplateService, 'resolveForGeneration'>,
    @Optional() @Inject(ContextItemVersionRepository) private readonly contextItemVersionRepository?: ContextItemVersionRepository,
    // Warm start (`warmStartEnabled`, tenant → SYSTEM) decides whether the previous AI draft is carried.
    @Optional() @Inject(HarnessPolicyService) private readonly harnessPolicyService?: Pick<HarnessPolicyService, 'getEffectivePolicy'>,
    // TASK-1047 FC-4 — verifies the plan's system message. Unwired ⇒ no call carries governance, so
    // the harness's system prompt is screened as untrusted — the safe direction.
    @Optional() @Inject(IGovernedPromptRegistry) private readonly governedPrompts?: IGovernedPromptRegistry,
    // TASK-1050 — the resolved `item_excluded` holds. Unwired ⇒ only WITHHELD items are skipped.
    @Optional() @Inject(GuardrailNoticeRepository) private readonly guardrailNotices?: Pick<GuardrailNoticeRepository, 'findAll'>,
    // TASK-1059 C-0 — the runtime medical judge over the gathered NARRATIVE context, before it is
    // combined with the prompt. Unwired ⇒ nothing is judged here (unit fixtures).
    @Optional() @Inject(IContextMedicalJudgeService) private readonly contextJudge?: IContextMedicalJudgeService,
    // TASK-1079 r10 (#7) — whether an encounter's ledger job is still live (retrying). Unwired ⇒ the
    // configured wait alone bounds the wait (the earlier behaviour).
    @Optional() @Inject(FactLedgerJobProbeToken) private readonly ledgerJobs?: FactLedgerJobProbe,
    // TASK-1092 lane DT — with no slug named, the plan follows the consultation's OWN Document
    // template (department + visit type), never the tenant default / platform SOAP shape.
    @Optional() @Inject(ConsultationRepository) private readonly consultationRepository?: Pick<ConsultationRepository, 'findById'>,
    @Optional() @Inject(ExpectedNoteTemplateService) private readonly expectedNoteTemplates?: Pick<ExpectedNoteTemplateService, 'forConsultation'>,
    // TASK-1177 — the fact-ledger policy. Off ⇒ no ledger is read or waited for, and a note that does
    // not fit without one builds its earlier encounters' ledgers on demand (OD-7). Unwired ⇒ on.
    @Optional() @Inject(FactLedgerPolicyService) private readonly ledgerPolicy?: Pick<FactLedgerPolicyService, 'resolve'>,
  ) {}

  /**
   * TASK-1047 FC-4 — the `system_governance` the harness may forward for this plan's system message,
   * or `null`. Never throws: a registry failure composes the plan ungoverned (screened as untrusted).
   */
  /**
   * TASK-1047 V7 — the note's own PLATFORM / LANGUAGE / CONTRACT pieces are registered (and awaited) before
   * the plan is verified; without this they were never registered and no note plan was ever governed.
   * Never throws: a failure leaves the plan ungoverned, which apps/text then screens in full.
   */
  private async registerPlatformPieces(tenantId: string, pieces: readonly GovernedPieceInput[] | undefined): Promise<void> {
    if (!this.governedPrompts || !pieces || pieces.length === 0) return;
    try {
      await this.governedPrompts.registerPlatformPieces(pieces, tenantId);
    } catch (error) {
      this.logger.warn({
        message: 'Platform prompt-piece registration failed for a note plan',
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  }

  private async verifySystemGovernance(tenantId: string, system: string, governance: SystemGovernance | null): Promise<SystemGovernanceWire | null> {
    if (!this.governedPrompts || !governance) return null;
    try {
      return await governedSystemWire(this.governedPrompts, { system, governance, tenantId });
    } catch (error) {
      this.logger.warn({
        message: 'Governed-prompt lookup failed; the note plan is composed without system governance',
        composedDigest: governance.composedDigest,
        error: error instanceof Error ? error.name : 'unknown',
      });
      return null;
    }
  }

  /** Compose (and, unless a preview, cache) the plan plus the preserved section text a regenerate needs. */
  async compose(request: NoteComposeRequest): Promise<NotePlanEnvelope> {
    // TASK-1092 lane DT — a request naming no template plans against the consultation's own one.
    if (!request.documentTemplateSlug) {
      const expected = await this.expectedTemplateSlug(request.consultationId);
      if (expected) request = { ...request, documentTemplateSlug: expected };
    }
    const ledgerOff = await this.isLedgerOff(request);
    if (!ledgerOff) return this.composeWith(request, 'read');
    const planId = request.planId ?? generateId();
    try {
      return await this.composeWith({ ...request, planId }, 'skip');
    } catch (error) {
      // TASK-1177 OD-7 — off, and the note does not fit without a ledger: build the earlier
      // encounters' ledgers on demand (the only blocks the planner can reduce) and compose again.
      if (!(error instanceof NoteInputExceedsContextError) || !this.ledgerJobs?.enqueue) throw error;
      this.logger.log({
        message: 'Fact ledger off but the note does not fit without one — building earlier encounters’ ledgers on demand',
        consultationId: request.consultationId,
        requiredTokens: error.requiredTokens,
        contextWindow: error.contextWindow,
      });
      return this.composeWith({ ...request, planId }, 'on-demand');
    }
  }

  /** TASK-1177 — whether the fact-ledger policy is off for this consultation. Unwired ⇒ on. */
  private async isLedgerOff(request: NoteComposeRequest): Promise<boolean> {
    if (!this.ledgerPolicy) return false;
    const policy = await this.ledgerPolicy.resolve({ tenantId: request.tenantId, consultationId: request.consultationId });
    return !policy.enabled;
  }

  /**
   * One composition. `ledgers`: `read` — the encounters' current ledgers, waited for (the ledger is
   * on); `skip` — none (the ledger is off); `on-demand` — off, but the earlier encounters' ledgers are
   * queued now and waited for, because the note did not fit without them.
   */
  private async composeWith(request: NoteComposeRequest, ledgers: LedgerReadMode): Promise<NotePlanEnvelope> {
    const settings = await this.resolveSettings(request.tenantId);
    const model = await this.resolveModel(request.tenantId, request.model ?? null);
    const planId = request.planId ?? generateId();
    const gathered = await this.gather(request, model, settings.ledgerWaitSeconds, ledgers);
    const clinicalGuards = await resolveClinicalGuards(this.effectiveSettings, request.tenantId, this.logger);
    const snapshot = await this.judgeContext(request, { ...gathered, clinicalGuards }, planId);
    const carryAiDraft = await this.resolveCarryAiDraft(request.tenantId);
    const composedSystem = typeof request.system === 'string' ? request.system : await request.system(previewNoteBlocks(snapshot, carryAiDraft));
    const system = typeof composedSystem === 'string' ? composedSystem : composedSystem.system;
    const governance = typeof composedSystem === 'string' ? (request.systemGovernance ?? null) : (composedSystem.governance ?? null);
    if (typeof composedSystem !== 'string') await this.registerPlatformPieces(request.tenantId, composedSystem.platformPieces);
    const systemGovernance = await this.verifySystemGovernance(request.tenantId, system, governance);
    const plan = await composeFromSnapshot(snapshot, {
      systemGovernance,
      mode: request.mode,
      carryAiDraft,
      sectionKeys: request.sectionKeys,
      system,
      settings: { ...settings.budget, parallel: await this.resolveParallel(model.provider, model.contextWindow, request.tenantId) },
      lateralityVocabulary: settings.lateralityVocabulary,
      vitalLimits: settings.vitalLimits,
      planId,
      counter: (texts) =>
        this.tokenCounter.count(texts, {
          tenantId: request.tenantId,
          provider: model.provider,
          model: model.wireModelId,
          providerOverrides: null,
          allowEstimate: settings.allowEstimate,
        }),
    });
    const previousSections = previousSectionsOf(snapshot);
    const envelope: NotePlanEnvelope = {
      plan,
      preservedSections: preservedSectionsOf(snapshot, plan),
      ...(previousSections.length > 0 ? { previousSections } : {}),
    };
    if (request.cache !== false) {
      await this.store(envelope, {
        consultationId: request.consultationId,
        tenantId: request.tenantId,
        mode: request.mode,
        sectionKeys: [...(request.sectionKeys ?? [])],
        model: request.model ?? null,
        ...(request.documentTemplateSlug ? { documentTemplateSlug: request.documentTemplateSlug } : {}),
      });
    }
    return envelope;
  }

  /**
   * TASK-1059 C-0 / OD-9 — judge the snapshot's narrative context and leave out what is off scope.
   * A preview (`cache: false`) names no consultation, so it raises no notice. Nothing in scope is a
   * 422 `CONTENT_BLOCKED_NOT_MEDICAL`; no verdict is a retryable 503 `GUARDRAIL_UNAVAILABLE`.
   */
  private async judgeContext(request: NoteComposeRequest, snapshot: NoteSourceSnapshot, planId: string): Promise<NoteSourceSnapshot> {
    if (!this.contextJudge) return snapshot;
    const items = noteContextJudgeItems(snapshot, {
      callerResultIds: new Set((request.extras?.results ?? []).map((entry) => entry.itemId)),
      typedReadingIds: await this.typedReadingIds(request.consultationId),
    });
    let result;
    try {
      result = await this.contextJudge.judge({
        tenantId: request.tenantId,
        ...(request.cache === false ? {} : { consultationId: request.consultationId }),
        items,
        requestId: planId,
      });
    } catch (error) {
      if (error instanceof ContextJudgeUnavailableError) {
        if (request.cache !== false && (await this.safetyCheckOutageExceeded(request.tenantId, request.consultationId))) {
          throw new ServiceUnavailableException({
            code: SAFETY_CHECK_UNAVAILABLE,
            message: 'The safety check has been unavailable for too long, so the note was not written. Retry once it is back.',
            retryable: true,
          });
        }
        throw new ServiceUnavailableException({
          code: error.code,
          message: 'The safety guardrail is temporarily unavailable. Please retry shortly.',
          retryable: true,
        });
      }
      throw error;
    }
    if (request.cache !== false) await this.forgetSafetyCheckOutage(request.tenantId, request.consultationId);
    if (result.refused) {
      throw new UnprocessableEntityException({
        code: CONTENT_BLOCKED_NOT_MEDICAL,
        message: 'The consultation context was not classified as clinical content and was blocked by the guardrail.',
        retryable: false,
      });
    }
    return withoutExcludedContext(snapshot, new Set(result.excludedIds));
  }

  /**
   * TASK-1092 D1 — record this failure of the judge for the consultation's note and answer whether
   * the outage has now lasted at least the governed bound. The outage starts at the first failure
   * and is kept while failures keep coming (the marker's TTL is refreshed on each, so a quiet gap
   * longer than the bound plus ten minutes starts a new one); a verdict forgets it. Never throws: an
   * unreadable marker or bound means "keep waiting" — the retryable answer, never a failure on a guess.
   */
  private async safetyCheckOutageExceeded(tenantId: string, consultationId: string): Promise<boolean> {
    if (!this.redisCache) return false;
    const key = safetyCheckOutageKey(tenantId, consultationId);
    const now = Date.now();
    const boundSeconds = await this.resolveSafetyCheckBoundSeconds(tenantId);
    try {
      const raw = await this.redisCache.get(key);
      const recorded = raw === null ? Number.NaN : Number(raw);
      const since = Number.isFinite(recorded) && recorded <= now ? recorded : now;
      await this.redisCache.setex(key, boundSeconds + SAFETY_CHECK_OUTAGE_GAP_SECONDS, String(since));
      const exceeded = now - since >= boundSeconds * 1000;
      if (exceeded) {
        this.logger.warn({
          message: 'Guardrail judge unavailable for longer than the bound — the note fails closed with SAFETY_CHECK_UNAVAILABLE',
          consultationId,
          unavailableForSeconds: Math.round((now - since) / 1000),
          boundSeconds,
        });
      }
      return exceeded;
    } catch (error) {
      this.logger.warn({
        message: 'Safety-check outage marker unreadable — the note keeps waiting',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  private async forgetSafetyCheckOutage(tenantId: string, consultationId: string): Promise<void> {
    if (!this.redisCache) return;
    try {
      await this.redisCache.del(safetyCheckOutageKey(tenantId, consultationId));
    } catch {
      // swallow-ok: a stale marker expires on its own TTL; at worst one later outage is measured from it
    }
  }

  /** The governed bound (tenant → SYSTEM); absent, out of range or unresolvable ⇒ the default. */
  private async resolveSafetyCheckBoundSeconds(tenantId: string): Promise<number> {
    const fallback = NOTE_COMPOSITION_DEFAULTS.safetyCheckUnavailableMaxWaitSeconds;
    if (!this.effectiveSettings) return fallback;
    try {
      const { value } = await this.effectiveSettings.resolveEffective(NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_KEY, { tenantId });
      return typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_MIN &&
        value <= NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_MAX
        ? value
        : fallback;
    } catch (error) {
      this.logger.warn({
        message: 'Safety-check wait setting unresolved — using its default',
        error: error instanceof Error ? error.message : String(error),
      });
      return fallback;
    }
  }

  /**
   * The ids the clinic's typed vitals set rides under (its latest item, or the harness's fallback id),
   * and the encounter that item was stored on (`null` when unknown).
   */
  private async clinicVitalsSource(consultationId: string): Promise<{ ids: Set<string>; encounterSeq: number | null }> {
    const ids = new Set([`${consultationId}:${CLIENT_VITALS_KIND_KEY}`]);
    let encounterSeq: number | null = null;
    try {
      const item = await this.contextItemRepository.findLatestByKindKey(consultationId, CLIENT_VITALS_KIND_KEY);
      if (item) {
        ids.add(item.id);
        if (typeof item.encounterSeq === 'number') encounterSeq = item.encounterSeq;
      }
    } catch {
      // swallow-ok: an unreadable item only loses the supersession note; the reading itself is carried
    }
    return { ids, encounterSeq };
  }

  /** The ids the clinic's TYPED readings (vitals, test results) ride under — never judged (OD-8). */
  private async typedReadingIds(consultationId: string): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const kindKey of [CLIENT_VITALS_KIND_KEY, CLIENT_INVESTIGATIONS_KIND_KEY]) {
      // The id the harness labels a reading with when its item is unreadable.
      ids.add(`${consultationId}:${kindKey}`);
      const item = await this.contextItemRepository.findLatestByKindKey(consultationId, kindKey).catch(() => null);
      if (item) ids.add(item.id);
    }
    return ids;
  }

  /** The cached plan (+ preserved sections), only for the consultation and tenant it was composed for; `null` on a miss. */
  async loadEnvelope(tenantId: string, consultationId: string, planId: string): Promise<NotePlanEnvelope | null> {
    const raw = await this.cacheGet(`${NOTE_PLAN_REDIS_PREFIX}${planId}`);
    if (!raw) return null;
    try {
      const parsed = notePlanEnvelopeSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return null;
      const { plan } = parsed.data;
      return plan.tenantId === tenantId && plan.consultationId === consultationId ? parsed.data : null;
    } catch {
      return null;
    }
  }

  async loadRecipe(planId: string): Promise<NotePlanRecipe | null> {
    const raw = await this.cacheGet(`${NOTE_PLAN_RECIPE_REDIS_PREFIX}${planId}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as NotePlanRecipe;
    } catch {
      return null;
    }
  }

  // ----------------------------------------------------------------------------------------------

  private async store(envelope: NotePlanEnvelope, recipe: NotePlanRecipe): Promise<void> {
    const { plan } = envelope;
    if (!this.redisCache) return;
    try {
      await this.redisCache.setex(`${NOTE_PLAN_REDIS_PREFIX}${plan.planId}`, NOTE_PLAN_TTL_SECONDS, JSON.stringify(envelope));
      await this.redisCache.setex(`${NOTE_PLAN_RECIPE_REDIS_PREFIX}${plan.planId}`, NOTE_PLAN_RECIPE_TTL_SECONDS, JSON.stringify(recipe));
    } catch (error) {
      // A lost cache entry is recomposed on the harness's fetch; it must not fail the composition.
      this.logger.warn({
        message: 'Note plan cache write failed — the harness fetch will recompose it',
        consultationId: plan.consultationId,
        planId: plan.planId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async cacheGet(key: string): Promise<string | null> {
    if (!this.redisCache) return null;
    try {
      return await this.redisCache.get(key);
    } catch (error) {
      this.logger.warn({
        message: 'Note plan cache read failed',
        key: key.split(':')[0],
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async resolveSettings(tenantId: string): Promise<{
    budget: NoteCompositionSettings;
    allowEstimate: boolean;
    ledgerWaitSeconds: number;
    lateralityVocabulary: NoteLateralityVocabulary | null;
    vitalLimits: NoteVitalLimits | null;
  }> {
    const read = async <T>(key: string, fallback: T, accept: (value: unknown) => value is T): Promise<T> => {
      if (!this.effectiveSettings) return fallback;
      try {
        const { value } = await this.effectiveSettings.resolveEffective(key, { tenantId });
        return accept(value) ? value : fallback;
      } catch (error) {
        this.logger.warn({
          message: 'Note composition setting unresolved — using its default',
          key,
          error: error instanceof Error ? error.message : String(error),
        });
        return fallback;
      }
    };
    const int =
      (min: number, max: number) =>
      (value: unknown): value is number =>
        typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
    const isRatio = (value: unknown): value is number => typeof value === 'number' && value > 0 && value <= 1;
    const isBool = (value: unknown): value is boolean => typeof value === 'boolean';
    const d = NOTE_COMPOSITION_DEFAULTS;
    return {
      budget: {
        singlePassRatio: await read(NOTE_BUDGET_SINGLE_PASS_RATIO_KEY, d.singlePassRatio as number, isRatio),
        safetyTokens: await read(NOTE_BUDGET_SAFETY_TOKENS_KEY, d.safetyTokens as number, int(0, 8192)),
        outputTokensPerSection: await read(NOTE_BUDGET_OUTPUT_TOKENS_PER_SECTION_KEY, d.outputTokensPerSection as number, int(32, 4096)),
        outputOverheadTokens: await read(NOTE_BUDGET_OUTPUT_OVERHEAD_TOKENS_KEY, d.outputOverheadTokens as number, int(0, 4096)),
        maxCallOutputTokens: await read(NOTE_BUDGET_MAX_CALL_OUTPUT_TOKENS_KEY, d.maxCallOutputTokens as number, int(1024, 32768)),
        maxSectionGroups: await read(NOTE_BUDGET_MAX_SECTION_GROUPS_KEY, d.maxSectionGroups as number, int(1, 10)),
        repairPasses: await read(NOTE_COVERAGE_REPAIR_PASSES_KEY, d.repairPasses as number, int(0, 1)),
      },
      allowEstimate: await read(NOTE_TOKENIZER_ALLOW_ESTIMATE_KEY, d.allowEstimate as boolean, isBool),
      ledgerWaitSeconds: await read(NOTE_LEDGER_WAIT_SECONDS_KEY, d.ledgerWaitSeconds as number, int(0, 600)),
      lateralityVocabulary: await read(
        NOTE_LATERALITY_FLAGS_KEY,
        null,
        (value: unknown): value is NoteLateralityVocabulary | null => lateralityVocabularyProblem(value) === undefined && value !== undefined,
      ),
      vitalLimits: await read(
        NOTE_VITAL_LIMITS_KEY,
        null,
        (value: unknown): value is NoteVitalLimits | null => vitalLimitsProblem(value) === undefined,
      ),
    };
  }

  /**
   * TASK-1069 S4 — the platform's latency-grouping switch and group cap, and the KV budget the groups
   * are checked against. Only an LM Studio model has a KV pool: its user-lane budget is
   * `floor(lmStudio.serving.contextLength x finalizeKvBudgetFraction)`, exactly what apps/text admits
   * calls against; when the pool size is unresolvable, the model's own window stands in for it (the
   * served window is never smaller than the declared one). Any other provider has no pool (`null`).
   */
  private async resolveParallel(provider: string, contextWindow: number, tenantId: string): Promise<NoteParallelSettings> {
    const value = async (key: string): Promise<unknown> => {
      if (!this.effectiveSettings) return undefined;
      try {
        return (await this.effectiveSettings.resolveEffective(key, { tenantId })).value;
      } catch {
        return undefined;
      }
    };
    const enabled = (await value(NOTE_PARALLEL_ENABLED_KEY)) === true;
    const groups = await value(NOTE_PARALLEL_MAX_GROUPS_KEY);
    const maxGroups =
      typeof groups === 'number' && Number.isInteger(groups) && groups >= 2 && groups <= 6 ? groups : NOTE_COMPOSITION_DEFAULTS.parallelMaxGroups;
    if (!LM_STUDIO_PROVIDERS.has(provider)) return { enabled, maxGroups, kvBudgetTokens: null };
    const fractionValue = await value(LM_STUDIO_FINALIZE_KV_FRACTION_KEY);
    const fraction =
      typeof fractionValue === 'number' && fractionValue >= 0.1 && fractionValue <= 0.9 ? fractionValue : LM_STUDIO_FINALIZE_KV_FRACTION_DEFAULT;
    const served = await value('lmStudio.serving.contextLength');
    const pool = typeof served === 'number' && Number.isInteger(served) && served > 1 ? served : contextWindow;
    return { enabled, maxGroups, kvBudgetTokens: lmStudioKvBudgets(pool, pool, fraction).finalizeKvBudgetTokens };
  }

  /**
   * Whether the previous AI draft is an input: the effective `HarnessPolicy.warmStartEnabled` for
   * the tenant. Only an explicit `true` carries it — no opinion means OFF, as everywhere else on the
   * platform. An unwired policy service or a failed lookup withholds it too; a governance read never
   * fails a composition. Clinician-edited sections are carried regardless.
   */
  private async resolveCarryAiDraft(tenantId: string): Promise<boolean> {
    if (!this.harnessPolicyService) return false;
    try {
      const effective = await this.harnessPolicyService.getEffectivePolicy(tenantId);
      return effective.warmStartEnabled === true;
    } catch (error) {
      this.logger.warn({
        message: 'Harness policy unresolved — the previous AI draft is withheld',
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * The model the note will be generated with, from its `AiModel` row: tenant row first, SYSTEM on
   * absence; a reference may be the slug or the wire id. The context window is the row's declared
   * one — undeclared fails closed, nothing is substituted.
   */
  private async resolveModel(tenantId: string, reference: string | null): Promise<NotePlanModel> {
    const row = reference ? await this.modelByReference(tenantId, reference) : await this.platformDefaultTextModel();
    if (!row) {
      throw new NoteModelUnavailableError(
        'NOTE_MODEL_UNRESOLVED',
        reference ? `Model '${reference}' is not visible to this tenant.` : 'No platform default text-generation model is elected.',
      );
    }
    const contextWindow = declaredContextLengthOf(row);
    if (contextWindow === null) {
      throw new NoteModelUnavailableError(
        'NOTE_MODEL_CONTEXT_UNDECLARED',
        `Model '${row.slug}' declares no context window; the note budget cannot be planned.`,
      );
    }
    const provider = row.provider === 'azure' ? 'azure-openai' : row.provider;
    if (!row.wireModelId || !provider) {
      throw new NoteModelUnavailableError('NOTE_MODEL_UNRESOLVED', `Model '${row.slug}' has no routable provider or wire id.`);
    }
    return { slug: row.slug, wireModelId: row.wireModelId, provider, contextWindow };
  }

  private async modelByReference(tenantId: string, reference: string): Promise<AiModelEntity | null> {
    const bySlug = async (owner: string) => this.aiModelRepository.findBySlug(owner, reference);
    const own = tenantId === SYSTEM_TENANT_ID ? null : await bySlug(tenantId);
    if (own) return own;
    const shared = await bySlug(SYSTEM_TENANT_ID);
    if (shared) return shared;
    const textModels = await this.aiModelRepository.findByTaskTypeSharedRead(ModelTaskType.TEXT_GENERATION);
    const matching = textModels.filter((row) => row.wireModelId === reference);
    return matching.find((row) => row.tenantId === tenantId) ?? matching.find((row) => row.tenantId === SYSTEM_TENANT_ID) ?? null;
  }

  private async platformDefaultTextModel(): Promise<AiModelEntity | null> {
    const rows = await this.aiModelRepository.findPlatformDefaultsFor(SYSTEM_TENANT_ID, AiTaskKind.TEXT_GENERATION);
    return rows[0] ?? null;
  }

  /** The consultation's own Document template slug (department + visit type), or `null`. Never throws. */
  private async expectedTemplateSlug(consultationId: string): Promise<string | null> {
    if (!this.expectedNoteTemplates || !this.consultationRepository) return null;
    try {
      const consultation = await this.consultationRepository.findById(consultationId);
      if (!consultation) return null;
      return (await this.expectedNoteTemplates.forConsultation(consultation))?.slug ?? null;
    } catch (error) {
      this.logger.warn({
        message: 'Consultation document template unresolved — planning against the tenant default',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async resolveHeadings(tenantId: string, slug?: string | null): Promise<NoteHeading[]> {
    if (!this.documentTemplates) return [];
    try {
      const resolved = await this.documentTemplates.resolveForGeneration(tenantId, slug ?? undefined);
      // TASK-1107 F2 — each section's own instruction rides on its heading; the harness states it
      // in that section's schema description. A blank one is no instruction.
      return (resolved.compiled?.checklist ?? [])
        .filter((entry) => entry.key && entry.title)
        .map((entry) => {
          const instruction = typeof entry.instruction === 'string' ? entry.instruction.trim() : '';
          // BUG-098 — so does BULLETS; no other form changes how the harness writes a section.
          return {
            key: entry.key,
            title: entry.title,
            ...(instruction ? { instruction } : {}),
            ...(entry.form === 'BULLETS' ? { form: entry.form } : {}),
          };
        });
    } catch (error) {
      this.logger.warn({
        message: 'Document template unresolved — planning against the note’s own headings',
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private async gather(
    request: NoteComposeRequest,
    model: NotePlanModel,
    ledgerWaitSeconds: number,
    ledgers: LedgerReadMode = 'read',
  ): Promise<NoteSourceSnapshot> {
    const { consultationId, tenantId } = request;
    const decrypt = contextItemDecryptor(this.contextItemRepository, this.secretsService);
    const text = async (item: ContextItemEntity): Promise<string> => ((await decrypt(item)) ?? '').trim();
    // TASK-1050 — a WITHHELD item, or a BLOCKED one its hold excluded, never reaches an LLM.
    const guardrailExcluded = await loadGuardrailExcludedItemIds(this.guardrailNotices, tenantId, consultationId);
    const skip = (item: ContextItemEntity): boolean => isExcluded(item) || isGuardrailExcludedItem(item, guardrailExcluded);

    const segmentItems = (await this.contextItemRepository.findSegments(consultationId)).filter((item) => !skip(item));
    const transcriptItems = (await this.contextItemRepository.findTranscripts(consultationId)).filter((item) => !skip(item)).sort(byCreated);
    const audioItems = transcriptItems.filter((item) => meta(item).origin === ATTACHMENT_AUDIO_ORIGIN);

    const attachmentTranscripts: NoteSourceSnapshot['attachmentTranscripts'] = [];
    for (const item of audioItems) {
      const body = await text(item);
      if (!body) continue;
      const seq =
        typeof item.encounterSeq === 'number'
          ? item.encounterSeq
          : typeof meta(item).encounterSeq === 'number'
            ? (meta(item).encounterSeq as number)
            : null;
      attachmentTranscripts.push({ itemId: item.id, versionNumber: item.currentVersionNumber, encounterSeq: seq, text: body });
    }

    const visitTypes = new Map<number, string | null>();
    const startedAts = new Map<number, string>();
    let consultationDay: string | null = null;
    if (this.encounterRepository) {
      try {
        let latestSeq = Number.NEGATIVE_INFINITY;
        for (const row of await this.encounterRepository.findByConsultation(consultationId)) {
          visitTypes.set(row.seq, row.visitType ?? null);
          const started = row.startedAt instanceof Date ? row.startedAt : row.startedAt ? new Date(row.startedAt) : null;
          if (started && !Number.isNaN(started.getTime())) startedAts.set(row.seq, started.toISOString());
          if (row.seq > latestSeq && started && !Number.isNaN(started.getTime())) {
            latestSeq = row.seq;
            consultationDay = started.toISOString().slice(0, 10);
          }
        }
      } catch (error) {
        this.logger.warn({
          message: 'Encounter rows unreadable — visit types unknown',
          consultationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const bySeq = new Map<number, ContextItemEntity[]>();
    for (const item of segmentItems) {
      const seq = item.encounterSeq ?? 1;
      bySeq.set(seq, [...(bySeq.get(seq) ?? []), item]);
    }
    const seqs = [...new Set([...bySeq.keys(), ...visitTypes.keys()])].sort((a, b) => a - b);

    const encounters: NoteSnapshotEncounter[] = [];
    for (const seq of seqs) {
      const items = [...(bySeq.get(seq) ?? [])].sort((a, b) => (a.segmentSeq ?? 0) - (b.segmentSeq ?? 0));
      const segments: NoteSnapshotSegment[] = [];
      for (const item of items) {
        const body = await text(item);
        if (!body) continue;
        segments.push({
          id: item.id,
          versionNumber: item.currentVersionNumber,
          segmentSeq: item.segmentSeq ?? 0,
          speaker: item.speaker ?? null,
          t0Ms: item.t0Ms ?? null,
          text: body,
        });
      }
      encounters.push({ seq, visitType: visitTypes.get(seq) ?? null, segments, ledger: null, startedAt: startedAts.get(seq) ?? null });
    }
    if (ledgers !== 'skip') {
      // TASK-1177 OD-7 — on demand, only the encounters before the latest: the planner reduces
      // nothing else, so the latest encounter's ledger would cost an extraction for no fit.
      const latestSeq = Math.max(...encounters.filter((encounter) => encounter.segments.length > 0).map((encounter) => encounter.seq));
      await this.attachCurrentLedgers(
        tenantId,
        consultationId,
        ledgers === 'on-demand' ? encounters.filter((encounter) => encounter.seq < latestSeq) : encounters,
        bySeq,
        audioItems,
        request.waitForLedgers === false ? 0 : ledgerWaitSeconds,
        decrypt,
        { enqueueMissing: ledgers === 'on-demand' },
      );
    }

    const legacyTranscripts: NoteSnapshotText[] = [];
    if (segmentItems.length === 0) {
      for (const item of transcriptItems.filter((candidate) => meta(candidate).origin === undefined)) {
        const body = await text(item);
        if (body) legacyTranscripts.push({ itemId: item.id, versionNumber: item.currentVersionNumber, text: body });
      }
    }

    const results: NoteSnapshotText[] = [];
    for (const item of (await this.contextItemRepository.findAttachments(consultationId)).filter((candidate) => !skip(candidate)).sort(byCreated)) {
      const extracted = typeof meta(item).extractedText === 'string' ? (meta(item).extractedText as string).trim() : '';
      const body = extracted || (await text(item));
      if (body) results.push({ itemId: item.id, versionNumber: item.currentVersionNumber, text: body });
    }
    const vitals = await this.clinicVitalsSource(consultationId);
    results.push(
      ...(request.extras?.results ?? [])
        .filter((entry) => entry.text.trim())
        .map((entry) =>
          vitals.ids.has(entry.itemId)
            ? { ...entry, clinicVitals: true, ...(vitals.encounterSeq !== null ? { encounterSeq: vitals.encounterSeq } : {}) }
            : entry,
        ),
    );

    const preSummaries = (await this.contextItemRepository.findPreSummaries(consultationId)).filter((item) => !skip(item)).sort(byCreated);
    const latestPreSummary = preSummaries[preSummaries.length - 1];
    const preSummaryText = latestPreSummary ? await text(latestPreSummary) : '';

    const draft = await this.readDraft(consultationId, text, skip);
    let headings = await this.resolveHeadings(tenantId, request.documentTemplateSlug);
    if (headings.length === 0 && draft) {
      headings = [...noteSections(draft.latestText, [])].map(([key, section]) => ({ key, title: section.title }));
    }

    return {
      consultationId,
      tenantId,
      model,
      headings,
      encounters,
      legacyTranscripts,
      preSummary:
        latestPreSummary && preSummaryText
          ? { itemId: latestPreSummary.id, versionNumber: latestPreSummary.currentVersionNumber, text: preSummaryText }
          : null,
      background: (request.extras?.background ?? []).filter((entry) => entry.text.trim()),
      results,
      attachmentTranscripts,
      draft,
      consultationDay,
      ...(request.extras?.identity ? { identity: request.extras.identity } : {}),
      ...(request.extras?.medicationSpans ? { medicationSpans: request.extras.medicationSpans } : {}),
      ...(ledgers === 'read' ? {} : { ledgerOff: true }),
    };
  }

  /**
   * Attach each encounter's ledger when it is CURRENT — built from exactly the segment and audio
   * versions there are now. A missing or stale ledger is waited for (bounded); after the wait the
   * encounter simply has none, which keeps it verbatim and leaves its facts out of the coverage set.
   *
   * TASK-1079 r10 (#7) — `waitSeconds` bounds the wait for a ledger nobody is building. While a
   * missing ledger's job is still live (waiting, running, or delayed for a retry) the wait goes on,
   * for at most one more `waitSeconds`: e2e r10 encounter 1's job retried past a failed input judge,
   * built the ledger 14 s after the 120 s wait ran out, and the note went out "not checked".
   */
  private async attachCurrentLedgers(
    tenantId: string,
    consultationId: string,
    encounters: NoteSnapshotEncounter[],
    segmentsBySeq: ReadonlyMap<number, ContextItemEntity[]>,
    audioItems: readonly ContextItemEntity[],
    waitSeconds: number,
    decrypt: (item: ContextItemEntity) => Promise<string | null>,
    options: { enqueueMissing?: boolean } = {},
  ): Promise<void> {
    const deadline = Date.now() + waitSeconds * 1000;
    let enqueued = !options.enqueueMissing;
    const liveDeadline = deadline + waitSeconds * 1000;
    let extended = false;
    let retriedFailed = false;
    for (;;) {
      const missing: number[] = [];
      const expectedDigests = new Map<number, string>();
      for (const encounter of encounters) {
        if (encounter.ledger) continue;
        const segments = segmentsBySeq.get(encounter.seq) ?? [];
        const audio = audioItems.filter((item) => (item.encounterSeq ?? meta(item).encounterSeq) === encounter.seq);
        // TASK-1177 follow-up — an encounter heard only through an uploaded audio file has a ledger too
        // (its input is the segments PLUS the encounter's audio transcripts); only one with neither has none.
        if (encounter.segments.length === 0 && audio.length === 0) continue;
        const expected = computeInputDigest(
          segments.map((s) => ({ id: s.id, versionNumber: s.currentVersionNumber })),
          audio.map((a) => ({ id: a.id, versionNumber: a.currentVersionNumber })),
        );
        const item = await this.contextItemRepository.findEncounterArtifact(consultationId, ContextItemType.FACT_LEDGER, encounter.seq);
        const ledger = item && !isExcluded(item) ? parseStoredLedger(await decrypt(item)) : null;
        if (item && ledger && ledger.inputDigest === expected) {
          encounter.ledger = { itemId: item.id, versionNumber: item.currentVersionNumber, ledger };
        } else {
          missing.push(encounter.seq);
          expectedDigests.set(encounter.seq, expected);
        }
      }
      if (missing.length === 0) return;
      // TASK-1177 OD-7 — queue the missing ledgers once, on demand (they run with the ledger off).
      if (!enqueued) {
        enqueued = true;
        await this.enqueueOnDemand(tenantId, consultationId, expectedDigests);
      }
      // TASK-1092 D4 — a ledger job that exhausted its retries (a dependency was down) is re-run once;
      // from then on it is live, so the wait below goes on for it like for any pending ledger.
      if (!retriedFailed && waitSeconds > 0) {
        retriedFailed = true;
        await this.retryFailedLedgerJobs(tenantId, consultationId, expectedDigests);
      }
      // TASK-1094 B2 — a ledger job that failed on the extractor's output is terminal (never retried,
      // never re-run): no ledger is coming, so the note does not wait for it.
      if (waitSeconds > 0 && (await this.allLedgerJobsFailedOnOutput(consultationId, expectedDigests))) {
        this.logger.warn({
          message: 'Fact ledger job failed on its output — not waiting; those encounters stay verbatim and uncovered',
          consultationId,
          encounterSeqs: missing,
        });
        return;
      }
      const now = Date.now();
      let until = deadline;
      if (now >= deadline && now < liveDeadline && (await this.anyLedgerJobLive(consultationId, expectedDigests))) {
        if (!extended) {
          extended = true;
          this.logger.log({
            message: 'Fact ledger job still live after the wait — waiting on for it',
            consultationId,
            encounterSeqs: missing,
          });
        }
        until = liveDeadline;
      }
      if (now >= until) {
        this.logger.warn({
          message: 'Fact ledger not current after the wait — those encounters stay verbatim and uncovered',
          consultationId,
          encounterSeqs: missing,
          ledgerJobWaited: extended,
        });
        return;
      }
      await this.sleep(Math.min(LEDGER_POLL_INTERVAL_MS, Math.max(0, until - now)));
    }
  }

  /** TASK-1177 OD-7 — queue each missing ledger on demand. Never throws: a failed enqueue only leaves it missing. */
  private async enqueueOnDemand(tenantId: string, consultationId: string, expectedDigests: ReadonlyMap<number, string>): Promise<void> {
    if (!this.ledgerJobs?.enqueue) return;
    for (const [encounterSeq, inputDigest] of expectedDigests) {
      try {
        await this.ledgerJobs.enqueue({ tenantId, consultationId, encounterSeq, inputDigest, onDemand: true });
      } catch (error) {
        this.logger.warn({
          message: 'On-demand fact-ledger enqueue failed — that encounter stays verbatim',
          consultationId,
          encounterSeq,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /** TASK-1092 D4 — re-run each missing ledger's job that FAILED (once per encounter and input). Never throws. */
  private async retryFailedLedgerJobs(tenantId: string, consultationId: string, expectedDigests: ReadonlyMap<number, string>): Promise<void> {
    if (!this.ledgerJobs?.retryIfFailed) return;
    for (const [encounterSeq, inputDigest] of expectedDigests) {
      try {
        if (await this.ledgerJobs.retryIfFailed({ tenantId, consultationId, encounterSeq, inputDigest })) {
          this.logger.log({ message: 'Fact ledger job had failed — re-run once for this note', consultationId, encounterSeq });
        }
      } catch {
        // swallow-ok: a failed re-run only leaves the encounter without a ledger, as before
      }
    }
  }

  /** TASK-1094 B2 — whether EVERY missing ledger's job failed on its output (nothing left to wait for). */
  private async allLedgerJobsFailedOnOutput(consultationId: string, expectedDigests: ReadonlyMap<number, string>): Promise<boolean> {
    if (!this.ledgerJobs?.failedOnOutput || expectedDigests.size === 0) return false;
    for (const [encounterSeq, inputDigest] of expectedDigests) {
      if (!(await this.ledgerJobs.failedOnOutput({ consultationId, encounterSeq, inputDigest }))) return false;
    }
    return true;
  }

  /** TASK-1079 r10 (#7) — whether any missing ledger's job (for the digest expected now) is still live. */
  private async anyLedgerJobLive(consultationId: string, expectedDigests: ReadonlyMap<number, string>): Promise<boolean> {
    if (!this.ledgerJobs) return false;
    for (const [encounterSeq, inputDigest] of expectedDigests) {
      if (await this.ledgerJobs.isLive({ consultationId, encounterSeq, inputDigest })) return true;
    }
    return false;
  }

  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** The harness's own note item (never a note another path authored) and its latest AI version. */
  private async readDraft(
    consultationId: string,
    text: (item: ContextItemEntity) => Promise<string>,
    skip: (item: ContextItemEntity) => boolean = isExcluded,
  ): Promise<NoteSourceSnapshot['draft']> {
    const notes = (await this.contextItemRepository.findByType(consultationId, ContextItemType.RAW_SUMMARY))
      .filter((item) => meta(item).subType === HARNESS_DRAFT_SUBTYPE && !skip(item))
      .sort(byCreated);
    const note = notes[notes.length - 1];
    if (!note) return null;
    const latestText = await text(note);
    if (!latestText) return null;
    let aiText: string | null = null;
    if (this.contextItemVersionRepository) {
      try {
        const versions = await this.contextItemVersionRepository.getVersionsByChangeReason(note.id, AI_DRAFT_CHANGE_REASON);
        aiText = versions[0]?.content?.trim() || null;
      } catch (error) {
        this.logger.warn({
          message: 'AI draft baseline unreadable — every section is treated as the clinician’s',
          consultationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return { itemId: note.id, versionNumber: note.currentVersionNumber, latestText, aiText };
  }
}
