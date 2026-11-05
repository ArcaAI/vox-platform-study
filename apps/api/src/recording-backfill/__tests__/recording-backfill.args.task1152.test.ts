import { describe, expect, it } from 'vitest';
import { parseRecordingBackfillArgs } from '../recording-backfill.args';

const ID = '01a1a58e-1c6c-72e7-a92d-573e0de26bc5';

describe('parseRecordingBackfillArgs (TASK-1152)', () => {
  it('is a dry run with no arguments', () => {
    expect(parseRecordingBackfillArgs([])).toEqual({ apply: false });
  });

  it('reads every flag', () => {
    expect(parseRecordingBackfillArgs(['--apply', '--tenant', ID, '--consultation', ID, '--limit', '5'])).toEqual({
      apply: true,
      tenantId: ID,
      consultationId: ID,
      limit: 5,
    });
  });

  it.each([
    [['--aply']],
    [['--tenant']],
    [['--tenant', 'arcaai']],
    [['--consultation', 'x']],
    [['--limit', '0']],
    [['--limit', 'all']],
    [['--apply=true']],
  ])('refuses %j', (argv) => {
    expect(() => parseRecordingBackfillArgs(argv)).toThrow();
  });
});
