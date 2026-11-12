/**
 * The recording cleanup (TASK-1153) — one run on one bucket, then exit. Removes session audio that no
 * job, recording, media row or consultation refers to. The buckets are un-versioned: a delete is final.
 *
 * Same image as the gateway, different entrypoint:
 *   node --import ./dist/instrumentation.js dist/recording-cleanup.main.js --bucket <name> --before <UTC time> [--apply --expect-hash <planHash> --actor <id>]
 *
 * A dry run unless `--apply` is given: it deletes nothing and prints the plan and its `planHash`.
 * `--apply` takes that hash and refuses if the bucket no longer matches it. `--actor` names who ran it on the
 * audit row, since a Job has no signed-in user. Writes its report as ONE
 * contract log line on stdout (TASK-1180). Exits 1 on a changed plan, or when any object could not be deleted.
 */
import { ILoggingService, LoggingService, loadEnv, RecordingOrphanCleanupService } from '@arcaai/applications';
import { NestFactory } from '@nestjs/core';
import { assertGenaiContentCaptureDisabled } from './bootstrap/genai-content-capture-audit';
import { flushOtel } from './instrumentation';
import { configureRecordingCleanupLogLevels, logCleanupReport } from './recording-cleanup/recording-cleanup.report-line';
import { parseRecordingCleanupArgs } from './recording-cleanup/recording-cleanup.args';
import { RecordingCleanupWorkerModule } from './recording-cleanup/recording-cleanup-worker.module';

/** Set once the module graph is up; the failure path falls back to a standalone logger. */
let logger: ILoggingService | undefined;

async function main(): Promise<number> {
  const options = parseRecordingCleanupArgs(process.argv.slice(2));
  loadEnv();
  assertGenaiContentCaptureDisabled();

  // TASK-1180 TS-3: the job's lines go through the gateway logger (contract
  // JSON, redacted), not Nest's plain-text logger; a module failure rejects.
  const app = await NestFactory.createApplicationContext(RecordingCleanupWorkerModule, { bufferLogs: true, abortOnError: false });
  logger = app.get<ILoggingService>(ILoggingService);
  // `warn`+ for the job, `info` for its own report line; set BEFORE
  // `useLogger`, which flushes the buffered boot lines.
  configureRecordingCleanupLogLevels(logger);
  app.useLogger(logger as LoggingService);
  try {
    const report = await app.get(RecordingOrphanCleanupService).run(options);
    // TASK-1180: ONE contract line, not a pretty-printed multi-line blob.
    logCleanupReport(logger, report);
    return (report.applied?.objectsFailed ?? 0) > 0 ? 1 : 0;
  } finally {
    await app.close();
    await flushOtel();
  }
}

void main()
  .then((code) => process.exit(code))
  .catch(async (error: unknown) => {
    const target = logger ?? new LoggingService();
    target.fatal('Recording cleanup failed', { error }, 'RecordingCleanup');
    await target.flush();
    process.exit(1);
  });
