/**
 * TASK-1183 (GitHub arcaai/project-hope#104) — pure readers for the note-output switches.
 *
 *  - {@link noteAgentRefOf}: the agent that writes the consultation note, i.e. the `core.agent`
 *    node at `execution.cadence: onEnd` in the workflow's published `compiledConfig` (OD-2). Its
 *    `agentRef` carries the version publish froze, when one was pinned.
 *  - {@link citationsOpinionOf}: the workflow's `graph.settings.citations.mode`.
 *  - {@link stripNoteCitations}: the inline source labels removed from a note that is stored with
 *    citations off (OD-3). The model still cites; every check ran on the cited draft first.
 *
 * Kept free of service imports so the policies and the template reader can all depend on it.
 */
import { stripCitationLabels } from '@arcaai/types';
import type { AgentNoteSwitch } from '@arcaai/workflow-contract';

export interface NoteAgentRef {
  slug: string;
  /** The pinned / frozen version; `null` ⇒ the agent's active published version. */
  versionNumber: number | null;
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** The first `onEnd` `core.agent` of a compiled workflow, in stage order; `null` when there is none. */
export function noteAgentRefOf(definition: { compiledConfig?: unknown } | null | undefined): NoteAgentRef | null {
  const stages = asObject(definition?.compiledConfig)?.stages;
  if (!Array.isArray(stages)) return null;
  for (const stage of stages) {
    const nodes = asObject(stage)?.nodes;
    if (!Array.isArray(nodes)) continue;
    for (const raw of nodes) {
      const node = asObject(raw);
      if (node?.type !== 'core.agent') continue;
      const config = asObject(node.config);
      if (asObject(config?.execution)?.cadence !== 'onEnd') continue;
      const ref = asObject(config?.agentRef);
      const slug = typeof ref?.slug === 'string' ? ref.slug.trim() : '';
      if (!slug) continue;
      const version = ref?.versionNumber;
      return { slug, versionNumber: typeof version === 'number' && Number.isInteger(version) && version >= 1 ? version : null };
    }
  }
  return null;
}

/** The workflow's citations opinion (`graph.settings.citations.mode`); anything else is `inherit`. */
export function citationsOpinionOf(definition: { graph?: unknown } | null | undefined): AgentNoteSwitch {
  const mode = asObject(asObject(asObject(definition?.graph)?.settings)?.citations)?.mode;
  return mode === 'on' || mode === 'off' ? mode : 'inherit';
}

/**
 * A bracket the harness keeps in a stored note but whose list form the shared pattern does not
 * cover: `[S9, S34]`, `[S9,S34 E1]`. Rewritten to the single-label form first, then removed by the
 * fixture-pinned {@link stripCitationLabels}.
 */
const LABEL_LIST = /\[([SAR]\d+)(?:\s*,\s*[SAR]\d+)+([ \t][^\]\n]*)?\]/g;

/** The note without inline source labels; line breaks, indentation and all other text kept. */
export function stripNoteCitations(note: string): string {
  return stripCitationLabels(note.replace(LABEL_LIST, (_match, first: string, rest?: string) => `[${first}${rest ?? ''}]`));
}
