import type { WorkflowFinding, WorkflowGraph } from '@arcaai/workflow-contract';

/**
 * TASK-1177 AC-9 — the publish check for a workflow's fact-ledger extractor
 * (`graph.settings.factLedger.extractorAgentSlug`). The extractor runs by slug in the job's tenant
 * (`FactLedgerService`); a slug that names no published, active TEXT_GENERATION agent would fail
 * every encounter terminally (`FACT_LEDGER_AGENT_UNAVAILABLE`), so it is refused at publish.
 */

export const FACT_LEDGER_EXTRACTOR_UNAVAILABLE = 'FACT_LEDGER_EXTRACTOR_UNAVAILABLE';

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** The extractor slug the graph names, trimmed; `null` when it names none. */
export function factLedgerExtractorSlugOf(graph: WorkflowGraph): string | null {
  const slug = asObject(asObject(asObject(graph)?.settings)?.factLedger)?.extractorAgentSlug;
  return typeof slug === 'string' && slug.trim().length > 0 ? slug.trim() : null;
}

/**
 * `agent`: the published active agent the slug resolves to in the tenant, `null` when none does,
 * `undefined` when agents could not be read (the check is skipped, never a false refusal).
 */
export function factLedgerPublishFindings(graph: WorkflowGraph, agent: { task: string } | null | undefined): WorkflowFinding[] {
  const slug = factLedgerExtractorSlugOf(graph);
  if (slug === null || agent === undefined) return [];
  if (agent !== null && agent.task === 'TEXT_GENERATION') return [];
  return [
    {
      ruleId: 'WF-FL-001',
      ruleClass: 'schema',
      severity: 'ERROR',
      nodeId: null,
      path: '/settings/factLedger/extractorAgentSlug',
      code: FACT_LEDGER_EXTRACTOR_UNAVAILABLE,
      message:
        agent === null
          ? `The fact-ledger extractor \`${slug}\` is not a published, active agent in this tenant. Choose another agent in the workflow settings, or publish that agent first.`
          : `The fact-ledger extractor \`${slug}\` is a ${agent.task} agent; it must be a TEXT_GENERATION agent.`,
    },
  ];
}
