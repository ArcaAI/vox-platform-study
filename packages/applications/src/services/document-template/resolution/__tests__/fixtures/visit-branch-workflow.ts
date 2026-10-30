/**
 * TASK-1102 L-RES test fixture — a compiled workflow whose realtime lane splits its summary by
 * visit type, each branch naming a document template (the seeded BREN shape,
 * `seed/28-workflow-library.ts`; same graph the TASK-1092 DT suite uses).
 */
import { WORKFLOW_NODE_REGISTRY } from '@arcaai/workflow-contract';

const REALTIME = { lane: 'realtime', cadence: 'perTurn' };

export function visitBranchWorkflow(slug: string, tenantId: string, templates: { newVisit: string; revisit: string }) {
  const node = (nodeId: string, type: string, config: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    nodeId,
    type,
    activity: WORKFLOW_NODE_REGISTRY[type]?.activityName ?? 'x',
    config,
    timeoutSeconds: 10,
    retry: { maximumAttempts: 1, initialIntervalSeconds: 1, backoffCoefficient: 2 },
    inputs: [],
    onError: 'degrade' as const,
    emitsTrajectory: true as const,
    ...extra,
  });
  return {
    formatVersion: 1 as const,
    definitionId: 'd',
    slug,
    versionNumber: 1,
    tenantId,
    paletteKey: 'core',
    compiledAt: 'x',
    compilerVersion: '0',
    registryChecksum: 'r',
    ruleSetVersion: 1,
    stages: [
      { stageIndex: 0, nodes: [node('n_asr', 'core.agent', { agentRef: { slug: 'whisper' }, execution: REALTIME })] },
      {
        stageIndex: 1,
        nodes: [
          node('n_visit', 'core.condition', {
            branches: [
              { key: 'new_visit', label: 'New', when: "trigger.context.visit_type == 'new-visit'" },
              { key: 'revisit', label: 'Revisit', when: "trigger.context.visit_type == 'revisit'" },
            ],
          }),
        ],
      },
      {
        stageIndex: 2,
        nodes: [
          node(
            'n_summary_new',
            'core.agent',
            { agentRef: { slug: 'new' }, execution: REALTIME, documentTemplateSlug: templates.newVisit },
            {
              branchGuards: [
                { fromNodeId: 'n_visit', handle: 'new_visit' },
                { fromNodeId: 'n_visit', handle: 'else' },
              ],
            },
          ),
          node(
            'n_summary_revisit',
            'core.agent',
            { agentRef: { slug: 'revisit' }, execution: REALTIME, documentTemplateSlug: templates.revisit },
            { branchGuards: [{ fromNodeId: 'n_visit', handle: 'revisit' }] },
          ),
        ],
      },
    ],
    gates: [],
    policyBindings: {
      guardrailProfile: 'STANDARD' as const,
      redactionRuleSetId: null,
      promptTemplateRefs: [],
      documentTemplateRefs: [],
      contextSchemaVersionId: null,
      entitlementKeys: [],
    },
    caps: { maxTotalSeconds: 1, maxNodeSeconds: 1, maxAttempts: 1 },
    checksum: 'c',
  };
}
