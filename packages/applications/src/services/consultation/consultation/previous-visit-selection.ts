/**
 * BUG-069 (OD-1..OD-4, 2026-10-31, orchestrator under owner delegation) — the previous visits a
 * revisit names.
 *
 * One `parentConsultationId` stays the model (OD-1): the NEWEST selected visit becomes the parent, so
 * the visit type, the chain and BUG-009's close-the-named-parent all act on it alone (OD-2). The
 * others become the `previousVisitRefs` metadata marker the pre-summary reads. Every id passes the
 * parent's own guards — tenant and soft delete through `assertParentInScope` (404), patient (400
 * `PARENT_PATIENT_MISMATCH`) — and at most {@link PREVIOUS_VISIT_SELECTION_MAX} visits are accepted
 * (OD-3, the chain's existing depth cap).
 */
import { BadRequestException } from '@nestjs/common';

import { assertParentInScope } from '../../../common/tenant-guards';
import { SAME_DAY_PREQUEL_MAX_DEPTH } from '../harness/same-day-prequel';

/** OD-3 — the selected visits, the parent included. */
export const PREVIOUS_VISIT_SELECTION_MAX = SAME_DAY_PREQUEL_MAX_DEPTH;

export const PREVIOUS_VISITS_TOO_MANY_CODE = 'PREVIOUS_VISITS_TOO_MANY';
const PARENT_PATIENT_MISMATCH = 'PARENT_PATIENT_MISMATCH';

interface SelectableVisit {
  id: string;
  tenantId?: string | null;
  patientId?: string | null;
  appointmentDate?: Date | string | null;
  createdAt?: Date | string | null;
}

export interface PreviousVisitSelection {
  parentConsultationId: string | null;
  /** The other selected visits, newest first. */
  previousVisitRefs: string[];
}

const timeOf = (value: Date | string | null | undefined): number => {
  const at = value ? new Date(value).getTime() : Number.NaN;
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
};

/**
 * The parent and the other references for an open naming `parentConsultationId` and/or
 * `previousConsultationIds`. With no `previousConsultationIds` the request is answered unchanged and
 * nothing is read: the single-parent open keeps its own guard in `ConsultationService`.
 */
export async function resolvePreviousVisitSelection(
  consultations: { findById(id: string): Promise<SelectableVisit | null> },
  tenantId: string,
  patientId: string,
  request: { parentConsultationId?: string | null; previousConsultationIds?: readonly string[] | null },
): Promise<PreviousVisitSelection> {
  const parent = request.parentConsultationId ?? null;
  if (!request.previousConsultationIds?.length) return { parentConsultationId: parent, previousVisitRefs: [] };

  const ids = [...new Set([parent, ...request.previousConsultationIds].filter((id): id is string => typeof id === 'string' && id.length > 0))];
  if (ids.length > PREVIOUS_VISIT_SELECTION_MAX) {
    throw new BadRequestException({
      message: `A revisit may name at most ${PREVIOUS_VISIT_SELECTION_MAX} previous visits.`,
      code: PREVIOUS_VISITS_TOO_MANY_CODE,
    });
  }

  const visits: SelectableVisit[] = [];
  for (const id of ids) {
    const visit = await assertParentInScope(consultations, id, tenantId);
    if (visit.patientId !== patientId) {
      throw new BadRequestException({
        message: 'A previous visit names a consultation of a different patient. Every selected visit must belong to the patient of this one.',
        code: PARENT_PATIENT_MISMATCH,
      });
    }
    visits.push(visit);
  }
  // Newest first by appointment date, then creation; selection order breaks a tie.
  const ordered = visits
    .map((visit, index) => ({ visit, index }))
    .sort(
      (a, b) =>
        timeOf(b.visit.appointmentDate) - timeOf(a.visit.appointmentDate) ||
        timeOf(b.visit.createdAt) - timeOf(a.visit.createdAt) ||
        a.index - b.index,
    )
    .map(({ visit }) => visit.id);
  return { parentConsultationId: ordered[0] ?? null, previousVisitRefs: ordered.slice(1) };
}
