/**
 * TASK-1184 W5b (OD-6, Q-3) — the BullMQ key prefix of ONE queue: `bull:{<queue>}`.
 *
 * BullMQ's scripts touch several keys of one queue at once (`<prefix>:<queue>:wait`, `:active`,
 * `:meta`, …), so on a Redis Cluster every key of a queue must share a hash tag. One shared tag would
 * put every queue on one slot (Q-3); the queue name as the tag spreads queues over slots. The keys
 * stay under `bull:` for operators and dashboards. Inert on standalone and Sentinel.
 *
 * A Queue (`registerQueue`), its Worker (`@Processor`) and its `QueueEvents` MUST use the same
 * prefix, or the worker listens on keys nobody writes. `bullmq-prefix.task1184.test.ts` sweeps the
 * source for every site.
 *
 * W5B-LEGACY-KEYS: jobs already queued under the default `bull:<queue>:…` are not seen by the new
 * prefix. The deploy runbook drains them first (README §10, "BullMQ prefix migration").
 */
export function bullmqQueuePrefix(queueName: string): string {
  if (!queueName || /[{}]/.test(queueName)) {
    throw new Error(`BullMQ queue name ${JSON.stringify(queueName)} cannot be a Redis Cluster hash tag`);
  }
  return `bull:{${queueName}}`;
}

/** `BullModule.registerQueue(queueRegistration(name))` — a queue registered under its own prefix. */
export function queueRegistration(queueName: string): { name: string; prefix: string } {
  return { name: queueName, prefix: bullmqQueuePrefix(queueName) };
}
