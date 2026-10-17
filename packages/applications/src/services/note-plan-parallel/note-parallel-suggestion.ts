/**
 * TASK-1069 P-11 — the capacity-based suggestion for note-generation parallelism.
 *
 * The platform admin sets `notePlan.parallel.{enabled,maxGroups,maxConcurrentNotes}`; this is the
 * "Suggested" value shown beside them, derived per serving node (one LM Studio model on its GPU)
 * from what its serving plan declares, with the arithmetic shown:
 *
 *  - LM Studio serves a model's decode slots from ONE KV pool (`kv_unified`), the size of the served
 *    context window — not one window per slot. The user lane (finalize / pre-summary) may hold
 *    `floor(pool x lmStudio.serving.finalizeKvBudgetFraction)` of it in flight (apps/text admits
 *    calls against exactly that), and the live lane keeps its reserved slots.
 *  - Every parallel group carries its own copy of the prompt in the pool (L0, 2026-10-16: no KV
 *    sharing between slots), so a note written as G groups costs `G x prompt + output reserve`.
 *  - Parallel calls share the GPU's decode: L0 measured per-stream 55–64 tok/s alone and an
 *    aggregate that plateaus at ~100–115 tok/s, a gain of <= ~1.8x. The groups worth paying for
 *    follow that gain (L0: 2–3 helped, 5+ was slower every time); an operator-measured
 *    per-stream / aggregate pair replaces the heuristic.
 *
 * Pure: no I/O, no clock.
 */

import { NOTE_COMPOSITION_DEFAULTS } from '../settings-registry/descriptors/consultation-note-composition.descriptors';

/** L0 (TASK-1069 §3): aggregate ~100 tok/s over ~55 tok/s one stream. */
export const L0_PARALLEL_GAIN = 1.8;
/** A typical production note prompt (L0: 7.1k tokens) and section count. */
export const TYPICAL_NOTE_PROMPT_TOKENS = 7100;
export const TYPICAL_NOTE_SECTIONS = 10;
/** L0: G >= 5 was slower every time, and 4 gained nothing over 3. */
export const MAX_USEFUL_GROUPS = 3;
/** The planner's per-call output floor (`MIN_CALL_OUTPUT_TOKENS`). */
const MIN_CALL_OUTPUT_TOKENS = 1024;

export interface NodeCapacity {
  /** The LM Studio model key the node serves. */
  slug: string;
  /** The GPU it is placed on, when the plan pins one. */
  gpu: number | null;
  /** Decode slots (`parallel`). */
  slots: number;
  /** Slots the live-documentation lane reserves. */
  liveLaneSlots: number;
  /** The served context window — with `kv_unified`, the whole KV pool. */
  kvPoolTokens: number;
  /** `lmStudio.serving.finalizeKvBudgetFraction`. */
  finalizeKvFraction: number;
  /** Operator-measured decode, when recorded. */
  measured?: { perStreamTokS: number; aggregateTokS: number } | null;
}

export interface NodeSuggestion {
  slug: string;
  gpu: number | null;
  slots: number;
  liveLaneSlots: number;
  userLaneSlots: number;
  kvPoolTokens: number;
  kvUnified: true;
  finalizeKvBudgetTokens: number;
  gain: { value: number; source: 'measured' | 'heuristic' };
  enabled: boolean;
  maxGroups: number;
  maxConcurrentNotes: number;
  /** The working, one line per step, so the admin can check it. */
  arithmetic: string[];
}

const n = (value: number) => value.toLocaleString('en-US');

/** Output reserve of `sections` split into `groups` balanced contiguous groups (the planner's rule). */
function reserveOf(sections: number, groups: number): number {
  const { outputTokensPerSection, outputOverheadTokens } = NOTE_COMPOSITION_DEFAULTS;
  let total = 0;
  for (let index = 0; index < groups; index++) {
    const size = Math.floor(sections / groups) + (index < sections % groups ? 1 : 0);
    total += Math.max(MIN_CALL_OUTPUT_TOKENS, size * outputTokensPerSection + outputOverheadTokens);
  }
  return total;
}

/** The KV a typical note needs in flight when written as `groups` calls at once. */
export function typicalNoteKvCost(groups: number): number {
  return groups * TYPICAL_NOTE_PROMPT_TOKENS + reserveOf(TYPICAL_NOTE_SECTIONS, groups);
}

/** The groups worth paying for at a given parallel gain (L0: none below ~1.2x). */
function usefulGroups(gain: number): number {
  if (gain < 1.2) return 1;
  if (gain < 1.5) return 2;
  return MAX_USEFUL_GROUPS;
}

export function suggestForNode(node: NodeCapacity): NodeSuggestion {
  const pool = Math.max(1, Math.floor(node.kvPoolTokens));
  const finalizeKvBudgetTokens = Math.max(1, Math.min(Math.floor(pool * node.finalizeKvFraction), pool - 1));
  const userLaneSlots = Math.max(1, node.slots - Math.min(node.liveLaneSlots, node.slots - 1));
  const measured = node.measured && node.measured.perStreamTokS > 0 && node.measured.aggregateTokS > 0 ? node.measured : null;
  const gain = measured
    ? { value: measured.aggregateTokS / measured.perStreamTokS, source: 'measured' as const }
    : { value: L0_PARALLEL_GAIN, source: 'heuristic' as const };
  const useful = usefulGroups(gain.value);

  let fitting = 1;
  for (let groups = Math.min(MAX_USEFUL_GROUPS, userLaneSlots); groups >= 2; groups--) {
    if (typicalNoteKvCost(groups) <= finalizeKvBudgetTokens) {
      fitting = groups;
      break;
    }
  }
  const maxGroups = Math.max(1, Math.min(useful, userLaneSlots, fitting));
  const cost = typicalNoteKvCost(maxGroups);
  const byKv = Math.floor(finalizeKvBudgetTokens / cost);
  const bySlots = Math.floor(userLaneSlots / maxGroups);
  const maxConcurrentNotes = Math.max(1, Math.min(byKv, bySlots));

  const arithmetic = [
    `KV pool ${n(pool)} tokens, shared by all ${node.slots} slots (kv_unified); user-lane budget = floor(${n(pool)} × ${node.finalizeKvFraction}) = ${n(finalizeKvBudgetTokens)}.`,
    `User-lane slots = ${node.slots} − ${node.slots - userLaneSlots} live = ${userLaneSlots}.`,
    `Typical note: ${n(TYPICAL_NOTE_PROMPT_TOKENS)}-token prompt, ${TYPICAL_NOTE_SECTIONS} sections. In flight it needs ${[1, 2, 3]
      .map((groups) => `${groups} call${groups > 1 ? 's' : ''}: ${n(typicalNoteKvCost(groups))}`)
      .join(', ')} (each group carries its own prompt).`,
    measured
      ? `Measured decode: ${measured.aggregateTokS} tok/s aggregate ÷ ${measured.perStreamTokS} tok/s one stream = ${gain.value.toFixed(2)}× gain → ${useful} group${useful > 1 ? 's' : ''} pay off.`
      : `No measurement recorded: L0 gain ${L0_PARALLEL_GAIN}× (≈100 tok/s aggregate ÷ ≈55 tok/s one stream) → ${useful} group${useful > 1 ? 's' : ''} pay off.`,
    `maxGroups = min(${useful} useful, ${userLaneSlots} slots, ${fitting} that fit ${n(finalizeKvBudgetTokens)}) = ${maxGroups}${maxGroups < 2 ? ' — parallel notes would not help here; keep them off' : ''}.`,
    `maxConcurrentNotes = min(floor(${n(finalizeKvBudgetTokens)} ÷ ${n(cost)}) = ${byKv}, floor(${userLaneSlots} ÷ ${maxGroups}) = ${bySlots})${byKv < 1 ? ', at least 1' : ''} = ${maxConcurrentNotes}.`,
  ];

  return {
    slug: node.slug,
    gpu: node.gpu,
    slots: node.slots,
    liveLaneSlots: node.slots - userLaneSlots,
    userLaneSlots,
    kvPoolTokens: pool,
    kvUnified: true,
    finalizeKvBudgetTokens,
    gain,
    enabled: maxGroups >= 2,
    maxGroups,
    maxConcurrentNotes,
    arithmetic,
  };
}

/**
 * The platform-wide recommendation: the settings apply to every node at once, so the most
 * conservative node decides (a value one node cannot hold would overflow its pool).
 */
export function recommendAcross(nodes: readonly NodeSuggestion[]): { enabled: boolean; maxGroups: number; maxConcurrentNotes: number } | null {
  if (nodes.length === 0) return null;
  const maxGroups = Math.min(...nodes.map((node) => node.maxGroups));
  return {
    enabled: nodes.every((node) => node.enabled),
    maxGroups: Math.max(2, maxGroups),
    maxConcurrentNotes: Math.min(...nodes.map((node) => node.maxConcurrentNotes)),
  };
}
