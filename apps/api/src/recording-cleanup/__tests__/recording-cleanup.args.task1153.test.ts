import { describe, expect, it } from 'vitest';
import { parseRecordingCleanupArgs } from '../recording-cleanup.args';

const base = ['--bucket', 'hope-recordings-a', '--before', '2026-10-18T08:10:39Z'];
const hash = 'a'.repeat(64);

describe('parseRecordingCleanupArgs (TASK-1153)', () => {
  it('is a dry run by default', () => {
    expect(parseRecordingCleanupArgs(base)).toEqual({ bucket: 'hope-recordings-a', before: new Date('2026-10-18T08:10:39Z'), apply: false });
  });

  it('applies only with the approved hash', () => {
    const signed = ['--actor', 'owner-1'];
    expect(parseRecordingCleanupArgs([...base, '--apply', '--expect-hash', hash, ...signed])).toMatchObject({ apply: true, expectHash: hash, actor: 'owner-1' });
    expect(() => parseRecordingCleanupArgs([...base, '--apply', ...signed])).toThrow(/expect-hash/);
    expect(() => parseRecordingCleanupArgs([...base, '--apply', '--expect-hash', 'short', ...signed])).toThrow(/expect-hash/);
    expect(() => parseRecordingCleanupArgs([...base, '--expect-hash', hash])).toThrow(/only apply/);
  });

  it('names who ran an apply, for the audit row', () => {
    expect(() => parseRecordingCleanupArgs([...base, '--apply', '--expect-hash', hash])).toThrow(/--actor/);
    expect(() => parseRecordingCleanupArgs([...base, '--apply', '--expect-hash', hash, '--actor', 'two words'])).toThrow(/--actor/);
    expect(() => parseRecordingCleanupArgs([...base, '--actor', 'owner-1'])).toThrow(/only apply/);
  });

  it.each([
    [['--before', '2026-10-18T08:10:39Z'], /--bucket/],
    [['--bucket', 'hope-recordings-a'], /--before/],
    [['--bucket', 'b', '--before', '2026-10-18'], /UTC time/],
    [[...base, '--aply'], /Unknown argument/],
    [['--bucket'], /needs a value/],
  ])('refuses %j', (argv, message) => {
    expect(() => parseRecordingCleanupArgs(argv)).toThrow(message);
  });
});
