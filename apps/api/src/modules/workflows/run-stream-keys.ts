import { resolveRunStreamLayout, runStreamKeys, type RunStreamKeys, type RunStreamLayout } from '@arcaai/async-contract';

/** How many SETTLED run layouts one resolver remembers (oldest dropped first). */
const SETTLED_CAPACITY = 10_000;

/**
 * TASK-1184 W5b (OD-6) — the key layout of each run, as the gateway reads and appends it.
 *
 * New runs live under `wf:run:{<runId>}:…` (one Cluster slot for the sequencer's three keys). A run
 * started before W5b keeps its `wf:run:<runId>:…` keys until it expires (W5B-LEGACY-KEYS). The rule
 * is `resolveRunStreamLayout` (async-contract), the same one the harness applies. A SETTLED answer
 * is cached; an unsettled one (nothing appended yet) is re-probed on the next call, because a
 * producer still on the old release may yet start the run under the legacy layout.
 *
 * `probe` returns the `EXISTS` of the connection to use, or `null` when it has none (a test double):
 * then the tagged layout is assumed.
 */
export class RunStreamKeyResolver {
  private readonly settled = new Map<string, RunStreamLayout>();

  constructor(private readonly probe: () => ((key: string) => Promise<boolean>) | null) {}

  async keysFor(runId: string): Promise<RunStreamKeys> {
    return runStreamKeys(runId, await this.layoutFor(runId));
  }

  async layoutFor(runId: string): Promise<RunStreamLayout> {
    const cached = this.settled.get(runId);
    if (cached) return cached;
    const exists = this.probe();
    if (!exists) return 'tagged';
    const { layout, settled } = await resolveRunStreamLayout(runId, exists);
    if (settled) {
      if (this.settled.size >= SETTLED_CAPACITY) this.settled.delete(this.settled.keys().next().value as string);
      this.settled.set(runId, layout);
    }
    return layout;
  }
}
