/**
 * BUG-069 — the previous-visit history of ONE pre-summary generation, shared by the synchronous
 * path (`SummaryService.generatePreSummary`, the warm start) and the async job
 * (`PreSummaryProcessor`, what the SDK's `POST …/summary/pre-summary/async` runs).
 *
 * The integrator controls which visits feed a call with `previousConsultationIds`:
 * absent ⇒ the visits named at open (parent chain + `previousVisitRefs`); `[]` ⇒ none; a list ⇒
 * exactly those, under the guards `open` applies (tenant / soft delete 404, other patient 400,
 * at most {@link PREVIOUS_VISIT_SELECTION_MAX}, never the consultation itself 400).
 */
import { BadRequestException } from '@nestjs/common';

import { resolveRevisitHistory, type RevisitHistory, type SameDayPrequelOptions, type SameDayPrequelReaders, type SameDayPrequelSubject } from '../harness/same-day-prequel';
import { withPreviousVisitRefs } from '../consultation/previous-visit-refs';
import { resolvePreviousVisitSelection } from '../consultation/previous-visit-selection';

export interface PreSummaryHistory {
  history: RevisitHistory;
  /** Whether the generation names any previous visit (the parent, or the caller's list). */
  namesPreviousVisit: boolean;
}

interface Subject extends SameDayPrequelSubject {
  id: string;
  patientId?: string | null;
}

export async function resolvePreSummaryHistory(
  readers: SameDayPrequelReaders & { consultationRepository: { findById(id: string): Promise<unknown> } },
  tenantId: string,
  consultation: Subject,
  request: { previousConsultationIds?: readonly string[] | null },
  options: SameDayPrequelOptions,
): Promise<PreSummaryHistory> {
  const requested = request.previousConsultationIds;
  if (requested === undefined || requested === null) {
    return { history: await resolveRevisitHistory(readers, consultation, options), namesPreviousVisit: Boolean(consultation.parentConsultationId) };
  }

  const baseMetadata = withPreviousVisitRefs(consultation.metadata, []);
  let subject: SameDayPrequelSubject;
  if (requested.length === 0) {
    subject = { ...pick(consultation), parentConsultationId: null, metadata: baseMetadata };
  } else {
    if (requested.includes(consultation.id)) {
      throw new BadRequestException({ message: 'A pre-summary cannot name its own consultation as a previous visit.', code: 'PREVIOUS_VISIT_SELF' });
    }
    const selection = await resolvePreviousVisitSelection(readers.consultationRepository as never, tenantId, consultation.patientId ?? '', {
      previousConsultationIds: requested,
    });
    subject = {
      ...pick(consultation),
      parentConsultationId: selection.parentConsultationId,
      metadata: withPreviousVisitRefs(consultation.metadata, selection.previousVisitRefs),
    };
  }
  return { history: await resolveRevisitHistory(readers, subject, options), namesPreviousVisit: Boolean(subject.parentConsultationId) };
}

/** The plain fields the history walk reads (an entity's getters do not survive a spread). */
function pick(c: SameDayPrequelSubject): SameDayPrequelSubject {
  return {
    id: c.id,
    tenantId: c.tenantId,
    patientId: c.patientId,
    appointmentDate: c.appointmentDate,
    status: c.status,
    createdAt: c.createdAt,
    currentEncounterSeq: c.currentEncounterSeq,
  };
}
