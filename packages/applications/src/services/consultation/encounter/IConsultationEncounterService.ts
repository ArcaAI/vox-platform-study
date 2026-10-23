import type { ConsultationEncounterEntity, ConsultationEntity } from '@arcaai/domains';
import type { EncounterResponse } from '../consultation/dto/encounter.response';
import type { ConsultationLifecycleView } from './lifecycle-view';

/** The encounter a new visit starts with. */
export interface EncounterStart {
  visitType: string;
  externalRef: string | null;
}

/** The encounter a recording start began from a staged one. `appended` = a NEXT encounter (not the first). */
export interface StartedStagedEncounter {
  consultation: ConsultationEntity;
  encounter: ConsultationEncounterEntity;
  appended: boolean;
}

/**
 * The encounters (visits) of a consultation episode. Owns the writes that create or append an
 * encounter — each one atomic with the consultation write it belongs to — and the episode facts a
 * consultation response carries.
 */
export abstract class IConsultationEncounterService {
  /**
   * The consultation of this tenant whose encounter carries `externalRef` for the same patient and
   * clinician (`own`) — an encounter row, or (TASK-1094) a consultation whose first encounter is
   * still staged and carries it on its own `externalRef` — and whether the ref already belongs to a
   * DIFFERENT patient (`conflict`).
   */
  abstract matchExternalRef(
    tenantId: string,
    externalRef: string,
    owner: { patientId: string; doctorId: string },
  ): Promise<{ own: { consultationId: string } | null; conflict: boolean }>;

  /**
   * Insert a new consultation with its encounter 1 STAGED (TASK-1094, owner OD-4): no encounter row
   * is written until the first recording start (`startStagedEncounter`).
   */
  abstract createConsultation(
    consultation: ConsultationEntity,
    first: EncounterStart,
  ): Promise<{ consultation: ConsultationEntity; encounter: null }>;

  /**
   * TASK-1094 — begin the encounter `open` staged (first or next), clearing the marker in the same
   * versioned write. `null` when nothing is staged.
   */
  abstract startStagedEncounter(consultation: ConsultationEntity, actor: string): Promise<StartedStagedEncounter | null>;

  /**
   * Start the next encounter of an existing consultation: from OPEN / STOPPED only (409
   * `ENCOUNTER_CAPTURE_ACTIVE` while RECORDING / PAUSED, 409 `CONSULTATION_APPROVED` when
   * APPROVED). Ends the current encounter, bumps `currentEncounterSeq`, leaves the consultation
   * OPEN — CAS-guarded on the version the consultation was read at, in one transaction.
   */
  abstract appendEncounter(
    consultation: ConsultationEntity,
    next: EncounterStart & { actor: string },
  ): Promise<{ consultation: ConsultationEntity; encounter: ConsultationEncounterEntity }>;

  /** The consultation's current (open) encounter, or `null`. */
  abstract currentEncounter(consultation: ConsultationEntity): Promise<ConsultationEncounterEntity | null>;

  /**
   * TASK-1094 — true when the tenant's auto-close policy would already have closed this non-closed
   * consultation (the sweep has simply not run yet). `false` when the policy does not resolve.
   */
  abstract isPastAutoClose(consultation: ConsultationEntity, now?: Date): boolean;

  /** Every encounter of a consultation of the caller's tenant (404 otherwise), in order. */
  abstract listForConsultation(consultationId: string): Promise<EncounterResponse[]>;

  /** The episode facts a single-consultation response carries (encounters, approval, auto-close, reopen policy). */
  abstract lifecycleView(consultation: ConsultationEntity): Promise<ConsultationLifecycleView>;

  /**
   * The same facts for a page of consultations, keyed by consultation id: one encounter read and
   * one approval read for the whole page, the tenant settings resolved once per distinct tenant.
   */
  abstract lifecycleViews(consultations: ConsultationEntity[]): Promise<Map<string, ConsultationLifecycleView>>;
}

export const IConsultationEncounterServiceToken = Symbol('IConsultationEncounterService');
