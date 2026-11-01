/**
 * TASK-1101 — Department.summaryTrigger (nullable enum; null = no opinion).
 */
import { describe, it, expect } from 'vitest';
import { DepartmentEntity } from '../DepartmentEntity';
import { DepartmentFactory } from '../../../../factories/generated/core/DepartmentFactory';
import { DepartmentEntityMapper } from '../../../../mappers/generated/core/DepartmentEntityMapper';
import { SummaryTriggerMode } from '../../../../enums';

describe('Department summaryTrigger (TASK-1101)', () => {
  it('factory defaults summaryTrigger to null (no opinion)', () => {
    const d = DepartmentFactory.CreateDepartment({ tenantId: 't1', name: 'Cardiology' });
    expect(d.summaryTrigger).toBeNull();
  });

  it('factory forwards an explicit summaryTrigger', () => {
    const d = DepartmentFactory.CreateDepartment({ tenantId: 't1', summaryTrigger: SummaryTriggerMode.AUTO_ON_STOP });
    expect(d.summaryTrigger).toBe(SummaryTriggerMode.AUTO_ON_STOP);
  });

  it('setter stages exactly one change; clearing to null is a change', () => {
    const d = DepartmentFactory.CreateDepartment({ tenantId: 't1', summaryTrigger: SummaryTriggerMode.MANUAL });
    d.clearChanges?.();
    d.summaryTrigger = null;
    expect(d.summaryTrigger).toBeNull();
    expect(Object.keys(d.changes)).toEqual(['summaryTrigger']);
  });

  it('mapper round-trips summaryTrigger and still strips version', () => {
    const mapper = new DepartmentEntityMapper();
    const entity = new DepartmentEntity({ id: 'd1', tenantId: 't1', summaryTrigger: SummaryTriggerMode.MANUAL, createdBy: 'u1', updatedBy: 'u1', createdAt: new Date(), updatedAt: new Date() });
    const model = mapper.toPersistence(entity);
    expect(model.summaryTrigger).toBe('MANUAL');
    expect('version' in model).toBe(false);
    expect(mapper.toDomainEntity(model).summaryTrigger).toBe('MANUAL');
  });
});
