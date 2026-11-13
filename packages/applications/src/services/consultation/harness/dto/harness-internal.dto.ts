import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import type { NoteEncounterLogEntry, NotePlanRef } from '../../note-composition/note-plan.types';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OUTPUT_LANGUAGE_GUARD_STATUSES, type OutputLanguageGuardStatus } from '../../shared/output-language-guard';

/**
 * Lane G internal-harness contract DTOs.
 *
 * Every request carries `tenantId` in the body: the harness calls these
 * endpoints out-of-band of the API edge ClsModule middleware, so the internal
 * service re-establishes CLS from this field (mirroring the BullMQ workers).
 */

// ---------------------------------------------------------------------------
// entities
// ---------------------------------------------------------------------------

export class HarnessEntityItem {
  @ApiProperty({ description: 'Recognized text span' })
  @IsString()
  text: string;

  @ApiProperty({ description: 'Entity class/type (e.g. MEDICATION, CONDITION, PROCEDURE)' })
  @IsString()
  type: string;

  @ApiPropertyOptional({ description: 'Normalized / canonical form' })
  @IsOptional()
  @IsString()
  normalizedText?: string;

  @ApiPropertyOptional({ description: 'Source-text character offset start' })
  @IsOptional()
  @IsNumber()
  startOffset?: number;

  @ApiPropertyOptional({ description: 'Source-text character offset end' })
  @IsOptional()
  @IsNumber()
  endOffset?: number;

  @ApiPropertyOptional({ description: 'Confidence score (0.0 - 1.0)' })
  @IsOptional()
  @IsNumber()
  confidence?: number;

  // negation/assertion polarity from the NLP assertion pass.
  @ApiPropertyOptional({ description: 'Assertion status (PRESENT|ABSENT|HISTORICAL|FAMILY|HYPOTHETICAL)' })
  @IsOptional()
  @IsString()
  assertion?: string;

  @ApiPropertyOptional({ description: 'Transcript ContextItem the span maps back to (provenance)' })
  @IsOptional()
  @IsString()
  transcriptContextItemId?: string;

  @ApiPropertyOptional({ description: 'Transcript-span offset start (provenance)' })
  @IsOptional()
  @IsNumber()
  transcriptStartOffset?: number;

  @ApiPropertyOptional({ description: 'Transcript-span offset end (provenance)' })
  @IsOptional()
  @IsNumber()
  transcriptEndOffset?: number;

  // Clinical ontology codes resolved by the NLP entity linker.
  // Declared with validators + @ApiPropertyOptional so they are first-class DTO
  // fields (the global pipe is whitelist + forbidNonWhitelisted).
  @ApiPropertyOptional({ description: 'UMLS Concept Unique Identifier' })
  @IsOptional()
  @IsString()
  umlsCui?: string;

  @ApiPropertyOptional({ description: 'SNOMED CT concept id' })
  @IsOptional()
  @IsString()
  snomedCode?: string;

  @ApiPropertyOptional({ description: 'RxNorm RxCUI' })
  @IsOptional()
  @IsString()
  rxnormCode?: string;

  @ApiPropertyOptional({ description: 'ICD-10-CM code' })
  @IsOptional()
  @IsString()
  icdCode?: string;

  @ApiPropertyOptional({ description: 'LOINC code' })
  @IsOptional()
  @IsString()
  loincCode?: string;
}

export class HarnessPersistEntitiesRequest {
  @ApiProperty({ description: 'Tenant the harness is acting on behalf of' })
  @IsString()
  tenantId: string;

  @ApiPropertyOptional({ description: 'Responsible user id, if any (falls back to a worker session)' })
  @IsOptional()
  @IsString()
  userId?: string;

  @ApiProperty({ description: 'The ContextItem (transcript) the entities were extracted from' })
  @IsString()
  contextItemId: string;

  @ApiProperty({ description: 'Recognized named entities to persist', type: [HarnessEntityItem] })
  @IsArray()
  entities: HarnessEntityItem[];
}

export interface HarnessPersistEntitiesResponse {
  savedCount: number;
  entityIds: string[];
}

/**
 * Read response the harness `load_entity_priors` activity consumes:
 * a consultation's persisted, ontology-coded NamedEntity rows, reused as NER
 * priors instead of re-extracting the transcript cold. Reuses the `HarnessEntityItem`
 * shape (the offsets are already transcript-span-preferred, mirroring `loadNerEntities`).
 */
export interface HarnessEntitiesResponse {
  entities: HarnessEntityItem[];
}

// ---------------------------------------------------------------------------
// assemble
// ---------------------------------------------------------------------------

export class HarnessAssembleRequest {
  @ApiProperty({ description: 'Tenant the harness is acting on behalf of' })
  @IsString()
  tenantId: string;

  @ApiPropertyOptional({ description: 'Responsible user id, if any' })
  @IsOptional()
  @IsString()
  userId?: string;

  @ApiPropertyOptional({ description: 'Explicit prompt template override (else resolved via tier chain)' })
  @IsOptional()
  @IsString()
  template?: string;

  @ApiPropertyOptional({ description: 'DNA writing style id' })
  @IsOptional()
  @IsString()
  dnaStyleId?: string;

  @ApiPropertyOptional({ description: 'Conversation language (default en)' })
  @IsOptional()
  @IsString()
  conversationLanguage?: string;

  @ApiPropertyOptional({
    description:
      'The model the note will be generated with (`AiModel` slug or wire id). Its row supplies the context window the note plan is budgeted against; absent ⇒ the platform default text model.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  model?: string;

  @ApiPropertyOptional({ enum: ['final', 'section_regen'], description: 'Note plan mode (default final).' })
  @IsOptional()
  @IsIn(['final', 'section_regen'])
  mode?: 'final' | 'section_regen';

  @ApiPropertyOptional({ type: [String], description: 'Sections to regenerate (`mode: section_regen` only).' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  sectionKeys?: string[];

  @ApiPropertyOptional({ description: 'A note plan already composed for this run: its blocks are reused instead of composing a new plan.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  notePlanId?: string;
}

/**
 * PHI-safe transcript-segment citation ref for harness finalize
 * StrictCitations. Structural hints only (id / idx / speaker / t0/t1) — never
 * segment plaintext or char offsets (recoverable from the parent transcript).
 */
export interface HarnessSegmentCitationRef {
  id: string;
  idx: number;
  speaker?: string | null;
  t0Ms?: number | null;
  t1Ms?: number | null;
}

export interface HarnessAssembleResponse {
  userPrompt: string;
  systemPrompt: string;
  hyperparameters: Record<string, number>;
  responseFormat: { type: string; json_schema: Record<string, unknown>; strict: boolean } | null;
  promptTemplateId: string | null;
  promptVersion: string | null;
  resolvedFrom: string;
  /**
   * PHI-safe segment refs for prompt-level `[[seg:<id>]]` StrictCitations.
   * Empty when the segment repo is unwired, no segments are persisted, or the
   * consultation has ≠1 transcript (same gate as citationsMap enrichment).
   */
  segmentCitations: HarnessSegmentCitationRef[];
  /**
   * The note plan composed for this consultation (`GET internal/consultations/:id/note-plans/:planId`);
   * `null` when no composer is wired. With a plan, `userPrompt` is the plan's blocks in the shared
   * data-block wrapping and `systemPrompt` is the plan's `system`.
   */
  notePlanRef: NotePlanRef | null;
}

/** What a run starter needs to hand the harness a plan: the ref plus its budget summary (no PHI). */
export interface HarnessNotePlanSummary {
  notePlanRef: NotePlanRef;
  strategy: string;
  callCount: number;
  promptTokens: number;
  /** The plan's encounter sources, so a composition log can name what fed the prompt. */
  encounters: NoteEncounterLogEntry[];
}

// ---------------------------------------------------------------------------
// draft
// ---------------------------------------------------------------------------

/**
 * Two-phase (optimistic) delivery discriminator on the
 * persist-draft contract. The values are harness WIRE literals (sent by
 * `apps/harness` `temporal/models.py`), kept verbatim for Temporal replay —
 * `DRAFT_PENDING_SENSORS` is no longer a consultation status.
 *   - `DRAFT_PENDING_SENSORS` (early): persist the readable draft BEFORE the
 *     inferential assurance pass completes. Computational scores only; the
 *     gate verdict + assurance-complete marker are deliberately withheld
 *     (`gateDecision`/`assuranceCompletedAt` stay NULL) and the consultation's
 *     processing becomes `SUMMARIZING`. NO SENSOR_RUN audit (no verdict exists yet).
 *   - `FINALIZE` / absent (legacy): single-shot persist — assurance already
 *     complete, so the meta is fully scored, `assuranceCompletedAt` is stamped,
 *     processing becomes `IDLE`, and SENSOR_RUN is recorded.
 * Neither phase writes the consultation status.
 */
export const HARNESS_DRAFT_PHASE = {
  EARLY: 'DRAFT_PENDING_SENSORS',
  FINALIZE: 'FINALIZE',
} as const;
export type HarnessDraftPhase = (typeof HARNESS_DRAFT_PHASE)[keyof typeof HARNESS_DRAFT_PHASE];

/**
 * TASK-1050 §9.7.6 — the generation this delivery carries was BLOCKED outbound: the gateway stores a
 * WITHHELD placeholder (no content) instead of a note. The withheld text itself reaches the gateway
 * only through the guardrail evaluation record (`POST internal/guardrail/evaluations`), encrypted.
 * TODO(TASK-1050 W2f): the harness sets this when its outbound guardrail node blocks.
 */
export class HarnessGuardrailWithheldRequest {
  @ApiProperty({ description: 'The guardrail.blocked notice the outbound block raised.' })
  @IsString()
  @IsNotEmpty()
  noticeId: string;

  @ApiPropertyOptional({ description: 'The guardrail evaluation that holds the withheld output (encrypted).' })
  @IsOptional()
  @IsString()
  evaluationId?: string;
}

export class HarnessDraftRequest {
  @ApiProperty({ description: 'Tenant the harness is acting on behalf of' })
  @IsString()
  tenantId: string;

  @ApiPropertyOptional({ description: 'Responsible user id, if any' })
  @IsOptional()
  @IsString()
  userId?: string;

  @ApiPropertyOptional({ description: 'SSE job id minted at start, for progress notifications' })
  @IsOptional()
  @IsString()
  jobId?: string;

  @ApiProperty({ description: 'The generated SOAP note content' })
  @IsString()
  content: string;

  @ApiPropertyOptional({ description: 'Generating model name' })
  @IsOptional()
  @IsString()
  modelName?: string;

  @ApiPropertyOptional({ description: 'Generating model version' })
  @IsOptional()
  @IsString()
  modelVersion?: string;

  @ApiPropertyOptional({ description: 'Full sensor score detail object' })
  @IsOptional()
  @IsObject()
  sensorScores?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'Per-claim citation/provenance map' })
  @IsOptional()
  @IsObject()
  citationsMap?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'Guardrail / inferential-sensor decision detail (safety, groundedness, PHI)' })
  @IsOptional()
  @IsObject()
  guardrailDecisions?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'Whether inferential assurance was reduced (judge/safety backend degraded)' })
  @IsOptional()
  @IsBoolean()
  reducedAssurance?: boolean;

  @ApiPropertyOptional({ description: 'Entity-faithfulness sensor score column' })
  @IsOptional()
  @IsNumber()
  entityFaithfulnessScore?: number;

  @ApiPropertyOptional({ description: 'Coverage/omission sensor score column' })
  @IsOptional()
  @IsNumber()
  coverageScore?: number;

  @ApiPropertyOptional({ description: 'RAG-triad score column' })
  @IsOptional()
  @IsNumber()
  ragTriadScore?: number;

  @ApiPropertyOptional({ description: 'Resolved prompt template id (from assemble)' })
  @IsOptional()
  @IsString()
  promptTemplateId?: string;

  @ApiPropertyOptional({ description: 'Resolved prompt version (from assemble)' })
  @IsOptional()
  @IsString()
  promptVersion?: string;

  @ApiPropertyOptional({ description: 'DNA writing style id used for generation' })
  @IsOptional()
  @IsString()
  dnaStyleId?: string;

  @ApiPropertyOptional({ description: 'Gate verdict (PASS | REGEN | FLAG)' })
  @IsOptional()
  @IsString()
  gateDecision?: string;

  @ApiPropertyOptional({ description: 'Whether this draft was produced by an auto-triggered pipeline' })
  @IsOptional()
  @IsBoolean()
  isAutoGenerated?: boolean;

  @ApiPropertyOptional({
    description: 'DNA redaction/rewrite marker : the redaction transform ran and changed the note. Plaintext, queryable.',
  })
  @IsOptional()
  @IsBoolean()
  redactionApplied?: boolean;

  @ApiPropertyOptional({
    description:
      'DNA redaction/rewrite audit manifest : rule ids, actions, spans and counts — NEVER removed PHI plaintext. Encrypted at rest alongside citationsMap.',
  })
  @IsOptional()
  @IsObject()
  redactionManifest?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      'Two-phase delivery discriminator. DRAFT_PENDING_SENSORS = early optimistic persist (assurance deferred to finalizeAssurance); FINALIZE/absent = legacy single-shot (assurance already complete).',
    enum: [HARNESS_DRAFT_PHASE.EARLY, HARNESS_DRAFT_PHASE.FINALIZE],
  })
  @IsOptional()
  @IsString()
  @IsIn([HARNESS_DRAFT_PHASE.EARLY, HARNESS_DRAFT_PHASE.FINALIZE])
  phase?: HarnessDraftPhase;

  @ApiPropertyOptional({
    description:
      'The note-plan coverage result (CoverageResultV1, `hope.note_coverage.v1`) of a plan-driven note. Its status and gap count are stored plain; the report itself (gap details carry clinical wording) is encrypted at rest. `gaps` sends the consultation to review.',
    type: 'object',
    additionalProperties: true,
  })
  @IsOptional()
  @IsObject()
  coverage?: Record<string, unknown>;

  @ApiPropertyOptional({
    description:
      'TASK-1050 — the generation was blocked outbound: store a WITHHELD placeholder (no content, no SummaryMeta) instead of the note. `content` is ignored and never stored.',
    type: () => HarnessGuardrailWithheldRequest,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => HarnessGuardrailWithheldRequest)
  guardrailWithheld?: HarnessGuardrailWithheldRequest;

  @ApiPropertyOptional({
    description:
      "TASK-1181 — the TEXT output-language guard's verdict on the generation that wrote this note (`stats.output_language.status`). `unresolved`: the note is still mixed-language after the one repair; it is stored as delivered and flagged WARNED, never dropped. Absent: no verdict (an older harness, or a generation that did not ask for the guard).",
    enum: OUTPUT_LANGUAGE_GUARD_STATUSES,
  })
  @IsOptional()
  @IsIn(OUTPUT_LANGUAGE_GUARD_STATUSES)
  outputLanguageStatus?: OutputLanguageGuardStatus;
}

export interface HarnessDraftResponse {
  contextItemId: string;
  /** The note's current version number after this delivery (`ai_draft_v1` is 1). */
  versionNumber?: number;
}

// ---------------------------------------------------------------------------
// finalize-assurance (second phase of optimistic delivery)
// ---------------------------------------------------------------------------

/**
 * Completes the two-phase delivery: the inferential assurance pass has finished,
 * so we backfill the early-persisted SummaryMeta with the inferential scores +
 * gate verdict, stamp `assuranceCompletedAt`, move the consultation's
 * processing `SUMMARIZING → IDLE`, and record the SENSOR_RUN (and
 * REDUCED_ASSURANCE) WORM audit. Targets the RAW_SUMMARY persisted in the early
 * phase by its `contextItemId`.
 */
export class HarnessFinalizeAssuranceRequest {
  @ApiProperty({ description: 'Tenant the harness is acting on behalf of' })
  @IsString()
  tenantId: string;

  @ApiPropertyOptional({ description: 'Responsible user id, if any' })
  @IsOptional()
  @IsString()
  userId?: string;

  @ApiPropertyOptional({ description: 'SSE job id minted at start, for progress notifications' })
  @IsOptional()
  @IsString()
  jobId?: string;

  @ApiProperty({ description: 'The RAW_SUMMARY ContextItem persisted in the early phase (assurance target)' })
  @IsString()
  contextItemId: string;

  @ApiPropertyOptional({ description: 'Full sensor score detail object (computational + inferential)' })
  @IsOptional()
  @IsObject()
  sensorScores?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'Per-claim citation/provenance map' })
  @IsOptional()
  @IsObject()
  citationsMap?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'Guardrail / inferential-sensor decision detail (safety, groundedness, PHI)' })
  @IsOptional()
  @IsObject()
  guardrailDecisions?: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'RAG-triad score column' })
  @IsOptional()
  @IsNumber()
  ragTriadScore?: number;

  @ApiPropertyOptional({ description: 'Gate verdict (PASS | REGEN | FLAG)' })
  @IsOptional()
  @IsString()
  gateDecision?: string;

  @ApiPropertyOptional({ description: 'Whether inferential assurance was reduced (judge/safety backend degraded)' })
  @IsOptional()
  @IsBoolean()
  reducedAssurance?: boolean;

  @ApiPropertyOptional({ description: 'Generating model name (echoed into the SENSOR_RUN audit)' })
  @IsOptional()
  @IsString()
  modelName?: string;

  @ApiPropertyOptional({ description: 'Generating model version (echoed into the SENSOR_RUN audit)' })
  @IsOptional()
  @IsString()
  modelVersion?: string;

  @ApiPropertyOptional({ description: 'Resolved prompt template id' })
  @IsOptional()
  @IsString()
  promptTemplateId?: string;

  @ApiPropertyOptional({ description: 'Resolved prompt version' })
  @IsOptional()
  @IsString()
  promptVersion?: string;
}

export interface HarnessFinalizeAssuranceResponse {
  recorded: boolean;
  contextItemId: string;
}

// ---------------------------------------------------------------------------
// progress (live harness activity feed)
// ---------------------------------------------------------------------------

/**
 * Stage key the harness sends to close the feed: the service marks every stage
 * completed and publishes a terminal `closed: true` event (ends the SSE relay).
 */
export const HARNESS_PROGRESS_TERMINAL_STAGE = 'completed';

/**
 * Failure terminal pseudo-stage: the workflow emits this
 * best-effort when the document loop fails. The service marks the currently
 * active stage `failed`, freezes the rest, and closes the feed (`closed: true`)
 * so the SSE stream ends instead of replaying a lying `active` snapshot.
 * Mirrors `HARNESS_PROGRESS_FAILED_STAGE` in apps/harness `models.py`.
 */
export const HARNESS_PROGRESS_FAILED_STAGE = 'failed';

/**
 * The fixed server-side stage catalog, mirroring
 * `HARNESS_PROGRESS_STAGES` in apps/harness `models.py`. Both sides deploy
 * from this repo: adding a workflow stage requires updating BOTH catalogs, or
 * the internal endpoint rejects the unknown key (fail-closed payload bound).
 */
export const HARNESS_PROGRESS_STAGE_KEYS = [
  'extracting_information',
  'assembling_context',
  'drafting_note',
  'running_safety_sensors',
  'finalizing_draft',
] as const;

// Payload bounds. The snapshot is rebroadcast to every SSE
// subscriber, so each field is capped at the validation pipe and `stage` is
// pinned to the fixed server-side catalog (both sides ship from this repo —
// a new workflow stage lands by updating both catalog mirrors together).
export class HarnessProgressRequest {
  @ApiProperty({ description: 'Tenant the harness is acting on behalf of' })
  @IsString()
  @MaxLength(256)
  tenantId: string;

  @ApiPropertyOptional({ description: 'Harness job id minted at start (run identity for the fold + ops/log correlation)' })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  jobId?: string;

  @ApiProperty({ description: 'Workflow stage key (e.g. drafting_note); `completed`/`failed` close the feed' })
  @IsString()
  @MaxLength(128)
  @IsIn([...HARNESS_PROGRESS_STAGE_KEYS, HARNESS_PROGRESS_TERMINAL_STAGE, HARNESS_PROGRESS_FAILED_STAGE])
  stage: string;

  @ApiPropertyOptional({ description: 'Human-readable stage label rendered by the UI' })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  label?: string;

  @ApiPropertyOptional({ description: '1-based position of the stage in the run' })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(50)
  ordinal?: number;

  @ApiPropertyOptional({ description: 'Total number of stages in the run' })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(50)
  total?: number;
}

export interface HarnessProgressAck {
  ok: boolean;
}

export type HarnessProgressStageStatus = 'completed' | 'active' | 'pending' | 'failed';

export interface HarnessProgressStageDto {
  stage: string;
  label: string;
  ordinal: number;
  status: HarnessProgressStageStatus;
  /** How many times the stage has been (re)entered — >1 communicates a regen pass. */
  attempt: number;
  /** ISO timestamp of the stage's last activation. */
  at: string;
}

/**
 * The full-state progress event published on
 * `consultation:harness-progress:{consultationId}` (and stored as the late-join
 * snapshot). Every SSE message carries the complete folded state, so clients
 * stay stateless. Carries NO PHI — stage keys/labels/timestamps only.
 */
export interface HarnessProgressEventDto {
  consultationId: string;
  /**
   * Tenant the run belongs to. Folded from the internal
   * request for ops correlation; the SSE route is independently tenant-guarded
   * (`@TenantOwnedResource`), so this is informational, not an access check.
   */
  tenantId?: string;
  jobId?: string;
  total?: number;
  stages: HarnessProgressStageDto[];
  updatedAt: string;
  closed: boolean;
}

// ---------------------------------------------------------------------------
// gate-decision
// ---------------------------------------------------------------------------

export class HarnessGateDecisionRequest {
  @ApiProperty({ description: 'Tenant the harness is acting on behalf of' })
  @IsString()
  tenantId: string;

  @ApiPropertyOptional({ description: 'Responsible user id, if any' })
  @IsOptional()
  @IsString()
  userId?: string;

  @ApiPropertyOptional({
    description:
      'Clinician sign-off decision (e.g. SIGNED | REJECTED). A harness wire literal recorded on the GATE_DECISION audit row only — it never changes the consultation lifecycle (approval is the lifecycle approve command).',
  })
  @IsOptional()
  @IsString()
  decision?: string;

  @ApiPropertyOptional({ description: 'Gate verdict at draft time (PASS | REGEN | FLAG)' })
  @IsOptional()
  @IsString()
  gateDecision?: string;

  @ApiPropertyOptional({ description: 'The signed ContextItemVersion id' })
  @IsOptional()
  @IsString()
  contextItemVersionId?: string;

  @ApiPropertyOptional({ description: 'Attestation hash bound to the signed note' })
  @IsOptional()
  @IsString()
  attestationHash?: string;

  @ApiPropertyOptional({ description: 'Clinician who signed off' })
  @IsOptional()
  @IsString()
  clinicianId?: string;
}

export interface HarnessGateDecisionResponse {
  recorded: boolean;
}

// ---------------------------------------------------------------------------
// escalation (gate SLA-breach record)
// ---------------------------------------------------------------------------

/**
 * The two harness `escalate_gate` reason strings (mirrors the reason set in
 * apps/harness `workflows.py`). Terminal-ness is encoded IN the reason:
 *   - `gate_sla_breached` — a non-terminal escalation (the gate keeps waiting).
 *   - `gate_sla_abandoned` — the terminal escalation before the gate abandons.
 * apps/api maps them to the GATE_ESCALATED / GATE_ABANDONED WORM audit actions.
 */
export const HARNESS_ESCALATION_REASONS = ['gate_sla_breached', 'gate_sla_abandoned'] as const;
export type HarnessEscalationReason = (typeof HARNESS_ESCALATION_REASONS)[number];

/**
 * The harness `escalate_gate` activity POSTs this when an
 * un-signed gate passes its SLA. The wire body is exactly `{tenantId, reason,
 * jobId?}` (its only caller sends no escalationCount/terminal, so the harness
 * `_prune` drops them); the global pipe is whitelist + forbidNonWhitelisted, so
 * only these three fields may appear.
 */
export class HarnessEscalationRequest {
  @ApiProperty({ description: 'Tenant the harness is acting on behalf of' })
  @IsString()
  tenantId: string;

  @ApiProperty({
    description:
      'Escalation reason — gate_sla_breached (non-terminal) or gate_sla_abandoned (terminal abandon). Terminal-ness is encoded in the reason.',
    enum: HARNESS_ESCALATION_REASONS,
  })
  @IsString()
  @IsIn([...HARNESS_ESCALATION_REASONS])
  reason: string;

  @ApiPropertyOptional({ description: 'Harness job id minted at start (ops/log correlation)' })
  @IsOptional()
  @IsString()
  jobId?: string;
}

export interface HarnessEscalationResponse {
  recorded: boolean;
}

// ---------------------------------------------------------------------------
// assurance live feed (true mid-pass streaming)
// ---------------------------------------------------------------------------

/**
 * Verdict sensors the optimistic assurance pass streams per claim. Pinned at the
 * HTTP edge (defense-in-depth) — the feed is rebroadcast to every SSE viewer.
 */
export const HARNESS_ASSURANCE_SENSOR_KEYS = ['groundedness', 'citation_verify', 'safety'] as const;

/**
 * One per-claim verdict event the harness `run_inferential_sensors` activity
 * publishes AS EACH CLAIM RESOLVES (Q5 true-live). Carries NO PHI — ids, sensor
 * key, verdict label, ordinal/counts only (never the claim text or the note).
 */
export class HarnessAssuranceEventRequest {
  @ApiProperty({ description: 'Tenant the harness is acting on behalf of' })
  @IsString()
  @MaxLength(256)
  tenantId: string;

  @ApiPropertyOptional({ description: 'Harness job id minted at start (run identity for the fold + ops correlation)' })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  jobId?: string;

  @ApiProperty({ description: 'Stable id of the claim being verified (no PHI)' })
  @IsString()
  @MaxLength(256)
  claimId: string;

  @ApiProperty({ description: 'Which inferential sensor produced the verdict' })
  @IsString()
  @MaxLength(64)
  @IsIn([...HARNESS_ASSURANCE_SENSOR_KEYS])
  sensor: string;

  @ApiProperty({ description: 'The per-claim verdict (e.g. grounded | ungrounded | pass | flag)' })
  @IsString()
  @MaxLength(64)
  verdict: string;

  @ApiPropertyOptional({ description: 'Optional human-readable label for the claim/section' })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  label?: string;

  @ApiPropertyOptional({ description: '1-based position of this claim in the pass' })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(1000)
  ordinal?: number;

  @ApiPropertyOptional({ description: 'Total claims expected in the pass (for an N/M counter)' })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(1000)
  total?: number;
}

export interface HarnessAssuranceAck {
  ok: boolean;
}

/** One resolved claim verdict held in the accumulated assurance snapshot. */
export interface HarnessAssuranceClaimDto {
  claimId: string;
  sensor: string;
  verdict: string;
  label?: string;
  ordinal?: number;
  /** ISO timestamp the verdict resolved. */
  at: string;
}

/**
 * The full-state assurance event published on
 * `consultation:harness-assurance:{consultationId}` (and stored as the late-join
 * snapshot). Every SSE message carries the complete accumulated state, so
 * clients stay stateless. Carries NO PHI. The terminal `assurance_complete`
 * event sets `closed: true` and the aggregate verdict fields.
 */
export interface HarnessAssuranceEventDto {
  consultationId: string;
  tenantId?: string;
  jobId?: string;
  total?: number;
  claims: HarnessAssuranceClaimDto[];
  /** Aggregate gate verdict (PASS | REGEN | FLAG) — terminal event only. */
  gateDecision?: string | null;
  /** True when the safety sensor FLAGged the note — terminal event only. */
  safetyFlag?: boolean;
  /** True when assurance ran with reduced coverage (a sensor degraded). */
  reducedAssurance?: boolean;
  /**
   * Q2b — the note was already APPROVED (early sign) when this adverse verdict
   * landed; the UI raises an amendment/follow-up alert. Terminal event only.
   */
  postSignAlert?: boolean;
  updatedAt: string;
  closed: boolean;
}

/**
 * lane B — the harness worker's BYO credential resolve.
 *
 * The four outcomes are a DISCRIMINATED contract, not a nullable credential,
 * because the consumer must act differently on each and the difference is a
 * security property:
 *
 * - `resolved` — a row on some tier supplied a credential: use it.
 * - `absent` — NO opinion on either tier (no row, or a keyless row): call
 *                   the endpoint UNAUTHENTICATED. That is the correct state for
 *                   a self-hosted, in-boundary endpoint, and it is never a
 *                   reason to read an env var.
 * - `denied` — the tenant VETOED this `(service, provider)`, or the
 *                   platform tier is entitlement-suppressed for a cloud one:
 *                   FAIL CLOSED. Never fall through to another tier or provider.
 * - `unavailable` — the gateway could not answer (unwired plane, decrypt fault,
 *                   transport error): FAIL CLOSED. A fault must never be read as
 *                   "no opinion".
 *
 * Collapsing `absent` and `unavailable` is precisely the bug this shape
 * prevents: a Vault outage would otherwise present as "no credential
 * configured" and silently downgrade an authenticated call to an
 * unauthenticated one.
 *
 * NOTE the deliberate asymmetry with `EffectiveConfigResponse`: that contract
 * degrades a failed control-plane read to `env-fallback`. This one cannot,
 * because there is no env value left to fall back to — the harness env paths
 * for these three credentials are structurally closed (dead `validation_alias`
 * with `populate_by_name` off).
 */
export type HarnessCredentialOutcome = 'resolved' | 'absent' | 'denied' | 'unavailable';

/** Which tier PAID for the credential. Derived from the row, never stamped. */
export type HarnessCredentialFunding = 'tenant' | 'platform';

/**
 * TASK-952 D-1c — WHICH of the two rules produced a `denied`, machine-readably.
 *
 * They are different facts and a consumer may legitimately act differently on
 * them, but `reason` is English prose and nothing should be parsing it:
 *
 *   `tenant-veto`          the tenant DISABLED its own row for this
 *                          `(service, provider)`. `CONNECTION_ENABLED_SEMANTICS`
 *                          says that blocks the pair in BOTH tiers and the call
 *                          "fails rather than falling through to another
 *                          provider" — so a consumer with a fallback provider
 *                          must NOT use it.
 *   `platform-entitlement` the tenant expressed no opinion AND may not draw on
 *                          the platform's VENDOR accounts
 *                          (`featurePlatformDefaultCredential`). The gate is
 *                          scoped to `CLOUD_BYO_PROVIDERS` — it governs platform
 *                          SPEND, and says nothing about the platform's own
 *                          self-hosted infrastructure — so a consumer MAY widen
 *                          to a `PLATFORM_SELF_HOST_PROVIDERS` row for the same
 *                          capability.
 *
 * Optional on purpose: an older consumer that does not read it sees only
 * `denied` and fails closed, which is the safe reading of either cause.
 */
export type HarnessCredentialDenial = 'tenant-veto' | 'platform-entitlement';

/**
 * One resolved `AiProviderConnection` in the shape the harness worker consumes.
 *
 * `apiKey` is PLAINTEXT key material. It exists only on the wire of the
 * `X-Service-Token`-guarded `/internal/harness/*` plane and only for the
 * duration of one activity; it is never persisted, never echoed into a response
 * the worker returns, and never placed on a Temporal activity input, result or
 * heartbeat — Temporal history is durable storage.
 */
export interface HarnessProviderCredentialResponse {
  outcome: HarnessCredentialOutcome;
  /** Human-readable cause for `denied` / `unavailable`. NEVER key material. */
  reason?: string;
  /** Machine-readable cause for `denied` — see `HarnessCredentialDenial`. */
  denial?: HarnessCredentialDenial;
  apiKey?: string;
  baseUrl?: string;
  region?: string;
  apiVersion?: string;
  deploymentName?: string;
  /** Provider-specific per-request target carried on the row's `extraJson`. */
  model?: string;
  /**
   * TASK-952 D-1b — every OTHER key of the row's validated `extraJson`, minus the
   * reserved (column-backed) ones.
   *
   * The SAME block `ResolvedProviderCredential.extras` already carries on the
   * sibling `resolveCredential` contract (`apps/stt` reads `extras.accessKeyId`
   * off it). This route allow-listed `model` alone, so `vector:qdrant`'s
   * `collection` prefix — a field the console has offered since the card was
   * written — was validated, stored, and then dropped one hop before its only
   * consumer. Forwarding is a VALIDATED PASSTHROUGH, not an allow-list, exactly
   * as `ProviderOverrideEntry`'s index signature states: a new per-endpoint
   * quirk needs a console write and nothing here.
   *
   * NEVER key material: `provider-extras.ts` refuses the reserved keys on write,
   * and the projection destructures them out again on read.
   */
  extras?: Record<string, unknown>;
  funding?: HarnessCredentialFunding;
}

/**
 * One resolved registry model in the shape the durable `core.classify` node
 * consumes (F11 — `GET /internal/harness/models/resolve`).
 *
 * `apps/harness` holds no DB handle by design, so the catalogue row a node
 * REFERENCES by slug is resolved on the gateway side and injected, exactly as
 * `resolveMcpToken` / `resolveProviderCredential` already do for their planes.
 * The node loads the classifier by `sourceUri` (its `model_name`) and the
 * DERIVED `localPath` — registry facts, never authored on a node.
 *
 * There is no "not found" member: an unresolvable slug is a 404, because
 * model SELECTION fails CLOSED and nothing may be substituted for it.
 */
export interface HarnessResolvedModelResponse {
  slug: string;
  /** The row's OWN `ModelTaskType`, so the caller can see what it actually got. */
  taskType: string;
  /** Which tier supplied the row: the caller's tenant (BYO) or SYSTEM. */
  tenantId: string;
  sourceUri: string;
  sourceRevision: string | null;
  /** DERIVED from the bucket identity (TASK-890 §3.11), never a column read. */
  localPath: string | null;
  /** The ROUTED vendor id for a CLOUD row, beside the locator `sourceUri`. */
  wireModelId: string | null;
  /** The workload that executes the model (`nlp`, `stt`, …). */
  servedBy: string;
  provider: string | null;
  format: string;
  computeType: string | null;
  /**
   * The row's declared `_metadata.labelTaxonomy`, forwarded VERBATIM. Absent
   * when the row declares none — the executor's own fail posture then applies;
   * a taxonomy is never invented here (rule 00: a label set is configuration).
   */
  labelTaxonomy?: Record<string, unknown>;
  /**
   * The row's declared `_metadata.clinicalTaxonomy`, forwarded VERBATIM — the
   * NER plane's configuration the executor applies (`clinical_taxonomy` on
   * `/classify/tokens`). Absent when the row declares none.
   */
  clinicalTaxonomy?: Record<string, unknown>;
}
