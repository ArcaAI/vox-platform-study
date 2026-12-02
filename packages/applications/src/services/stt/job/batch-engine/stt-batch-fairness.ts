/**
 * TASK-1184 W5 — round-robin release of held batch jobs (pure; no I/O).
 *
 * Each tenant may hold at most `cap` jobs in Temporal at once (`stt.batch.perTenantMaxInFlight`,
 * tenant → SYSTEM). The rest stay QUEUED in the gateway's held queue. Each release pass gives one
 * job to each tenant that is under its cap, round after round, starting after the tenant the
 * previous pass ended on. Temporal's activity queue is FIFO, so a big tenant can never put more
 * than `cap` jobs in front of a small one.
 */

export interface TenantQueueState {
  tenantId: string;
  /** Jobs QUEUED in the gateway's held queue. */
  held: number;
  /** Jobs started in Temporal and not yet terminal. */
  inFlight: number;
  /** The tenant's in-flight cap. A non-positive value is treated as 1, so the tenant still drains. */
  cap: number;
}

export interface ReleasePlan {
  /** One tenant id per job to release, in release order. */
  releases: string[];
  /** The tenant the next pass starts after. */
  nextCursor: string | null;
}

export function planRoundRobinRelease(tenants: TenantQueueState[], cursor: string | null, budget = Number.POSITIVE_INFINITY): ReleasePlan {
  const ordered = [...tenants].sort((a, b) => (a.tenantId < b.tenantId ? -1 : a.tenantId > b.tenantId ? 1 : 0));
  const start = cursor === null ? 0 : ordered.findIndex((t) => t.tenantId > cursor);
  const rotated = start <= 0 ? ordered : [...ordered.slice(start), ...ordered.slice(0, start)];
  const room = new Map(rotated.map((t) => [t.tenantId, Math.min(t.held, Math.max(1, t.cap) - t.inFlight)]));

  const releases: string[] = [];
  let progressed = true;
  while (progressed && releases.length < budget) {
    progressed = false;
    for (const { tenantId } of rotated) {
      if (releases.length >= budget) break;
      const left = room.get(tenantId) ?? 0;
      if (left <= 0) continue;
      room.set(tenantId, left - 1);
      releases.push(tenantId);
      progressed = true;
    }
  }
  return { releases, nextCursor: releases.length > 0 ? releases[releases.length - 1] : cursor };
}
