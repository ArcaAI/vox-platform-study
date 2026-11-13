'use client';

import { createContext, useContext } from 'react';

/**
 * TASK-1178 wave 2 (F-5) — the header's Pause control. While paused, every residency read stops polling
 * (catalogue, readiness, capacity, services, vLLM, placement) and does not re-read when the window regains
 * focus or the network reconnects; a read still runs on mount or on demand.
 * No provider = live, so a tab rendered on its own polls as before.
 */
const ResidencyPollingPausedContext = createContext(false);

export const ResidencyPollingPausedProvider = ResidencyPollingPausedContext.Provider;

export function useResidencyPollingPaused(): boolean {
  return useContext(ResidencyPollingPausedContext);
}

/** `interval` while live, `false` (no polling) while paused. */
export function pollEvery<T extends number | false>(paused: boolean, interval: T): T | false {
  return paused ? false : interval;
}

/** The query options a live read carries: its poll `interval`, and the focus / reconnect re-reads, all off while paused. */
export function livePolling<T extends number | false>(paused: boolean, interval: T) {
  return { refetchInterval: pollEvery(paused, interval), refetchOnWindowFocus: !paused, refetchOnReconnect: !paused };
}
