/**
 * TASK-1092 w6d — the case-note ADD-ONS a workflow carries: platform blocks that are NOT sections of
 * the Document template and that a tenant admin switches on or off per workflow, in the workflow's
 * own settings (`graph.settings.noteAddons`, validated by `@arcaai/workflow-contract`
 * `workflowSettingsProblems`, frozen with the graph at publish).
 *
 *  - `recordedFacts` — "Today's Recorded Facts" (`harness/recorded-facts.ts`).
 *
 * Absent = ON: a workflow that never expressed an opinion keeps today's note. Only an explicit
 * `false` turns an add-on off.
 */

export interface NoteAddons {
  /** Append "Today's Recorded Facts" to the case note. */
  recordedFacts: boolean;
}

/** Every add-on on — the note as it was before add-ons were switchable. */
export const DEFAULT_NOTE_ADDONS: Readonly<NoteAddons> = Object.freeze({ recordedFacts: true });

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** The add-ons of a workflow definition row (its authored `graph`). `null` / no settings ⇒ every add-on on. */
export function noteAddonsOf(definition: { graph?: unknown } | null | undefined): NoteAddons {
  const addons = asObject(asObject(asObject(definition?.graph)?.settings)?.noteAddons);
  return { recordedFacts: addons?.recordedFacts !== false };
}
