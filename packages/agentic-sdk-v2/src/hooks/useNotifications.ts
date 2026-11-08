/**
 * @arcaai/vox - useNotifications Hook (TASK-1104)
 *
 * The signed-in clinician's notification inbox: the newest page, the unread badge, and live updates
 * over the per-user SSE (`GET /notifications/stream/:userId`, single-use ticket scope
 * `user_notifications:<userId>`), plus mark-read and read-all.
 *
 * ## Live updates, no replay
 *
 * Frames carry ids and the owner's `unread` count only. The badge always takes `unread` from the
 * frame; `created`, `read_all` and `expired` reload the first page, `read` sets the row's flag in
 * place (the frame's `read`; `false` = marked unread). The stream has no replay buffer, so a
 * RECONNECT (an `open` after an `error`) reloads the first page; the very first `open` does not,
 * because the mount load already ran.
 *
 * ## `userId` is required
 *
 * The ticket scope is built from it, and the server route's `me` alias works with a bearer only, so a
 * ticket cannot be minted for `me`. With no `userId` the hook loads nothing and opens no stream.
 *
 * Pagination appends with the server cursor; `refresh()` and live reloads replace the loaded list
 * with the first page.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApiOperation } from './useApiOperation';
import { SSEClient, type SSEApiClient } from '../core/SSEClient';
import { NOTIFICATION_ENDPOINTS, userNotificationsScopeFor } from '../core/constants';

// TASK-1166 (D-2): AI_PROVIDER = the platform acted on one of the tenant's own AI endpoints.
export type NotificationCategory = 'GENERAL' | 'NOTE_READY' | 'NOTE_FAILED' | 'GATE_ABANDONED' | 'AI_PROVIDER';

export interface InboxNotification {
  id: string;
  category: NotificationCategory;
  type: string;
  title: string;
  read: boolean;
  readAt: string | null;
  createdAt: string;
  data: {
    consultationId: string;
    encounterSeq: number;
    patientId: string;
    lifecycleVersion: number;
    processingReason: string;
    [key: string]: unknown;
  };
  /** Present only when the tenant declared a `patientDisplay` marker and the client sent a name. */
  patient?: { displayName: string };
}

/** One SSE frame. Ids and counters only. `expired`: the retention sweep removed some of the owner's rows. */
export interface NotificationStreamFrame {
  type: 'created' | 'read' | 'read_all' | 'expired';
  userId: string;
  id?: string;
  category?: NotificationCategory;
  consultationId?: string;
  /** `read` frames only: the row's new read flag (`false` = marked unread). Absent from older gateways. */
  read?: boolean;
  unread: number;
}

interface InboxPage {
  data: InboxNotification[];
  nextCursor: string | null;
  hasMore: boolean;
}

export type NotificationsStreamStatus = 'idle' | 'connecting' | 'open' | 'error';

export interface UseNotificationsOptions {
  /** The signed-in user's id. Required for the stream's ticket scope. */
  userId?: string;
  /** Narrow the list (not the badge, which always counts every unread row). */
  read?: boolean;
  category?: NotificationCategory;
  consultationId?: string;
  /** Page size, at most 100. */
  limit?: number;
  /** Open the per-user stream. Default `true`. */
  live?: boolean;
}

export interface MarkAllNotificationsReadInput {
  before?: string;
  category?: NotificationCategory;
  consultationId?: string;
}

export interface UseNotificationsReturn {
  items: InboxNotification[];
  /** Unread count across the whole inbox (the badge). */
  unread: number;
  hasMore: boolean;
  isLoading: boolean;
  error: Error | null;
  streamStatus: NotificationsStreamStatus;
  /** Reload the first page and the badge. Never rejects. */
  refresh: () => Promise<void>;
  /** Append the next page. No-op when there is none. Never rejects. */
  loadMore: () => Promise<void>;
  /** Mark one row read (or unread with `false`). Optimistic; rolls back and rejects on failure. */
  markRead: (id: string, read?: boolean) => Promise<void>;
  /** Mark rows read (all, or narrowed by the filters). Resolves with how many rows changed. */
  markAllRead: (filters?: MarkAllNotificationsReadInput) => Promise<number>;
}

function listUrl(options: UseNotificationsOptions, cursor?: string): string {
  const params = new URLSearchParams();
  if (options.read !== undefined) params.set('read', String(options.read));
  if (options.category) params.set('category', options.category);
  if (options.consultationId) params.set('consultationId', options.consultationId);
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  if (cursor) params.set('cursor', cursor);
  const qs = params.toString();
  return qs ? `${NOTIFICATION_ENDPOINTS.LIST}?${qs}` : NOTIFICATION_ENDPOINTS.LIST;
}

function isFrame(value: unknown): value is NotificationStreamFrame {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as { type?: unknown; unread?: unknown };
  return (v.type === 'created' || v.type === 'read' || v.type === 'read_all' || v.type === 'expired') && typeof v.unread === 'number';
}

export function useNotifications(options: UseNotificationsOptions = {}): UseNotificationsReturn {
  const { userId, read, category, consultationId, limit, live = true } = options;
  const { apiClient, logger, execute, isLoading, error } = useApiOperation('useNotifications');

  const [items, setItems] = useState<InboxNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [streamStatus, setStreamStatus] = useState<NotificationsStreamStatus>('idle');

  const cursorRef = useRef<string | null>(null);
  const loadSeq = useRef(0);
  const sseRef = useRef<SSEClient | null>(null);

  const queryOptions = { read, category, consultationId, limit };
  const queryKey = JSON.stringify(queryOptions);

  const refresh = useCallback(async (): Promise<void> => {
    if (!userId) return;
    const seq = ++loadSeq.current;
    try {
      await execute<void>(
        'listNotifications',
        async (client) => {
          const [page, count] = await Promise.all([
            client.get<InboxPage>(listUrl(JSON.parse(queryKey) as UseNotificationsOptions), {}),
            client.get<{ unread: number }>(NOTIFICATION_ENDPOINTS.UNREAD_COUNT, {}),
          ]);
          if (seq !== loadSeq.current) return;
          cursorRef.current = page.nextCursor;
          setItems(page.data);
          setHasMore(page.hasMore);
          setUnread(count.unread);
        },
        false,
      );
    } catch {
      // `execute` recorded the reason on `error`.
    }
  }, [execute, userId, queryKey]);

  const loadMore = useCallback(async (): Promise<void> => {
    const cursor = cursorRef.current;
    if (!userId || !cursor) return;
    try {
      await execute<void>(
        'loadMoreNotifications',
        async (client) => {
          const page = await client.get<InboxPage>(listUrl(JSON.parse(queryKey) as UseNotificationsOptions, cursor), {});
          cursorRef.current = page.nextCursor;
          setItems((previous) => [...previous, ...page.data.filter((n) => !previous.some((p) => p.id === n.id))]);
          setHasMore(page.hasMore);
        },
        false,
      );
    } catch {
      // recorded on `error`
    }
  }, [execute, userId, queryKey]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Live updates. Torn down and rebuilt when the user changes; closed on unmount.
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    if (!live || !userId || !apiClient) {
      setStreamStatus('idle');
      return undefined;
    }
    const sse = new SSEClient(userNotificationsScopeFor(userId), apiClient as unknown as SSEApiClient, logger);
    sseRef.current = sse;
    let opened = false;
    let dropped = false;
    setStreamStatus('connecting');

    sse.onOpen(() => {
      setStreamStatus('open');
      // No replay: anything missed while the connection was down is picked up by a reload.
      if (opened && dropped) void refreshRef.current();
      opened = true;
      dropped = false;
    });

    sse.onMessage((data: string) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      if (!isFrame(parsed)) return;
      setUnread(parsed.unread);
      if (parsed.type === 'read' && parsed.id) {
        const id = parsed.id;
        // An older gateway sends no flag; it only ever announced mark-read.
        const read = parsed.read !== false;
        setItems((previous) => previous.map((n) => (n.id === id ? { ...n, read, readAt: read ? (n.readAt ?? new Date().toISOString()) : null } : n)));
      } else if (parsed.type === 'created' || parsed.type === 'read_all' || parsed.type === 'expired') {
        void refreshRef.current();
      }
    });

    sse.onError(() => {
      dropped = true;
      setStreamStatus('error');
    });

    sse.connect(`${apiClient.getStreamBaseUrl()}${NOTIFICATION_ENDPOINTS.STREAM(userId)}`, { autoReconnect: true });

    return () => {
      sse.disconnect();
      if (sseRef.current === sse) sseRef.current = null;
    };
  }, [apiClient, logger, userId, live]);

  const markRead = useCallback(
    async (id: string, nextRead = true): Promise<void> => {
      const before = items.find((n) => n.id === id);
      const changes = before !== undefined && before.read !== nextRead;
      const patchRow = (row: InboxNotification): InboxNotification => ({
        ...row,
        read: nextRead,
        readAt: nextRead ? (row.readAt ?? new Date().toISOString()) : null,
      });
      setItems((previous) => previous.map((n) => (n.id === id ? patchRow(n) : n)));
      if (changes) setUnread((u) => Math.max(0, u + (nextRead ? -1 : 1)));
      try {
        await execute<void>(
          'markNotificationRead',
          async (client) => {
            await client.patch<InboxNotification>(NOTIFICATION_ENDPOINTS.ITEM(id), { read: nextRead });
          },
          false,
        );
      } catch (err) {
        if (before) setItems((previous) => previous.map((n) => (n.id === id ? before : n)));
        if (changes) setUnread((u) => Math.max(0, u + (nextRead ? 1 : -1)));
        throw err;
      }
    },
    [execute, items],
  );

  const markAllRead = useCallback(
    async (filters: MarkAllNotificationsReadInput = {}): Promise<number> => {
      const result = await execute<{ updated: number }>(
        'markAllNotificationsRead',
        (client) => client.post<{ updated: number }>(NOTIFICATION_ENDPOINTS.READ_ALL, filters),
        false,
      );
      const narrowed = filters.before !== undefined || filters.category !== undefined || filters.consultationId !== undefined;
      if (narrowed) {
        await refresh();
      } else {
        setItems((previous) => previous.map((n) => (n.read ? n : { ...n, read: true, readAt: n.readAt ?? new Date().toISOString() })));
        setUnread(0);
      }
      return result.updated;
    },
    [execute, refresh],
  );

  return { items, unread, hasMore, isLoading, error, streamStatus, refresh, loadMore, markRead, markAllRead };
}
