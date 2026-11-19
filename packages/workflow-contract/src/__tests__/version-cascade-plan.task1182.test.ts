/**
 * TASK-1182 Phase C (C2) — the pure cascade planner.
 *
 * Facts in, moves out. The service reads the rows (tenant-scoped) and executes the moves through the
 * normal publish paths; this file only decides WHO moves (P-11), coalesces workflow moves (P-16) and
 * reports `pinned` references that stay behind (AC-5, the input to Phase D's `updateAvailable`).
 */
import { describe, expect, it } from 'vitest';
import { compiledAgentRefFacts, planAgentFollowCascade, planPromptCascade, type CascadeWorkflowFact } from '../version-cascade';

const T = 'tpl-1';

function agent(slug: string, instruction: unknown, versionNumber = 3) {
  return { id: `${slug}-v${versionNumber}`, slug, versionNumber, instruction };
}

describe('planPromptCascade (AC-4, AC-5, P-11)', () => {
  it('moves a single-template latest-approved binding behind the approved version', () => {
    const plan = planPromptCascade({
      templateId: T,
      versionNumber: 7,
      agents: [agent('scribe', { promptTemplateId: T, promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' })],
    });
    expect(plan.moves).toEqual([{ agentId: 'scribe-v3', slug: 'scribe', fromVersion: 3, paths: ['instruction'] }]);
    expect(plan.skippedPinned).toEqual([]);
  });

  it('moves a composite agent once when several fragments follow the template', () => {
    const plan = planPromptCascade({
      templateId: T,
      versionNumber: 7,
      agents: [
        agent('composite', {
          fragments: [
            { key: 'a', promptTemplateId: T, promptVersionNumber: 6, promptVersionPolicy: 'latest-approved' },
            { key: 'b', systemPrompt: 'inline' },
            { key: 'c', promptTemplateId: T, promptVersionNumber: 5, promptVersionPolicy: 'latest-approved' },
          ],
        }),
      ],
    });
    expect(plan.moves).toEqual([
      { agentId: 'composite-v3', slug: 'composite', fromVersion: 3, paths: ['instruction.fragments[0]', 'instruction.fragments[2]'] },
    ]);
  });

  it('never moves a pinned binding (declared, or legacy number without a mode — OD-6) and reports it', () => {
    const plan = planPromptCascade({
      templateId: T,
      versionNumber: 7,
      agents: [
        agent('declared', { promptTemplateId: T, promptVersionNumber: 6, promptVersionPolicy: 'pinned' }),
        agent('legacy', { promptTemplateId: T, promptVersionNumber: 5 }),
      ],
    });
    expect(plan.moves).toEqual([]);
    expect(plan.skippedPinned).toEqual([
      { agentId: 'declared-v3', slug: 'declared', versionNumber: 3, path: 'instruction', pinned: 6 },
      { agentId: 'legacy-v3', slug: 'legacy', versionNumber: 3, path: 'instruction', pinned: 5 },
    ]);
  });

  it('is a no-op for a binding already at the approved version, and ignores other templates (AC-11)', () => {
    const plan = planPromptCascade({
      templateId: T,
      versionNumber: 7,
      agents: [
        agent('current', { promptTemplateId: T, promptVersionNumber: 7, promptVersionPolicy: 'latest-approved' }),
        agent('pinned-current', { promptTemplateId: T, promptVersionNumber: 7, promptVersionPolicy: 'pinned' }),
        agent('other', { promptTemplateId: 'tpl-2', promptVersionNumber: 1, promptVersionPolicy: 'latest-approved' }),
        agent('inline', { systemPrompt: 'hi' }),
      ],
    });
    expect(plan).toEqual({ moves: [], skippedPinned: [], noops: [{ agentId: 'current-v3', slug: 'current', versionNumber: 3 }] });
  });

  it('refuses two facts for one lineage (only the ACTIVE version may be planned)', () => {
    expect(() =>
      planPromptCascade({
        templateId: T,
        versionNumber: 7,
        agents: [agent('dup', { promptTemplateId: T, promptVersionNumber: 6 }, 3), agent('dup', { promptTemplateId: T, promptVersionNumber: 6 }, 4)],
      }),
    ).toThrow(/VERSION_CASCADE_CYCLE|more than once/);
  });
});

function workflow(slug: string, agentRefs: CascadeWorkflowFact['agentRefs'], versionNumber = 2): CascadeWorkflowFact {
  return { id: `${slug}-v${versionNumber}`, slug, versionNumber, agentRefs };
}

describe('planAgentFollowCascade (AC-7, P-11, P-16)', () => {
  it('moves a follow-active node behind the activated version, pinned nodes stay and are reported', () => {
    const plan = planAgentFollowCascade({
      activated: new Map([['scribe', 5]]),
      workflows: [
        workflow('wf', [
          { nodeId: 'n1', slug: 'scribe', versionNumber: 4, policy: 'follow-active' },
          { nodeId: 'n2', slug: 'scribe', versionNumber: 2, policy: 'pinned' },
        ]),
      ],
    });
    expect(plan.moves).toEqual([{ workflowId: 'wf-v2', slug: 'wf', fromVersion: 2, nodes: [{ nodeId: 'n1', agentSlug: 'scribe', from: 4, to: 5 }] }]);
    expect(plan.skippedPinned).toEqual([
      { workflowId: 'wf-v2', slug: 'wf', versionNumber: 2, nodeId: 'n2', agentSlug: 'scribe', pinned: 2, active: 5 },
    ]);
  });

  it('coalesces two moved agents into ONE workflow move (AC-C4)', () => {
    const plan = planAgentFollowCascade({
      activated: new Map([
        ['a', 4],
        ['b', 9],
      ]),
      workflows: [
        workflow('wf', [
          { nodeId: 'na', slug: 'a', versionNumber: 3, policy: 'follow-active' },
          { nodeId: 'nb', slug: 'b', versionNumber: 8, policy: 'follow-active' },
        ]),
      ],
    });
    expect(plan.moves).toHaveLength(1);
    expect(plan.moves[0].nodes).toEqual([
      { nodeId: 'na', agentSlug: 'a', from: 3, to: 4 },
      { nodeId: 'nb', agentSlug: 'b', from: 8, to: 9 },
    ]);
  });

  it('follows a rollback to an older version (OD-9) and is a no-op at the same version', () => {
    const plan = planAgentFollowCascade({
      activated: new Map([['x', 3]]),
      workflows: [
        workflow('back', [{ nodeId: 'n', slug: 'x', versionNumber: 5, policy: 'follow-active' }]),
        workflow('same', [{ nodeId: 'n', slug: 'x', versionNumber: 3, policy: 'follow-active' }]),
        workflow('other', [{ nodeId: 'n', slug: 'y', versionNumber: 1, policy: 'follow-active' }]),
      ],
    });
    expect(plan.moves.map((m) => [m.slug, m.nodes[0].to])).toEqual([['back', 3]]);
    expect(plan.noops).toEqual([{ workflowId: 'same-v2', slug: 'same', versionNumber: 2 }]);
  });

  it('refuses two facts for one workflow lineage (P-17)', () => {
    expect(() =>
      planAgentFollowCascade({
        activated: new Map([['x', 3]]),
        workflows: [workflow('wf', [], 1), workflow('wf', [], 2)],
      }),
    ).toThrow(/VERSION_CASCADE_CYCLE|more than once/);
  });
});

describe('compiledAgentRefFacts', () => {
  const compiled = (versionPolicy?: string) => ({
    stages: [
      {
        nodes: [
          { nodeId: 'n1', type: 'core.agent', config: { agentRef: { slug: 's', versionNumber: 4, ...(versionPolicy ? { versionPolicy } : {}) } } },
        ],
      },
    ],
    loops: [
      {
        body: {
          stages: [{ nodes: [{ nodeId: 'n2', type: 'core.agent', config: { agentRef: { slug: 't', versionNumber: 1, versionPolicy: 'pinned' } } }] }],
        },
      },
    ],
  });

  it('reads the compiled policy (P-10), including loop bodies', () => {
    expect(compiledAgentRefFacts(compiled('follow-active'), { nodes: [] })).toEqual([
      { nodeId: 'n1', slug: 's', versionNumber: 4, policy: 'follow-active' },
      { nodeId: 'n2', slug: 't', versionNumber: 1, policy: 'pinned' },
    ]);
  });

  it('derives the policy from the AUTHORED graph when the artifact predates Phase B (B-F4)', () => {
    const authored = { nodes: [{ id: 'n1', type: 'core.agent', config: { agentRef: { slug: 's' } } }] };
    expect(compiledAgentRefFacts(compiled(), authored)[0]).toEqual({ nodeId: 'n1', slug: 's', versionNumber: 4, policy: 'follow-active' });
    const pinnedAuthored = { nodes: [{ id: 'n1', type: 'core.agent', config: { agentRef: { slug: 's', versionNumber: 4 } } }] };
    expect(compiledAgentRefFacts(compiled(), pinnedAuthored)[0].policy).toBe('pinned');
  });

  it('treats a compiled ref with no policy and no authored node as pinned (never moves on a guess)', () => {
    expect(compiledAgentRefFacts(compiled(), { nodes: [] })[0].policy).toBe('pinned');
  });
});
