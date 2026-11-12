import type { ILoggingService, RecordingCleanupReport } from '@arcaai/applications';

/** The cleanup job's logger name: its outcome line passes at `info` while the rest of the job logs `warn`+. */
export const RECORDING_CLEANUP_LOGGER = 'RecordingCleanup';

/** The per-folder review list is capped so the line stays far below the 16 KiB contract cap; the counts are always whole. */
export const MAX_REPORTED_FOLDERS = 50;

/**
 * The job's log levels (TASK-1180): `warn` for everything, `info` for the
 * job's own outcome line. Under Nest's old `['error', 'warn']` logger the
 * framework's boot chatter was hidden too, and it stays hidden.
 */
export function configureRecordingCleanupLogLevels(logger: ILoggingService): void {
  logger.setLevel('warn');
  logger.setLoggerLevels({ [RECORDING_CLEANUP_LOGGER]: 'info' });
}

/**
 * The report as ONE contract line on stdout (TASK-1180): the plan's fields,
 * not a pretty-printed blob the collector would split into one line per row.
 * `planHash` is what `--apply --expect-hash` takes.
 */
export function logCleanupReport(logger: ILoggingService, report: RecordingCleanupReport): void {
  configureRecordingCleanupLogLevels(logger);
  const { folders, ...summary } = report;
  // Operator question: what did this run plan or delete, and under which plan hash?
  logger.child(RECORDING_CLEANUP_LOGGER).info('Recording cleanup report', {
    ...summary,
    folders: folders.slice(0, MAX_REPORTED_FOLDERS),
    foldersOmitted: Math.max(0, folders.length - MAX_REPORTED_FOLDERS),
  });
}
