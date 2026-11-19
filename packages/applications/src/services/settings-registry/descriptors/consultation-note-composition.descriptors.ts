// Consultation note composition — the budget rule, the coverage repair pass, the ledger wait and
// the tokenizer fallback the note composer plans with.
//
// Keys are platform tuning: `global-kv`, SYSTEM scope only (platform admin), `open-to-default`
// (a missing row degrades to the default below, never an outage). The exceptions a tenant admin
// may also set for the tenant (tenant → SYSTEM → default) say so with `maxScope: 'tenant'`: the
// safety-check wait, and (TASK-1177) the fact-ledger switch, its wait and its chunk size. The model's context window is
// deliberately NOT a setting — it comes from the `AiModel` row, and an undeclared window fails the
// composition closed.

import { SettingDescriptor } from '../registry.types';

export const CONSULTATION_NOTE_COMPOSITION_CATEGORY = 'Consultation Note Composition';

export const NOTE_BUDGET_SINGLE_PASS_RATIO_KEY = 'consultation.note.budget.singlePassRatio';
export const NOTE_BUDGET_SAFETY_TOKENS_KEY = 'consultation.note.budget.safetyTokens';
export const NOTE_BUDGET_OUTPUT_TOKENS_PER_SECTION_KEY = 'consultation.note.budget.outputTokensPerSection';
export const NOTE_BUDGET_OUTPUT_OVERHEAD_TOKENS_KEY = 'consultation.note.budget.outputOverheadTokens';
export const NOTE_BUDGET_MAX_CALL_OUTPUT_TOKENS_KEY = 'consultation.note.budget.maxCallOutputTokens';
export const NOTE_BUDGET_MAX_SECTION_GROUPS_KEY = 'consultation.note.budget.maxSectionGroups';
export const NOTE_COVERAGE_REPAIR_PASSES_KEY = 'consultation.note.coverage.repairPasses';
export const NOTE_LEDGER_WAIT_SECONDS_KEY = 'consultation.note.ledger.waitSeconds';
export const NOTE_TOKENIZER_ALLOW_ESTIMATE_KEY = 'consultation.note.tokenizer.allowEstimate';
/**
 * TASK-1069 S4 / P-11 — note-generation parallelism, platform admin only. `enabled` switches latency
 * grouping on in the composer (default OFF); `maxGroups` caps the groups one note is split into;
 * `maxConcurrentNotes` is the harness's per-worker admission (notes executing at once; 0 = no limit).
 */
export const NOTE_PARALLEL_ENABLED_KEY = 'notePlan.parallel.enabled';
export const NOTE_PARALLEL_MAX_GROUPS_KEY = 'notePlan.parallel.maxGroups';
export const NOTE_PARALLEL_MAX_CONCURRENT_NOTES_KEY = 'notePlan.parallel.maxConcurrentNotes';
/**
 * TASK-1078 — the lowest temperature a SUPERSEDING note run (regenerate / re-finalise) samples at,
 * so a deterministic model can write a different note; a first run is untouched. 0 turns it off.
 * PARITY: the harness mirrors this key and its default in
 * `apps/harness/src/harness/services/note_plan/regen_sampling.py` (pinned by the TASK-1078 test).
 */
export const NOTE_REGENERATE_TEMPERATURE_FLOOR_KEY = 'notePlan.regenerate.temperatureFloor';
/**
 * TASK-1079 N2-A — the highest top-p a SUPERSEDING note run's section calls sample with, beside
 * the floor above; 1 is off. TASK-1079 R2 (owner-approved): default 0.8. PARITY: mirrored with its
 * default in `regen_sampling.py`.
 */
export const NOTE_REGENERATE_TOP_P_KEY = 'notePlan.regenerate.topP';
/**
 * TASK-1079 R — the regenerate regression guard's kill switch; on by default, only an explicit
 * `false` turns it off. PARITY: mirrored as `REGRESSION_GUARD_KEY` in `regen_guard.py`.
 */
export const NOTE_REGENERATE_REGRESSION_GUARD_KEY = 'notePlan.regenerate.regressionGuard';
/**
 * TASK-1092 D1 (owner decision 2026-10-22) — how long a consultation's note composition waits for an
 * unavailable guardrail judge before the note path fails with `SAFETY_CHECK_UNAVAILABLE` (fail-closed,
 * never an opt-out). Tenant → SYSTEM; an absent or out-of-range value is the default.
 */
export const NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_KEY = 'consultation.note.safetyCheck.unavailableMaxWaitSeconds';
export const NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_MIN = 30;
/** Below the harness's live-handoff ceiling (7200 s), so the bound always ends the wait first. */
export const NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_MAX = 3600;
/** Read by the fact-ledger producer (`FACT_LEDGER_CHUNK_INPUT_TOKENS_KEY`); declared here with its siblings. */
export const NOTE_LEDGER_CHUNK_INPUT_TOKENS_KEY = 'consultation.note.ledger.chunkInputTokens';
/**
 * TASK-1177 — the fact-ledger switch, read by `FactLedgerPolicyService` (`FACT_LEDGER_ENABLED_KEY`)
 * after the governing workflow's own opinion (`graph.settings.factLedger.mode`).
 */
export const NOTE_FACT_LEDGER_ENABLED_KEY = 'consultation.factLedger.enabled';
/**
 * TASK-1183 (issue #104) — keep inline source citations ([S9 E1]) in the stored note, read by
 * `NoteCitationPolicyService` after the governing workflow and its note-writing agent.
 */
export const NOTE_CITATIONS_ENABLED_KEY = 'consultation.note.citations.enabled';

/**
 * TASK-1124 AC-8 — the words the side check reads (`services/note_plan/critical_term_flags.py`).
 * Configuration, so no row means no check. It flags a note line and never changes it.
 */
export const NOTE_LATERALITY_FLAGS_KEY = 'consultation.note.lateralityFlags';

export interface NoteLateralityVocabulary {
  leftTerms: string[];
  rightTerms: string[];
  bodyPartTerms: string[];
  /** Words allowed between a side and its body part. */
  maxGapTokens: number;
}

const LATERALITY_MAX_GAP_TOKENS = 5;

export function lateralityVocabularyProblem(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) return 'Laterality vocabulary must be an object';
  const vocabulary = value as Record<string, unknown>;
  for (const key of ['leftTerms', 'rightTerms', 'bodyPartTerms']) {
    const terms = vocabulary[key];
    if (!Array.isArray(terms) || terms.length === 0 || !terms.every((term) => typeof term === 'string' && term.trim().length > 0)) {
      return `Laterality vocabulary ${key} must be a non-empty list of words`;
    }
  }
  const gap = vocabulary.maxGapTokens;
  if (typeof gap !== 'number' || !Number.isInteger(gap) || gap < 0 || gap > LATERALITY_MAX_GAP_TOKENS) {
    return `Laterality vocabulary maxGapTokens must be a whole number from 0 to ${LATERALITY_MAX_GAP_TOKENS}`;
  }
  return undefined;
}

export const NOTE_VITAL_LIMITS_KEY = 'consultation.note.vitalLimits';

export interface NoteVitalRange {
  min: number;
  max: number;
}

/**
 * TASK-1154 — the readings no person can have (`services/note_plan/vital_limits.py`). These are wide bounds
 * that catch a misheard value such as a pulse of 808, not clinical alert ranges. A note outside them keeps
 * its text and raises a gap.
 */
export interface NoteVitalLimits {
  pulse: NoteVitalRange;
  systolic: NoteVitalRange;
  diastolic: NoteVitalRange;
  respiratoryRate: NoteVitalRange;
  spo2: NoteVitalRange;
  temperatureC: NoteVitalRange;
  temperatureF: NoteVitalRange;
}

export const NOTE_VITAL_LIMITS_DEFAULT: NoteVitalLimits = {
  pulse: { min: 20, max: 300 },
  systolic: { min: 40, max: 300 },
  diastolic: { min: 20, max: 200 },
  respiratoryRate: { min: 4, max: 80 },
  spo2: { min: 40, max: 100 },
  temperatureC: { min: 25, max: 45 },
  temperatureF: { min: 77, max: 113 },
};

export function vitalLimitsProblem(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'Vital limits must be an object';
  for (const vital of Object.keys(NOTE_VITAL_LIMITS_DEFAULT)) {
    const range = (value as Record<string, { min?: unknown; max?: unknown } | undefined>)[vital];
    const { min, max } = range ?? {};
    if (typeof min !== 'number' || typeof max !== 'number' || !Number.isFinite(min) || !Number.isFinite(max)) {
      return `Vital limits ${vital} must have a numeric min and max`;
    }
    if (min < 0 || min >= max) return `Vital limits ${vital} must have 0 <= min < max`;
  }
  return undefined;
}

export const NOTE_CLINICAL_GUARDS_KEY = 'consultation.note.clinicalGuards';

/**
 * The domain words and thresholds of the note's clinical guards. Tenant → SYSTEM → the default below, as
 * one value. `null`, or a read that fails, leaves the guards with nothing to read: they keep the note's text
 * and remove nothing. The function words of each reader's grammar stay in its code.
 */
export interface NoteClinicalGuards {
  /** `medication-status.ts`, the register of stopped drugs. */
  medication: { notADrugWords: string[]; stopWords: string[] };
  /** `third_party.py`, another person's illness. */
  thirdParty: { relatives: string[]; nonRelatives: string[]; namedConditions: string[] };
  /** `denial_polarity.py`, a finding the transcript denies. */
  denial: {
    negationWords: string[];
    scopedAfterWords: string[];
    statedLeadWords: string[];
    lessWords: string[];
    moreWords: string[];
    /** How far after a spoken list its answer can sit, in words. */
    answerSpanWords: number;
    /** A run shorter than this is a phrase, not a list to ask about. */
    listMinWords: number;
  };
  /** `key_changes.py`, how alike a note's word and a transcript's must be to name one thing. 0 to 1. */
  keyChanges: { sameNameRatio: number };
}

const words = (text: string): string[] => text.trim().split(/\s+/);

export const NOTE_CLINICAL_GUARDS_DEFAULT: NoteClinicalGuards = {
  medication: {
    notADrugWords: words(`
      from with dose doses dosage about around total only daily then than once twice take takes taking took given give start started starting
      increase increased increasing reduce reduced reducing decrease decreased continue continued continuing stop stopped each every plus also
      into upto over under least most more less night morning evening bedtime tablet tablets capsule capsules injection units unit approximately
      nearly just same current currently dosed back down high low further additional extra maximum minimum usual regular oral intravenous topical
      advised added adding after before when while this that these those weight salt sugar water fluid fluids glucose day days week weeks month months year years`),
    stopWords: words(`
      stop stops stopped stopping discontinue discontinues discontinued discontinuing withdraw withdraws withdrawn withdrew withdrawing
      cease ceases ceased ceasing hold holds held holding off`),
  },
  thirdParty: {
    relatives: words(`
      mother father parent brother sister sibling son daughter child children aunt aunty uncle cousin nephew niece grandmother grandfather
      grandparent grandson granddaughter maternal paternal wife husband spouse relative amma achan chettan chechi aniyan aniyathi`),
    nonRelatives: words(`
      neighbour neighbor friend colleague coworker co-worker workmate roommate room-mate flatmate housemate landlord landlady classmate
      acquaintance boss ayalkkaran ayalkari koottukaran suhruthu`),
    namedConditions: words(`
      diabetes diabetic tuberculosis tb hepatitis hiv aids cancer malaria dengue typhoid covid influenza measles chickenpox leprosy asthma
      hypertension stroke jaundice nipah cholera pneumonia scabies`),
  },
  denial: {
    negationWords: words(`no not never without denies denied deny nil nor don't didn't cannot`),
    scopedAfterWords: words(
      `at on during when while after with in since now today currently anymore nowadays these right presently before until for`,
    ),
    statedLeadWords: words(`yes only just little some mild slight bit occasional still`),
    lessWords: words(`loss lost reduced decreased less`),
    moreWords: words(`gain gained increased more`),
    answerSpanWords: 14,
    listMinWords: 3,
  },
  keyChanges: { sameNameRatio: 0.84 },
};

const CLINICAL_GUARD_LISTS: ReadonlyArray<[keyof NoteClinicalGuards, readonly string[]]> = [
  ['medication', ['notADrugWords', 'stopWords']],
  ['thirdParty', ['relatives', 'nonRelatives', 'namedConditions']],
  ['denial', ['negationWords', 'scopedAfterWords', 'statedLeadWords', 'lessWords', 'moreWords']],
];

export function clinicalGuardsProblem(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) return 'Clinical guard words must be an object';
  const guards = value as Record<string, Record<string, unknown> | undefined>;
  for (const [group, lists] of CLINICAL_GUARD_LISTS) {
    for (const list of lists) {
      const terms = guards[group]?.[list];
      if (!Array.isArray(terms) || terms.length === 0 || !terms.every((term) => typeof term === 'string' && term.trim().length > 0)) {
        return `Clinical guard words ${group}.${list} must be a non-empty list of words`;
      }
    }
  }
  const { answerSpanWords, listMinWords } = guards.denial as Record<string, unknown>;
  for (const [name, count] of [
    ['answerSpanWords', answerSpanWords],
    ['listMinWords', listMinWords],
  ] as const) {
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 100) {
      return `Clinical guard words denial.${name} must be a whole number from 1 to 100`;
    }
  }
  const ratio = guards.keyChanges?.sameNameRatio;
  if (typeof ratio !== 'number' || ratio <= 0 || ratio > 1) return 'Clinical guard words keyChanges.sameNameRatio must be above 0 and at most 1';
  return undefined;
}

/** The values the composer falls back to, one per key — the descriptor defaults below. */
export const NOTE_COMPOSITION_DEFAULTS = {
  singlePassRatio: 0.6,
  safetyTokens: 512,
  outputTokensPerSection: 384,
  outputOverheadTokens: 256,
  maxCallOutputTokens: 6144,
  maxSectionGroups: 10,
  repairPasses: 1,
  ledgerWaitSeconds: 120,
  safetyCheckUnavailableMaxWaitSeconds: 300,
  allowEstimate: true,
  ledgerChunkInputTokens: 12000,
  factLedgerEnabled: true,
  citationsEnabled: true,
  parallelEnabled: false,
  parallelMaxGroups: 3,
  parallelMaxConcurrentNotes: 0,
  // TASK-1079 R1 (owner-approved) — was 0.3.
  regenerateTemperatureFloor: 0.15,
  regenerateRegressionGuard: true,
  // TASK-1079 R2 (owner-approved) — was 1 (off).
  regenerateTopP: 0.8,
} as const;

function intBetween(label: string, min: number, max: number) {
  return (value: unknown): string | void => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      return `${label} must be a whole number between ${min} and ${max}.`;
    }
  };
}

function ratio(label: string) {
  return (value: unknown): string | void => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) {
      return `${label} must be a number greater than 0 and at most 1.`;
    }
  };
}

const PLATFORM = {
  tier: 'global-kv',
  sensitivity: 'internal',
  editableBy: 'GlobalSetting',
  failMode: 'open-to-default',
  category: CONSULTATION_NOTE_COMPOSITION_CATEGORY,
  maxScope: 'system',
  globalOnly: true,
} as const;

export const CONSULTATION_NOTE_COMPOSITION_SETTINGS: SettingDescriptor[] = [
  {
    ...PLATFORM,
    key: NOTE_BUDGET_SINGLE_PASS_RATIO_KEY,
    dataType: 'number',
    label: 'Note single-pass input ratio',
    description:
      "Share of the model's context window the note inputs may fill and still be sent verbatim in one pass. Above it, earlier encounters are replaced by their fact ledger and the segments it cites. Default 0.6.",
    default: NOTE_COMPOSITION_DEFAULTS.singlePassRatio,
    validate: ratio('Single-pass input ratio'),
  },
  {
    ...PLATFORM,
    key: NOTE_BUDGET_SAFETY_TOKENS_KEY,
    dataType: 'number',
    label: 'Note context safety margin (tokens)',
    description: 'Tokens kept free in every note-generation call on top of the prompt and the output reserve. Default 512.',
    default: NOTE_COMPOSITION_DEFAULTS.safetyTokens,
    validate: intBetween('Context safety margin', 0, 8192),
  },
  {
    ...PLATFORM,
    key: NOTE_BUDGET_OUTPUT_TOKENS_PER_SECTION_KEY,
    dataType: 'number',
    label: 'Note output reserve per section (tokens)',
    description: 'Output tokens reserved for each note section a call writes. Default 384.',
    default: NOTE_COMPOSITION_DEFAULTS.outputTokensPerSection,
    validate: intBetween('Output reserve per section', 32, 4096),
  },
  {
    ...PLATFORM,
    key: NOTE_BUDGET_OUTPUT_OVERHEAD_TOKENS_KEY,
    dataType: 'number',
    label: 'Note output reserve overhead (tokens)',
    description: 'Output tokens reserved once per call for the note envelope (citations, redactions). Default 256.',
    default: NOTE_COMPOSITION_DEFAULTS.outputOverheadTokens,
    validate: intBetween('Output reserve overhead', 0, 4096),
  },
  {
    ...PLATFORM,
    key: NOTE_BUDGET_MAX_CALL_OUTPUT_TOKENS_KEY,
    dataType: 'number',
    label: 'Note output ceiling per call (tokens)',
    description:
      'Largest output reserve one note call may take. A template whose sections need more is written as parallel section groups sharing one prompt prefix. Default 6144.',
    default: NOTE_COMPOSITION_DEFAULTS.maxCallOutputTokens,
    validate: intBetween('Output ceiling per call', 1024, 32768),
  },
  {
    ...PLATFORM,
    key: NOTE_BUDGET_MAX_SECTION_GROUPS_KEY,
    dataType: 'number',
    label: 'Note section groups per plan',
    description: 'Most parallel section-group calls one note may be split into (hard maximum 10). Default 10.',
    default: NOTE_COMPOSITION_DEFAULTS.maxSectionGroups,
    validate: intBetween('Section groups per plan', 1, 10),
  },
  {
    ...PLATFORM,
    key: NOTE_COVERAGE_REPAIR_PASSES_KEY,
    dataType: 'number',
    label: 'Note coverage repair passes',
    description:
      'Repair calls the harness may make for sections the coverage check found incomplete before the note goes to review with its gaps listed. 0 or 1; default 1.',
    default: NOTE_COMPOSITION_DEFAULTS.repairPasses,
    validate: intBetween('Coverage repair passes', 0, 1),
  },
  {
    ...PLATFORM,
    maxScope: 'tenant',
    globalOnly: false,
    key: NOTE_LATERALITY_FLAGS_KEY,
    dataType: 'json',
    label: 'Note side check: vocabulary',
    description:
      'The words the note side check reads: leftTerms, rightTerms, bodyPartTerms and maxGapTokens. It flags a note line whose side contradicts the transcript segments it cites, and never changes the note. Unset, the check is off.',
    default: null,
    validate: lateralityVocabularyProblem,
  },
  {
    ...PLATFORM,
    maxScope: 'tenant',
    globalOnly: false,
    key: NOTE_CLINICAL_GUARDS_KEY,
    dataType: 'json',
    label: 'Note clinical guards: words and thresholds',
    description:
      "The domain words the note's clinical guards read: what stops a drug, who is not a relative, which conditions are named, what denies a finding, and how alike two drug names must be. A tenant's value replaces the platform's as a whole. Set to null, the guards remove nothing from a note.",
    default: NOTE_CLINICAL_GUARDS_DEFAULT,
    validate: clinicalGuardsProblem,
  },
  {
    ...PLATFORM,
    maxScope: 'tenant',
    globalOnly: false,
    key: NOTE_VITAL_LIMITS_KEY,
    dataType: 'json',
    label: 'Note vital limits',
    description:
      'The readings no person can have, as min and max for pulse, systolic, diastolic, respiratoryRate, spo2, temperatureC and temperatureF. A note stating a value outside them keeps its text and raises a gap for the clinician to verify. These are not clinical alert ranges.',
    default: NOTE_VITAL_LIMITS_DEFAULT,
    validate: vitalLimitsProblem,
  },
  {
    ...PLATFORM,
    // TASK-1177 — a tenant may hold its own wait; absent ⇒ the SYSTEM row, then the default.
    maxScope: 'tenant',
    globalOnly: false,
    key: NOTE_LEDGER_WAIT_SECONDS_KEY,
    dataType: 'number',
    label: 'Note fact-ledger wait (seconds)',
    description: "How long note composition waits for an encounter's fact ledger to be current before planning without it. Default 120.",
    default: NOTE_COMPOSITION_DEFAULTS.ledgerWaitSeconds,
    validate: intBetween('Fact-ledger wait', 0, 600),
  },
  {
    ...PLATFORM,
    // A tenant may hold its own opinion of how long its clinicians wait before "Safety check
    // unavailable — retry"; absent ⇒ the SYSTEM row, then the default.
    maxScope: 'tenant',
    globalOnly: false,
    key: NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_KEY,
    dataType: 'number',
    label: 'Safety check unavailable: note wait (seconds)',
    description: `How long a consultation's note waits for an unavailable guardrail safety check before the note fails with SAFETY_CHECK_UNAVAILABLE ("Safety check unavailable — retry"). No note is ever written without the safety check; a retry after the failure composes again. Default 300, ${NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_MIN}–${NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_MAX}.`,
    default: NOTE_COMPOSITION_DEFAULTS.safetyCheckUnavailableMaxWaitSeconds,
    validate: intBetween(
      'Safety check unavailable note wait',
      NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_MIN,
      NOTE_SAFETY_CHECK_UNAVAILABLE_MAX_WAIT_SECONDS_MAX,
    ),
  },
  {
    ...PLATFORM,
    key: NOTE_TOKENIZER_ALLOW_ESTIMATE_KEY,
    dataType: 'boolean',
    label: 'Allow estimated token counts for note plans',
    description:
      'When no exact tokenizer is reachable, plan with the conservative estimate (UTF-8 bytes / 2, which only over-counts) instead of failing. Default on.',
    default: NOTE_COMPOSITION_DEFAULTS.allowEstimate,
  },
  {
    ...PLATFORM,
    // TASK-1177 — a tenant may size its own extraction calls (its own model's window).
    maxScope: 'tenant',
    globalOnly: false,
    key: NOTE_LEDGER_CHUNK_INPUT_TOKENS_KEY,
    dataType: 'number',
    label: 'Fact-ledger extractor input per call (tokens)',
    description:
      'Estimated transcript tokens one fact-ledger extraction call reads; a longer encounter is extracted in several calls. Lines are never split. Default 12000.',
    default: NOTE_COMPOSITION_DEFAULTS.ledgerChunkInputTokens,
    validate: intBetween('Fact-ledger extractor input per call', 512, 65536),
  },
  {
    ...PLATFORM,
    // TASK-1177 — the platform admin sets the SYSTEM default; a tenant admin overrides it for the
    // tenant. A workflow's own `factLedger.mode` (on / off) wins over both for its consultations.
    maxScope: 'tenant',
    globalOnly: false,
    key: NOTE_FACT_LEDGER_ENABLED_KEY,
    dataType: 'boolean',
    label: 'Build a fact ledger for every encounter',
    description:
      "When on, each encounter's cited clinical facts are extracted as soon as it stops; the finalized note's coverage is checked against them and long multi-encounter notes are shortened with them. When off, no ledger is built at encounter stop and the note's coverage reports \"fact ledger off\"; a ledger is built only when a note does not fit the model's context window without one, for the earlier encounters, and the note waits for it. A workflow's own fact-ledger setting wins over this one. Default on.",
    default: NOTE_COMPOSITION_DEFAULTS.factLedgerEnabled,
  },
  {
    ...PLATFORM,
    // TASK-1183 — same shape as the fact-ledger switch: SYSTEM default, tenant override; the
    // governing workflow, then its note-writing agent, win over both for their consultations.
    maxScope: 'tenant',
    globalOnly: false,
    key: NOTE_CITATIONS_ENABLED_KEY,
    dataType: 'boolean',
    label: 'Keep source citations in the note',
    description:
      'When on, the stored note keeps its inline source citations such as [S9 E1] (transcript segment 9, encounter 1). When off, they are removed when the note is stored; the coverage and citation checks still run on the cited draft, and the note\'s sources stay available to reviewers. A workflow\'s or its note agent\'s own setting wins over this one. Default on.',
    default: NOTE_COMPOSITION_DEFAULTS.citationsEnabled,
  },
  {
    ...PLATFORM,
    key: NOTE_PARALLEL_ENABLED_KEY,
    dataType: 'boolean',
    label: 'Write notes as parallel section groups',
    description:
      'When on, a final note with many sections is written as 2–3 parallel section-group calls instead of one, when the model’s KV budget holds every group at once. Cuts wall time on many-small-section notes; no gain on short notes. Default off.',
    default: NOTE_COMPOSITION_DEFAULTS.parallelEnabled,
  },
  {
    ...PLATFORM,
    key: NOTE_PARALLEL_MAX_GROUPS_KEY,
    dataType: 'number',
    label: 'Parallel section groups per note',
    description:
      'Most parallel groups one note is split into when parallel notes are on. Measured on the dev GPU: 2–3 help, 5 or more were slower every time. Default 3.',
    default: NOTE_COMPOSITION_DEFAULTS.parallelMaxGroups,
    validate: intBetween('Parallel section groups per note', 2, 6),
  },
  {
    ...PLATFORM,
    key: NOTE_PARALLEL_MAX_CONCURRENT_NOTES_KEY,
    dataType: 'number',
    label: 'Notes generated at once per harness worker',
    description:
      'How many notes one harness worker generates at the same time; further notes wait their turn. 0 means no limit (each call is still bounded by the per-endpoint LLM concurrency). Default 0.',
    default: NOTE_COMPOSITION_DEFAULTS.parallelMaxConcurrentNotes,
    validate: intBetween('Notes generated at once per harness worker', 0, 64),
    consumedBy: ['harness'],
  },
  {
    ...PLATFORM,
    key: NOTE_REGENERATE_TEMPERATURE_FLOOR_KEY,
    dataType: 'number',
    label: 'Regenerated note temperature floor',
    description:
      'Lowest sampling temperature a regenerated or re-finalised note is written at, so the model can produce a different note; a first note keeps the agent’s own temperature, and a higher agent temperature is kept. 0 turns the variation off. Default 0.15.',
    default: NOTE_COMPOSITION_DEFAULTS.regenerateTemperatureFloor,
    validate: (value: unknown): string | void => {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 2) {
        return 'Regenerated note temperature floor must be a number between 0 and 2.';
      }
    },
    consumedBy: ['harness'],
  },
  {
    ...PLATFORM,
    key: NOTE_REGENERATE_TOP_P_KEY,
    dataType: 'number',
    label: 'Regenerated note top-p ceiling',
    description:
      'Highest nucleus (top-p) a regenerated or re-finalised note’s section calls sample with, beside the temperature floor: a lower value cuts the unlikely words a sampled note can drift into while the wording can still differ. A lower agent top-p is kept, and a first note is untouched. 1 turns the ceiling off. Default 0.8.',
    default: NOTE_COMPOSITION_DEFAULTS.regenerateTopP,
    validate: (value: unknown): string | void => {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) {
        return 'Regenerated note top-p ceiling must be a number above 0 and at most 1.';
      }
    },
    consumedBy: ['harness'],
  },
  {
    ...PLATFORM,
    key: NOTE_REGENERATE_REGRESSION_GUARD_KEY,
    dataType: 'boolean',
    label: 'Regenerated note regression guard',
    description:
      'When on, a regenerated or re-finalised note that lost content the previous version stated from the sources gets one repair and a review gap. Turn off to skip the comparison. Default on.',
    default: NOTE_COMPOSITION_DEFAULTS.regenerateRegressionGuard,
    validate: (value: unknown): string | void => {
      if (typeof value !== 'boolean') return 'Regenerated note regression guard must be true or false.';
    },
    consumedBy: ['harness'],
  },
];
