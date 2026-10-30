import type { PersonalizationSubject, WorkflowTier } from '../../personalization/contracts';
import { readRecordedVisitType } from '../../consultation/consultation/open-markers';
import { DEFAULT_VISIT_TYPE_SERVICE } from '../../consultation/visit-type/visit-type.service';
import type { WorkflowAssignmentSource } from '../../workflow-assignment/IWorkflowAssignmentService';
import { readWorkflowTier } from '../../consultation/workflow-dispatch/workflow-tier-marker';

/** The consultation fields a {@link PersonalizationSubject} is built from. */
export interface PersonalizationSubjectRow {
  id: string;
  tenantId: string;
  doctorId?: string | null;
  departmentId?: string | null;
  parentConsultationId?: string | null;
  metadata?: unknown;
}

/**
 * TASK-1102 — the subject both resolvers take, built from the consultation ROW.
 *
 * `departmentId` is `Consultation.departmentId` (the effective department since D-W0-2 a′). The
 * visit type is the one every lane already derives — the value recorded at open, else the parent
 * link — unless the caller froze one (`visitTypeKey`). `workflowTier` is the caller's value, else
 * the `workflowTier` marker stamped at open / department PATCH (L-WF), else `null` — the template
 * resolver then places the workflow's template at the tenant tier.
 */
export function personalizationSubjectOf(
  row: PersonalizationSubjectRow,
  options: { workflowTier?: WorkflowTier | null; visitTypeKey?: string | null } = {},
): PersonalizationSubject {
  const visitTypeKey =
    options.visitTypeKey ??
    DEFAULT_VISIT_TYPE_SERVICE.forConsultation(row.tenantId, {
      isFollowUp: Boolean(row.parentConsultationId),
      recorded: readRecordedVisitType(row.metadata),
    }).key;
  return {
    consultationId: row.id,
    tenantId: row.tenantId,
    doctorId: row.doctorId || null,
    departmentId: row.departmentId ?? null,
    visitTypeKey,
    workflowTier: options.workflowTier ?? readWorkflowTier(row.metadata),
    metadata: row.metadata,
  };
}

/** The tier a workflow resolved through the assignment cascade came from. */
export function workflowTierOfAssignmentSource(source: WorkflowAssignmentSource): WorkflowTier {
  switch (source) {
    case 'department':
      return 'department';
    case 'tenant':
      return 'tenant';
    default:
      return 'platform';
  }
}
