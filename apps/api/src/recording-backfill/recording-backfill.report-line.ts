import type { ILoggingService, RecordingBackfillReport } from '@arcaai/applications';

/** The backfill job's logger name: its outcome line passes at `info` while the rest of the job logs `warn`+. */
export const RECORDING_BACKFILL_LOGGER = 'RecordingBackfill';

/** Per-tenant failure rows are capped so the line stays far below the 16 KiB contract cap; the counts are always whole. */
const MAX_REPORTED_FAILURES = 20;

/** `warn` for everything, `info` for the job's own outcome line (TASK-1180). */
export function configureRecordingBackfillLogLevels(logger: ILoggingService): void {
  logger.setLevel('warn');
  logger.setLoggerLevels({ [RECORDING_BACKFILL_LOGGER]: 'info' });
}

/**
 * The report as ONE contract line on stdout (TASK-1180): per-tenant counts as
 * fields, not a pretty-printed blob. Consultation ids in `failures` are hashed
 * by the logger's PHI redaction, like on every other line.
 */
export function logBackfillReport(logger: ILoggingService, report: RecordingBackfillReport): void {
  configureRecordingBackfillLogLevels(logger);
  // Operator question: what did this run register, per tenant, and what failed?
  logger.child(RECORDING_BACKFILL_LOGGER).info('Recording backfill report', {
    apply: report.apply,
    consultationsWritten: report.tenants.reduce((n, t) => n + t.consultations.written, 0),
    consultationsFailed: report.tenants.reduce((n, t) => n + t.consultations.failed, 0),
    tenants: report.tenants.map(({ failures, ...tenant }) => ({
      ...tenant,
      failures: failures.slice(0, MAX_REPORTED_FAILURES),
      failuresOmitted: Math.max(0, failures.length - MAX_REPORTED_FAILURES),
    })),
  });
}
