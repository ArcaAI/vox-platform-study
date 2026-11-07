/** TASK-1161 — a selection's threshold lands on the key that decides the task, on a row that need not be elected yet (AC-16). */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@arcaai/domains', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  GuardrailPolicyRevisionFactory: { CreateGuardrailPolicyRevision: (props: Record<string, unknown>) => ({ id: 'rev', ...props }) },
}));

import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { GUARDRAIL_CONFIG_INVALIDATE_CHANNEL, GuardrailPolicyService } from '../guardrail-policy.service';

function harness() {
  const row: any = {
    id: 'row',
    slug: 'row',
    version: 3,
    tenantId: SYSTEM_TENANT_ID,
    metaData: {
      labelTaxonomy: {
        threshold: 0.5,
        tasks: { jailbreak_detection: { labels: ['x'], cls_threshold: 0.4 }, prompt_safety: { labels: ['y'], cls_threshold: 0.4 } },
      },
    },
  };
  const aiModels = { findByIdOrNull: vi.fn(async () => row), updateWithVersion: vi.fn(async (_id: string, entity: any) => entity) };
  const revisions = { create: vi.fn(async (entity: any) => entity) };
  const uow = { runInTransaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work('tx')) };
  const redis = { publish: vi.fn(async () => undefined) };
  const cls = { get: vi.fn((key: string) => (key === 'user' ? { id: 'admin-1', roles: ['SUPER_ADMIN'] } : undefined)) };
  const service = new GuardrailPolicyService(
    aiModels as any,
    revisions as any,
    {} as any,
    uow as any,
    { available: false } as any,
    { emit: vi.fn() } as any,
    cls as any,
    redis as any,
  );
  return { service, row, aiModels, revisions, redis };
}

describe('GuardrailPolicyService.writeModelThreshold', () => {
  it('writes the task`s cls_threshold, leaves the row threshold and other tasks, and records a revision', async () => {
    const h = harness();
    await h.service.writeModelThreshold('row', 'guardrail.injection', 0.0133, 'edit');
    const { labelTaxonomy } = h.aiModels.updateWithVersion.mock.calls[0]?.[1].metaData;
    expect(labelTaxonomy.tasks.jailbreak_detection).toEqual({ labels: ['x'], cls_threshold: 0.0133 });
    expect(labelTaxonomy.tasks.prompt_safety.cls_threshold).toBe(0.4);
    expect(labelTaxonomy.threshold).toBe(0.5);
    expect(h.aiModels.updateWithVersion.mock.calls[0]?.[2]).toBe(3);
    expect(h.revisions.create.mock.calls[0]?.[0]).toMatchObject({
      policyKey: 'labelTaxonomy.tasks.jailbreak_detection.cls_threshold',
      value: 0.0133,
      reason: 'edit',
      tenantId: SYSTEM_TENANT_ID,
    });
    expect(h.redis.publish).toHaveBeenCalledWith(GUARDRAIL_CONFIG_INVALIDATE_CHANNEL, JSON.stringify({ taskKeys: ['guardrail.injection'] }));
  });

  it('writes the row threshold for PII', async () => {
    const h = harness();
    await h.service.writeModelThreshold('row', 'guardrail.pii', 0.7, 'edit');
    expect(h.aiModels.updateWithVersion.mock.calls[0]?.[1].metaData.labelTaxonomy.threshold).toBe(0.7);
  });

  it('refuses a row outside the platform catalogue', async () => {
    const h = harness();
    h.row.tenantId = 'another';
    await expect(h.service.writeModelThreshold('row', 'guardrail.pii', 0.7, 'edit')).rejects.toMatchObject({ status: 404 });
  });
});
