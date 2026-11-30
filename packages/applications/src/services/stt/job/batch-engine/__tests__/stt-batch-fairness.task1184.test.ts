/**
 * TASK-1184 W5 — fairness: a per-tenant in-flight cap plus round-robin release of held
 * (QUEUED) jobs.
 *
 * The acceptance case: two small tenants with 50 jobs each, submitted AFTER one big
 * tenant with 500, are not starved. Run through the real admission service
 * (`SttBatchAdmissionService.releaseOnce`) over an in-memory store, against a simulated
 * Temporal task queue (FIFO) served by a fixed number of worker slots.
 */
import { describe, expect, it } from 'vitest';
import { planRoundRobinRelease, type TenantQueueState } from '../stt-batch-fairness';
import { InMemoryBatchAdmissionStore } from '../stt-batch-admission.store';
import { SttBatchAdmissionService, type BatchJobStatusReader, type BatchWorkflowStarter } from '../stt-batch-admission.service';

const state = (tenantId: string, held: number, inFlight: number, cap: number): TenantQueueState => ({ tenantId, held, inFlight, cap });

describe('planRoundRobinRelease', () => {
  it('releases one job per tenant per round, up to each cap', () => {
    const plan = planRoundRobinRelease([state('a', 5, 0, 2), state('b', 1, 0, 2), state('c', 5, 1, 2)], null);
    expect(plan.releases).toEqual(['a', 'b', 'c', 'a']);
  });

  it('never releases past a tenant cap, and skips a tenant with nothing held', () => {
    const plan = planRoundRobinRelease([state('a', 5, 3, 3), state('b', 0, 0, 3)], null);
    expect(plan.releases).toEqual([]);
  });

  it('starts the next pass after the tenant the last pass ended on', () => {
    const first = planRoundRobinRelease([state('a', 9, 0, 9), state('b', 9, 0, 9), state('c', 9, 0, 9)], null, 2);
    expect(first.releases).toEqual(['a', 'b']);
    const second = planRoundRobinRelease([state('a', 8, 1, 9), state('b', 8, 1, 9), state('c', 9, 0, 9)], first.nextCursor, 2);
    expect(second.releases).toEqual(['c', 'a']);
  });

  it('treats a non-positive cap as one, so a misconfigured tenant still drains', () => {
    expect(planRoundRobinRelease([state('a', 3, 0, 0)], null).releases).toEqual(['a']);
  });
});

/** Temporal's activity task queue (FIFO) + N worker slots, one job per slot per tick. */
class SimulatedFleet implements BatchWorkflowStarter, BatchJobStatusReader {
  readonly queue: string[] = [];
  readonly running = new Set<string>();
  readonly done = new Map<string, number>();
  readonly started = new Set<string>();
  readonly tenantOf = new Map<string, string>();
  tick = 0;

  constructor(private readonly slots: number) {}

  async startBatchWorkflow(input: { jobId: string; tenantId: string }): Promise<{ alreadyStarted: boolean }> {
    if (this.started.has(input.jobId)) return { alreadyStarted: true };
    this.started.add(input.jobId);
    this.queue.push(input.jobId);
    return { alreadyStarted: false };
  }

  async statuses(jobIds: string[]): Promise<Map<string, string>> {
    return new Map(jobIds.map((id) => [id, this.done.has(id) ? 'COMPLETED' : this.running.has(id) ? 'PROCESSING' : 'QUEUED']));
  }

  /** One tick: every running job finishes, then free slots take from the queue head. */
  step(): void {
    this.tick++;
    for (const id of this.running) this.done.set(id, this.tick);
    this.running.clear();
    while (this.running.size < this.slots && this.queue.length > 0) this.running.add(this.queue.shift()!);
  }
}

async function simulate(cap: number, slots: number) {
  const store = new InMemoryBatchAdmissionStore();
  const fleet = new SimulatedFleet(slots);
  const service = new SttBatchAdmissionService(store, fleet, fleet, {
    engine: () => 'temporal',
    pool: () => 'default',
    perTenantMaxInFlight: () => cap,
  });

  // The big tenant submits first; the two small tenants submit right after.
  const submit = async (tenantId: string, n: number) => {
    for (let i = 0; i < n; i++) {
      const jobId = `${tenantId}-${i}`;
      fleet.tenantOf.set(jobId, tenantId);
      await service.hold({ jobId, tenantId });
      // As the dispatch path does: a release pass right after every hold.
      await service.releaseOnce();
    }
  };
  await submit('big', 500);
  await submit('small-1', 50);
  await submit('small-2', 50);

  const starvedTicks: string[] = [];
  while (fleet.done.size < 600 && fleet.tick < 5_000) {
    await service.releaseOnce();
    // Starvation: a tenant with held work and nothing in flight, while slots are busy.
    for (const tenantId of ['small-1', 'small-2']) {
      const held = await store.heldCount(tenantId);
      const inFlight = (await store.inFlight(tenantId)).length;
      if (held > 0 && inFlight === 0) starvedTicks.push(`${tenantId}@${fleet.tick}`);
    }
    fleet.step();
  }

  const finishedAt = (tenantId: string) =>
    Math.max(...[...fleet.done].filter(([id]) => fleet.tenantOf.get(id) === tenantId).map(([, tick]) => tick));
  const inFlightPeak = await store.peakInFlight();
  return { fleet, starvedTicks, finishedAt, inFlightPeak };
}

describe('fairness — 2 tenants x 50 jobs vs 1 tenant x 500', () => {
  it('the small tenants finish long before the big tenant, and are never starved', async () => {
    const slots = 6;
    const cap = 4;
    const { fleet, starvedTicks, finishedAt, inFlightPeak } = await simulate(cap, slots);

    expect(fleet.done.size).toBe(600);
    expect(starvedTicks).toEqual([]);
    // Each tenant holds at most `cap` jobs in Temporal at once.
    expect(inFlightPeak).toBeLessThanOrEqual(cap);
    // FIFO (no fairness) would make the small tenants wait behind 500 jobs: ~84 ticks at 6
    // slots. Round-robin gives each tenant ~1/3 of the slots: 50 jobs / 2 per tick ≈ 25.
    expect(finishedAt('small-1')).toBeLessThanOrEqual(35);
    expect(finishedAt('small-2')).toBeLessThanOrEqual(35);
    // The big tenant still drains completely. NOT work-conserving: a hard cap below the pool's
    // slot count leaves slots idle once only one tenant has work, so its finish time is bounded
    // by its cap, not by the fleet. Size the cap against pool slots ÷ concurrent tenants.
    expect(finishedAt('big')).toBeGreaterThan(finishedAt('small-1'));
  });

  it('control: with no effective cap (plain FIFO) the same load DOES starve the small tenants', async () => {
    // The big tenant's 500 jobs go straight into Temporal's FIFO queue as they are submitted,
    // so the small tenants' jobs, submitted after, wait behind all of them.
    const { finishedAt } = await simulate(10_000, 6);

    expect(finishedAt('small-1')).toBeGreaterThan(80);
    expect(finishedAt('small-2')).toBeGreaterThan(80);
  });

  it('a single job is started at once when the tenant is under its cap', async () => {
    const store = new InMemoryBatchAdmissionStore();
    const fleet = new SimulatedFleet(1);
    const service = new SttBatchAdmissionService(store, fleet, fleet, { engine: () => 'temporal', pool: () => 'default', perTenantMaxInFlight: () => 2 });

    await service.hold({ jobId: 'j-1', tenantId: 't-1' });
    const result = await service.releaseOnce();

    expect(result.started).toEqual(['j-1']);
    expect(fleet.queue).toEqual(['j-1']);
  });

  it('a held job cancelled before release is dropped, not started', async () => {
    const store = new InMemoryBatchAdmissionStore();
    const fleet = new SimulatedFleet(1);
    const reader: BatchJobStatusReader = { statuses: async (ids) => new Map(ids.map((id) => [id, 'CANCELLED'])) };
    const service = new SttBatchAdmissionService(store, fleet, reader, { engine: () => 'temporal', pool: () => 'default', perTenantMaxInFlight: () => 2 });

    await service.hold({ jobId: 'j-1', tenantId: 't-1' });
    const result = await service.releaseOnce();

    expect(result.started).toEqual([]);
    expect(result.dropped).toEqual(['j-1']);
    expect(fleet.queue).toEqual([]);
  });

  it('a Temporal outage leaves the job held for the next pass, never lost', async () => {
    const store = new InMemoryBatchAdmissionStore();
    const fleet = new SimulatedFleet(1);
    let down = true;
    const starter: BatchWorkflowStarter = {
      startBatchWorkflow: async (input) => {
        if (down) throw new Error('UNAVAILABLE: connection refused');
        return fleet.startBatchWorkflow(input);
      },
    };
    const service = new SttBatchAdmissionService(store, starter, fleet, { engine: () => 'temporal', pool: () => 'default', perTenantMaxInFlight: () => 2 });

    await service.hold({ jobId: 'j-1', tenantId: 't-1' });
    expect((await service.releaseOnce()).started).toEqual([]);
    expect(await store.heldCount('t-1')).toBe(1);
    expect(await store.inFlight('t-1')).toEqual([]);

    down = false;
    expect((await service.releaseOnce()).started).toEqual(['j-1']);
  });

  it('does nothing while the engine flag is dramatiq', async () => {
    const store = new InMemoryBatchAdmissionStore();
    const fleet = new SimulatedFleet(1);
    const service = new SttBatchAdmissionService(store, fleet, fleet, { engine: () => 'dramatiq', pool: () => 'default', perTenantMaxInFlight: () => 2 });
    await store.hold('t-1', { jobId: 'j-1', tenantId: 't-1' });

    expect((await service.releaseOnce()).started).toEqual([]);
    expect(fleet.queue).toEqual([]);
  });
});
