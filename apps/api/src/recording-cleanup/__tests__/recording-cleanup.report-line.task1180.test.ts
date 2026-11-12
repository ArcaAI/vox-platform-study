/**
 * TASK-1180 — the cleanup job's report is ONE contract line on stdout: the
 * plan's fields (planHash, counts, bytes), never a pretty-printed blob.
 */
import path from 'node:path';
import { LoggingService, type RecordingCleanupReport } from '@arcaai/applications';
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { logCleanupReport, MAX_REPORTED_FOLDERS } from '../recording-cleanup.report-line';

// The reference checker lives at the repo root, outside this package's `rootDir`, so it is loaded
// at runtime rather than imported (a static import would pull it into `tsc`'s program).
const CONTRACT_MODULE = '../../../../../tests/contracts/log-line.contract';
let checkLogLine: (line: string) => string[];
beforeAll(async () => {
  ({ checkLogLine } = (await import(/* @vite-ignore */ path.resolve(__dirname, `${CONTRACT_MODULE}.ts`))) as { checkLogLine: typeof checkLogLine });
});

function report(folders: number): RecordingCleanupReport {
  return {
    apply: false,
    bucket: 'hope-recordings',
    tenantId: null,
    before: '2026-11-01T00:00:00.000Z',
    planHash: 'a'.repeat(64),
    delete: { folders, objects: folders * 2, bytes: folders * 1000, byReason: {} },
    keep: { folders: 1, byReason: {} },
    folders: Array.from({ length: folders }, (_, i) => ({ prefix: `sessions/s-${i}/`, reason: 'NO_REFERENCE' as never, objects: 2, bytes: 1000 })),
  };
}

describe('recording cleanup report line (TASK-1180)', () => {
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

  it.each([3, 5000])('writes one contract line with the plan as fields (%i folders)', (n) => {
    const logger = new LoggingService();
    logger.setLevel('warn');
    write.mockClear();

    logCleanupReport(logger, report(n));

    expect(write).toHaveBeenCalledTimes(1);
    const raw = String(write.mock.calls[0][0]).trimEnd();
    expect(raw.includes('\n')).toBe(false);
    expect(checkLogLine(raw)).toEqual([]);
    const line = JSON.parse(raw);
    expect(line).toMatchObject({
      level: 'info',
      message: 'Recording cleanup report',
      logger: 'RecordingCleanup',
      planHash: 'a'.repeat(64),
      apply: false,
    });
    expect(line.delete).toMatchObject({ folders: n, objects: n * 2 });
    expect(line.folders.length).toBe(Math.min(n, MAX_REPORTED_FOLDERS));
    expect(line.foldersOmitted).toBe(Math.max(0, n - MAX_REPORTED_FOLDERS));
    expect(line.truncated).toBeUndefined();
  });
});
