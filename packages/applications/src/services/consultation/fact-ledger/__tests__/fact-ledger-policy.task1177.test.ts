import { describe, expect, it, vi } from 'vitest';
import { FACT_LEDGER_AGENT_SLUG } from '../fact-ledger.schema';
import { FACT_LEDGER_ENABLED_KEY, FactLedgerPolicyService, factLedgerOpinionOf } from '../fact-ledger-policy';

/**
 * TASK-1177 AC-1…AC-5, AC-11 — whether a consultation's encounters get a fact ledger, and which agent
 * extracts it: the governing workflow's opinion (`graph.settings.factLedger`), else the
 * `consultation.factLedger.enabled` cascade (tenant → SYSTEM → default on).
 */

const TENANT = '11111111-1111-1111-1111-111111111111';
const CONSULTATION = { id: 'c-1', tenantId: TENANT, departmentId: 'd-1', parentConsultationId: null, metadata: {} };

type Opinion = { mode: 'on' | 'off' | 'inherit'; extractorAgentSlug: string | null };

function service(options: {
  opinion?: Opinion | Error;
  setting?: { value: unknown; sourceScope: string } | Error;
  consultation?: typeof CONSULTATION | null;
}) {
  const consultations = { findById: vi.fn(async () => (options.consultation === undefined ? CONSULTATION : options.consultation)) };
  const workflows = {
    factLedgerForConsultation: vi.fn(async () => {
      if (options.opinion instanceof Error) throw options.opinion;
      return { opinion: options.opinion ?? { mode: 'inherit' as const, extractorAgentSlug: null }, workflowDefinitionSlug: 'consult-flow' };
    }),
  };
  const settings = {
    resolveEffective: vi.fn(async (key: string) => {
      if (options.setting instanceof Error) throw options.setting;
      const setting = options.setting ?? { value: true, sourceScope: 'code-default' };
      return { key, tier: 'global-kv', ...setting };
    }),
  };
  return { policy: new FactLedgerPolicyService(consultations as never, workflows as never, settings as never), consultations, workflows, settings };
}

describe('factLedgerOpinionOf (graph.settings.factLedger)', () => {
  it('absent settings, an absent block or an unknown mode is inherit with no agent', () => {
    expect(factLedgerOpinionOf(null)).toEqual({ mode: 'inherit', extractorAgentSlug: null });
    expect(factLedgerOpinionOf({ graph: { settings: {} } })).toEqual({ mode: 'inherit', extractorAgentSlug: null });
    expect(factLedgerOpinionOf({ graph: { settings: { factLedger: { mode: 'sometimes' } } } })).toEqual({ mode: 'inherit', extractorAgentSlug: null });
  });

  it('reads the mode and a non-empty extractor slug', () => {
    expect(factLedgerOpinionOf({ graph: { settings: { factLedger: { mode: 'off', extractorAgentSlug: 'x-agent' } } } })).toEqual({
      mode: 'off',
      extractorAgentSlug: 'x-agent',
    });
    expect(factLedgerOpinionOf({ graph: { settings: { factLedger: { mode: 'on', extractorAgentSlug: '  ' } } } })).toEqual({
      mode: 'on',
      extractorAgentSlug: null,
    });
  });
});

describe('FactLedgerPolicyService.resolve', () => {
  it('AC-1 — no opinion anywhere: enabled, default source, the built-in extractor', async () => {
    const { policy, settings } = service({});
    await expect(policy.resolve({ tenantId: TENANT, consultationId: 'c-1' })).resolves.toEqual({
      enabled: true,
      source: 'default',
      extractorAgentSlug: FACT_LEDGER_AGENT_SLUG,
      workflowDefinitionSlug: 'consult-flow',
    });
    expect(settings.resolveEffective).toHaveBeenCalledWith(FACT_LEDGER_ENABLED_KEY, { tenantId: TENANT });
  });

  it('AC-2 — the SYSTEM row says off and the tenant has none: disabled, system source', async () => {
    const { policy } = service({ setting: { value: false, sourceScope: 'system' } });
    await expect(policy.resolve({ tenantId: TENANT, consultationId: 'c-1' })).resolves.toMatchObject({ enabled: false, source: 'system' });
  });

  it('AC-3 — the tenant row wins over the platform default', async () => {
    const { policy } = service({ setting: { value: true, sourceScope: 'tenant' } });
    await expect(policy.resolve({ tenantId: TENANT, consultationId: 'c-1' })).resolves.toMatchObject({ enabled: true, source: 'tenant' });
  });

  it('AC-4/AC-5 — the governing workflow (assigned per department) overrides the tenant', async () => {
    const off = service({ opinion: { mode: 'off', extractorAgentSlug: null }, setting: { value: true, sourceScope: 'tenant' } });
    await expect(off.policy.resolve({ tenantId: TENANT, consultationId: 'c-1' })).resolves.toMatchObject({ enabled: false, source: 'workflow' });
    expect(off.settings.resolveEffective).not.toHaveBeenCalled();

    const on = service({ opinion: { mode: 'on', extractorAgentSlug: null }, setting: { value: false, sourceScope: 'system' } });
    await expect(on.policy.resolve({ tenantId: TENANT, consultationId: 'c-1' })).resolves.toMatchObject({ enabled: true, source: 'workflow' });
  });

  it('AC-9 — the workflow names the extractor even when it inherits the switch', async () => {
    const { policy } = service({ opinion: { mode: 'inherit', extractorAgentSlug: 'long-case-ledger' } });
    await expect(policy.resolve({ tenantId: TENANT, consultationId: 'c-1' })).resolves.toMatchObject({
      enabled: true,
      extractorAgentSlug: 'long-case-ledger',
    });
  });

  it('a failed workflow read falls through to the cascade', async () => {
    const { policy } = service({ opinion: new Error('db down'), setting: { value: false, sourceScope: 'tenant' } });
    await expect(policy.resolve({ tenantId: TENANT, consultationId: 'c-1' })).resolves.toMatchObject({
      enabled: false,
      source: 'tenant',
      extractorAgentSlug: FACT_LEDGER_AGENT_SLUG,
      workflowDefinitionSlug: null,
    });
  });

  it('a failed or malformed cascade read is the default (on), never an outage', async () => {
    const failed = service({ setting: new Error('kv down') });
    await expect(failed.policy.resolve({ tenantId: TENANT, consultationId: 'c-1' })).resolves.toMatchObject({ enabled: true, source: 'default' });
    const malformed = service({ setting: { value: 'no', sourceScope: 'tenant' } });
    await expect(malformed.policy.resolve({ tenantId: TENANT, consultationId: 'c-1' })).resolves.toMatchObject({ enabled: true, source: 'default' });
  });

  it('an unknown consultation skips the workflow read and uses the cascade', async () => {
    const { policy, workflows } = service({ consultation: null, setting: { value: false, sourceScope: 'system' } });
    await expect(policy.resolve({ tenantId: TENANT, consultationId: 'gone' })).resolves.toMatchObject({ enabled: false, source: 'system' });
    expect(workflows.factLedgerForConsultation).not.toHaveBeenCalled();
  });

  it('AC-11 — the cascade is asked for the request tenant only (SYSTEM is the cascade’s own widening)', async () => {
    const { policy, settings } = service({});
    await policy.resolve({ tenantId: TENANT, consultationId: 'c-1' });
    expect(settings.resolveEffective.mock.calls.every(([, ctx]) => (ctx as { tenantId: string }).tenantId === TENANT)).toBe(true);
  });

  it('unwired dependencies resolve to the default', async () => {
    const policy = new FactLedgerPolicyService();
    await expect(policy.resolve({ tenantId: TENANT, consultationId: 'c-1' })).resolves.toEqual({
      enabled: true,
      source: 'default',
      extractorAgentSlug: FACT_LEDGER_AGENT_SLUG,
      workflowDefinitionSlug: null,
    });
  });
});
