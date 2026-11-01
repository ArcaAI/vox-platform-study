import type { ClinicalCaller } from '../summary/clinician-attribution';
import type { ExternalSyncResponse, SetExternalSyncRequest } from './dto';

export const IExternalSyncService = Symbol('IExternalSyncService');

/** TASK-1103 (AC-6, OD-5 a) — the EMR-sync status of a note version. */
export interface IExternalSyncService {
  /**
   * Record `request.status` for `request.target` on version `versionNumber` of the note
   * `contextItemId` of consultation `consultationId`. Idempotent per (version, target): a repeat
   * replaces the status (last write wins; not OCC-guarded). 404 when the item is not a note of THIS
   * consultation in the caller's tenant, or the version does not exist; 400 for a bad version number.
   * The caller's WRITE gate on the consultation (`verifyConsultationOwnership`) is the controller's.
   */
  setExternalSync(
    consultationId: string,
    contextItemId: string,
    versionNumber: number,
    request: SetExternalSyncRequest,
    options?: { caller?: ClinicalCaller },
  ): Promise<ExternalSyncResponse>;
}
