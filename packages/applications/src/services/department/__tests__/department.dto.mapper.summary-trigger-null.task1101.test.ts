/**
 * TASK-1101 — a department with no opinion answers `summaryTrigger: null` (inherit), not an absent
 * field, so a client can tell "inherit" from "an old gateway without the field" (e2e T13 clears with null).
 */
import { describe, expect, it } from 'vitest';
import { SummaryTriggerMode } from '@arcaai/domains';
import { DepartmentDtoMapper } from '../department.dto.mapper';

const base = { id: 'd-1', tenantId: 't-1', name: 'Cardiology', version: 2, createdAt: new Date(0), updatedAt: new Date(0) } as Record<string, unknown>;

describe('DepartmentDtoMapper summaryTrigger', () => {
  it('maps a cleared (null) department opinion to an explicit null', () => {
    const res = DepartmentDtoMapper.toResponse({ ...base, summaryTrigger: null } as never);
    expect(res).toHaveProperty('summaryTrigger', null);
  });

  it('keeps a set value', () => {
    const res = DepartmentDtoMapper.toResponse({ ...base, summaryTrigger: SummaryTriggerMode.AUTO_ON_STOP } as never);
    expect(res.summaryTrigger).toBe(SummaryTriggerMode.AUTO_ON_STOP);
  });
});
