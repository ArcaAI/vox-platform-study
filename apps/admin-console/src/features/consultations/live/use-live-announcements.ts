'use client';

import { useEffect, useRef } from 'react';
import { useLiveAnnouncer } from './use-live-announcer';
import type { UseLiveMonitorResult } from './use-live-monitor';

/**
 * What the live views say in a polite region: state changes and the connection, rate-limited. Never
 * who: these views show a masked id, which helps nobody read aloud.
 */
export function useLiveAnnouncements(live: UseLiveMonitorResult, attentionCount: number, attentionText: (more: number) => string): string {
  const { message, announce } = useLiveAnnouncer();

  const latest = live.feed[0];
  const latestSeq = latest?.seq;
  const latestText = latest?.text;
  const heardSeq = useRef(latestSeq);
  useEffect(() => {
    if (latestText !== undefined && latestSeq !== heardSeq.current) announce(latestText);
    heardSeq.current = latestSeq;
  }, [latestSeq, latestText, announce]);

  const attentionTextRef = useRef(attentionText);
  useEffect(() => {
    attentionTextRef.current = attentionText;
  });
  const knownAttention = useRef<number | null>(null);
  const { joined } = live;
  useEffect(() => {
    if (!joined) return;
    const known = knownAttention.current;
    knownAttention.current = attentionCount;
    if (known !== null && attentionCount > known) announce(attentionTextRef.current(attentionCount - known));
  }, [attentionCount, joined, announce]);

  const status = live.connection.status;
  const heardStatus = useRef(status);
  // Try again goes lost -> connecting -> open, so "back" hangs on having been away, not on the last status.
  const wasAway = useRef(false);
  useEffect(() => {
    if (status === heardStatus.current) return;
    heardStatus.current = status;
    if (status === 'lost') announce('Live updates stopped');
    else if (status === 'reconnecting') announce('Reconnecting to live updates');
    else if (status === 'open' && wasAway.current) announce('Live updates are back');
    wasAway.current = status === 'open' ? false : wasAway.current || status !== 'connecting';
  }, [status, announce]);

  return message;
}
