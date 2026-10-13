import { repeatedRuns, trimHistoryOldestFirst } from '../note-composition/prompt-hygiene';
import type { LivePromptParts } from './live-documentation.service';

/**
 * Fitting one live turn to what the engine can hold: the stable lead-in stops repeating the agent's
 * instruction, and history is trimmed — whole records, oldest first — to a declared budget.
 *
 * Pure. Both lanes compose through `composeLivePromptParts`, which applies these two steps.
 */

/** The instruction part that carries the session's frozen lead-in. */
export const LIVE_STABLE_PREFIX_PART_KEY = 'live-stable-prefix';

/** The two history data blocks a budget may trim. Nothing else is ever cut. */
const PREVIOUS_VISITS_BLOCK = 'previous_case_notes_summary';
const SAME_DAY_PREQUEL_BLOCK = 'same_day_prequel_summary';

const PARAGRAPH_BREAK = /\n{2,}/;
/** A repeat must be a passage, not a stray heading: three paragraphs, or one long run of text. */
const MIN_REPEATED_PARAGRAPHS = 3;
const MIN_REPEATED_CHARS = 200;

function paragraphsOf(text: string): string[] {
  return text
    .split(PARAGRAPH_BREAK)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
}

/**
 * The turn with every passage of its stable lead-in that the rendered agent instruction already
 * carries removed.
 *
 * On a governed session the lead-in is the resolved live prompt — the very department body the
 * workflow's `core.agent` node renders as the system instruction — followed by the compiled
 * template's output instruction. Composed together, the body went to the model twice on every
 * flush (19.1 KB of a 54 KB system message on the 2026-10-13 cluster run). The output instruction,
 * and anything else the instruction does not say, stays where it was.
 */
export function withoutRepeatedInstruction(parts: LivePromptParts, renderedInstruction: string): LivePromptParts {
  const prefix = parts.instructionParts?.find((part) => part.key === LIVE_STABLE_PREFIX_PART_KEY);
  if (!prefix || renderedInstruction.trim().length === 0) return parts;

  const instruction = paragraphsOf(renderedInstruction);
  const own = paragraphsOf(prefix.text);
  const keys = [...instruction, ...own];
  const runs = repeatedRuns(
    keys,
    (start, end) =>
      start >= instruction.length &&
      (end - start >= MIN_REPEATED_PARAGRAPHS || keys.slice(start, end).reduce((chars, key) => chars + key.length, 0) >= MIN_REPEATED_CHARS),
  );
  if (runs.length === 0) return parts;

  const dropped = new Set<number>();
  for (const run of runs) for (let index = run.start; index < run.end; index += 1) dropped.add(index - instruction.length);
  const kept = own.filter((_, index) => !dropped.has(index)).join('\n\n');

  const instructionParts = parts.instructionParts
    .map((part) => (part.key === LIVE_STABLE_PREFIX_PART_KEY ? { key: part.key, text: kept } : part))
    .filter((part) => part.text.length > 0);
  return { ...parts, instructionParts, instructions: instructionParts.map((part) => part.text).join('\n\n') };
}

/**
 * The turn with its history trimmed — whole records, oldest first — by at least `excessTokens`
 * (the platform estimate), or the same turn when there is nothing to trim. The transcript, the
 * note so far, the clinician's notes, the vitals and the test results are never touched.
 */
export function fitLiveHistory(parts: LivePromptParts, excessTokens: number): LivePromptParts {
  if (excessTokens <= 0) return parts;
  const contentOf = (key: string) => parts.blocks.find((block) => block.key === key)?.content ?? '';
  const trimmed = trimHistoryOldestFirst(
    { previousVisits: contentOf(PREVIOUS_VISITS_BLOCK), sameDayPrequel: contentOf(SAME_DAY_PREQUEL_BLOCK) },
    excessTokens,
  );
  if (trimmed.omittedRecords === 0) return parts;

  const replacement: Record<string, string> = {
    [PREVIOUS_VISITS_BLOCK]: trimmed.previousVisits,
    [SAME_DAY_PREQUEL_BLOCK]: trimmed.sameDayPrequel,
  };
  return {
    ...parts,
    blocks: parts.blocks.map((block) => (block.key in replacement && block.content ? { ...block, content: replacement[block.key] } : block)),
  };
}
