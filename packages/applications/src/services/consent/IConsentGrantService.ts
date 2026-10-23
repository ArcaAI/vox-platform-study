import {
  CreateConsentGrantRequest,
  ListConsentGrantsQuery,
  PaginatedConsentGrantResponse,
  RevokeConsentGrantRequest,
  ConsentGrantResponse,
} from './dto';
import { IBaseService } from '../../interfaces';

export interface IConsentGrantService extends IBaseService {
  create(request: CreateConsentGrantRequest): Promise<ConsentGrantResponse>;
  revoke(id: string, request: RevokeConsentGrantRequest): Promise<ConsentGrantResponse>;
  /** Tenant-scoped consent register — paginated, optional patient/purpose/lifecycle filters. */
  list(query: ListConsentGrantsQuery): Promise<PaginatedConsentGrantResponse>;
  /**
   * Grant every purpose for a patient, attributed to the CLS request user —
   * the consent a doctor gives by opening a consultation (owner directive,
   * 2026-08-25). Idempotent; returns only the rows it actually created.
   */
  ensureConsultationConsent(externalPatientId: string): Promise<ConsentGrantResponse[]>;
  /**
   * TASK-1094 (owner) — the consent of ONE encounter, recorded at the Start that begins it: every
   * purpose without an active grant is granted (as `ensureConsultationConsent`), and a
   * `CONSENT_GIVEN` WORM row bound to the consultation and encounter is written ALWAYS, so each
   * encounter carries its own consent record even for a patient whose grants were already active.
   * Fail-closed.
   */
  recordEncounterConsent(externalPatientId: string, encounter: { consultationId: string; encounterSeq: number }): Promise<void>;
}
export const IConsentGrantService = Symbol('IConsentGrantService');
