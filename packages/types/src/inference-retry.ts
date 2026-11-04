/**
 * TASK-1150 (OD-5, OD-6) — how many times one candidate of an inference chain is retried, and how
 * long the whole call may keep STARTING attempts.
 *
 * The values come from the `inference.retry.*` settings (tenant → SYSTEM). The gateway reads them
 * and states them on the resolved spec, so no runtime reads the settings table on its own.
 *
 * The budget gates STARTING an attempt. It never cancels one in flight: a provider timeout already
 * bounds that, and a slow answer that would have succeeded is not a failure.
 */
export interface InferenceRetryLane {
  /** Retries AFTER the first attempt: 3 means 4 attempts (OD-5). */
  maxRetries: number;
  totalBudgetMs: number;
}

export interface InferenceRetryPolicy {
  /** Batch work: finalize, batch transcription, durable workflows. */
  batch: InferenceRetryLane;
  /** Live paths: the realtime flush, a streaming session, a duplex speech stream. */
  live: InferenceRetryLane;
}
