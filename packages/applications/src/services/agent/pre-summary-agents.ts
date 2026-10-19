import type { PriorRecord } from '../consultation/summary/pre-summary-allergy-guard';

/**
 * TASK-1079 r15 (lane K2) — the agents whose business-plane output is a PRE-SUMMARY, and so carries
 * the recorded-allergy guard (`guardPreSummaryAllergies`) on `invokeText`.
 *
 * There is no pre-summary `AgentTask` (a warm start is a `TEXT_GENERATION` agent like any other) and a
 * `ResolvedAgent` carries no tags, so the set is an allow-list of lineage keys — the
 * `PLATFORM_HIDDEN_AGENTS` pattern. `case-notes-pre-summary` is the platform warm start
 * (`PRE_SUMMARY_AGENT_SLUG` in the seed), the agent ALaaS's "Before this visit" panel invokes per
 * department. A department-specific pre-summary agent is an addition HERE — never a tag or a flag.
 */
export const PRE_SUMMARY_AGENT_SLUGS: readonly string[] = ['case-notes-pre-summary'];

export function isPreSummaryAgent(slug: string): boolean {
  return PRE_SUMMARY_AGENT_SLUGS.includes(slug);
}

/**
 * The prior records a pre-summary invocation was given: every string value of its `variables` and
 * `context` (the case notes / `formatted_previous_visits` text). The instruction turn (`message`, or
 * its `text` alias) is the caller's request, not a record, and is never read.
 */
export function preSummaryRecordsFromInput(input: Record<string, unknown>): PriorRecord[] {
  const records: PriorRecord[] = [];
  for (const root of [input.variables, input.context]) {
    if (root === null || typeof root !== 'object' || Array.isArray(root)) continue;
    for (const value of Object.values(root as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim()) records.push({ text: value });
    }
  }
  return records;
}
