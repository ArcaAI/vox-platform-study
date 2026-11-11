/**
 * TASK-1177 — a workflow's fact-ledger opinion, read off its authored graph
 * (`graph.settings.factLedger`, validated by `@arcaai/workflow-contract` `workflowSettingsProblems`,
 * frozen with the graph at publish).
 *
 *  - `mode` — `on` / `off` force the ledger for consultations this workflow governs; `inherit`
 *    (or absent, or anything unreadable) defers to the `consultation.factLedger.enabled` cascade.
 *  - `extractorAgentSlug` — the tenant agent that extracts the ledger; `null` ⇒ the built-in
 *    `fact-ledger-extraction`.
 *
 * Kept free of service imports: the workflow reader (`ExpectedNoteTemplateService`) and the policy
 * service both depend on it.
 */

export type FactLedgerMode = 'on' | 'off' | 'inherit';

export interface FactLedgerOpinion {
  mode: FactLedgerMode;
  extractorAgentSlug: string | null;
}

export const INHERIT_FACT_LEDGER: Readonly<FactLedgerOpinion> = Object.freeze({ mode: 'inherit', extractorAgentSlug: null });

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** The fact-ledger opinion of a workflow definition row (its authored `graph`). */
export function factLedgerOpinionOf(definition: { graph?: unknown } | null | undefined): FactLedgerOpinion {
  const block = asObject(asObject(asObject(definition?.graph)?.settings)?.factLedger);
  if (!block) return { ...INHERIT_FACT_LEDGER };
  const mode = block.mode === 'on' || block.mode === 'off' ? block.mode : 'inherit';
  const slug = typeof block.extractorAgentSlug === 'string' && block.extractorAgentSlug.trim().length > 0 ? block.extractorAgentSlug.trim() : null;
  return { mode, extractorAgentSlug: slug };
}
