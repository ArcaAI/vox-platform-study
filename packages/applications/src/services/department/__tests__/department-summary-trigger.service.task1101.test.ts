/**
 * TASK-1101 AZ3 / AC-2 / AC-12 — DepartmentService.updateSummaryTrigger.
 * Narrow writer: touches ONLY `summaryTrigger` (+ version CAS), tenant-scoped (foreign -> 404),
 * department-admin row check after the lookup, ResourceUpdated emitted.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { SummaryTriggerMode, SysEventType } from '@arcaai/domains';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { DepartmentService } from '../department.service';
import { DepartmentDtoMapper } from '../department.dto.mapper';

const cls = { get: vi.fn(), set: vi.fn() };
const emitter = { emit: vi.fn() };
const repo = { findById: vi.fn(), updateWithVersion: vi.fn() };
const guard = { assertMayManageDepartment: vi.fn(), assertMayManageTenantTier: vi.fn() };

const makeDept = (overrides: Record<string, unknown> = {}) => {
  const state: Record<string, unknown> = { summaryTrigger: null };
  const dept: Record<string, unknown> = {
    id: 'dept-1',
    tenantId: 'tenant-1',
    version: 3,
    isRootDepartment: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    changes: {} as Record<string, unknown>,
    get hasChanges() {
      return Object.keys(this.changes as object).length > 0;
    },
    toObject: vi.fn().mockReturnValue({}),
    ...overrides,
  };
  Object.defineProperty(dept, 'summaryTrigger', {
    get: () => state.summaryTrigger,
    set: (v) => {
      if (state.summaryTrigger !== v) (dept.changes as Record<string, unknown>).summaryTrigger = v;
      state.summaryTrigger = v;
    },
    enumerable: true,
  });
  return dept;
};

describe('DepartmentService.updateSummaryTrigger (TASK-1101)', () => {
  let service: DepartmentService;

  beforeEach(() => {
    vi.clearAllMocks();
    guard.assertMayManageDepartment.mockReset().mockResolvedValue(undefined);
    cls.get.mockImplementation((key: string) => (key === 'tenantId' ? 'tenant-1' : key === 'user' ? { id: 'user-1' } : null));
    repo.updateWithVersion.mockImplementation(async (_id: string, d: Record<string, unknown>) => ({ ...d, version: 4 }));
    service = new DepartmentService(repo as never, emitter as never, cls as never, undefined as never, undefined, undefined, guard as never);
  });

  it('writes ONLY summaryTrigger via CAS on the expected version and emits ResourceUpdated', async () => {
    const dept = makeDept();
    repo.findById.mockResolvedValue(dept);

    const res = await service.updateSummaryTrigger('dept-1', { summaryTrigger: SummaryTriggerMode.AUTO_ON_STOP, expectedVersion: 3 });

    expect(repo.updateWithVersion).toHaveBeenCalledTimes(1);
    const [id, written, expected] = repo.updateWithVersion.mock.calls[0];
    expect(id).toBe('dept-1');
    expect(expected).toBe(3);
    expect(Object.keys((written as { changes: object }).changes)).toEqual(['summaryTrigger']);
    expect(res.summaryTrigger).toBe('AUTO_ON_STOP');
    expect(emitter.emit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: SysEventType.ResourceUpdated }),
    );
  });

  it('null clears the department opinion', async () => {
    const dept = makeDept();
    (dept as { summaryTrigger: unknown }).summaryTrigger = SummaryTriggerMode.MANUAL;
    (dept.changes as Record<string, unknown>) = {};
    repo.findById.mockResolvedValue(dept);

    const res = await service.updateSummaryTrigger('dept-1', { summaryTrigger: null, expectedVersion: 3 });

    expect((repo.updateWithVersion.mock.calls[0][1] as { changes: object }).changes).toEqual({ summaryTrigger: null });
    expect(res.summaryTrigger).toBeUndefined();
  });

  it('foreign tenant row -> 404, guard and write never run', async () => {
    repo.findById.mockResolvedValue(makeDept({ tenantId: 'tenant-OTHER' }));
    await expect(service.updateSummaryTrigger('dept-1', { summaryTrigger: SummaryTriggerMode.MANUAL, expectedVersion: 3 })).rejects.toThrow(NotFoundException);
    expect(guard.assertMayManageDepartment).not.toHaveBeenCalled();
    expect(repo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('unknown id -> 404', async () => {
    repo.findById.mockResolvedValue(null);
    await expect(service.updateSummaryTrigger('nope', { summaryTrigger: SummaryTriggerMode.MANUAL, expectedVersion: 3 })).rejects.toThrow(NotFoundException);
  });

  it('department-limited caller outside its scope -> guard 403 after lookup, no write', async () => {
    repo.findById.mockResolvedValue(makeDept());
    guard.assertMayManageDepartment.mockRejectedValue(new ForbiddenException({ code: 'DEPARTMENT_ADMIN_SCOPE' }));
    await expect(service.updateSummaryTrigger('dept-1', { summaryTrigger: SummaryTriggerMode.MANUAL, expectedVersion: 3 })).rejects.toThrow(ForbiddenException);
    expect(guard.assertMayManageDepartment).toHaveBeenCalledWith('tenant-1', 'dept-1');
    expect(repo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('stale expectedVersion -> OptimisticConcurrencyException before any write', async () => {
    repo.findById.mockResolvedValue(makeDept({ version: 5 }));
    await expect(service.updateSummaryTrigger('dept-1', { summaryTrigger: SummaryTriggerMode.MANUAL, expectedVersion: 3 })).rejects.toThrow(OptimisticConcurrencyException);
    expect(repo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('mapper surfaces summaryTrigger on the response', () => {
    const dept = makeDept();
    (dept as { summaryTrigger: unknown }).summaryTrigger = SummaryTriggerMode.MANUAL;
    expect(DepartmentDtoMapper.toResponse(dept as never).summaryTrigger).toBe('MANUAL');
  });
});
