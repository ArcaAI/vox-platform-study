import { describe, expect, it, vi } from 'vitest';
import { FactLedgerPolicyService } from '../fact-ledger-policy';

/**
 * TASK-1183 A-1…A-4, A-6 (issue #104) — the note-writing agent's `parameters.note.factLedger`
 * joins the order: governing workflow → THE AGENT → tenant → SYSTEM → on (OD-1).
 */

const TENANT = '11111111-1111-1111-1111-111111111111';
const CONSULTATION = { id: 'c-1', tenantId: TENANT, departmentId: 'd-1', parentConsultationId: null, metadata: {} };
const AGENT_REF = { slug: 'casenote-finalization', versionNumber: 2 };

function service(options: {
  workflowMode?: 'on' | 'off' | 'inherit';
  agentSwitch?: 'on' | 'off' | 'inherit' | Error;
  noteAgents?: Array<typeof AGENT_REF>;
  setting?: boolean;
}) {
  const consultations = { findById: vi.fn(async () => CONSULTATION) };
  const workflows = {
    factLedgerForConsultation: vi.fn(async () => ({
      opinion: { mode: options.workflowMode ?? 'inherit', extractorAgentSlug: null },
      workflowDefinitionSlug: 'consult-flow',
      noteAgents: options.noteAgents === undefined ? [AGENT_REF] : options.noteAgents,
    })),
  };
  const settings = {
    resolveEffective: vi.fn(async (key: string) =>
      options.setting === undefined
        ? { key, tier: 'global-kv', value: true, sourceScope: 'code-default' }
        : { key, tier: 'global-kv', value: options.setting, sourceScope: 'tenant' },
    ),
  };
  const noteAgents = {
    read: vi.fn(async () => {
      if (options.agentSwitch instanceof Error) throw options.agentSwitch;
      return { factLedger: options.agentSwitch ?? 'inherit', citations: 'inherit' as const };
    }),
  };
  const policy = new FactLedgerPolicyService(consultations as never, workflows as never, settings as never, noteAgents as never);
  return { policy, noteAgents, settings };
}

const resolve = (policy: FactLedgerPolicyService) => policy.resolve({ tenantId: TENANT, consultationId: 'c-1' });

describe('FactLedgerPolicyService — the note agent (TASK-1183)', () => {
  it('A-1 — agent off, tenant on: disabled, source agent; the agent is read for the consultation tenant with its frozen version', async () => {
    const { policy, noteAgents, settings } = service({ agentSwitch: 'off', setting: true });
    await expect(resolve(policy)).resolves.toMatchObject({ enabled: false, source: 'agent' });
    expect(noteAgents.read).toHaveBeenCalledWith(TENANT, [AGENT_REF]);
    expect(settings.resolveEffective).not.toHaveBeenCalled();
  });

  it('A-2 — agent on, tenant off: enabled, source agent', async () => {
    const { policy } = service({ agentSwitch: 'on', setting: false });
    await expect(resolve(policy)).resolves.toMatchObject({ enabled: true, source: 'agent' });
  });

  it('A-3 — agent inherit: the tenant cascade decides', async () => {
    const { policy } = service({ agentSwitch: 'inherit', setting: false });
    await expect(resolve(policy)).resolves.toMatchObject({ enabled: false, source: 'tenant' });
  });

  it('A-4 / OD-1 — a workflow opinion beats the agent, and the agent is not read', async () => {
    const { policy, noteAgents } = service({ workflowMode: 'on', agentSwitch: 'off' });
    await expect(resolve(policy)).resolves.toMatchObject({ enabled: true, source: 'workflow' });
    expect(noteAgents.read).not.toHaveBeenCalled();
  });

  it('no note agent in the workflow: the cascade decides', async () => {
    const { policy, noteAgents } = service({ noteAgents: [], setting: false });
    await expect(resolve(policy)).resolves.toMatchObject({ enabled: false, source: 'tenant' });
    expect(noteAgents.read).not.toHaveBeenCalled();
  });

  it('A-6 — a failed agent read falls through to the cascade, never throws', async () => {
    const { policy } = service({ agentSwitch: new Error('db down'), setting: false });
    await expect(resolve(policy)).resolves.toMatchObject({ enabled: false, source: 'tenant' });
  });
});
