// Planning logic of the TASK-1181 Step B agent republish. No DB, no API: the live run is owner-gated.
import { describe, expect, it } from 'vitest';

import { SEED_CUSTOMER_TENANT_IDS, SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID, SYSTEM_TENANT_ID } from '../../src/prisma/db_main/seed/00-constants';
import { ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID } from '../../src/prisma/db_main/seed/07b-arcaai-clinical-templates';
import { MIGRATION_TARGETS } from '../task-1181-english-only-prompt-migration';
import {
  REPOINTS,
  parseArgs,
  planAgent,
  planFragments,
  planWorkflow,
  readApiEnv,
  servesNewText,
  type TemplateState,
} from '../task-1181-republish-agents';

const TENANT = '01a19875-be86-7b6d-a38a-0bba2d846d90';
const GM = 'gm-clone';
const POLICY = 'policy-clone';
const EDITED = 'policy-edited';

const templates = new Map<string, TemplateState>([
  [GM, { tenantId: TENANT, approvedVersionNumber: 2, servesNewText: true }],
  [POLICY, { tenantId: TENANT, approvedVersionNumber: 2, servesNewText: true }],
  [EDITED, { tenantId: TENANT, approvedVersionNumber: 5, servesNewText: false }],
  [ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID, { tenantId: SEED_CUSTOMER_TENANT_IDS.ARCAAI, approvedVersionNumber: 2, servesNewText: true }],
  [SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID, { tenantId: SYSTEM_TENANT_ID, approvedVersionNumber: 2, servesNewText: true }],
]);

const frag = (key: string, promptTemplateId: string, promptVersionNumber: number) => ({ key, promptTemplateId, promptVersionNumber, role: 'system' });

describe('servesNewText', () => {
  it('is true for each target new text and false for the old text', () => {
    for (const target of MIGRATION_TARGETS) {
      expect(servesNewText(target.newText)).toBe(true);
      expect(servesNewText(target.oldText)).toBe(false);
    }
  });
});

describe('planFragments', () => {
  it('re-pins every fragment whose template serves the new text at its approved version', () => {
    const out = planFragments(TENANT, [frag('clinical_note', GM, 1), frag('output_language_policy', POLICY, 1)], templates);
    expect(out.fragments).toEqual([frag('clinical_note', GM, 2), frag('output_language_policy', POLICY, 2)]);
    expect(out.changes).toEqual([
      { key: 'clinical_note', from: { templateId: GM, version: 1 }, to: { templateId: GM, version: 2 }, repointed: false },
      { key: 'output_language_policy', from: { templateId: POLICY, version: 1 }, to: { templateId: POLICY, version: 2 }, repointed: false },
    ]);
  });

  it('leaves a tenant-edited template alone (BCMCH policy track)', () => {
    const out = planFragments(TENANT, [frag('clinical_note', GM, 1), frag('output_language_policy', EDITED, 1)], templates);
    expect(out.fragments[1]).toEqual(frag('output_language_policy', EDITED, 1));
    expect(out.changes.map((c) => c.key)).toEqual(['clinical_note']);
  });

  it('is idempotent: pins already at the approved version change nothing', () => {
    const out = planFragments(TENANT, [frag('clinical_note', GM, 2)], templates);
    expect(out.changes).toEqual([]);
  });

  it('OD-7: in ArcaAI, a fragment bound to the SYSTEM policy is repointed to ArcaAI’s own policy', () => {
    const out = planFragments(
      SEED_CUSTOMER_TENANT_IDS.ARCAAI,
      [frag('output_language_policy', SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID, 1)],
      templates,
    );
    expect(out.fragments).toEqual([frag('output_language_policy', ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID, 2)]);
    expect(out.changes[0]).toMatchObject({ repointed: true, to: { templateId: ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID, version: 2 } });
  });

  it('OD-7 applies to ArcaAI only: another tenant binding the SYSTEM row is not repointed', () => {
    expect(REPOINTS).toEqual([
      {
        tenantId: SEED_CUSTOMER_TENANT_IDS.ARCAAI,
        fromTemplateId: SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID,
        toTemplateId: ARCAAI_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID,
      },
    ]);
    const out = planFragments(TENANT, [frag('output_language_policy', SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID, 1)], templates);
    expect(out.fragments[0]).toMatchObject({ promptTemplateId: SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID, promptVersionNumber: 2 });
  });

  it('keeps unrelated fragments and fields, and does not mutate its input', () => {
    const input = [frag('header', 'unknown-template', 3), frag('clinical_note', GM, 1)];
    const snapshot = structuredClone(input);
    const out = planFragments(TENANT, input, templates);
    expect(input).toEqual(snapshot);
    expect(out.fragments[0]).toEqual(frag('header', 'unknown-template', 3));
  });
});

describe('planAgent', () => {
  const agent = (tenantId: string, fragments: unknown[]) => ({ tenantId, instruction: { fragments, other: 'kept' } });

  it('republishes a tenant agent with changes, carrying the rest of the instruction', () => {
    const plan = planAgent(agent(TENANT, [frag('clinical_note', GM, 1)]), templates);
    expect(plan.action).toBe('republish');
    expect(plan.instruction).toEqual({ fragments: [frag('clinical_note', GM, 2)], other: 'kept' });
  });

  it('routes a SYSTEM agent through promote-to-system, never a direct write', () => {
    const plan = planAgent(agent(SYSTEM_TENANT_ID, [frag('output_language_policy', SYSTEM_OUTPUT_LANGUAGE_POLICY_TEMPLATE_ID, 1)]), templates);
    expect(plan.action).toBe('promote');
  });

  it('does nothing for an agent with no change or no fragments', () => {
    expect(planAgent(agent(TENANT, [frag('clinical_note', GM, 2)]), templates).action).toBe('none');
    expect(planAgent({ tenantId: TENANT, instruction: { promptTemplateId: GM } }, templates).action).toBe('none');
  });
});

describe('parseArgs / readApiEnv', () => {
  it('defaults to a dry run over every tenant', () => {
    expect(parseArgs([])).toEqual({ apply: false, tenantId: null });
    expect(parseArgs(['--apply', '--tenant', TENANT])).toEqual({ apply: true, tenantId: TENANT });
    expect(() => parseArgs(['--bogus'])).toThrow();
  });

  it('requires the gateway URL and an admin token for --apply', () => {
    expect(() => readApiEnv({})).toThrow(/HOPE_API_URL/);
    expect(() => readApiEnv({ HOPE_API_URL: 'https://x/api/v1' })).toThrow(/HOPE_ADMIN_TOKEN/);
    expect(readApiEnv({ HOPE_API_URL: 'https://x/api/v1/', HOPE_ADMIN_TOKEN: 't' })).toEqual({ baseUrl: 'https://x/api/v1', token: 't' });
  });
});

describe('planWorkflow (stale core.agent pins after a republish)', () => {
  const node = (id: string, agentRef: Record<string, unknown>) => ({ id, type: 'core.agent', config: { agentRef } });
  const active = new Map([
    ['gastro-new-visit', 6],
    ['gastro-revisit', 5],
  ]);

  it('re-pins a workflow whose compiled pin is behind the active agent version; an unpinned authored graph is left as authored', () => {
    const graph = { nodes: [node('n_summary_new', { slug: 'gastro-new-visit' })] };
    const compiledConfig = { nodes: [node('n_summary_new', { slug: 'gastro-new-visit', versionNumber: 1 })] };
    const out = planWorkflow({ tenantId: TENANT, graph, compiledConfig }, active);
    expect(out.action).toBe('repin');
    expect(out.stale).toEqual([{ slug: 'gastro-new-visit', from: 1, to: 6 }]);
    expect(out.graphChanged).toBe(false);
  });

  it('moves an explicit authored pin to the active version, without mutating the input', () => {
    const graph = { nodes: [node('n_summary_revisit', { slug: 'gastro-revisit', versionNumber: 1 })] };
    const compiledConfig = { nodes: [node('n_summary_revisit', { slug: 'gastro-revisit', versionNumber: 1 })] };
    const out = planWorkflow({ tenantId: TENANT, graph, compiledConfig }, active);
    expect(out.action).toBe('repin');
    expect(out.graphChanged).toBe(true);
    expect(out.graph).toEqual({ nodes: [node('n_summary_revisit', { slug: 'gastro-revisit', versionNumber: 5 })] });
    expect(graph.nodes[0].config.agentRef.versionNumber).toBe(1);
  });

  it('does nothing when every pin is current, or when the agent has no active version in the tenant', () => {
    const current = { nodes: [node('a', { slug: 'gastro-new-visit', versionNumber: 6 })] };
    expect(planWorkflow({ tenantId: TENANT, graph: current, compiledConfig: current }, active).action).toBe('none');
    const unknown = { nodes: [node('a', { slug: 'not-here', versionNumber: 1 })] };
    expect(planWorkflow({ tenantId: TENANT, graph: unknown, compiledConfig: unknown }, active).action).toBe('none');
  });

  it('reports a SYSTEM workflow as manual: SYSTEM content is promoted from Global, never written directly', () => {
    const graph = { nodes: [node('a', { slug: 'gastro-new-visit' })] };
    const compiledConfig = { nodes: [node('a', { slug: 'gastro-new-visit', versionNumber: 1 })] };
    expect(planWorkflow({ tenantId: SYSTEM_TENANT_ID, graph, compiledConfig }, active).action).toBe('manual');
  });
});
