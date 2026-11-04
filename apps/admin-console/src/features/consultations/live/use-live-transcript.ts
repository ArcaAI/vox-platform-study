'use client';

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { ConsultationLiveTranscriptCloseReason, ConsultationLiveTranscriptFrame, ConsultationTranscriptSegment } from '@arcaai/types';
import { liveTranscriptPath, liveTranscriptScope, parseLiveTranscriptFrame } from './live-api';
import { openTicketedStream, type StreamConnection, type StreamConnectionStatus } from './live-stream';

interface TranscriptState {
  segments: ConsultationTranscriptSegment[];
  /** The last `idx` the stream delivered, shown or not: where a reconnect resumes. */
  lastIdx: number | null;
  status: StreamConnectionStatus | 'closed';
  attempt: number;
  closedReason: ConsultationLiveTranscriptCloseReason | null;
}

type TranscriptAction = { type: 'frame'; frame: ConsultationLiveTranscriptFrame } | { type: 'connection'; connection: StreamConnection };

const INITIAL: TranscriptState = { segments: [], lastIdx: null, status: 'connecting', attempt: 0, closedReason: null };

function reducer(state: TranscriptState, action: TranscriptAction): TranscriptState {
  if (action.type === 'connection') {
    const { status, attempt } = action.connection;
    return { ...state, status, attempt, closedReason: status === 'connecting' ? null : state.closedReason };
  }
  const { frame } = action;
  if (frame.type === 'closed') return { ...state, status: 'closed', closedReason: frame.reason };
  if (frame.type !== 'segment' || (state.lastIdx !== null && frame.idx <= state.lastIdx)) return state;
  // `idx` can skip a number; a skip is not a loss. The stream's segment is the transcript's segment, plus `type`.
  const { type: _type, ...segment } = frame;
  return { ...state, lastIdx: frame.idx, segments: frame.crossMicDuplicate ? state.segments : [...state.segments, segment] };
}

export interface UseLiveTranscriptResult extends TranscriptState {
  tryAgain: () => void;
}

/**
 * OD-7 — the finalized segments of a session, as they are stored. Every connection is a new ticket and
 * a new audit row, so a `closed` frame ends it for good: the next stream opens only when `active` comes
 * round again (a new recording), or on Try again after the connection was lost.
 */
export function useLiveTranscript({ consultationId, active }: { consultationId: string; active: boolean }): UseLiveTranscriptResult {
  const [state, dispatch] = useReducer(reducer, INITIAL);
  const [epoch, setEpoch] = useState(0);

  const lastIdxRef = useRef(state.lastIdx);
  useEffect(() => {
    lastIdxRef.current = state.lastIdx;
  }, [state.lastIdx]);

  useEffect(() => {
    if (!active) return undefined;
    const stream = openTicketedStream({
      path: liveTranscriptPath(consultationId),
      scope: liveTranscriptScope(consultationId),
      query: () => ({ afterSeq: lastIdxRef.current ?? undefined }),
      onMessage: (data) => {
        const frame = parseLiveTranscriptFrame(data);
        if (!frame) return;
        if (frame.type === 'closed') stream.close();
        dispatch({ type: 'frame', frame });
      },
      onConnection: (connection) => dispatch({ type: 'connection', connection }),
    });
    return () => stream.close();
  }, [active, consultationId, epoch]);

  const tryAgain = useCallback(() => setEpoch((value) => value + 1), []);
  return { ...state, tryAgain };
}
