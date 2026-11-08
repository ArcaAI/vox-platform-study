'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useVllmResidency } from '../api';
import type { VllmReplicaModelStatus, VllmResidencyView } from '../api/types';
import { VLLM_CONVERGENCE_DEADLINE_MS, vllmConvergence, type VllmChangeTarget } from './vllm-residency-display';

export interface VllmChangeWatch extends VllmChangeTarget {
  startedAt: number;
  /** null while waiting; then the per-replica outcome as it stood when the wait ended. */
  settled: { result: 'converged' | 'timed_out'; replicas: VllmReplicaModelStatus[] } | null;
}

const keyOf = (change: VllmChangeTarget) => `${change.pool}|${change.modelRef}`;

/**
 * The vLLM view plus the changes waiting on it. Replicas converge on their next heartbeat, so
 * after a load / pin / unload the view is polled fast until every replica reports the target or
 * the 60 s deadline passes — then polling falls back to the 10 s refresh and the watch keeps the
 * per-replica outcome it ended on. A new change to the same model replaces its watch.
 */
export function useVllmChangeWatch() {
  const [watches, setWatches] = useState<Record<string, VllmChangeWatch>>({});
  const waiting = Object.values(watches).filter((watch) => watch.settled === null);
  const view = useVllmResidency(waiting.length > 0);
  const data = view.data;

  // Converged: settled during render from the read that showed it (the guard stops a loop).
  const reached = waiting.filter((watch) => vllmConvergence(data, watch).converged);
  if (reached.length > 0) {
    setWatches((current) => {
      const next = { ...current };
      for (const watch of reached) next[keyOf(watch)] = { ...watch, settled: { result: 'converged', replicas: vllmConvergence(data, watch).replicas } };
      return next;
    });
  }

  // Timed out: one timer per waiting watch, reading the latest view when it fires.
  const latest = useRef<VllmResidencyView | undefined>(data);
  useEffect(() => {
    latest.current = data;
  }, [data]);
  useEffect(() => {
    const timers = Object.values(watches)
      .filter((watch) => watch.settled === null)
      .map((watch) =>
        setTimeout(
          () =>
            setWatches((current) => {
              const now = current[keyOf(watch)];
              if (now?.startedAt !== watch.startedAt || now.settled) return current;
              return { ...current, [keyOf(watch)]: { ...now, settled: { result: 'timed_out', replicas: vllmConvergence(latest.current, now).replicas } } };
            }),
          Math.max(0, watch.startedAt + VLLM_CONVERGENCE_DEADLINE_MS - Date.now()),
        ),
      );
    return () => timers.forEach(clearTimeout);
  }, [watches]);

  const start = useCallback((change: VllmChangeTarget) => {
    setWatches((current) => ({ ...current, [keyOf(change)]: { ...change, startedAt: Date.now(), settled: null } }));
  }, []);

  const dismiss = useCallback((change: VllmChangeTarget) => {
    setWatches((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== keyOf(change))));
  }, []);

  return { view, watches: Object.values(watches), start, dismiss };
}
