/**
 * The recording cleanup (TASK-1153) — one run on one bucket, then exit. Removes session audio that no
 * job, recording, media row or consultation refers to. The buckets are un-versioned: a delete is final.
 *
 * Same image as the gateway, different entrypoint:
 *   node --import ./dist/instrumentation.js dist/recording-cleanup.main.js --bucket <name> --before <UTC time> [--apply --expect-hash <planHash> --actor <id>]
 *
 * A dry run unless `--apply` is given: it deletes nothing and prints the plan and its `planHash`.
 * `--apply` takes that hash and refuses if the bucket no longer matches it. `--actor` names who ran it on the
 * audit row, since a Job has no signed-in user. Prints a JSON report of
 * ids, counts and sizes on stdout. Exits 1 on a changed plan, or when any object could not be deleted.
 */
import { loadEnv, RecordingOrphanCleanupService } from '@arcaai/applications';
import { NestFactory } from '@nestjs/core';
import { assertGenaiContentCaptureDisabled } from './bootstrap/genai-content-capture-audit';
import { flushOtel } from './instrumentation';
import { parseRecordingCleanupArgs } from './recording-cleanup/recording-cleanup.args';
import { RecordingCleanupWorkerModule } from './recording-cleanup/recording-cleanup-worker.module';

async function main(): Promise<number> {
  const options = parseRecordingCleanupArgs(process.argv.slice(2));
  loadEnv();
  assertGenaiContentCaptureDisabled();

  const app = await NestFactory.createApplicationContext(RecordingCleanupWorkerModule, { logger: ['error', 'warn'] });
  try {
    const report = await app.get(RecordingOrphanCleanupService).run(options);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return (report.applied?.objectsFailed ?? 0) > 0 ? 1 : 0;
  } finally {
    await app.close();
    await flushOtel();
  }
}

void main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    console.error('[RecordingCleanup] Failed:', error instanceof Error ? error.message : error);
    process.exit(1);
  });
