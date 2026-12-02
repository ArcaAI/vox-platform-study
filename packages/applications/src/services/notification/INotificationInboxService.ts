import type { MessageEvent } from '@nestjs/common';
import type { Observable } from 'rxjs';
import type { NotificationCategory } from '@arcaai/domains';
import type { ClinicalCaller } from '../consultation/summary/clinician-attribution';
import type {
  NotificationInboxItemResponse,
  NotificationInboxPageResponse,
  NotificationInboxQueryRequest,
  NotificationReadAllResponse,
  NotificationUnreadCountResponse,
  ReadAllNotificationsRequest,
} from './dto';

/**
 * WHO is asking, and (machines only) for WHOM. The controller builds `caller` from the request —
 * CLS alone cannot tell an API key from a human — and passes `clinicianUserId` as the caller sent it
 * (query string or body). The service reads the owner from HERE only; the `clinicianUserId` field of a
 * request DTO exists for validation and OpenAPI and is ignored by the service.
 */
export interface InboxOwnerRequest {
  caller: ClinicalCaller;
  clinicianUserId?: string | null;
}

/** A notification the PLATFORM writes on a clinician's behalf (a producer, never a request). */
export interface SystemNotificationInput {
  tenantId: string;
  targetUserId: string;
  category: Exclude<NotificationCategory, 'GENERAL'>;
  /** Idempotency key, unique per `(tenantId, targetUserId)`. A re-delivered event writes nothing. */
  dedupeKey: string;
  /** FK-less, non-PHI pointer, e.g. `{ type: 'Consultation', id }`. */
  subject?: { type: string; id: string };
  /** Non-secret structured payload (ids only) → `metaData.data`. */
  data: Record<string, unknown>;
  /** Optional patient display name → the ENCRYPTED `messageContent.patient.displayName` only. */
  patientDisplayName?: string | null;
}

/** TASK-1188 G1 — amend a producer's OWN row, addressed by the key it was created with. */
export interface UpdateSystemNotificationDataInput {
  tenantId: string;
  targetUserId: string;
  dedupeKey: string;
  /** Shallow-merged into `metaData.data`. Non-secret, non-PHI, like `SystemNotificationInput.data`. */
  data: Record<string, unknown>;
}

export interface SupersedeNoteFailuresInput {
  tenantId: string;
  targetUserId: string;
  consultationId: string;
  encounterSeq: number;
  /** The NOTE_READY notification that superseded them → `metaData.supersededBy`. */
  supersededBy: string;
}

export interface INotificationInboxService {
  /** AC-1 — one page of the owner's inbox, newest first. */
  list(owner: InboxOwnerRequest, query: NotificationInboxQueryRequest): Promise<NotificationInboxPageResponse>;
  /** AC-2 — `{ unread }`. */
  unreadCount(owner: InboxOwnerRequest): Promise<NotificationUnreadCountResponse>;
  /** AC-3 — set one row's read flag; a foreign id is a 404; re-marking is a no-op 200. */
  markRead(owner: InboxOwnerRequest, id: string, read: boolean): Promise<NotificationInboxItemResponse>;
  /** AC-4 — `{ updated }`. */
  markAllRead(owner: InboxOwnerRequest, request: ReadAllNotificationsRequest): Promise<NotificationReadAllResponse>;
  /** AC-8 — `GET notifications/stream/:userId` (`me` for a bearer). Any other user → 404. */
  streamForUser(caller: ClinicalCaller, userIdParam: string): Observable<MessageEvent>;
  /** OD-3 — `GET notifications/stream`: every inbox frame of the working tenant. Service accounts only. */
  streamForTenant(caller: ClinicalCaller): Observable<MessageEvent>;
  /**
   * A producer's write, idempotent on `dedupeKey`. Runs in a CLS context whose tenant is
   * `input.tenantId` (the producer sets it; the sys-event is stamped from it). 404 when the target is
   * not a member of the tenant. In the SYSTEM tier (which has no departments) membership is an ENABLED
   * role assignment in SYSTEM (TASK-1188 G1: platform-admin alerts).
   */
  createSystem(input: SystemNotificationInput): Promise<{ id: string; created: boolean }>;
  /**
   * TASK-1188 G1 — merge `data` into the `metaData.data` of the row `createSystem` wrote under the same
   * `(tenantId, targetUserId, dedupeKey)`. `null` when there is none; `updated: false` when nothing changed.
   * Same CLS-tenant precondition as `createSystem`.
   */
  updateSystemData(input: UpdateSystemNotificationDataInput): Promise<{ id: string; updated: boolean } | null>;
  /** AC-6 — mark the owner's unread NOTE_FAILED rows of one encounter read, `metaData.supersededBy`. */
  supersedeNoteFailures(input: SupersedeNoteFailuresInput): Promise<number>;
}

export const INotificationInboxService = Symbol('INotificationInboxService');
