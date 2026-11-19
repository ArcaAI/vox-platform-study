/**
 * TASK-1182 Phase B — every version reference carries an explicit mode.
 *
 * A prompt binding is `pinned` or `latest-approved`; a `core.agent` `agentRef` is `pinned` or
 * `follow-active`. The mode is STORED next to the resolved number, and an absent key is DERIVED so
 * that no existing row changes meaning at deploy (AC-12):
 *  - a prompt binding WITH a number and no key is `pinned` (OD-6: a stamped pin cannot be told
 *    apart from a chosen one, so nothing moves without an admin choosing it); without a number it
 *    is a new binding, `latest-approved` (OD-1);
 *  - an `agentRef` WITH an authored `versionNumber` is `pinned`; without one it is `follow-active`.
 * Phase B changes no run-time behaviour: both lanes keep running the stored number.
 */
import { jsonSchemaValueProblems } from '@arcaai/json-schema-subset';
import { describe, expect, it } from 'vitest';
import type { WorkflowGraph } from '../graph-model';
import { boundTemplateRefs, mapBoundTemplateRefs } from '../agent-instruction';
import { publishFindings, type PublishContext } from '../publish-findings';
import { agentRefPolicyConflict, dropPromptVersionPin, effectiveAgentRefPolicy, effectivePromptVersionPolicy } from '../version-policy';
import { registryChecksum } from '../node-registry';
import { AGENT_INSTRUCTION_SCHEMAS, agentConfigProblems } from '../agent-schemas';

const ctx = (): PublishContext => ({ schemaValueProblems: jsonSchemaValueProblems });

function agentGraph(agentRef: Record<string, unknown>): WorkflowGraph {
  return {
    nodes: [
      { id: 't1', type: 'core.trigger', config: { kinds: ['api'] }, position: { x: 0, y: 0 } },
      { id: 'a1', type: 'core.agent', config: { agentRef }, position: { x: 1, y: 0 } },
    ],
    edges: [],
  } as unknown as WorkflowGraph;
}
const codesOf = (agentRef: Record<string, unknown>) => publishFindings(agentGraph(agentRef), ctx()).map((f) => f.code);

describe('effectivePromptVersionPolicy (P-7, OD-6)', () => {
  it.each([
    ['a number and no key (existing row, OD-6)', { promptVersionNumber: 3 }, 'pinned'],
    ['no number and no key (a new binding, OD-1)', {}, 'latest-approved'],
    ['an explicit latest-approved with its stamped number', { promptVersionPolicy: 'latest-approved', promptVersionNumber: 3 }, 'latest-approved'],
    ['an explicit pinned awaiting its stamp', { promptVersionPolicy: 'pinned' }, 'pinned'],
    ['an unknown value falls back to the derived mode', { promptVersionPolicy: 'newest', promptVersionNumber: 2 }, 'pinned'],
  ])('%s', (_label, binding, expected) => {
    expect(effectivePromptVersionPolicy(binding)).toBe(expected);
  });

  it('boundTemplateRefs reports each binding`s effective policy, fragments included', () => {
    const refs = boundTemplateRefs({
      fragments: [
        { key: 'base', promptTemplateId: 't-1', promptVersionNumber: 4 },
        { key: 'policy', promptTemplateId: 't-2', promptVersionPolicy: 'latest-approved', promptVersionNumber: 2 },
        { key: 'fresh', promptTemplateId: 't-3', when: 'true' },
      ],
    });
    expect(refs.map((ref) => ref.policy)).toEqual(['pinned', 'latest-approved', 'latest-approved']);
    expect(boundTemplateRefs({ promptTemplateId: 't-9', promptVersionNumber: 1 })[0].policy).toBe('pinned');
  });
});

describe('effectiveAgentRefPolicy and its conflicts (P-7, P-9)', () => {
  it.each([
    [{ slug: 'scribe' }, 'follow-active', null],
    [{ slug: 'scribe', versionNumber: 2 }, 'pinned', null],
    [{ slug: 'scribe', versionPolicy: 'follow-active' }, 'follow-active', null],
    [{ slug: 'scribe', versionPolicy: 'pinned', versionNumber: 2 }, 'pinned', null],
    [{ slug: 'scribe', versionPolicy: 'pinned' }, 'pinned', 'pinned-without-version'],
    [{ slug: 'scribe', versionPolicy: 'follow-active', versionNumber: 2 }, 'follow-active', 'follow-active-with-version'],
  ])('%j → %s (conflict: %s)', (agentRef, policy, conflict) => {
    expect(effectiveAgentRefPolicy(agentRef)).toBe(policy);
    expect(agentRefPolicyConflict(agentRef)).toBe(conflict);
  });
});

describe('publish findings and the core.agent schema (B-F1, P-9)', () => {
  it('accepts versionPolicy on agentRef, and a valid combination raises no policy or schema finding', () => {
    for (const agentRef of [
      { slug: 'scribe', versionPolicy: 'follow-active' },
      { slug: 'scribe', versionPolicy: 'pinned', versionNumber: 2 },
    ]) {
      const codes = codesOf(agentRef);
      expect(codes).not.toContain('AGENT_REF_POLICY_CONFLICT');
      expect(codes).not.toContain('NODE_CONFIG_SCHEMA');
    }
  });

  it('refuses a value outside the enum as a schema finding', () => {
    expect(codesOf({ slug: 'scribe', versionPolicy: 'latest' })).toContain('NODE_CONFIG_SCHEMA');
  });

  it.each([
    ['pinned without a version', { slug: 'scribe', versionPolicy: 'pinned' }],
    ['follow-active with an authored version', { slug: 'scribe', versionPolicy: 'follow-active', versionNumber: 2 }],
  ])('%s is a blocking AGENT_REF_POLICY_CONFLICT', (_label, agentRef) => {
    const conflict = publishFindings(agentGraph(agentRef), ctx()).find((f) => f.code === 'AGENT_REF_POLICY_CONFLICT');
    expect(conflict).toMatchObject({ severity: 'ERROR', nodeId: 'a1' });
  });

  it('the optional property does not move the registry checksum (B-F2), so no published workflow is flagged NEEDS_REVIEW', () => {
    expect(registryChecksum()).toBe('52a0cfd5613bd1b9f708908a5ac6d62c819367be67f685cf94efe52738fec8e1');
  });
});

describe('the agent instruction accepts promptVersionPolicy only beside a template (P-6)', () => {
  // The shape (schema) and the placement rules (`agentConfigProblems`) together, as the agent gate runs them.
  const problems = (instruction: Record<string, unknown>) => [
    ...jsonSchemaValueProblems(AGENT_INSTRUCTION_SCHEMAS.TEXT_GENERATION, instruction, 'instruction'),
    ...agentConfigProblems({ task: 'TEXT_GENERATION', instruction, parameters: {} }).filter((p) => p.severity === 'ERROR'),
  ];

  it('accepts it on a single template and on a template fragment', () => {
    expect(
      problems({ promptTemplateId: '01a1a1a1-0000-7000-8000-000000000001', promptVersionNumber: 2, promptVersionPolicy: 'latest-approved' }),
    ).toEqual([]);
    expect(
      problems({
        fragments: [{ key: 'base', promptTemplateId: '01a1a1a1-0000-7000-8000-000000000001', promptVersionNumber: 2, promptVersionPolicy: 'pinned' }],
      }),
    ).toEqual([]);
  });

  it('refuses it on an inline prompt, an inline fragment, a composite top level, or with an unknown value', () => {
    expect(problems({ systemPrompt: 'x', promptVersionPolicy: 'pinned' }).length).toBeGreaterThan(0);
    expect(problems({ fragments: [{ key: 'base', systemPrompt: 'x', promptVersionPolicy: 'pinned' }] }).length).toBeGreaterThan(0);
    expect(
      problems({
        promptVersionPolicy: 'pinned',
        fragments: [{ key: 'base', promptTemplateId: '01a1a1a1-0000-7000-8000-000000000001', promptVersionNumber: 2 }],
      }).length,
    ).toBeGreaterThan(0);
    expect(
      problems({ promptTemplateId: '01a1a1a1-0000-7000-8000-000000000001', promptVersionNumber: 2, promptVersionPolicy: 'newest' }).length,
    ).toBeGreaterThan(0);
  });
});

describe('dropping a pin keeps the binding`s mode (B3: clone, bundle, promotion)', () => {
  it('a pre-Phase-B binding (number, no mode = pinned) stays pinned when its number is dropped', () => {
    const binding: Record<string, unknown> = { promptTemplateId: 't-1', promptVersionNumber: 4 };
    dropPromptVersionPin(binding);
    expect(binding).toEqual({ promptTemplateId: 't-1', promptVersionPolicy: 'pinned' });
  });

  it('a declared mode is kept as declared', () => {
    const binding: Record<string, unknown> = { promptTemplateId: 't-1', promptVersionNumber: 4, promptVersionPolicy: 'latest-approved' };
    dropPromptVersionPin(binding);
    expect(binding).toEqual({ promptTemplateId: 't-1', promptVersionPolicy: 'latest-approved' });
  });

  it('mapBoundTemplateRefs deleting a pin (a clone restarting the lineage) keeps a pinned binding pinned, fragments included', () => {
    const next = mapBoundTemplateRefs(
      {
        fragments: [
          { key: 'base', promptTemplateId: 't-1', promptVersionNumber: 4 },
          { key: 'x', promptTemplateId: 't-2', promptVersionNumber: 2, promptVersionPolicy: 'latest-approved' },
        ],
      },
      (ref) => ({ templateId: `${ref.templateId}-clone`, versionNumber: null }),
    );
    expect(next?.fragments).toEqual([
      { key: 'base', promptTemplateId: 't-1-clone', promptVersionPolicy: 'pinned' },
      { key: 'x', promptTemplateId: 't-2-clone', promptVersionPolicy: 'latest-approved' },
    ]);
  });
});
