/**
 * `hope.notifications` — the clinician notification inbox (TASK-1104).
 *
 * Backed by `NotificationInboxController` (`apps/api/src/modules/notification/`):
 *
 * ```
 * GET   /api/v1/notifications                  -> list() / iterate()
 * GET   /api/v1/notifications/unread-count     -> unreadCount()
 * PATCH /api/v1/notifications/{id}             -> markRead()
 * POST  /api/v1/notifications/read-all         -> markAllRead()
 * GET   /api/v1/notifications/stream/{userId}  -> subscribe()        (SSE, one clinician)
 * GET   /api/v1/notifications/stream           -> subscribeTenant()  (SSE, service account, whole tenant)
 * ```
 *
 * Business plane, reachable by an API key and a service account. A service account has no clinician
 * identity, so every owner-scoped call MUST name `clinicianUserId` ({@link ClinicianRequiredError}
 * locally, before any request; the gateway's 400 `CLINICIAN_REQUIRED`). An API key acts for its bound
 * user; naming another is a 400 `CLINICIAN_NOT_ALLOWED`. The working tenant of a service account binds
 * at token exchange, so no `X-Tenant-Id` is ever sent.
 *
 * Notifications carry ids only: the inbox row's `title` is fixed text, `data` holds the consultation
 * and encounter ids, and `patient.displayName` is present only when the tenant's context schema
 * declares a `patientDisplay` marker and the client sent a value. SSE frames never carry a name.
 *
 * Streams are header-authenticated reads off `response.body` (never `EventSource`, never a ticket) and
 * have no replay: after a reconnect call {@link list} with `since` set to the last `createdAt` seen.
 */

import { ClinicianRequiredError } from '../core/errors';
import { subscribeToSse } from '../core/sse-subscription';
import type { StreamHandle, StreamHandlers, SubscribeOptions } from '../core/sse-subscription';
import type { Transport } from '../core/transport';
import { encodePathSegment } from '../core/url';

// TASK-1166 (D-2): AI_PROVIDER = the platform acted on one of the tenant's own AI endpoints.
export type NotificationCategory = 'GENERAL' | 'NOTE_READY' | 'NOTE_FAILED' | 'GATE_ABANDONED' | 'AI_PROVIDER';

/** What a note notification points at. Ids only, no PHI. */
export interface NotificationData {
  consultationId: string;
  encounterSeq: number;
  patientId: string;
  lifecycleVersion: number;
  processingReason: string;
  [key: string]: unknown;
}

export interface InboxNotification {
  id: string;
  category: NotificationCategory;
  type: string;
  title: string;
  read: boolean;
  readAt: string | null;
  createdAt: string;
  data: NotificationData;
  /** Present only when the tenant declared a `patientDisplay` marker and the client sent a name. */
  patient?: { displayName: string };
}

export interface InboxPage {
  data: InboxNotification[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface NotificationRequestOptions {
  signal?: AbortSignal;
  /** The clinician whose inbox this is. REQUIRED for a service account; an API key may name only its bound user. */
  clinicianUserId?: string;
}

export interface ListNotificationsOptions extends NotificationRequestOptions {
  read?: boolean;
  category?: NotificationCategory;
  consultationId?: string;
  /** ISO timestamp: only notifications created after it. */
  since?: string;
  cursor?: string;
  /** Page size, at most 100. */
  limit?: number;
}

export interface MarkNotificationReadOptions extends NotificationRequestOptions {
  /** `false` marks the row unread again. Default `true`. */
  read?: boolean;
}

export interface MarkAllNotificationsReadOptions extends NotificationRequestOptions {
  /** ISO timestamp: only notifications created before it. */
  before?: string;
  category?: NotificationCategory;
  consultationId?: string;
}

/**
 * One SSE frame. Ids and counters only. `unread` is the owner's count after the change. `expired`: the
 * retention sweep removed some of the owner's rows (no id — re-list).
 */
export interface NotificationStreamEvent {
  type: 'created' | 'read' | 'read_all' | 'expired';
  userId: string;
  id?: string;
  category?: NotificationCategory;
  consultationId?: string;
  /** `read` frames only: the row's new read flag (`false` = marked unread). Absent from older gateways. */
  read?: boolean;
  unread: number;
}

const INBOX_PATH = 'notifications';

export class NotificationsResource {
  constructor(
    private readonly transport: Transport,
    private readonly isServiceAccount: boolean,
  ) {}

  private requireClinician(clinicianUserId: string | undefined, surface: string): void {
    if (this.isServiceAccount && !clinicianUserId) throw new ClinicianRequiredError(surface);
  }

  /** `GET /notifications` — one page, newest first. */
  async list(options: ListNotificationsOptions = {}): Promise<InboxPage> {
    this.requireClinician(options.clinicianUserId, 'notifications.list');
    const { signal, clinicianUserId, read, category, consultationId, since, cursor, limit } = options;
    return this.transport.request<InboxPage>({
      path: INBOX_PATH,
      query: { clinicianUserId, read, category, consultationId, since, cursor, limit },
      signal,
    });
  }

  /** Every matching notification, newest first, fetching the next cursor page only when the consumer asks for it. */
  async *iterate(options: Omit<ListNotificationsOptions, 'cursor'> = {}): AsyncGenerator<InboxNotification, void, undefined> {
    let cursor: string | undefined;
    for (;;) {
      const page = await this.list({ ...options, cursor });
      for (const item of page.data) yield item;
      if (!page.hasMore || !page.nextCursor) return;
      cursor = page.nextCursor;
    }
  }

  /** `GET /notifications/unread-count`. */
  async unreadCount(options: NotificationRequestOptions = {}): Promise<number> {
    this.requireClinician(options.clinicianUserId, 'notifications.unreadCount');
    const result = await this.transport.request<{ unread: number }>({
      path: `${INBOX_PATH}/unread-count`,
      query: { clinicianUserId: options.clinicianUserId },
      signal: options.signal,
    });
    return result.unread;
  }

  /** `PATCH /notifications/{id}`. Idempotent. A foreign or unknown id is a 404. */
  async markRead(id: string, options: MarkNotificationReadOptions = {}): Promise<InboxNotification> {
    this.requireClinician(options.clinicianUserId, 'notifications.markRead');
    const body: { read: boolean; clinicianUserId?: string } = { read: options.read ?? true };
    if (options.clinicianUserId) body.clinicianUserId = options.clinicianUserId;
    return this.transport.request<InboxNotification>({
      method: 'PATCH',
      path: `${INBOX_PATH}/${encodePathSegment(id)}`,
      body,
      signal: options.signal,
    });
  }

  /** `POST /notifications/read-all` -> how many rows changed. */
  async markAllRead(options: MarkAllNotificationsReadOptions = {}): Promise<number> {
    this.requireClinician(options.clinicianUserId, 'notifications.markAllRead');
    const { signal, clinicianUserId, before, category, consultationId } = options;
    const body: Record<string, string> = {};
    if (before) body.before = before;
    if (category) body.category = category;
    if (consultationId) body.consultationId = consultationId;
    if (clinicianUserId) body.clinicianUserId = clinicianUserId;
    const result = await this.transport.request<{ updated: number }>({ method: 'POST', path: `${INBOX_PATH}/read-all`, body, signal });
    return result.updated;
  }

  /**
   * `GET /notifications/stream/{userId}` — live frames for ONE clinician. `userId` defaults to `me`
   * (a bearer JWT only). `onError` is required: a 403/404 must not vanish.
   */
  subscribe(handlers: StreamHandlers<NotificationStreamEvent>, options?: SubscribeOptions): StreamHandle;
  subscribe(userId: string, handlers: StreamHandlers<NotificationStreamEvent>, options?: SubscribeOptions): StreamHandle;
  subscribe(
    first: string | StreamHandlers<NotificationStreamEvent>,
    second?: StreamHandlers<NotificationStreamEvent> | SubscribeOptions,
    third?: SubscribeOptions,
  ): StreamHandle {
    const userId = typeof first === 'string' ? first : 'me';
    const handlers = (typeof first === 'string' ? second : first) as StreamHandlers<NotificationStreamEvent>;
    const options = (typeof first === 'string' ? third : second) as SubscribeOptions | undefined;
    return this.open(`${INBOX_PATH}/stream/${encodePathSegment(userId)}`, handlers, options);
  }

  /**
   * `GET /notifications/stream` — every notification of the working tenant. Service account only
   * (the gateway answers 403 to a JWT or an API key). Ids only on the wire (TASK-1104 OD-3).
   */
  subscribeTenant(handlers: StreamHandlers<NotificationStreamEvent>, options?: SubscribeOptions): StreamHandle {
    return this.open(`${INBOX_PATH}/stream`, handlers, options);
  }

  private open(path: string, handlers: StreamHandlers<NotificationStreamEvent>, options: SubscribeOptions = {}): StreamHandle {
    return subscribeToSse(
      this.transport,
      {
        path,
        dispatch: (payload) => {
          if (typeof payload !== 'object' || payload === null) return;
          handlers.onEvent(payload as NotificationStreamEvent);
        },
      },
      handlers,
      options,
    );
  }
}
