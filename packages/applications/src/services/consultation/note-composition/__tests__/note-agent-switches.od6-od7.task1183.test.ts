import { describe, expect, it, vi } from 'vitest';
import { FactLedgerPolicyService } from '../../fact-ledger/fact-ledger-policy';
import { NoteAgentOpinionService } from '../note-agent-opinion.service';
import { NoteCitationPolicyService } from '../note-citation-policy.service';
import { noteAgentRefsOf } from '../note-switches';

/**
 * TASK-1183 review round 2 (owner decisions 2026-11-24):
 *  - OD-6 — the agent switches are read from EVERY `core.agent` of the governing workflow, not only
 *    the `onEnd` finalizer; per switch, any `off` wins, else any `on`, else inherit.
 *  - OD-7 — a `follow-active` ref reads the agent's ACTIVE published version; only a `pinned` ref
 *    reads the number publish froze.
 */

const TENANT = '11111111-1111-1111-1111-111111111111';
const node = (config: Record<string, unknown>, type = 'core.agent') => ({ nodeId: `n-${Math.random()}`, type, config });

describe('noteAgentRefsOf (OD-6, OD-7)', () => {
  it('returns every core.agent of the compiled workflow in stage order, not only the onEnd finalizer', () => {
    const compiledConfig = {
      stages: [
        { nodes: [node({ agentRef: { slug: 'live-note', versionNumber: 1, versionPolicy: 'follow-active' }, execution: { cadence: 'perTurn' } })] },
        { nodes: [node({ execution: { cadence: 'onEnd' } }, 'core.action')] },
        { nodes: [node({ agentRef: { slug: 'casenote-finalization', versionNumber: 3, versionPolicy: 'pinned' }, execution: { cadence: 'onEnd' } })] },
      ],
    };
    expect(noteAgentRefsOf({ compiledConfig })).toEqual([
      { slug: 'live-note', versionNumber: null },
      { slug: 'casenote-finalization', versionNumber: 3 },
    ]);
  });

  it('OD-7 — follow-active ⇒ the active version; pinned or a bare number ⇒ that number', () => {
    const refs = noteAgentRefsOf({
      compiledConfig: {
        stages: [
          {
            nodes: [
              node({ agentRef: { slug: 'a', versionNumber: 1, versionPolicy: 'follow-active' } }),
              node({ agentRef: { slug: 'b', versionNumber: 2, versionPolicy: 'pinned' } }),
              node({ agentRef: { slug: 'c', versionNumber: 4 } }),
              node({ agentRef: { slug: 'd' } }),
            ],
          },
        ],
      },
    });
    expect(refs).toEqual([
      { slug: 'a', versionNumber: null },
      { slug: 'b', versionNumber: 2 },
      { slug: 'c', versionNumber: 4 },
      { slug: 'd', versionNumber: null },
    ]);
  });

  it('dedupes a ref used by two nodes; malformed or absent config ⇒ []', () => {
    const twice = node({ agentRef: { slug: 'x' } });
    expect(noteAgentRefsOf({ compiledConfig: { stages: [{ nodes: [twice, { ...twice, nodeId: 'other' }] }] } })).toEqual([{ slug: 'x', versionNumber: null }]);
    expect(noteAgentRefsOf(null)).toEqual([]);
    expect(noteAgentRefsOf({ compiledConfig: { stages: 'x' } })).toEqual([]);
    expect(noteAgentRefsOf({ compiledConfig: { stages: [{ nodes: [node({ agentRef: {} })] }] } })).toEqual([]);
  });
});

describe('NoteAgentOpinionService.read over several agents (OD-6, OD-7)', () => {
  const agent = (slug: string, note: Record<string, unknown> | undefined, tenantId = TENANT) => ({ slug, tenantId, parameters: note ? { note } : {} });

  function opinions(rows: Record<string, unknown>) {
    const agents = {
      findPublishedActiveBySlug: vi.fn(async (_tenant: string, slug: string) => {
        const row = rows[`${slug}@active`];
        if (row instanceof Error) throw row;
        return row ?? null;
      }),
      findPublishedVisibleBySlugVersion: vi.fn(async (_tenant: string, slug: string, version: number) => rows[`${slug}@${version}`] ?? null),
    };
    return { service: new NoteAgentOpinionService(agents as never), agents };
  }

  it('an off on ANY agent wins over an on on another, per switch', async () => {
    const { service } = opinions({
      'live-note@active': agent('live-note', { factLedger: 'off', citations: 'on' }),
      'casenote-finalization@active': agent('casenote-finalization', { factLedger: 'on' }),
    });
    await expect(
      service.read(TENANT, [
        { slug: 'live-note', versionNumber: null },
        { slug: 'casenote-finalization', versionNumber: null },
      ]),
    ).resolves.toEqual({ factLedger: 'off', citations: 'on' });
  });

  it('OD-7 — a follow-active ref reads the ACTIVE version (v2 off), not the frozen v1', async () => {
    const { service, agents } = opinions({
      'casenote-finalization@active': agent('casenote-finalization', { factLedger: 'off', citations: 'off' }),
      'casenote-finalization@1': agent('casenote-finalization', undefined),
    });
    await expect(service.read(TENANT, [{ slug: 'casenote-finalization', versionNumber: null }])).resolves.toEqual({ factLedger: 'off', citations: 'off' });
    expect(agents.findPublishedActiveBySlug).toHaveBeenCalledWith(TENANT, 'casenote-finalization');
    expect(agents.findPublishedVisibleBySlugVersion).not.toHaveBeenCalled();
  });

  it('one failed or foreign-tenant read counts as inherit; the others still decide', async () => {
    const { service } = opinions({
      'broken@active': new Error('db down'),
      'foreign@active': agent('foreign', { factLedger: 'on' }, '22222222-2222-2222-2222-222222222222'),
      'note@active': agent('note', { citations: 'off' }),
    });
    await expect(
      service.read(TENANT, [
        { slug: 'broken', versionNumber: null },
        { slug: 'foreign', versionNumber: null },
        { slug: 'note', versionNumber: null },
      ]),
    ).resolves.toEqual({ factLedger: 'inherit', citations: 'off' });
  });

  it('no agents ⇒ inherit, nothing read', async () => {
    const { service, agents } = opinions({});
    await expect(service.read(TENANT, [])).resolves.toEqual({ factLedger: 'inherit', citations: 'inherit' });
    expect(agents.findPublishedActiveBySlug).not.toHaveBeenCalled();
  });
});

describe('the policies pass every workflow agent to the opinion reader (OD-6)', () => {
  const CONSULTATION = { id: 'c-1', tenantId: TENANT, departmentId: null, parentConsultationId: null, metadata: {} };
  const REFS = [
    { slug: 'general-medicine-summarization', versionNumber: null },
    { slug: 'casenote-finalization', versionNumber: null },
  ];
  const settings = { resolveEffective: vi.fn(async (key: string) => ({ key, tier: 'global-kv', value: true, sourceScope: 'tenant' })) };

  it('fact ledger: a non-finalizer agent set off turns the ledger off (source agent)', async () => {
    const noteAgents = { read: vi.fn(async () => ({ factLedger: 'off' as const, citations: 'inherit' as const })) };
    const workflows = {
      factLedgerForConsultation: vi.fn(async () => ({ opinion: { mode: 'inherit', extractorAgentSlug: null }, workflowDefinitionSlug: 'wf', noteAgents: REFS })),
    };
    const policy = new FactLedgerPolicyService({ findById: async () => CONSULTATION } as never, workflows as never, settings as never, noteAgents as never);
    await expect(policy.resolve({ tenantId: TENANT, consultationId: 'c-1' })).resolves.toMatchObject({ enabled: false, source: 'agent' });
    expect(noteAgents.read).toHaveBeenCalledWith(TENANT, REFS);
  });

  it('citations: a non-finalizer agent set off turns citations off (source agent)', async () => {
    const noteAgents = { read: vi.fn(async () => ({ factLedger: 'inherit' as const, citations: 'off' as const })) };
    const workflows = { citationsForConsultation: vi.fn(async () => ({ mode: 'inherit', workflowDefinitionSlug: 'wf', noteAgents: REFS })) };
    const policy = new NoteCitationPolicyService({ findById: async () => CONSULTATION } as never, workflows as never, settings as never, noteAgents as never);
    await expect(policy.resolve({ tenantId: TENANT, consultationId: 'c-1' })).resolves.toEqual({ enabled: false, source: 'agent' });
    expect(noteAgents.read).toHaveBeenCalledWith(TENANT, REFS);
  });
});
