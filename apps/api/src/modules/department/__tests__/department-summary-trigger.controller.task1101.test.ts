/**
 * TASK-1101 AZ2 (AC-12) — `PATCH admin/departments/:id/summary-trigger` is the one department route
 * whose gate is widened to the narrow writers; every other route keeps its current gate.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { API_KEY_FORBIDDEN, PERMISSION_MODE_KEY, REQUIRED_PERMISSIONS_KEY } from '@arcaai/applications';
import { REQUIRES_IF_MATCH_KEY } from '../../../decorators/requiresIfMatch.decorator';
import { DepartmentController } from '../department.controller';

const proto = DepartmentController.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
const perms = (target: object) => Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, target) as Array<{ action: string; subject: string }> | undefined;
const asPairs = (target: object) =>
  (perms(target) ?? [])
    .map((p) => `${p.action}:${p.subject}`)
    .sort();

describe('DepartmentController.updateSummaryTrigger (TASK-1101 AZ2)', () => {
  it('carries a method-level any-of gate over exactly the narrow writer set', () => {
    expect(Reflect.getMetadata(PERMISSION_MODE_KEY, proto.updateSummaryTrigger)).toBe('OR');
    expect(asPairs(proto.updateSummaryTrigger)).toEqual([
      'manage:Agent',
      'manage:Department',
      'manage:WorkflowAssignment',
      'manage:WorkflowDefinition',
    ]);
  });

  it('requires If-Match (OCC)', () => {
    expect(Reflect.getMetadata(REQUIRES_IF_MATCH_KEY, proto.updateSummaryTrigger)).toBe(true);
  });

  it('keeps the class gate and API-key refusal; PATCH :id stays manage:Department only (no widening)', () => {
    expect(asPairs(DepartmentController)).toEqual(['manage:Department']);
    expect(Reflect.getMetadata(API_KEY_FORBIDDEN, DepartmentController)).toBe(true);
    // `update` carries no method-level override, so the class gate (manage:Department) applies.
    expect(perms(proto.update)).toBeUndefined();
    // prompt-config keeps its own method-level manage:Department.
    expect(asPairs(proto.updatePromptConfig)).toEqual(['manage:Department']);
  });

  it('folds the If-Match header over the body version and forwards only the narrow DTO', async () => {
    const service = { updateSummaryTrigger: vi.fn(async () => ({ id: 'd1' })) };
    const controller = new DepartmentController(service as never, { get: vi.fn() } as never);
    await controller.updateSummaryTrigger('d1', { summaryTrigger: 'AUTO_ON_STOP', expectedVersion: 1 } as never, 7);
    expect(service.updateSummaryTrigger).toHaveBeenCalledWith('d1', { summaryTrigger: 'AUTO_ON_STOP', expectedVersion: 7 });
  });

  it('forwards a null (clear) unchanged and falls back to the body version without a header', async () => {
    const service = { updateSummaryTrigger: vi.fn(async () => ({ id: 'd1' })) };
    const controller = new DepartmentController(service as never, { get: vi.fn() } as never);
    await controller.updateSummaryTrigger('d1', { summaryTrigger: null, expectedVersion: 3 } as never, undefined);
    expect(service.updateSummaryTrigger).toHaveBeenCalledWith('d1', { summaryTrigger: null, expectedVersion: 3 });
  });
});
