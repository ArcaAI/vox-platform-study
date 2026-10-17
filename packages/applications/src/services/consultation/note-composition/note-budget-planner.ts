import {
  NOTE_INPUT_EXCEEDS_CONTEXT,
  NOTE_PLAN_MAX_CALLS,
  type NoteBudget,
  type NoteCall,
  type NoteHeading,
  type NoteParallel,
  type NoteReduction,
  type NoteTokenizerMode,
} from './note-plan.types';

/**
 * The note budget rule — pure arithmetic over token counts, no I/O.
 *
 * Every message is counted (system, each block, the per-call directive) plus a fixed chat-template
 * allowance per message, because the tokenizer counts content only. A call fits when
 * `promptTokens + maxTokens + safetyTokens <= contextWindow`.
 *
 * Preference order, first that fits wins:
 *   1. everything verbatim, when the inputs are within `singlePassRatio × contextWindow`;
 *   2. every encounter BEFORE the last replaced by its fact ledger + the segments the ledger cites
 *      (only where a current ledger exists and is smaller), the last encounter verbatim;
 *   3. a verbatim plan that is over the ratio but still fits, when nothing could be reduced.
 * Independently, when the output reserve of all sections exceeds `maxCallOutputTokens`, the
 * sections are split into contiguous groups (at most ten) that share one prefix. Anything that
 * still does not fit is refused with `NOTE_INPUT_EXCEEDS_CONTEXT` — nothing is ever truncated.
 *
 * TASK-1069 S4 — LATENCY grouping, behind `notePlan.parallel.enabled` (default off). A final note
 * the output ceiling would write in ONE call, but which has many sections and a large expected
 * output, is instead written as `G` parallel contiguous groups (G at most `maxGroups`, and at least
 * `LATENCY_MIN_SECTIONS_PER_GROUP` sections per group), balanced by estimated output with a linear
 * partition. Every group carries its own copy of the prompt in the engine's KV cache (L0: no KV
 * sharing between slots), so the plan is grouped only when `G x (prompt + group output)` fits the
 * KV budget; G is lowered until it does, and a note where not even two groups fit stays single pass.
 * L0 measured the useful range at G = 2–3 (G >= 5 was slower every time).
 */

/** Chat-template overhead per message; the tokenizer endpoint counts content only. */
export const CHAT_OVERHEAD_TOKENS_PER_MESSAGE = 32;

/** No call is planned with less output room than this. */
export const MIN_CALL_OUTPUT_TOKENS = 1024;

/** TASK-1069 S4 — a note with fewer sections is never latency-grouped. */
export const LATENCY_MIN_SECTIONS = 8;
/** TASK-1069 S4 — each latency group writes at least this many sections. */
export const LATENCY_MIN_SECTIONS_PER_GROUP = 3;
/**
 * TASK-1069 S4 — the expected output of one section when there is no earlier draft to estimate from.
 * NOT the output reserve (`outputTokensPerSection`, an upper bound): L0 measured ~530 tokens of
 * section text for a ten-section note.
 */
export const LATENCY_DEFAULT_SECTION_OUTPUT_TOKENS = 64;
/** TASK-1069 S4 — a note expected to write less than this is never latency-grouped. */
export const LATENCY_MIN_EXPECTED_OUTPUT_TOKENS = 512;

/** TASK-1069 S4 — the platform's latency-grouping switch and the KV budget it is checked against. */
export interface NoteParallelSettings {
  enabled: boolean;
  maxGroups: number;
  /** The engine's KV budget for the user lane (`finalizeKvBudgetTokens`); `null` = no KV pool applies. */
  kvBudgetTokens: number | null;
}

export interface NoteBudgetSettings {
  singlePassRatio: number;
  safetyTokens: number;
  outputTokensPerSection: number;
  outputOverheadTokens: number;
  maxCallOutputTokens: number;
  maxSectionGroups: number;
  /** TASK-1069 S4 — absent or `enabled: false` ⇒ no latency grouping (today's behaviour). */
  parallel?: NoteParallelSettings;
}

/** What a call's directive is for: the whole note, a capacity group, or a latency group. */
export type NoteDirectiveKind = 'single' | 'groups' | 'latency';

/** One encounter before the last, with its two possible renderings. */
export interface PlannerPriorEncounter {
  seq: number;
  /** The verbatim transcript block plus any uploaded-audio lines its ledger covers. */
  verbatimTokens: number;
  verbatimBlocks: number;
  /** Ledger block + cited-segment block; `null` when no current ledger exists. */
  reduced: { tokens: number; blocks: number } | null;
}

export interface BudgetPlanInput {
  contextWindow: number;
  settings: NoteBudgetSettings;
  systemTokens: number;
  /** Every block that is never reduced: pre-summary, the last encounter, results, drafts. */
  fixed: { tokens: number; blocks: number };
  priorEncounters: readonly PlannerPriorEncounter[];
  /** The sections this plan writes, in template order. */
  sections: readonly NoteHeading[];
  directive: (sectionKeys: string[], titles: string[], kind?: NoteDirectiveKind) => { text: string; tokens: number };
  tokenizer: { mode: NoteTokenizerMode; id: string };
  /**
   * TASK-1069 S4 — the expected output tokens of each section (aligned with `sections`), which the
   * latency groups are balanced by; absent ⇒ `LATENCY_DEFAULT_SECTION_OUTPUT_TOKENS` each.
   */
  sectionWeights?: readonly number[];
  /** `c` (default) for a full note, `r` for a section regenerate; groups are always `g`. */
  callIdPrefix?: 'c' | 'r';
}

export type BudgetPlan =
  | { ok: true; budget: NoteBudget; calls: NoteCall[]; reducedSeqs: number[] }
  | { ok: false; code: typeof NOTE_INPUT_EXCEEDS_CONTEXT; reason: string; contextWindow: number; requiredTokens: number };

export function callReserve(sectionCount: number, settings: NoteBudgetSettings): number {
  if (sectionCount === 0) return settings.maxCallOutputTokens;
  return Math.max(MIN_CALL_OUTPUT_TOKENS, sectionCount * settings.outputTokensPerSection + settings.outputOverheadTokens);
}

/** Contiguous, balanced groups in template order, each within the per-call output ceiling. */
export function planSectionGroups(sections: readonly NoteHeading[], settings: NoteBudgetSettings): NoteHeading[][] {
  if (sections.length === 0 || callReserve(sections.length, settings) <= settings.maxCallOutputTokens) return [[...sections]];
  const perGroup = Math.max(1, Math.floor((settings.maxCallOutputTokens - settings.outputOverheadTokens) / settings.outputTokensPerSection));
  const count = Math.ceil(sections.length / perGroup);
  const groups: NoteHeading[][] = [];
  const base = Math.floor(sections.length / count);
  const extra = sections.length % count;
  let cursor = 0;
  for (let index = 0; index < count; index++) {
    const size = base + (index < extra ? 1 : 0);
    groups.push(sections.slice(cursor, cursor + size));
    cursor += size;
  }
  return groups;
}

/**
 * TASK-1069 S4 — the linear partition: `weights` split into at most `groups` contiguous runs so the
 * heaviest run is as light as possible (ties keep earlier runs longer). Returns index runs in order.
 */
export function balancedContiguousGroups(weights: readonly number[], groups: number): number[][] {
  const n = weights.length;
  const k = Math.max(1, Math.min(groups, n));
  if (n === 0) return [];
  const prefix = [0];
  for (const weight of weights) prefix.push(prefix[prefix.length - 1] + weight);
  const sum = (from: number, to: number) => prefix[to] - prefix[from];
  // best[j][i] — the lightest heaviest run splitting the first i weights into j runs; cut[j][i] its last cut.
  const best: number[][] = Array.from({ length: k + 1 }, () => new Array<number>(n + 1).fill(Number.POSITIVE_INFINITY));
  const cut: number[][] = Array.from({ length: k + 1 }, () => new Array<number>(n + 1).fill(0));
  best[0][0] = 0;
  for (let j = 1; j <= k; j++) {
    for (let i = j; i <= n; i++) {
      for (let c = j - 1; c < i; c++) {
        const candidate = Math.max(best[j - 1][c], sum(c, i));
        if (candidate < best[j][i]) {
          best[j][i] = candidate;
          cut[j][i] = c;
        }
      }
    }
  }
  const runs: number[][] = [];
  let end = n;
  for (let j = k; j >= 1; j--) {
    const start = cut[j][end];
    runs.unshift(Array.from({ length: end - start }, (_, index) => start + index));
    end = start;
  }
  return runs;
}

export function planNoteBudget(input: BudgetPlanInput): BudgetPlan {
  const { contextWindow, settings } = input;
  const overhead = CHAT_OVERHEAD_TOKENS_PER_MESSAGE;

  const groups = planSectionGroups(input.sections, settings);
  const maxGroups = Math.min(settings.maxSectionGroups, NOTE_PLAN_MAX_CALLS);
  if (groups.length > maxGroups) {
    return {
      ok: false,
      code: NOTE_INPUT_EXCEEDS_CONTEXT,
      reason: `The template needs ${groups.length} section groups; at most ${maxGroups} are allowed.`,
      contextWindow,
      requiredTokens: groups.length,
    };
  }
  const grouped = groups.length > 1;
  const prefix = grouped ? 'g' : (input.callIdPrefix ?? 'c');

  const evaluate = (
    reduce: ReadonlySet<number>,
    plannedGroups: NoteHeading[][] = groups,
    kind: NoteDirectiveKind = grouped ? 'groups' : 'single',
  ) => {
    const callPrefix = kind === 'latency' ? 'g' : prefix;
    let blockTokens = input.fixed.tokens;
    let blocks = input.fixed.blocks;
    for (const encounter of input.priorEncounters) {
      const rendering =
        reduce.has(encounter.seq) && encounter.reduced ? encounter.reduced : { tokens: encounter.verbatimTokens, blocks: encounter.verbatimBlocks };
      blockTokens += rendering.tokens;
      blocks += rendering.blocks;
    }
    const inputTokens = input.systemTokens + blockTokens + (1 + blocks) * overhead;
    let worst = 0;
    const calls: NoteCall[] = plannedGroups.map((group, index) => {
      const sectionKeys = group.map((section) => section.key);
      const directive = input.directive(
        sectionKeys,
        group.map((section) => section.title),
        kind,
      );
      const promptTokens = inputTokens + directive.tokens + overhead;
      const maxTokens = callReserve(group.length, settings);
      worst = Math.max(worst, promptTokens + maxTokens + settings.safetyTokens);
      return { callId: `${callPrefix}${index + 1}`, sectionKeys, directive: directive.text, maxTokens, promptTokens };
    });
    return { inputTokens, calls, required: worst, fits: worst <= contextWindow };
  };

  const verbatim = evaluate(new Set());
  const reducible = input.priorEncounters.filter((encounter) => encounter.reduced && encounter.reduced.tokens < encounter.verbatimTokens);

  let chosen = verbatim;
  let reducedSeqs: number[] = [];
  const withinRatio = verbatim.inputTokens <= settings.singlePassRatio * contextWindow;
  if (!(withinRatio && verbatim.fits) && reducible.length > 0) {
    reducedSeqs = reducible.map((encounter) => encounter.seq);
    chosen = evaluate(new Set(reducedSeqs));
  }
  if (!chosen.fits) {
    return {
      ok: false,
      code: NOTE_INPUT_EXCEEDS_CONTEXT,
      reason: `The note inputs need ${chosen.required} tokens (prompt + output reserve + safety) but the model's context window is ${contextWindow}.`,
      contextWindow,
      requiredTokens: chosen.required,
    };
  }

  // TASK-1069 S4 — latency grouping, only for a final note the output ceiling left in one call.
  let parallel: NoteParallel | undefined;
  const latency = input.settings.parallel;
  const reducedSet = new Set(reducedSeqs);
  if (latency?.enabled && !grouped && input.callIdPrefix !== 'r' && input.sections.length >= LATENCY_MIN_SECTIONS) {
    const weights = input.sections.map((_, index) => {
      const weight = input.sectionWeights?.[index];
      return typeof weight === 'number' && Number.isFinite(weight) && weight > 0 ? weight : LATENCY_DEFAULT_SECTION_OUTPUT_TOKENS;
    });
    const expected = weights.reduce((sum, weight) => sum + weight, 0);
    const ceiling = Math.min(latency.maxGroups, maxGroups, Math.floor(input.sections.length / LATENCY_MIN_SECTIONS_PER_GROUP));
    if (expected >= LATENCY_MIN_EXPECTED_OUTPUT_TOKENS) {
      for (let count = ceiling; count >= 2; count--) {
        const runs = balancedContiguousGroups(weights, count).map((run) => run.map((index) => input.sections[index]));
        const candidate = evaluate(reducedSet, runs, 'latency');
        const kvRequiredTokens = candidate.calls.reduce((sum, call) => sum + call.promptTokens + call.maxTokens, 0);
        const kvFits = latency.kvBudgetTokens === null || kvRequiredTokens <= latency.kvBudgetTokens;
        if (candidate.fits && kvFits) {
          chosen = candidate;
          parallel = { mode: 'latency', groups: count, maxParallel: count, kvBudgetTokens: latency.kvBudgetTokens, kvRequiredTokens };
          break;
        }
      }
    }
  }
  const splitIntoGroups = grouped || parallel !== undefined;

  const reductions: NoteReduction[] = reducible
    .filter((encounter) => reducedSeqs.includes(encounter.seq))
    .map((encounter) => ({
      kind: 'prior_encounter_to_ledger',
      encounterSeq: encounter.seq,
      tokensBefore: encounter.verbatimTokens,
      tokensAfter: encounter.reduced!.tokens,
    }));
  const reduced = reductions.length > 0;
  const strategy =
    reduced && splitIntoGroups ? 'ledger_prior+section_groups' : reduced ? 'ledger_prior' : splitIntoGroups ? 'section_groups' : 'single_pass';

  return {
    ok: true,
    budget: {
      contextWindow,
      singlePassRatio: settings.singlePassRatio,
      safetyTokens: settings.safetyTokens,
      inputTokens: chosen.inputTokens,
      tokenizer: { ...input.tokenizer },
      strategy,
      reductions,
      ...(parallel ? { parallel } : {}),
    },
    calls: chosen.calls,
    reducedSeqs,
  };
}
