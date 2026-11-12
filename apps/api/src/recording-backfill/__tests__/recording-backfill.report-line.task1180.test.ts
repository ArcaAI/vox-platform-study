/**
 * TASK-1180 — the backfill job's report is ONE contract line on stdout.
 */
import path from 'node:path';
import { LoggingService, type RecordingBackfillReport } from '@arcaai/applications';
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { logBackfillReport } from '../recording-backfill.report-line';

// The reference checker lives at the repo root, outside this package's `rootDir`, so it is loaded
// at runtime rather than imported (a static import would pull it into `tsc`'s program).
const CONTRACT_MODULE = '../../../../../tests/contracts/log-line.contract';
let checkLogLine: (line: string) => string[];
beforeAll(async () => {
  ({ checkLogLine } = (await import(/* @vite-ignore */ path.resolve(__dirname, `${CONTRACT_MODULE}.ts`))) as { checkLogLine: typeof checkLogLine });
});

const tenant = (failures: number) => ({
  tenantId: 't-1',
  bucket: 'hope-recordings-t1',
  folders: 4,
  sessions: {
    alreadyRegistered: 1,
    pending: 0,
    registered: 3,
    noConsultation: 0,
    tenantMismatch: 0,
    noAudio: 0,
    unreadableWav: 0,
    sideMismatch: 0,
    jobWithoutAudio: 0,
  },
  consultations: { pending: 0, written: 3, active: 0, failed: failures },
  audioMs: 60000,
  bytes: 1920000,
  failures: Array.from({ length: failures }, (_, i) => ({ consultationId: `c-${i}`, error: 'write failed' })),
});

describe('recording backfill report line (TASK-1180)', () => {
  const env = process.env;
  let write: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    process.env = { ...env, LOG_FORMAT: 'json', LOG_LEVEL: 'info' };
    write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });
  afterEach(() => {
    process.env = env;
    vi.restoreAllMocks();
  });

  it('writes one contract line with per-tenant counts as fields', () => {
    const logger = new LoggingService();
    logger.setLevel('warn');
    write.mockClear();
    const report: RecordingBackfillReport = { apply: true, tenants: [tenant(2)] };

    logBackfillReport(logger, report);

    expect(write).toHaveBeenCalledTimes(1);
    const raw = String(write.mock.calls[0][0]).trimEnd();
    expect(checkLogLine(raw)).toEqual([]);
    const line = JSON.parse(raw);
    expect(line).toMatchObject({
      level: 'info',
      message: 'Recording backfill report',
      logger: 'RecordingBackfill',
      apply: true,
      consultationsFailed: 2,
    });
    expect(line.tenants[0]).toMatchObject({ tenantId: 't-1', consultations: { written: 3, failed: 2 } });
  });
});
