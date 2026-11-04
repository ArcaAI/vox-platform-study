'use client';

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { GatewayError } from '@/shared/api';
import { LIVE_EVENTS_PATH, getLiveList, liveEventsScope, liveListKey, liveRefusalOf, parseLiveFrame, type LiveRefusal } from './live-api';
import { initialLiveState, liveReducer, type LiveState } from './live-model';
import { openTicketedStream, type StreamConnection } from './live-stream';

/** Every re-read writes an audit row, so a busy tenant's new sessions share reads. */
const REREAD_MIN_INTERVAL_MS = 3_000;

export interface LiveConnection extends StreamConnection {
  /** When the data on screen was last known to be current; null while connected. */
  staleSince: number | null;
}

export interface UseLiveMonitorResult extends LiveState {
  isLoading: boolean;
  /** Why the first read failed, when it was not a refusal. */
  error: unknown;
  /** A later read failed: the rows may be missing changes until one succeeds. */
  readError: unknown;
  refusal: LiveRefusal | null;
  connection: LiveConnection;
  pause: () => void;
  resume: () => void;
  /** Reconnects a lost stream, or repeats a failed first read. */
  tryAgain: () => void;
}

const CONNECTING: LiveConnection = { status: 'connecting', attempt: 0, staleSince: null };

function retryable(failureCount: number, error: unknown): boolean {
  if (error instanceof GatewayError && error.status < 500) return false;
  return failureCount < 2;
}

/**
 * The working tenant's active sessions, kept current by its change stream: read the list, follow on
 * from the list's `seq`. There is no polling. `focusId` follows one consultation, for the running
 * session view: the stream is the tenant's, because the per-consultation one needs a write scope.
 */
export function useLiveMonitor({ tenantId, enabled = true, focusId = null }: { tenantId: string | null; enabled?: boolean; focusId?: string | null }): UseLiveMonitorResult {
  const [state, dispatch] = useReducer(liveReducer, focusId, initialLiveState);
  const [connection, setConnection] = useState<LiveConnection>(CONNECTING);
  const [epoch, setEpoch] = useState(0);
  // Another tenant's stream has its own `seq`, so nothing carries over.
  const [trackedTenant, setTrackedTenant] = useState(tenantId);
  if (tenantId !== trackedTenant) {
    setTrackedTenant(tenantId);
    dispatch({ type: 'reset' });
    setConnection(CONNECTING);
  }
  const active = enabled && !!tenantId;

  const list = useQuery({
    queryKey: liveListKey(tenantId),
    queryFn: getLiveList,
    enabled: active,
    // Each read is audited, and a list older than the stream's buffer is useless: read once per
    // mount and when the stream says so, never on focus or on a timer.
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: retryable,
  });
  const { refetch } = list;

  useEffect(() => {
    if (list.data) dispatch({ type: 'list', list: list.data });
  }, [list.data, list.dataUpdatedAt]);

  useEffect(() => {
    if (list.errorUpdatedAt > 0) dispatch({ type: 'read-failed' });
  }, [list.errorUpdatedAt]);

  const refusal = liveRefusalOf(list.error);
  const { joined, readWanted, reading, paused, seq } = state;

  const lastReadAt = useRef(0);
  useEffect(() => {
    if (!active || !joined || !readWanted || reading || paused || refusal) return undefined;
    const timer = setTimeout(
      () => {
        lastReadAt.current = Date.now();
        dispatch({ type: 'read-started' });
        void refetch();
      },
      Math.max(0, lastReadAt.current + REREAD_MIN_INTERVAL_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [active, joined, readWanted, reading, paused, refusal, refetch]);

  const seqRef = useRef(seq);
  useEffect(() => {
    seqRef.current = seq;
  }, [seq]);
  const readAt = list.dataUpdatedAt;
  const readAtRef = useRef(readAt);
  useEffect(() => {
    readAtRef.current = readAt;
  }, [readAt]);

  useEffect(() => {
    if (!active || !joined || !tenantId) return undefined;
    const stream = openTicketedStream({
      path: LIVE_EVENTS_PATH,
      scope: liveEventsScope(tenantId),
      query: () => ({ since: seqRef.current }),
      onMessage: (data) => {
        const frame = parseLiveFrame(data);
        if (frame) dispatch({ type: 'frame', frame });
      },
      onConnection: (next) =>
        setConnection((previous) => {
          if (next.status === 'open') return { ...next, staleSince: null };
          if (next.status === 'connecting') return { ...next, staleSince: previous.staleSince };
          return { ...next, staleSince: previous.staleSince ?? (previous.status === 'open' ? Date.now() : readAtRef.current) };
        }),
    });
    return () => stream.close();
  }, [active, joined, tenantId, epoch]);

  const pause = useCallback(() => dispatch({ type: 'pause', at: Date.now() }), []);
  const resume = useCallback(() => dispatch({ type: 'resume' }), []);
  const tryAgain = useCallback(() => {
    if (joined) setEpoch((value) => value + 1);
    else void refetch();
  }, [joined, refetch]);

  return {
    ...state,
    isLoading: active && !joined && list.isPending,
    error: !joined && !refusal ? list.error : null,
    readError: joined && !refusal ? list.error : null,
    refusal,
    connection,
    pause,
    resume,
    tryAgain,
  };
}
