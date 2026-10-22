/**
 * TASK-1092 lane DT — which Document template a consultation's note MUST follow, derived from the
 * consultation itself (department + visit type), independently of what the live session froze.
 *
 * The governing workflow names the template on its visit-branch summary nodes
 * (`n_summary_new` → `arcaai-bren-soap-new-visit`, `n_summary_revisit` → `arcaai-bren-soap-revisit`);
 * the branch is decided by the consultation's visit type, exactly as the live lane decides it. The
 * workflow is the consultation's governing / selected one, else the DEPARTMENT's assignment (with the
 * visit-type selector) — never the tenant default with the department dropped.
 */
import { describe, expect, it, vi } from 'vitest';
import { WORKFLOW_NODE_REGISTRY } from '@arcaai/workflow-contract';

import { ExpectedNoteTemplateService } from '../expected-note-template.service';
import { TENANT_WORKFLOW_GOVERNS_MARKER } from '../../governing-engine';

const TENANT = 'tenant-dt';
const BREN = 'dept-bren';
const REALTIME = { lane: 'realtime', cadence: 'perTurn' };

function compiled(slug: string) {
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
    tenantId: TENANT,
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
            { agentRef: { slug: 'bren-new' }, execution: REALTIME, documentTemplateSlug: 'arcaai-bren-soap-new-visit' },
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
            { agentRef: { slug: 'bren-revisit' }, execution: REALTIME, documentTemplateSlug: 'arcaai-bren-soap-revisit' },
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

const CHECKLISTS: Record<string, Array<{ key: string; title: string }>> = {
  'arcaai-bren-soap-new-visit': [
    { key: 'patient_demographics', title: 'Patient Demographics' },
    { key: 'plan_of_care', title: 'Plan of Care' },
  ],
  'arcaai-bren-soap-revisit': [
    { key: 'patient_identifiers', title: 'Patient Identifiers' },
    { key: 'plan_of_care_current', title: 'Plan of Care – Current' },
  ],
};

function build(options: { assignmentSlug?: string | null } = {}) {
  const definitions = {
    findPublishedBySlug: vi.fn(async (_tenant: string, slug: string) =>
      slug === 'arcaai-bren-consultation' || slug === 'arcaai-gen-consultation' ? { compiledConfig: compiled(slug) } : null,
    ),
  };
  const assignments = {
    resolve: vi.fn(async () => ({
      workflowDefinitionSlug: options.assignmentSlug === undefined ? 'arcaai-bren-consultation' : options.assignmentSlug,
      source: 'department',
      selector: [],
    })),
  };
  const templates = {
    resolveForGeneration: vi.fn(async (_tenant: string, slug?: string) => ({
      templateId: slug && CHECKLISTS[slug] ? `id-${slug}` : null,
      slug: slug ?? 'platform',
      versionNumber: 1,
      documentTemplateVersionId: 'v',
      compiled: { checklist: slug ? (CHECKLISTS[slug] ?? []) : [], sectionKeys: [] },
    })),
  };
  const service = new ExpectedNoteTemplateService(definitions as never, assignments as never, templates as never);
  return { service, definitions, assignments, templates };
}

const consultation = (overrides: Record<string, unknown> = {}) =>
  ({ id: 'c-1', tenantId: TENANT, departmentId: BREN, parentConsultationId: null, metadata: null, ...overrides }) as never;

describe('TASK-1092 DT — the template a consultation note must follow', () => {
  it('a NEW visit at BREN → the department workflow, new-visit branch → arcaai-bren-soap-new-visit', async () => {
    const { service, assignments } = build();
    const expected = await service.forConsultation(consultation());
    expect(expected).toMatchObject({
      slug: 'arcaai-bren-soap-new-visit',
      visitType: 'new-visit',
      workflowDefinitionSlug: 'arcaai-bren-consultation',
      sections: CHECKLISTS['arcaai-bren-soap-new-visit'],
    });
    // The DEPARTMENT is part of the selection, with the visit-type selector.
    expect(assignments.resolve).toHaveBeenCalledWith(TENANT, 'core', BREN, ['visit-type:new-visit']);
  });

  it('a REVISIT (stated at open) → the revisit branch → arcaai-bren-soap-revisit', async () => {
    const { service, assignments } = build();
    const expected = await service.forConsultation(consultation({ metadata: { visitType: 'revisit' } }));
    expect(expected).toMatchObject({ slug: 'arcaai-bren-soap-revisit', visitType: 'revisit' });
    expect(assignments.resolve).toHaveBeenCalledWith(TENANT, 'core', BREN, ['visit-type:revisit']);
  });

  it('a follow-up linked to a parent consultation is a revisit', async () => {
    const { service } = build();
    expect(await service.forConsultation(consultation({ parentConsultationId: 'c-0' }))).toMatchObject({ slug: 'arcaai-bren-soap-revisit' });
  });

  it('the governing run’s workflow wins over the assignment cascade', async () => {
    const { service, assignments, definitions } = build();
    const expected = await service.forConsultation(
      consultation({
        metadata: {
          visitType: 'revisit',
          governingEngine: { engine: TENANT_WORKFLOW_GOVERNS_MARKER, workflowRunId: 'r', workflowDefinitionSlug: 'arcaai-gen-consultation' },
        },
      }),
    );
    expect(expected).toMatchObject({ workflowDefinitionSlug: 'arcaai-gen-consultation', slug: 'arcaai-bren-soap-revisit' });
    expect(assignments.resolve).not.toHaveBeenCalled();
    expect(definitions.findPublishedBySlug).toHaveBeenCalledWith(TENANT, 'arcaai-gen-consultation');
  });

  it('no workflow, no template slug, or an unresolvable slug → null (nothing to enforce)', async () => {
    expect(await build({ assignmentSlug: null }).service.forConsultation(consultation())).toBeNull();
    expect(await build({ assignmentSlug: 'missing' }).service.forConsultation(consultation())).toBeNull();
  });

  it('never throws', async () => {
    const { service, assignments } = build();
    assignments.resolve.mockRejectedValueOnce(new Error('db down'));
    expect(await service.forConsultation(consultation())).toBeNull();
  });
});
