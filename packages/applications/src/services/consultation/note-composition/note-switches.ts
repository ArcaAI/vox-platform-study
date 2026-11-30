/**
 * TASK-1183 (GitHub arcaai/project-hope#104) — pure readers for the note-output switches.
 *
 *  - {@link noteAgentRefsOf}: every `core.agent` of the workflow's published `compiledConfig`
 *    (OD-6), each at its pinned version or the active one (OD-7).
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

/**
 * TASK-1183 OD-6 / OD-7 (2026-11-24) — every `core.agent` of a compiled workflow, in stage order,
 * deduped. The switches are read from all of them (any `off` wins), not only the `onEnd` finalizer
 * (OD-2, replaced). A `follow-active` ref answers `versionNumber: null` (the agent's ACTIVE published
 * version), because publish freezes a number into it and a new agent version would otherwise wait for
 * the version cascade; only a `pinned` (or bare-number) ref keeps its number.
 */
export function noteAgentRefsOf(definition: { compiledConfig?: unknown } | null | undefined): NoteAgentRef[] {
  const stages = asObject(definition?.compiledConfig)?.stages;
  if (!Array.isArray(stages)) return [];
  const refs: NoteAgentRef[] = [];
  const seen = new Set<string>();
  for (const stage of stages) {
    const nodes = asObject(stage)?.nodes;
    if (!Array.isArray(nodes)) continue;
    for (const raw of nodes) {
      const node = asObject(raw);
      if (node?.type !== 'core.agent') continue;
      const ref = asObject(asObject(node.config)?.agentRef);
      const slug = typeof ref?.slug === 'string' ? ref.slug.trim() : '';
      if (!slug) continue;
      const version = ref?.versionNumber;
      const pinned = ref?.versionPolicy !== 'follow-active' && typeof version === 'number' && Number.isInteger(version) && version >= 1;
      const entry: NoteAgentRef = { slug, versionNumber: pinned ? (version as number) : null };
      const key = `${entry.slug}@${entry.versionNumber ?? 'active'}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push(entry);
    }
  }
  return refs;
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
