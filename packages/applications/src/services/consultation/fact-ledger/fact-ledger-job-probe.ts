/**
 * TASK-1079 r10 (#7) — the note composer's view of the fact-ledger queue: whether an encounter's
 * ledger job is still being worked (waiting, running, or delayed for a retry). A leaf: the composer
 * injects it by token, so it never imports the processor (and the module graph behind it).
 */
export interface FactLedgerJobProbe {
  isLive(job: { consultationId: string; encounterSeq: number; inputDigest: string }): Promise<boolean>;
  /**
   * TASK-1092 D4 — a job that exhausted its retries (FAILED) while a dependency was down is re-run
   * once, so a note composed after the dependency recovered is not `ledger_unavailable` for good.
   * `true` when it was re-enqueued; `false` for any other state, a job already re-run, or an
   * unreadable queue. Optional: an older probe simply cannot re-run.
   */
  retryIfFailed?(job: { tenantId: string; consultationId: string; encounterSeq: number; inputDigest: string }): Promise<boolean>;
  /**
   * TASK-1094 B2 — the job FAILED on the extractor's output (`FACT_LEDGER_OUTPUT_INVALID`) or, since
   * TASK-1177, on a missing extractor agent (`FACT_LEDGER_AGENT_UNAVAILABLE`): terminal, never retried
   * nor re-run, so no ledger is coming and the composer stops waiting. Never throws.
   */
  failedOnOutput?(job: { consultationId: string; encounterSeq: number; inputDigest: string }): Promise<boolean>;
  /**
   * TASK-1177 OD-7 — queue one encounter's ledger ON DEMAND (`onDemand: true`: it runs even with the
   * ledger off), because a note does not fit the model's window without it. Collapses on the job id
   * like any other trigger. Optional: an older probe cannot build on demand.
   */
  enqueue?(job: { tenantId: string; consultationId: string; encounterSeq: number; inputDigest: string; onDemand: true }): Promise<void>;
}

export const FactLedgerJobProbeToken = Symbol('FactLedgerJobProbe');
