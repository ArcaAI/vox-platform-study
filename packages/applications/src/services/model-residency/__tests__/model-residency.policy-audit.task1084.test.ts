import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { SysEventType } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';
import { ModelResidencyService } from '../model-residency.service';
import { confirmationsStub } from './confirmations.stub';

/** TASK-1084 — a policy update's audit record names the model and service, so the history can say WHICH model's policy changed. */

describe('updatePolicy audit event', () => {
  it('carries aiModelId and service beside the changes and the version bump', async () => {
    const entity = {
      id: 'p1',
      tenantId: SYSTEM_TENANT_ID,
      aiModelId: 'model-asr',
      service: 'stt',
      class: 'PINNED',
      version: 1,
      updatedBy: null,
      updatedAt: new Date('2026-10-21T10:00:00Z'),
      hasChanges: true,
      changes: { priority: 50 },
      validate: vi.fn(),
    };
    const policies = {
      findById: vi.fn(async () => entity),
      updateWithVersion: vi.fn(async (_id: string, e: typeof entity) => ({ ...e, version: 2 })),
    };
    const emit = vi.fn();
    const cls = { get: vi.fn((key: string) => (key === 'user' ? { id: 'admin-1', roles: ['SUPER_ADMIN'] } : undefined)) };
    const service = new ModelResidencyService(
      policies as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { emit } as never,
      cls as never,
      confirmationsStub(),
    );

    await service.updatePolicy('p1', { priority: 50, expectedVersion: 1 });

    const event = emit.mock.calls.find(([type]) => type === SysEventType.ResourceUpdated)![1];
    expect(event.data).toMatchObject({ priority: 50, aiModelId: 'model-asr', service: 'stt', previousVersion: 1, newVersion: 2 });
  });
});
