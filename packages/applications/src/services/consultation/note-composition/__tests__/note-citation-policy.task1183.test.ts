import { describe, expect, it, vi } from 'vitest';
import { NOTE_CITATIONS_ENABLED_KEY } from '../../../settings-registry/descriptors/consultation-note-composition.descriptors';
import { NoteCitationPolicyService } from '../note-citation-policy.service';

/**
 * TASK-1183 OD-4 — whether a consultation's stored note keeps its inline citations: governing
 * workflow (`graph.settings.citations.mode`) → its note-writing agent (`parameters.note.citations`)
 * → `consultation.note.citations.enabled` (tenant → SYSTEM) → on. Never throws.
 */

const TENANT = '11111111-1111-1111-1111-111111111111';
const CONSULTATION = { id: 'c-1', tenantId: TENANT, departmentId: null, parentConsultationId: null, metadata: {} };
const AGENT_REF = { slug: 'casenote-finalization', versionNumber: null };

function service(options: {
  workflowMode?: 'on' | 'off' | 'inherit' | Error;
  agentSwitch?: 'on' | 'off' | 'inherit';
  setting?: { value: unknown; sourceScope: string } | Error;
}) {
  const consultations = { findById: vi.fn(async () => CONSULTATION) };
  const workflows = {
    citationsForConsultation: vi.fn(async () => {
      if (options.workflowMode instanceof Error) throw options.workflowMode;
      return { mode: options.workflowMode ?? 'inherit', workflowDefinitionSlug: 'consult-flow', noteAgents: [AGENT_REF] };
    }),
  };
  const noteAgents = { read: vi.fn(async () => ({ factLedger: 'inherit' as const, citations: options.agentSwitch ?? 'inherit' })) };
  const settings = {
    resolveEffective: vi.fn(async (key: string) => {
      if (options.setting instanceof Error) throw options.setting;
      return { key, tier: 'global-kv', ...(options.setting ?? { value: true, sourceScope: 'code-default' }) };
    }),
  };
  const policy = new NoteCitationPolicyService(consultations as never, workflows as never, settings as never, noteAgents as never);
  return { policy, settings, noteAgents };
}

const resolve = (policy: NoteCitationPolicyService) => policy.resolve({ tenantId: TENANT, consultationId: 'c-1' });

describe('NoteCitationPolicyService.resolve', () => {
  it('B-4 — no opinion anywhere: on, default', async () => {
    const { policy, settings } = service({});
    await expect(resolve(policy)).resolves.toEqual({ enabled: true, source: 'default' });
    expect(settings.resolveEffective).toHaveBeenCalledWith(NOTE_CITATIONS_ENABLED_KEY, { tenantId: TENANT });
  });

  it('SYSTEM off, no tenant row: off, system', async () => {
    const { policy } = service({ setting: { value: false, sourceScope: 'system' } });
    await expect(resolve(policy)).resolves.toEqual({ enabled: false, source: 'system' });
  });

  it('agent off beats the tenant', async () => {
    const { policy } = service({ agentSwitch: 'off', setting: { value: true, sourceScope: 'tenant' } });
    await expect(resolve(policy)).resolves.toEqual({ enabled: false, source: 'agent' });
  });

  it('workflow on beats the agent', async () => {
    const { policy, noteAgents } = service({ workflowMode: 'on', agentSwitch: 'off' });
    await expect(resolve(policy)).resolves.toEqual({ enabled: true, source: 'workflow' });
    expect(noteAgents.read).not.toHaveBeenCalled();
  });

  it('a failed workflow read and a failed setting read: on (today’s behaviour)', async () => {
    const { policy } = service({ workflowMode: new Error('x'), setting: new Error('y') });
    await expect(resolve(policy)).resolves.toEqual({ enabled: true, source: 'default' });
  });
});
