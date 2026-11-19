/**
 * TASK-1182 B4 (OD-6) — the read-only report of prompt bindings that LOOK like "was latest".
 *
 * Every binding written before Phase B carries a number and no mode, so it is `pinned` (OD-6): a
 * stamped pin cannot be told apart from a chosen one. The report lists, for an admin to switch in
 * bulk, the bindings of ACTIVE published agent versions whose pin equals the template's CURRENT
 * approved version. It writes nothing.
 */
import { describe, expect, it } from 'vitest';
import { planPromptPolicyReport, planStaleFollowMoves, planStalePromptMoves } from '../task-1182-prompt-policy-report';

const agent = (slug: string, instruction: unknown, tenantId = 'tenant-a') => ({ tenantId, slug, versionNumber: 3, instruction });
const templates = new Map([
  ['t-1', { approvedVersionNumber: 4, name: 'Clinical note' }],
  ['t-2', { approvedVersionNumber: 2, name: 'Language policy' }],
]);

describe('planPromptPolicyReport (B4, OD-6)', () => {
  it('lists a legacy binding (number, no mode) pinned to the CURRENT approved version as a candidate', () => {
    const rows = planPromptPolicyReport([agent('gastro', { promptTemplateId: 't-1', promptVersionNumber: 4 })], templates);
    expect(rows).toEqual([
      {
        tenantId: 'tenant-a',
        slug: 'gastro',
        versionNumber: 3,
        path: 'instruction',
        templateId: 't-1',
        templateName: 'Clinical note',
        pinned: 4,
        approved: 4,
      },
    ]);
  });

  it('checks every fragment, and skips a pin behind the approved version (a deliberate choice), a declared mode, and an unknown template', () => {
    const rows = planPromptPolicyReport(
      [
        agent('composite', {
          fragments: [
            { key: 'base', promptTemplateId: 't-1', promptVersionNumber: 3 },
            { key: 'policy', promptTemplateId: 't-2', promptVersionNumber: 2 },
            { key: 'declared', promptTemplateId: 't-1', promptVersionNumber: 4, promptVersionPolicy: 'pinned' },
            { key: 'gone', promptTemplateId: 't-9', promptVersionNumber: 1 },
          ],
        }),
      ],
      templates,
    );
    expect(rows.map((row) => row.path)).toEqual(['instruction.fragments[1]']);
  });

  it('never mutates its input', () => {
    const instruction = { promptTemplateId: 't-1', promptVersionNumber: 4 };
    const snapshot = structuredClone(instruction);
    planPromptPolicyReport([agent('gastro', instruction)], templates);
    expect(instruction).toEqual(snapshot);
  });
});

describe('stale moves (TASK-1182 Phase C, C9): what the version cascade should have moved and did not', () => {
  it('lists a latest-approved binding behind its approved version (a lost or failed cascade), never a pinned one', () => {
    const rows = planStalePromptMoves(
      [
        agent('behind', { promptTemplateId: 't-1', promptVersionNumber: 3, promptVersionPolicy: 'latest-approved' }),
        agent('current', { promptTemplateId: 't-1', promptVersionNumber: 4, promptVersionPolicy: 'latest-approved' }),
        agent('pinned', { promptTemplateId: 't-1', promptVersionNumber: 3, promptVersionPolicy: 'pinned' }),
        agent('legacy', { promptTemplateId: 't-1', promptVersionNumber: 3 }),
      ],
      templates,
    );
    expect(rows).toEqual([
      {
        tenantId: 'tenant-a',
        slug: 'behind',
        versionNumber: 3,
        path: 'instruction',
        templateId: 't-1',
        templateName: 'Clinical note',
        pinned: 3,
        approved: 4,
      },
    ]);
  });

  it('lists a follow-active workflow node behind the ACTIVE agent version of its own tenant', () => {
    const compiled = (slug: string, versionNumber: number, versionPolicy: string) => ({
      stages: [{ nodes: [{ nodeId: 'n1', type: 'core.agent', config: { agentRef: { slug, versionNumber, versionPolicy } } }] }],
    });
    const active = new Map([
      ['tenant-a/scribe', 5],
      ['tenant-b/scribe', 4],
    ]);
    const rows = planStaleFollowMoves(
      [
        { tenantId: 'tenant-a', slug: 'wf-behind', versionNumber: 2, graph: null, compiledConfig: compiled('scribe', 4, 'follow-active') },
        { tenantId: 'tenant-b', slug: 'wf-other-tenant', versionNumber: 1, graph: null, compiledConfig: compiled('scribe', 4, 'follow-active') },
        { tenantId: 'tenant-a', slug: 'wf-pinned', versionNumber: 1, graph: null, compiledConfig: compiled('scribe', 4, 'pinned') },
      ],
      active,
    );
    expect(rows).toEqual([{ tenantId: 'tenant-a', slug: 'wf-behind', versionNumber: 2, nodeId: 'n1', agentSlug: 'scribe', pinned: 4, active: 5 }]);
  });
});
