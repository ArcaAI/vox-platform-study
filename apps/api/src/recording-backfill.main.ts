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
import { loadEnv, RecordingBackfillService } from '@arcaai/applications';
import { NestFactory } from '@nestjs/core';
import { assertGenaiContentCaptureDisabled } from './bootstrap/genai-content-capture-audit';
import { flushOtel } from './instrumentation';
import { parseRecordingBackfillArgs } from './recording-backfill/recording-backfill.args';
import { RecordingBackfillWorkerModule } from './recording-backfill/recording-backfill-worker.module';

async function main(): Promise<number> {
  const options = parseRecordingBackfillArgs(process.argv.slice(2));
  loadEnv();
  assertGenaiContentCaptureDisabled();

  const app = await NestFactory.createApplicationContext(RecordingBackfillWorkerModule, { logger: ['error', 'warn'] });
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
  .catch((error: unknown) => {
    console.error('[RecordingBackfill] Failed:', error instanceof Error ? error.message : error);
    process.exit(1);
  });
