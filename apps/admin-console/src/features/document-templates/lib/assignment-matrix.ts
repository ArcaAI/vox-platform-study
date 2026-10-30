import { GatewayError } from '@/shared/api';
import type {
  AssignmentDepartment,
  AssignmentScope,
  AssignmentUser,
  DocumentTemplateAssignment,
  DocumentTemplateAssignmentResolution,
} from '../api/types';

/**
 * Pure logic behind the Assignments tab (TASK-1102 AC-1, AC-2, AC-13): which rows the matrix shows, which
 * binding sits in a cell, which step of the resolution order a dry run landed on, and how backend error
 * codes read to an administrator.
 */

/** The three columns. `key` is the wire `visitTypeKey`; `''` is "any visit type". */
export const VISIT_COLUMNS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'new-visit', label: 'New visit' },
  { key: 'revisit', label: 'Revisit' },
  { key: '', label: 'Any visit type' },
];

export interface MatrixRow {
  /** Stable React key and selection id. */
  id: string;
  scope: AssignmentScope;
  scopeId: string | null;
  /** DOCTOR rows: the bound department; null = the doctor's general row. */
  departmentId: string | null;
  label: string;
  /** DOCTOR rows: the department name or "General"; DEPARTMENT rows: the code, when any. */
  sublabel: string | null;
}

export function departmentName(department: AssignmentDepartment | undefined, fallback: string): string {
  return department?.name || department?.code || fallback;
}

/**
 * The Tenant row, every department, then one row per (doctor, department) that holds at least one binding —
 * doctors without bindings add no row (the "Add doctor binding" action creates the first).
 */
export function buildMatrixRows(
  assignments: readonly DocumentTemplateAssignment[],
  departments: readonly AssignmentDepartment[],
  users: readonly AssignmentUser[],
): MatrixRow[] {
  const rows: MatrixRow[] = [
    { id: 'tenant', scope: 'TENANT', scopeId: null, departmentId: null, label: 'Tenant (hospital)', sublabel: null },
    ...departments.map<MatrixRow>((department) => ({
      id: `department:${department.id}`,
      scope: 'DEPARTMENT',
      scopeId: department.id,
      departmentId: null,
      label: departmentName(department, department.id),
      sublabel: department.name && department.code ? department.code : null,
    })),
  ];

  const seen = new Set<string>();
  for (const assignment of assignments) {
    if (assignment.scope !== 'DOCTOR' || !assignment.scopeId) continue;
    const id = `doctor:${assignment.scopeId}:${assignment.departmentId ?? ''}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const user = users.find((candidate) => candidate.id === assignment.scopeId);
    const department = departments.find((candidate) => candidate.id === assignment.departmentId);
    rows.push({
      id,
      scope: 'DOCTOR',
      scopeId: assignment.scopeId,
      departmentId: assignment.departmentId,
      label: user?.username ?? assignment.scopeId,
      sublabel: assignment.departmentId ? departmentName(department, assignment.departmentId) : 'General',
    });
  }
  return rows;
}

/** The live binding at one matrix cell, or null when that cell is unbound. */
export function cellAssignment(
  assignments: readonly DocumentTemplateAssignment[],
  row: MatrixRow,
  visitTypeKey: string,
): DocumentTemplateAssignment | null {
  return (
    assignments.find(
      (assignment) =>
        assignment.scope === row.scope &&
        (assignment.scopeId ?? null) === row.scopeId &&
        (assignment.departmentId ?? null) === row.departmentId &&
        assignment.visitTypeKey === visitTypeKey,
    ) ?? null
  );
}

// ---------------------------------------------------------------------------
// Resolution order (AC-2). Each step tries the exact visit type first, then "any".
// ---------------------------------------------------------------------------

export type ResolutionStepId =
  | 'explicit'
  | 'doctor-department'
  | 'doctor-general'
  | 'department-row'
  | 'department-workflow'
  | 'tenant-row'
  | 'tenant-workflow'
  | 'tenant-default'
  | 'builtin';

export interface ResolutionStep {
  id: ResolutionStepId;
  label: string;
  /** A dry run has no consultation, so these steps cannot be evaluated by it. */
  dryRunSkips: boolean;
}

export const RESOLUTION_STEPS: readonly ResolutionStep[] = [
  { id: 'explicit', label: 'The clinician’s explicit choice for this consultation', dryRunSkips: true },
  { id: 'doctor-department', label: 'Doctor binding for this department', dryRunSkips: false },
  { id: 'doctor-general', label: 'Doctor binding for every department (general)', dryRunSkips: false },
  { id: 'department-row', label: 'Department binding', dryRunSkips: false },
  { id: 'department-workflow', label: 'Template named by the department’s workflow', dryRunSkips: true },
  { id: 'tenant-row', label: 'Tenant binding', dryRunSkips: false },
  { id: 'tenant-workflow', label: 'Template named by the tenant’s workflow', dryRunSkips: true },
  { id: 'tenant-default', label: 'The tenant default template', dryRunSkips: false },
  { id: 'builtin', label: 'Built-in SOAP note', dryRunSkips: false },
];

/** The step of {@link RESOLUTION_STEPS} that produced a resolution. */
export function winningStep(
  resolution: DocumentTemplateAssignmentResolution,
  assignments: readonly DocumentTemplateAssignment[],
  context: { doctorId: string; departmentId: string },
): ResolutionStepId {
  const { resolvedFrom, resolvedVia } = resolution;
  // `via` first: the resolver tags the tenant default as tier `tenant` and the built-in floor as tier
  // `default`, so the tier alone cannot tell steps 6, 8 and 9 apart.
  if (resolvedVia === 'builtin') return 'builtin';
  if (resolvedVia === 'tenant-default') return 'tenant-default';
  if (resolvedFrom === 'explicit') return 'explicit';
  if (resolvedFrom === 'doctor') {
    // The server names the department the matched row was bound to; prefer it when present.
    if (resolution.matchedDepartmentId !== undefined) {
      return resolution.matchedDepartmentId ? 'doctor-department' : 'doctor-general';
    }
    // The response does not say whether the matched row was the department-specific or the general one; the
    // loaded bindings do, so look the row up rather than guess.
    const specific = assignments.some(
      (assignment) =>
        assignment.scope === 'DOCTOR' &&
        assignment.scopeId === context.doctorId &&
        assignment.departmentId !== null &&
        assignment.departmentId === context.departmentId &&
        assignment.visitTypeKey === (resolution.matchedVisitTypeKey ?? '') &&
        assignment.documentTemplateSlug === resolution.slug,
    );
    return specific ? 'doctor-department' : 'doctor-general';
  }
  if (resolvedFrom === 'department') return resolvedVia === 'workflow' ? 'department-workflow' : 'department-row';
  if (resolvedFrom === 'tenant') return resolvedVia === 'workflow' ? 'tenant-workflow' : 'tenant-row';
  return 'builtin';
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** The backend's machine code, carried on the raw error body (`{ code, message }`). */
export function errorCodeOf(error: unknown): string | undefined {
  if (!(error instanceof GatewayError)) return undefined;
  const code = (error.details as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * `tenantTier`: the row being written is the hospital tier (a TENANT row, or a doctor's general row). The
 * backend answers both that and "another department" with the same 403 `DEPARTMENT_ADMIN_SCOPE`, so the
 * writer's own target decides which sentence is true.
 */
export function assignmentErrorMessage(error: unknown, { tenantTier }: { tenantTier: boolean }): string {
  if (!(error instanceof GatewayError)) return 'Could not save the binding.';
  switch (errorCodeOf(error)) {
    case 'DOCUMENT_TEMPLATE_NOT_SERVABLE':
      return 'That template cannot be bound: it must be published and pinned to a version (status Published or Approved).';
    case 'DOCUMENT_TEMPLATE_ASSIGNMENT_EXISTS':
      return 'A binding already exists for this row and visit type. Edit that one instead.';
    case 'DEPARTMENT_NOT_ASSIGNED':
      return 'That doctor does not belong to that department. Pick one of the doctor’s own departments, or leave it on General.';
    case 'VISIT_TYPE_INVALID':
      return 'Unknown visit type. Choose New visit, Revisit or Any visit type.';
    case 'ASSIGNMENT_KEY_INVALID':
      return 'That combination is not allowed: a tenant binding carries no doctor or department, and a department binding carries no doctor.';
    case 'DEPARTMENT_ADMIN_SCOPE':
      return tenantTier ? TENANT_TIER_REFUSAL : OTHER_DEPARTMENT_REFUSAL;
    default:
      return error.status === 404 ? 'That item no longer exists in this tenant. Reload the page and try again.' : error.message;
  }
}

export const TENANT_TIER_REFUSAL = 'Only tenant administrators can change the hospital tier (the tenant binding and a doctor’s general binding).';
export const OTHER_DEPARTMENT_REFUSAL = 'You administer other departments. You can change only the bindings of the departments you administer.';
