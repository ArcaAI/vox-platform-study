import { z } from 'zod';

/**
 * NotePlan v1 and CoverageResult v1 — the wire contract between the gateway, which composes a
 * consultation's note inputs and budget plan, and the harness, which executes it.
 *
 * The shape is pinned by `tests/contracts/note-plan.fixture.json`; the harness parses the same file
 * with its own Pydantic mirror. Every object here is `.strict()` so a field added on one side only
 * fails the parity test instead of being dropped in transit.
 */

export const NOTE_PLAN_SCHEMA = 'hope.note_plan.v1';
export const NOTE_COVERAGE_SCHEMA = 'hope.note_coverage.v1';

/** Block roles in their fixed prompt order (stable prefix first, for KV-cache reuse). */
export const NOTE_BLOCK_ROLES = [
  'pre_summary',
  'encounter_transcript',
  'encounter_ledger',
  'results',
  'attachment_transcript',
  'draft_clinician',
  'draft_ai',
] as const;
export type NoteBlockRole = (typeof NOTE_BLOCK_ROLES)[number];

export const NOTE_PLAN_MODES = ['final', 'section_regen'] as const;
export type NotePlanMode = (typeof NOTE_PLAN_MODES)[number];

export const NOTE_PLAN_STRATEGIES = ['single_pass', 'ledger_prior', 'section_groups', 'ledger_prior+section_groups'] as const;
export type NotePlanStrategy = (typeof NOTE_PLAN_STRATEGIES)[number];

export const NOTE_TOKENIZER_MODES = ['exact', 'estimate'] as const;
export type NoteTokenizerMode = (typeof NOTE_TOKENIZER_MODES)[number];

export const NOTE_COVERAGE_STATUSES = ['complete', 'gaps', 'unchecked'] as const;
/**
 * TASK-1092 lane DT — `template_conformance` is raised by the GATEWAY, never the harness: the stored
 * note was not in the consultation's Document template (written against another one, or text that
 * matched no template section) — see `summary/note-template-conformance.ts`.
 */
export const NOTE_GAP_KINDS = [
  'missing_fact',
  'number_mismatch',
  'unresolved_citation',
  'ungrounded',
  'ledger_unavailable',
  // TASK-1177 — the fact ledger is OFF for the consultation (its workflow, tenant or platform
  // default), so the note was not checked. Information, not a failure.
  'ledger_disabled',
  'template_conformance',
  'implausible_vital',
] as const;

/** Hard ceiling on calls per plan (the harness sequence stride caps section groups at ten). */
export const NOTE_PLAN_MAX_CALLS = 10;

/** Item types that are NEVER a note input — the recap is display-only, the live snapshot is retired. */
export const NOTE_PLAN_EXCLUDED_ITEM_TYPES = ['ENCOUNTER_RECAP', 'LIVE_SOAP_SNAPSHOT'] as const;

/** The non-retryable refusal when the inputs cannot fit the model's window under any strategy. */
export const NOTE_INPUT_EXCEEDS_CONTEXT = 'NOTE_INPUT_EXCEEDS_CONTEXT';

/**
 * TASK-1092 D1 — the guardrail judge has been unavailable for a consultation's note composition for
 * longer than `consultation.note.safetyCheck.unavailableMaxWaitSeconds`. Fail-closed (no note is
 * written without the judge) and bounded: every note path fails the consultation's processing with
 * this reason instead of waiting on, and a later note request (retry) composes again.
 */
export const SAFETY_CHECK_UNAVAILABLE = 'SAFETY_CHECK_UNAVAILABLE';

/** Where a composed plan is cached for the harness, and for how long. */
export const NOTE_PLAN_REDIS_PREFIX = 'note-plan:';
export const NOTE_PLAN_TTL_SECONDS = 7200;

/** The `tokenizer.id` recorded when the conservative estimate was used. */
export const NOTE_TOKEN_ESTIMATE_ID = 'estimate:utf8-bytes/2';

const sourceRef = z.object({ contextItemId: z.string(), versionNumber: z.number().int() }).strict();

export const notePlanModelSchema = z
  .object({ slug: z.string(), wireModelId: z.string(), provider: z.string(), contextWindow: z.number().int().positive() })
  .strict();

export const noteReductionSchema = z
  .object({
    kind: z.literal('prior_encounter_to_ledger'),
    encounterSeq: z.number().int(),
    tokensBefore: z.number().int(),
    tokensAfter: z.number().int(),
  })
  .strict();

/**
 * TASK-1069 S4 — present only on a LATENCY-grouped plan (`notePlan.parallel.enabled`): the calls are
 * contiguous section groups split to cut wall time, not because one call could not hold the output.
 * The harness runs them `maxParallel` at once with no priming call, and assembles a partial note when
 * a group fails. `kvBudgetTokens` is the KV budget the groups were checked against (`null` when no KV
 * pool applies, e.g. a cloud model); `kvRequiredTokens` is what every group's prompt + output needs at once.
 */
export const noteParallelSchema = z
  .object({
    mode: z.literal('latency'),
    groups: z.number().int().min(2),
    maxParallel: z.number().int().min(1),
    kvBudgetTokens: z.number().int().nullable(),
    kvRequiredTokens: z.number().int(),
  })
  .strict();

export const noteBudgetSchema = z
  .object({
    contextWindow: z.number().int().positive(),
    singlePassRatio: z.number(),
    safetyTokens: z.number().int(),
    inputTokens: z.number().int(),
    tokenizer: z.object({ mode: z.enum(NOTE_TOKENIZER_MODES), id: z.string() }).strict(),
    strategy: z.enum(NOTE_PLAN_STRATEGIES),
    reductions: z.array(noteReductionSchema),
    parallel: noteParallelSchema.optional(),
  })
  .strict();

export const NOTE_ENCOUNTER_RENDERINGS = ['verbatim', 'ledger_cited'] as const;

export const noteEncounterSourceSchema = z
  .object({
    seq: z.number().int(),
    visitType: z.string(),
    segmentCount: z.number().int(),
    ledgerItemId: z.string().optional(),
    ledgerVersion: z.number().int().optional(),
    rendered: z.enum(NOTE_ENCOUNTER_RENDERINGS),
  })
  .strict();

export const noteDraftSourceSchema = z
  .object({
    contextItemId: z.string(),
    versionNumber: z.number().int(),
    clinicianSections: z.array(z.string()),
    aiSections: z.array(z.string()),
  })
  .strict();

export const noteSourcesSchema = z
  .object({
    encounters: z.array(noteEncounterSourceSchema),
    results: z.array(sourceRef),
    attachmentTranscripts: z.array(sourceRef),
    draft: noteDraftSourceSchema.nullable(),
    preSummary: sourceRef.nullable(),
  })
  .strict();

/**
 * TASK-1050 — a context item at the version a block was composed from. Guardrail screens each
 * block as a REGION and maps a verdict back to these items (`GuardrailEvaluationCheck.items`).
 */
export const noteBlockItemSchema = z.object({ itemId: z.string(), itemVersion: z.number().int() }).strict();

export const noteBlockSchema = z
  .object({
    key: z.string(),
    role: z.enum(NOTE_BLOCK_ROLES),
    label: z.string(),
    content: z.string(),
    tokens: z.number().int(),
    /** TASK-1050 — the items behind the block (absent for a block with none, e.g. caller background). */
    items: z.array(noteBlockItemSchema).optional(),
  })
  .strict();

export const noteHeadingSchema = z
  .object({
    key: z.string(),
    title: z.string(),
    /**
     * TASK-1107 F2 — the Document template's instruction for this section, when it declares one; the
     * harness states it in the section's schema description. Absent on a plan planned against the
     * note's own headings, and on every plan composed before it.
     */
    instruction: z.string().min(1).optional(),
    /**
     * BUG-098 — set when the Document template declares this section BULLETS; the harness asks for
     * and stores one item per line. Absent for every other form, and on every plan composed before it.
     */
    form: z.literal('BULLETS').optional(),
  })
  .strict();

/**
 * TASK-1047 FC-4 — the governance of the plan's system message, snake_case exactly as `apps/text`
 * reads `system_governance`, so the harness forwards it verbatim. Present only when the gateway's
 * registry vouched for every piece under the request tenant's policy version.
 */
export const noteSystemGovernanceSchema = z
  .object({
    composed_digest: z.string(),
    pieces: z.array(
      z.object({ kind: z.enum(['PLATFORM', 'TEMPLATE_BODY', 'FRAGMENT', 'LANGUAGE', 'CONTRACT']), key: z.string(), digest: z.string() }).strict(),
    ),
    policy_version: z.string(),
  })
  .strict();

export const noteCallSchema = z
  .object({
    callId: z.string(),
    sectionKeys: z.array(z.string()),
    directive: z.string(),
    maxTokens: z.number().int().positive(),
    promptTokens: z.number().int(),
    /** TASK-1047 FC-4 — `system_governance` for this call's system message; absent/null ⇒ screened as untrusted. */
    systemGovernance: noteSystemGovernanceSchema.nullable().optional(),
  })
  .strict();

export const noteNumberSchema = z.object({ value: z.string(), unit: z.string().optional() }).strict();

export const noteCriticalFactSchema = z
  .object({
    factId: z.string(),
    encounterSeq: z.number().int(),
    key: z.string(),
    kind: z.string(),
    anchors: z.array(z.string()),
    numbers: z.array(noteNumberSchema),
    citations: z.array(z.string()),
    /** The heading the ledger says the fact belongs under, when it said one. */
    sectionHint: z.string().optional(),
  })
  .strict();

export const NOTE_SOURCE_KINDS = ['segment', 'result', 'attachment_transcript'] as const;
export type NoteSourceKind = (typeof NOTE_SOURCE_KINDS)[number];

export const noteSourceIdSchema = z.object({ id: z.string(), v: z.number().int(), kind: z.enum(NOTE_SOURCE_KINDS) }).strict();

const noteVitalRangeSchema = z.object({ min: z.number(), max: z.number() }).strict();
const noteVitalLimitsSchema = z
  .object({
    pulse: noteVitalRangeSchema,
    systolic: noteVitalRangeSchema,
    diastolic: noteVitalRangeSchema,
    respiratoryRate: noteVitalRangeSchema,
    spo2: noteVitalRangeSchema,
    temperatureC: noteVitalRangeSchema,
    temperatureF: noteVitalRangeSchema,
  })
  .strict();

export const noteCoverageSchema = z
  .object({
    /** `null` — a fact ledger was not ready, coverage is `unchecked`; `[]` — checked, no critical fact. */
    criticalFacts: z.array(noteCriticalFactSchema).nullable(),
    sourceIds: z.record(z.string(), noteSourceIdSchema),
    repairPasses: z.number().int().min(0).max(1),
    /** TASK-1154 — the readings no person can have (`consultation.note.vitalLimits`). Absent = no check. */
    vitalLimits: noteVitalLimitsSchema.optional(),
    /**
     * TASK-1177 — `disabled`: the fact ledger is off for this consultation, so `criticalFacts` is
     * `null` on purpose and the harness reports `ledger_disabled` (not `ledger_unavailable`).
     * Absent = the ledger is on.
     */
    ledger: z.literal('disabled').optional(),
  })
  .strict();

export const notePreserveSchema = z.object({ contextItemId: z.string(), versionNumber: z.number().int(), sectionKeys: z.array(z.string()) }).strict();

/** TASK-1119 — one entry of the register `medication-status.ts` reads off the dated earlier records. */
export const stoppedMedicationSchema = z
  .object({
    drug: z.string(),
    route: z.enum(['oral', 'parenteral', 'topical', 'inhaled']).nullable(),
    stoppedOn: z.string().nullable(),
    sourceDate: z.string(),
    status: z.enum(['stopped', 'stop_planned']),
  })
  .strict();

export const notePlanV1Schema = z
  .object({
    schema: z.literal(NOTE_PLAN_SCHEMA),
    planId: z.string(),
    consultationId: z.string(),
    tenantId: z.string(),
    inputDigest: z.string(),
    mode: z.enum(NOTE_PLAN_MODES),
    model: notePlanModelSchema,
    budget: noteBudgetSchema,
    sources: noteSourcesSchema,
    /** The system message for the harness-doc lane; the governed lane composes its own from the agent. */
    system: z.string().optional(),
    blocks: z.array(noteBlockSchema),
    headings: z.array(noteHeadingSchema).min(1),
    calls: z.array(noteCallSchema).min(1).max(NOTE_PLAN_MAX_CALLS),
    coverage: noteCoverageSchema,
    preserve: notePreserveSchema.nullable(),
    /** TASK-1119 — the drugs an earlier dated record stopped. Absent when there are none, or on a plan cached before the field. */
    stoppedMedications: z.array(stoppedMedicationSchema).optional(),
    /** TASK-1124 — the words of the side check (`consultation.note.lateralityFlags`). Absent = off. */
    lateralityVocabulary: z
      .object({ leftTerms: z.array(z.string()), rightTerms: z.array(z.string()), bodyPartTerms: z.array(z.string()), maxGapTokens: z.number().int() })
      .strict()
      .optional(),
    /** The harness's words for its clinical guards (`consultation.note.clinicalGuards`). Absent = the guards remove nothing. */
    clinicalGuards: z
      .object({
        thirdParty: z.object({ relatives: z.array(z.string()), nonRelatives: z.array(z.string()), namedConditions: z.array(z.string()) }).strict(),
        denial: z
          .object({
            negationWords: z.array(z.string()),
            scopedAfterWords: z.array(z.string()),
            statedLeadWords: z.array(z.string()),
            lessWords: z.array(z.string()),
            moreWords: z.array(z.string()),
            answerSpanWords: z.number().int(),
            listMinWords: z.number().int(),
          })
          .strict(),
        keyChanges: z.object({ sameNameRatio: z.number() }).strict(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const coverageGapSchema = z
  .object({
    kind: z.enum(NOTE_GAP_KINDS),
    factId: z.string().optional(),
    sectionKey: z.string().optional(),
    segmentIds: z.array(z.string()).optional(),
    /** Free text — encrypted at rest by whoever persists it. */
    detail: z.string(),
  })
  .strict();

/**
 * BUG-440 — what the note's prompt held, copied by the harness from the plan's `sources`. Citations
 * in a note cannot show this, because an uncited visit looks the same as a missing one. Ids and
 * counts only: strict, so no text can ride here.
 */
export const notePromptSourcesSchema = z
  .object({
    encounters: z.array(z.object({ seq: z.number().int(), segmentCount: z.number().int(), rendered: z.enum(NOTE_ENCOUNTER_RENDERINGS) }).strict()),
    resultCount: z.number().int(),
    attachmentTranscriptCount: z.number().int(),
  })
  .strict();

export const coverageResultV1Schema = z
  .object({
    schema: z.literal(NOTE_COVERAGE_SCHEMA),
    status: z.enum(NOTE_COVERAGE_STATUSES),
    repairPasses: z.number().int().min(0).max(1),
    /** Why gaps went unrepaired; absent when no repair was needed or it ran. */
    repairSkipped: z.enum(['budget', 'disabled']).optional(),
    criticalFacts: z.object({ total: z.number().int(), present: z.number().int(), missing: z.array(z.string()) }).strict(),
    numbers: z.object({ total: z.number().int(), matched: z.number().int(), unsupported: z.number().int() }).strict(),
    citations: z.object({ total: z.number().int(), resolved: z.number().int(), unresolved: z.array(z.string()) }).strict(),
    groundedness: z.object({ score: z.number(), passed: z.boolean() }).strict().optional(),
    gaps: z.array(coverageGapSchema),
    /** TASK-1124 — note spans whose side contradicts the cited segments. Advisory: the status ignores them. */
    lateralityFlags: z
      .array(
        z
          .object({
            kind: z.string(),
            reason: z.string(),
            start: z.number().int(),
            end: z.number().int(),
            text: z.string(),
            bodyPart: z.string(),
            labels: z.array(z.string()),
          })
          .strict(),
      )
      .optional(),
    /** Absent on a report stored before BUG-440. */
    promptSources: notePromptSourcesSchema.optional(),
  })
  .strict();

/** A preserved section's current text, which a `section_regen` delivery must carry. */
export const notePreservedSectionSchema = z.object({ key: z.string(), content: z.string() }).strict();

/**
 * The body of `GET internal/consultations/:id/note-plans/:planId`. TASK-1079 N2-C —
 * `previousSections` is the latest note version cut into its sections, which a SUPERSEDING
 * harness run compares its regenerate against (never prompt input); optional, so an envelope
 * cached before the field existed still parses.
 */
export const notePlanEnvelopeSchema = z
  .object({
    plan: notePlanV1Schema,
    preservedSections: z.array(notePreservedSectionSchema),
    previousSections: z.array(notePreservedSectionSchema).optional(),
  })
  .strict();

/** What the assemble response hands the harness; the plan itself is fetched by `planId`. */
export const notePlanRefSchema = z.object({ consultationId: z.string(), mode: z.enum(NOTE_PLAN_MODES), planId: z.string() }).strict();

export type NotePlanModel = z.infer<typeof notePlanModelSchema>;
export type NoteReduction = z.infer<typeof noteReductionSchema>;
export type NoteBudget = z.infer<typeof noteBudgetSchema>;
export type NoteParallel = z.infer<typeof noteParallelSchema>;
export type NoteEncounterSource = z.infer<typeof noteEncounterSourceSchema>;
/** One encounter behind a plan as a log line names it: ids and counts only, never transcript text. */
export type NoteEncounterLogEntry = Pick<NoteEncounterSource, 'seq' | 'segmentCount' | 'rendered'>;
export type NoteBlock = z.infer<typeof noteBlockSchema>;
export type NoteBlockItem = z.infer<typeof noteBlockItemSchema>;
export type NoteHeading = z.infer<typeof noteHeadingSchema>;
export type NoteCall = z.infer<typeof noteCallSchema>;
export type NoteCriticalFact = z.infer<typeof noteCriticalFactSchema>;
export type NoteSourceId = z.infer<typeof noteSourceIdSchema>;
export type NotePlanV1 = z.infer<typeof notePlanV1Schema>;
export type NotePromptSources = z.infer<typeof notePromptSourcesSchema>;
export type CoverageResultV1 = z.infer<typeof coverageResultV1Schema>;
export type NotePlanRef = z.infer<typeof notePlanRefSchema>;
export type NotePreservedSection = z.infer<typeof notePreservedSectionSchema>;
export type NotePlanEnvelope = z.infer<typeof notePlanEnvelopeSchema>;
