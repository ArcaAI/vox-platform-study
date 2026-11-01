/**
 * TASK-1104 L4 — `useNotifications`: list + unread badge + live updates over the per-user SSE,
 * mark read / read-all, cleanup on unmount.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { useNotifications } from '../useNotifications';
import { NOTIFICATION_ENDPOINTS, userNotificationsScopeFor } from '../../core/constants';

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();

/* eslint-disable @typescript-eslint/no-explicit-any -- doubles model only the consumed surface */
let sseInstance: any;
let sseCtor: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>;
let sseHandlers: { message?: (d: string) => void; open?: () => void; error?: (e: Event) => void };

vi.mock('../../core/SSEClient', () => {
  const Mock = function (this: any, ...args: unknown[]) {
    sseCtor(...args);
    Object.assign(this, sseInstance);
    return this;
  } as any;
  Mock.prototype = {};
  return { SSEClient: Mock };
});

const apiClient = { get, post, patch, getStreamBaseUrl: () => 'http://gw/api/v1' };
const apiOperation = {
  apiClient,
  logger: undefined,
  execute: async <T>(_n: string, fn: (c: unknown) => Promise<T>) => fn(apiClient),
  isLoading: false,
  error: null,
};
vi.mock('../useApiOperation', () => ({ useApiOperation: () => apiOperation }));

const ITEM = (id: string, read = false) => ({
  id,
  category: 'NOTE_READY',
  type: 'NOTE_READY',
  title: 'Note ready',
  read,
  readAt: read ? 't' : null,
  createdAt: '2026-11-01T00:00:00Z',
  data: { consultationId: 'c1', encounterSeq: 1, patientId: 'p1', lifecycleVersion: 1, processingReason: 'FIRST_FINAL' },
});

const frame = (o: unknown) => act(() => sseHandlers.message?.(JSON.stringify(o)));

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  patch.mockReset();
  sseCtor = vi.fn<(...args: unknown[]) => void>();
  sseHandlers = {};
  sseInstance = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    onMessage: vi.fn((cb) => (sseHandlers.message = cb)),
    onOpen: vi.fn((cb) => (sseHandlers.open = cb)),
    onError: vi.fn((cb) => (sseHandlers.error = cb)),
  };
  get.mockImplementation(async (url: string) =>
    url.startsWith('/notifications/unread-count') ? { unread: 2 } : { data: [ITEM('n1'), ITEM('n2')], nextCursor: 'c2', hasMore: true },
  );
});

describe('useNotifications', () => {
  it('loads the first page and the unread badge', async () => {
    const { result } = renderHook(() => useNotifications({ userId: 'u1', limit: 2 }));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    expect(result.current.unread).toBe(2);
    expect(result.current.hasMore).toBe(true);
    expect(get).toHaveBeenCalledWith(`${NOTIFICATION_ENDPOINTS.LIST}?limit=2`, expect.anything());
    expect(get).toHaveBeenCalledWith(NOTIFICATION_ENDPOINTS.UNREAD_COUNT, expect.anything());
  });

  it('opens the per-user stream with the user_notifications ticket scope', async () => {
    renderHook(() => useNotifications({ userId: 'u1' }));
    await waitFor(() => expect(sseInstance.connect).toHaveBeenCalled());
    expect(sseCtor.mock.calls[0]![0]).toBe(userNotificationsScopeFor('u1'));
    expect(userNotificationsScopeFor('u1')).toBe('user_notifications:u1');
    expect(sseInstance.connect).toHaveBeenCalledWith(`http://gw/api/v1${NOTIFICATION_ENDPOINTS.STREAM('u1')}`, { autoReconnect: true });
  });

  it('live=false opens no stream', async () => {
    const { result } = renderHook(() => useNotifications({ userId: 'u1', live: false }));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    expect(sseInstance.connect).not.toHaveBeenCalled();
  });

  it('a created frame updates the badge from the frame and reloads the first page', async () => {
    const { result } = renderHook(() => useNotifications({ userId: 'u1' }));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    get.mockImplementation(async (url: string) =>
      url.startsWith('/notifications/unread-count')
        ? { unread: 3 }
        : { data: [ITEM('n3'), ITEM('n1'), ITEM('n2')], nextCursor: null, hasMore: false },
    );
    frame({ type: 'created', userId: 'u1', id: 'n3', unread: 3 });
    expect(result.current.unread).toBe(3);
    await waitFor(() => expect(result.current.items.map((i) => i.id)).toEqual(['n3', 'n1', 'n2']));
  });

  it('a read frame flips the row locally and takes the frame unread count', async () => {
    const { result } = renderHook(() => useNotifications({ userId: 'u1' }));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    const calls = get.mock.calls.length;
    frame({ type: 'read', userId: 'u1', id: 'n1', unread: 1 });
    expect(result.current.items.find((i) => i.id === 'n1')?.read).toBe(true);
    expect(result.current.unread).toBe(1);
    expect(get.mock.calls.length).toBe(calls);
  });

  it('a read frame with read:false (mark unread elsewhere) flips the row back to unread', async () => {
    get.mockImplementation(async (url: string) =>
      url.startsWith('/notifications/unread-count')
        ? { unread: 0 }
        : { data: [ITEM('n1', true), ITEM('n2', true)], nextCursor: null, hasMore: false },
    );
    const { result } = renderHook(() => useNotifications({ userId: 'u1' }));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    frame({ type: 'read', userId: 'u1', id: 'n1', read: false, unread: 1 });
    const row = result.current.items.find((i) => i.id === 'n1');
    expect(row?.read).toBe(false);
    expect(row?.readAt).toBeNull();
    expect(result.current.unread).toBe(1);
  });

  it('a read frame with read:true marks the row read', async () => {
    const { result } = renderHook(() => useNotifications({ userId: 'u1' }));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    frame({ type: 'read', userId: 'u1', id: 'n2', read: true, unread: 1 });
    expect(result.current.items.find((i) => i.id === 'n2')?.read).toBe(true);
  });

  it('a read_all frame zeroes the badge and reloads', async () => {
    const { result } = renderHook(() => useNotifications({ userId: 'u1' }));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    get.mockImplementation(async (url: string) =>
      url.startsWith('/notifications/unread-count')
        ? { unread: 0 }
        : { data: [ITEM('n1', true), ITEM('n2', true)], nextCursor: null, hasMore: false },
    );
    frame({ type: 'read_all', userId: 'u1', unread: 0 });
    await waitFor(() => expect(result.current.items.every((i) => i.read)).toBe(true));
    expect(result.current.unread).toBe(0);
  });

  it('an expired frame (retention swept rows) takes the frame unread count and reloads', async () => {
    const { result } = renderHook(() => useNotifications({ userId: 'u1' }));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    get.mockImplementation(async (url: string) =>
      url.startsWith('/notifications/unread-count') ? { unread: 1 } : { data: [ITEM('n2')], nextCursor: null, hasMore: false },
    );
    frame({ type: 'expired', userId: 'u1', unread: 1 });
    expect(result.current.unread).toBe(1);
    await waitFor(() => expect(result.current.items.map((i) => i.id)).toEqual(['n2']));
  });

  it('ignores a malformed frame', async () => {
    const { result } = renderHook(() => useNotifications({ userId: 'u1' }));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    act(() => sseHandlers.message?.('not json'));
    expect(result.current.unread).toBe(2);
  });

  it('reloads after a reconnect (no replay on the stream) but not on the first open', async () => {
    const { result } = renderHook(() => useNotifications({ userId: 'u1' }));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    const calls = get.mock.calls.length;
    act(() => sseHandlers.open?.());
    expect(get.mock.calls.length).toBe(calls);
    act(() => sseHandlers.error?.(new Event('error')));
    act(() => sseHandlers.open?.());
    await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(calls));
  });

  it('loadMore appends the next page with the cursor', async () => {
    const { result } = renderHook(() => useNotifications({ userId: 'u1', limit: 2 }));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    get.mockImplementation(async () => ({ data: [ITEM('n3')], nextCursor: null, hasMore: false }));
    await act(async () => result.current.loadMore());
    expect(get).toHaveBeenLastCalledWith(`${NOTIFICATION_ENDPOINTS.LIST}?limit=2&cursor=c2`, expect.anything());
    expect(result.current.items.map((i) => i.id)).toEqual(['n1', 'n2', 'n3']);
    expect(result.current.hasMore).toBe(false);
  });

  it('markRead PATCHes the row, flips it optimistically and lowers the badge', async () => {
    patch.mockResolvedValue(ITEM('n1', true));
    const { result } = renderHook(() => useNotifications({ userId: 'u1' }));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    await act(async () => result.current.markRead('n1'));
    expect(patch).toHaveBeenCalledWith(NOTIFICATION_ENDPOINTS.ITEM('n1'), { read: true });
    expect(result.current.items.find((i) => i.id === 'n1')?.read).toBe(true);
    expect(result.current.unread).toBe(1);
  });

  it('markRead rolls back and rethrows when the PATCH fails', async () => {
    patch.mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useNotifications({ userId: 'u1' }));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    await act(async () => {
      await expect(result.current.markRead('n1')).rejects.toThrow('boom');
    });
    expect(result.current.items.find((i) => i.id === 'n1')?.read).toBe(false);
    expect(result.current.unread).toBe(2);
  });

  it('markAllRead POSTs read-all and zeroes the badge', async () => {
    post.mockResolvedValue({ updated: 2 });
    const { result } = renderHook(() => useNotifications({ userId: 'u1' }));
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    await act(async () => {
      expect(await result.current.markAllRead()).toBe(2);
    });
    expect(post).toHaveBeenCalledWith(NOTIFICATION_ENDPOINTS.READ_ALL, {});
    expect(result.current.items.every((i) => i.read)).toBe(true);
    expect(result.current.unread).toBe(0);
  });

  it('disconnects the stream on unmount', async () => {
    const { unmount } = renderHook(() => useNotifications({ userId: 'u1' }));
    await waitFor(() => expect(sseInstance.connect).toHaveBeenCalled());
    unmount();
    expect(sseInstance.disconnect).toHaveBeenCalled();
  });
});
