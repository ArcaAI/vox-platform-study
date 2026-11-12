/**
 * The recording backfill (TASK-1152) — one run, then exit. Registers the WAVs streamed sessions
 * left in object storage before TASK-1151, so their consultations play.
 *
 * Same image as the gateway, different entrypoint:
 *   node --import ./dist/instrumentation.js dist/recording-backfill.main.js [--apply] [--tenant <id>] [--consultation <id>] [--limit <n>]
 *
 * A dry run unless `--apply` is given. Prints a JSON report of ids, counts and sizes on stdout, and
 * exits 1 when any consultation failed. Safe to run again.
 */
import { ILoggingService, LoggingService, loadEnv, RecordingBackfillService } from '@arcaai/applications';
import { NestFactory } from '@nestjs/core';
import { assertGenaiContentCaptureDisabled } from './bootstrap/genai-content-capture-audit';
import { flushOtel } from './instrumentation';
import { parseRecordingBackfillArgs } from './recording-backfill/recording-backfill.args';
import { RecordingBackfillWorkerModule } from './recording-backfill/recording-backfill-worker.module';

/** Set once the module graph is up; the failure path falls back to a standalone logger. */
let logger: ILoggingService | undefined;

async function main(): Promise<number> {
  const options = parseRecordingBackfillArgs(process.argv.slice(2));
  loadEnv();
  assertGenaiContentCaptureDisabled();

  // TASK-1180 TS-3: the job's lines go through the gateway logger (contract
  // JSON, redacted), not Nest's plain-text logger; a module failure rejects.
  const app = await NestFactory.createApplicationContext(RecordingBackfillWorkerModule, { bufferLogs: true, abortOnError: false });
  logger = app.get<ILoggingService>(ILoggingService);
  // The report on stdout is the job's output; its log stream carries warnings
  // and failures only, as it did under Nest's ['error', 'warn'] logger. Set
  // BEFORE `useLogger`, which flushes the buffered boot lines.
  logger.setLevel('warn');
  app.useLogger(logger as LoggingService);
  try {
    const report = await app.get(RecordingBackfillService).run(options);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report.tenants.some((tenant) => tenant.consultations.failed > 0) ? 1 : 0;
  } finally {
    await app.close();
    await flushOtel();
  }
}

void main()
  .then((code) => process.exit(code))
  .catch(async (error: unknown) => {
    const target = logger ?? new LoggingService();
    target.fatal('Recording backfill failed', { error }, 'RecordingBackfill');
    await target.flush();
    process.exit(1);
  });
