/**
 * TASK-1102 (AC-1, AC-2, AC-13) — pure logic behind the Assignments tab: matrix rows, cell lookup,
 * the winning step of the resolution order, and the error-code -> message mapping.
 */
import { describe, expect, it } from 'vitest';
import { GatewayError } from '@/shared/api';
import type { DocumentTemplateAssignment, DocumentTemplateAssignmentResolution } from '../../api/types';
import { assignmentErrorMessage, buildMatrixRows, cellAssignment, RESOLUTION_STEPS, winningStep } from '../assignment-matrix';

function row(overrides: Partial<DocumentTemplateAssignment> = {}): DocumentTemplateAssignment {
  return {
    id: 'a-1',
    tenantId: 'tnt-1',
    scope: 'TENANT',
    scopeId: null,
    departmentId: null,
    visitTypeKey: '',
    documentTemplateSlug: 'soap',
    createdAt: '2026-10-30T10:00:00.000Z',
    updatedAt: '2026-10-30T10:00:00.000Z',
    version: 1,
    ...overrides,
  };
}

function resolution(overrides: Partial<DocumentTemplateAssignmentResolution> = {}): DocumentTemplateAssignmentResolution {
  return {
    slug: 'soap',
    name: 'SOAP',
    templateId: 't-1',
    versionNumber: 1,
    resolvedFrom: 'tenant',
    resolvedVia: 'binding',
    matchedVisitTypeKey: '',
    visitTypeKey: 'new-visit',
    enforced: true,
    ...overrides,
  };
}

const departments = [
  { id: 'd-1', name: 'Cardiology' },
  { id: 'd-2', name: 'Oncology' },
];
const users = [{ id: 'u-1', username: 'dr.rao' }];

describe('buildMatrixRows', () => {
  it('always starts with the tenant row, then every department, and adds doctors only when they hold bindings', () => {
    const rows = buildMatrixRows([], departments, users);
    expect(rows.map((r) => r.id)).toEqual(['tenant', 'department:d-1', 'department:d-2']);
  });

  it('adds one row per doctor and department (null = general), labelled with the department or "General"', () => {
    const rows = buildMatrixRows(
      [
        row({ id: 'a-2', scope: 'DOCTOR', scopeId: 'u-1', departmentId: null }),
        row({ id: 'a-3', scope: 'DOCTOR', scopeId: 'u-1', departmentId: 'd-2' }),
        row({ id: 'a-4', scope: 'DOCTOR', scopeId: 'u-1', departmentId: 'd-2', visitTypeKey: 'revisit' }),
      ],
      departments,
      users,
    );
    const doctors = rows.filter((r) => r.scope === 'DOCTOR');
    expect(doctors.map((r) => [r.label, r.sublabel])).toEqual([
      ['dr.rao', 'General'],
      ['dr.rao', 'Oncology'],
    ]);
  });

  it('falls back to the raw id when a doctor is not in the directory', () => {
    const rows = buildMatrixRows([row({ scope: 'DOCTOR', scopeId: 'u-9' })], departments, users);
    expect(rows.find((r) => r.scope === 'DOCTOR')?.label).toBe('u-9');
  });
});

describe('cellAssignment', () => {
  it('finds the live row for a matrix row and visit column, and nothing for an unbound cell', () => {
    const rows = [row({ id: 'a-1', visitTypeKey: 'revisit' }), row({ id: 'a-2', scope: 'DEPARTMENT', scopeId: 'd-1', visitTypeKey: '' })];
    const matrix = buildMatrixRows(rows, departments, users);
    expect(cellAssignment(rows, matrix[0]!, 'revisit')?.id).toBe('a-1');
    expect(cellAssignment(rows, matrix[0]!, 'new-visit')).toBeNull();
    expect(cellAssignment(rows, matrix[1]!, '')?.id).toBe('a-2');
  });
});

describe('winningStep', () => {
  it('lists the nine steps of the ruled order, built-in SOAP last', () => {
    expect(RESOLUTION_STEPS.map((s) => s.id)).toEqual([
      'explicit',
      'doctor-department',
      'doctor-general',
      'department-row',
      'department-workflow',
      'tenant-row',
      'tenant-workflow',
      'tenant-default',
      'builtin',
    ]);
  });

  it.each([
    [{ resolvedFrom: 'department', resolvedVia: 'binding' }, 'department-row'],
    [{ resolvedFrom: 'department', resolvedVia: 'workflow' }, 'department-workflow'],
    [{ resolvedFrom: 'tenant', resolvedVia: 'binding' }, 'tenant-row'],
    [{ resolvedFrom: 'tenant', resolvedVia: 'workflow' }, 'tenant-workflow'],
    // The pairs the resolver actually emits (document-template-resolution.service.ts): the tenant
    // default is tier `tenant` via `tenant-default`; the built-in floor is tier `default` via `builtin`.
    [{ resolvedFrom: 'tenant', resolvedVia: 'tenant-default' }, 'tenant-default'],
    [{ resolvedFrom: 'default', resolvedVia: 'builtin' }, 'builtin'],
    [{ resolvedFrom: 'explicit', resolvedVia: 'choice' }, 'explicit'],
  ] as const)('maps %j to %s', (partial, expected) => {
    expect(winningStep(resolution(partial), [], { doctorId: '', departmentId: '' })).toBe(expected);
  });

  it('tells a doctor+department row from the doctor general row using the loaded bindings', () => {
    const doctorWon = resolution({ resolvedFrom: 'doctor', resolvedVia: 'binding', slug: 'cardio', matchedVisitTypeKey: 'new-visit' });
    const withDepartmentRow = [
      row({ scope: 'DOCTOR', scopeId: 'u-1', departmentId: 'd-1', visitTypeKey: 'new-visit', documentTemplateSlug: 'cardio' }),
    ];
    const withGeneralRow = [row({ scope: 'DOCTOR', scopeId: 'u-1', departmentId: null, visitTypeKey: 'new-visit', documentTemplateSlug: 'cardio' })];
    expect(winningStep(doctorWon, withDepartmentRow, { doctorId: 'u-1', departmentId: 'd-1' })).toBe('doctor-department');
    expect(winningStep(doctorWon, withGeneralRow, { doctorId: 'u-1', departmentId: 'd-1' })).toBe('doctor-general');
  });

  it('prefers the server-reported matchedDepartmentId over the loaded-row lookup', () => {
    const viaDepartment = resolution({ resolvedFrom: 'doctor', resolvedVia: 'binding', matchedDepartmentId: 'd-1' });
    const viaGeneral = resolution({ resolvedFrom: 'doctor', resolvedVia: 'binding', matchedDepartmentId: null });

    expect(winningStep(viaDepartment, [], { doctorId: 'u-1', departmentId: 'd-1' })).toBe('doctor-department');
    expect(winningStep(viaGeneral, [], { doctorId: 'u-1', departmentId: 'd-1' })).toBe('doctor-general');
  });
});

describe('assignmentErrorMessage', () => {
  const err = (status: number, code: string, message = 'raw') => new GatewayError(status, message, 'Bad Request', { code, message });

  it('maps each backend code to a human message', () => {
    expect(assignmentErrorMessage(err(400, 'DOCUMENT_TEMPLATE_NOT_SERVABLE'), { tenantTier: false })).toMatch(/published and pinned/i);
    expect(assignmentErrorMessage(err(409, 'DOCUMENT_TEMPLATE_ASSIGNMENT_EXISTS'), { tenantTier: false })).toMatch(/already exists/i);
    expect(assignmentErrorMessage(err(400, 'DEPARTMENT_NOT_ASSIGNED'), { tenantTier: false })).toMatch(/does not belong to that department/i);
    expect(assignmentErrorMessage(err(400, 'VISIT_TYPE_INVALID'), { tenantTier: false })).toMatch(/visit type/i);
    expect(assignmentErrorMessage(err(400, 'ASSIGNMENT_KEY_INVALID'), { tenantTier: false })).toMatch(/combination/i);
  });

  it('403 DEPARTMENT_ADMIN_SCOPE reads differently for the hospital tier and for another department', () => {
    expect(assignmentErrorMessage(err(403, 'DEPARTMENT_ADMIN_SCOPE'), { tenantTier: true })).toMatch(/only tenant administrators/i);
    expect(assignmentErrorMessage(err(403, 'DEPARTMENT_ADMIN_SCOPE'), { tenantTier: false })).toMatch(/other departments/i);
  });

  it('E10: a bare 404 does not blame the doctor or department', () => {
    const message = assignmentErrorMessage(err(404, 'NOT_FOUND', 'nope'), { tenantTier: false });
    expect(message).toMatch(/no longer exists/i);
    expect(message).not.toMatch(/doctor or department/i);
  });

  it('keeps the server message for an unmapped error and has a generic line for non-gateway errors', () => {
    expect(assignmentErrorMessage(err(500, 'SOMETHING', 'boom'), { tenantTier: false })).toBe('boom');
    expect(assignmentErrorMessage(new Error('x'), { tenantTier: false })).toMatch(/could not save/i);
  });
});
