/** TASK-1150 AC-28 — a direct invocation's usage rows say which candidate of the chain answered. */
import { describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import { AgentController } from '../agent.controller';

const batch = () => ({ common: { attributesJson: {} }, units: [] });

function controller() {
  const self = Object.create(AgentController.prototype) as Record<string, any>;
  self.llmDevice = vi.fn(async () => null);
  self.emitInvocationUsage = vi.fn();
  return self;
}

const collector = () => ({
  peekGenerationAttribution: () => null,
  takeAll: () => ({ generation: { batch: batch() }, guardrail: null }),
});

describe('stream usage', () => {
  it('stamps the task default that served', async () => {
    const self = controller();
    await self.emitStreamInvocationUsage(collector(), { tenantId: 't', doctorId: null, candidateKind: 'platform-default' }, 'slug', 'screened');
    expect(self.emitInvocationUsage.mock.calls[0][0].batch.common.attributesJson).toMatchObject({ leg: 'platform-default' });
  });

  it('leaves the primary unstamped', async () => {
    const self = controller();
    await self.emitStreamInvocationUsage(collector(), { tenantId: 't', doctorId: null }, 'slug', 'screened');
    expect(self.emitInvocationUsage.mock.calls[0][0].batch.common.attributesJson).not.toHaveProperty('leg');
  });
});

describe('blocking usage', () => {
  const result = (candidateKind?: string) => ({
    text: 'x',
    provider: 'lm-studio',
    model: 'm',
    usage: { promptTokens: 1, completionTokens: 1 },
    usageDetail: null,
    ...(candidateKind ? { candidateKind } : {}),
  });
  const resolved = { slug: 's', fundingTier: null, providerOverride: null, compiledConfig: { model: { provider: 'lm-studio', slug: 'm' } }, models: [] };

  it('stamps the fallback candidate that served', async () => {
    const pair = await controller().buildBlockingUsage('t', resolved, result('tenant-default'));
    expect(pair.batch.common.attributesJson).toMatchObject({ leg: 'tenant-default' });
  });

  it('leaves the primary unstamped', async () => {
    const pair = await controller().buildBlockingUsage('t', resolved, result());
    expect(pair.batch.common.attributesJson).not.toHaveProperty('leg');
  });
});
