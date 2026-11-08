'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useVllmResidency } from '../api';
import type { VllmReplicaModelStatus, VllmResidencyView } from '../api/types';
import { vllmConvergence, vllmDeadlineMs, type VllmChangeTarget } from './vllm-residency-display';

export interface VllmChangeWatch extends VllmChangeTarget {
  startedAt: number;
  /** null while waiting; then the per-replica outcome as it stood when the wait ended. */
  settled: { result: 'converged' | 'timed_out'; replicas: VllmReplicaModelStatus[] } | null;
}

/** A re-warm watch has its own key: it runs beside a load / unload watch of the same model. */
const keyOf = (change: VllmChangeTarget) => `${change.pool}|${change.modelRef}${change.target === 'reshaped' ? '|reshape' : ''}`;

/**
 * The vLLM view plus the changes waiting on it. Replicas converge on their next heartbeat, so
 * after a load / pin / unload the view is polled fast until every replica reports the target or
 * the 60 s deadline passes — then polling falls back to the 10 s refresh and the watch keeps the
 * per-replica outcome it ended on. A new change to the same model replaces its watch.
 *
 * TASK-1165 AC-4 — a model the view shows re-warming (a replica `reloading`, or a built shape that
 * is not the desired one) starts a `reshaped` watch by itself, with a 120 s deadline. A settled
 * `converged` reshape watch is restarted by the next re-warm; a timed-out one waits to be dismissed.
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

  // Re-warming: started during render from the read that shows it. "Not converged" is the very
  // test that settles the watch, so a watch started here can never settle in the same read (no loop).
  const reshaping: VllmChangeTarget[] = (data?.pools ?? [])
    .flatMap((pool) => pool.models.map((model) => ({ pool: pool.pool, modelRef: model.modelRef, target: 'reshaped' as const })))
    .filter((change) => {
      const convergence = vllmConvergence(data, change);
      return convergence.replicas.length > 0 && !convergence.converged;
    });
  const unwatched = reshaping.filter((change) => {
    const watch = watches[keyOf(change)];
    return !watch || watch.settled?.result === 'converged';
  });
  if (unwatched.length > 0 && reached.length === 0) {
    setWatches((current) => {
      const next = { ...current };
      // The clock is read in the updater, not in render.
      const startedAt = Date.now();
      for (const change of unwatched) {
        const existing = current[keyOf(change)];
        if (!existing || existing.settled?.result === 'converged') next[keyOf(change)] = { ...change, startedAt, settled: null };
      }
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
          Math.max(0, watch.startedAt + vllmDeadlineMs(watch.target) - Date.now()),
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
