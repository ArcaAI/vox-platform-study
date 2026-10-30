/**
 * TDD for the assignment matrix's client-side cascade derivation ( half (a) Task 6):
 * department override -> tenant default -> platform default, mirroring
 * `WorkflowAssignmentService.resolve()`'s tier order without re-querying a resolve endpoint
 * that the admin controller does not expose.
 */

import { describe, expect, it } from 'vitest';
import { findDepartmentAssignment, findTenantAssignment, resolveDepartmentCell, resolveTenantCell, tierSet } from '../assignment-cascade';
import type { WorkflowAssignment } from '../../api/types';

function makeRow(overrides: Partial<WorkflowAssignment>): WorkflowAssignment {
  return {
    id: 'row-1',
    tenantId: 'tenant-1',
    scope: 'TENANT',
    scopeId: null,
    paletteKey: 'consultation',
    workflowDefinitionSlug: 'default-note',
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    version: 1,
    selectorTags: [],
    isDefault: true,
    ...overrides,
  };
}

describe('assignment-cascade', () => {
  it('finds the tenant-default row (scope TENANT, scopeId null) among mixed rows', () => {
    const tenantRow = makeRow({ id: 'tenant-row' });
    const deptRow = makeRow({ id: 'dept-row', scope: 'DEPARTMENT', scopeId: 'dept-1' });
    expect(findTenantAssignment([deptRow, tenantRow])).toBe(tenantRow);
  });

  it('finds a department override by scopeId, ignoring other departments', () => {
    const deptA = makeRow({ id: 'dept-a', scope: 'DEPARTMENT', scopeId: 'dept-a' });
    const deptB = makeRow({ id: 'dept-b', scope: 'DEPARTMENT', scopeId: 'dept-b' });
    expect(findDepartmentAssignment([deptA, deptB], 'dept-b')).toBe(deptB);
    expect(findDepartmentAssignment([deptA], 'dept-missing')).toBeUndefined();
  });

  it('resolveTenantCell: an explicit tenant row wins', () => {
    const tenantRow = makeRow({ workflowDefinitionSlug: 'radiology-note' });
    expect(resolveTenantCell([tenantRow])).toEqual({ explicit: tenantRow, slug: 'radiology-note', source: 'explicit' });
  });

  it('resolveTenantCell: no tenant row -> platform default, no slug visibility', () => {
    expect(resolveTenantCell([])).toEqual({ explicit: null, slug: null, source: 'platform-default' });
  });

  it('resolveDepartmentCell: a department override wins over the tenant default', () => {
    const tenantRow = makeRow({ id: 'tenant-row', workflowDefinitionSlug: 'tenant-note' });
    const deptRow = makeRow({ id: 'dept-row', scope: 'DEPARTMENT', scopeId: 'dept-1', workflowDefinitionSlug: 'radiology-note' });
    expect(resolveDepartmentCell([tenantRow, deptRow], 'dept-1')).toEqual({ explicit: deptRow, slug: 'radiology-note', source: 'explicit' });
  });

  it('resolveDepartmentCell: absent department override inherits the tenant default', () => {
    const tenantRow = makeRow({ id: 'tenant-row', workflowDefinitionSlug: 'tenant-note' });
    expect(resolveDepartmentCell([tenantRow], 'dept-1')).toEqual({ explicit: null, slug: 'tenant-note', source: 'tenant' });
  });

  it('resolveDepartmentCell: no tenant row either -> platform default', () => {
    expect(resolveDepartmentCell([], 'dept-1')).toEqual({ explicit: null, slug: null, source: 'platform-default' });
  });

  it('resolveDepartmentCell: a cross-tenant / cross-department row never leaks in (as if absent)', () => {
    const otherDept = makeRow({ id: 'other-dept', scope: 'DEPARTMENT', scopeId: 'dept-other', workflowDefinitionSlug: 'other-note' });
    expect(resolveDepartmentCell([otherDept], 'dept-1')).toEqual({ explicit: null, slug: null, source: 'platform-default' });
  });

  // TASK-1102 (OD-12) — a tier holds a SET of workflows; only the default row serves the cascade.
  describe('workflow sets (OD-12)', () => {
    it('picks the DEFAULT row of a tenant set, not whichever row comes first', () => {
      const sibling = makeRow({ id: 'sibling', workflowDefinitionSlug: 'sibling-note', isDefault: false });
      const dflt = makeRow({ id: 'default', workflowDefinitionSlug: 'default-note', isDefault: true });
      expect(findTenantAssignment([sibling, dflt])).toBe(dflt);
      expect(resolveTenantCell([sibling, dflt]).slug).toBe('default-note');
    });

    it('picks the DEFAULT row of a department set', () => {
      const sibling = makeRow({ id: 's', scope: 'DEPARTMENT', scopeId: 'dept-1', workflowDefinitionSlug: 'sibling', isDefault: false });
      const dflt = makeRow({ id: 'd', scope: 'DEPARTMENT', scopeId: 'dept-1', workflowDefinitionSlug: 'chosen', isDefault: true });
      expect(findDepartmentAssignment([sibling, dflt], 'dept-1')).toBe(dflt);
      expect(resolveDepartmentCell([sibling, dflt], 'dept-1').slug).toBe('chosen');
    });

    it('a non-default-only tier does not resolve implicitly (no default row means inherit)', () => {
      const sibling = makeRow({ id: 's', isDefault: false });
      expect(findTenantAssignment([sibling])).toBeUndefined();
    });

    it('ignores a visit-type-qualified default when the unqualified slot is asked for', () => {
      const qualified = makeRow({ id: 'q', workflowDefinitionSlug: 'revisit-note', selectorTags: ['visit-type:revisit'] });
      const any = makeRow({ id: 'any', workflowDefinitionSlug: 'any-note', selectorTags: [] });
      expect(findTenantAssignment([qualified, any])).toBe(any);
    });

    it('prefers the exact selector before the "any" slot, and falls back to "any"', () => {
      const qualified = makeRow({ id: 'q', workflowDefinitionSlug: 'revisit-note', selectorTags: ['visit-type:revisit'] });
      const any = makeRow({ id: 'any', workflowDefinitionSlug: 'any-note', selectorTags: [] });
      expect(findTenantAssignment([any, qualified], ['visit-type:revisit'])).toBe(qualified);
      expect(findTenantAssignment([any, qualified], ['visit-type:new-visit'])).toBe(any);
    });

    it('tierSet lists every row of one tier, default first, and excludes other tiers', () => {
      const a = makeRow({ id: 'a', workflowDefinitionSlug: 'a', isDefault: false });
      const b = makeRow({ id: 'b', workflowDefinitionSlug: 'b', isDefault: true });
      const dept = makeRow({ id: 'dept', scope: 'DEPARTMENT', scopeId: 'dept-1' });
      expect(tierSet([a, dept, b], 'TENANT', null).map((row) => row.id)).toEqual(['b', 'a']);
      expect(tierSet([a, dept, b], 'DEPARTMENT', 'dept-1').map((row) => row.id)).toEqual(['dept']);
    });
  });
});
