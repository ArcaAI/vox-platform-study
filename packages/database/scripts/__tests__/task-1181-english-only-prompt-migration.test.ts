// Decision logic of the TASK-1181 clone migration. No DB: the live run is owner-gated.
import { describe, expect, it } from 'vitest';

import { MIGRATION_TARGETS, decideClone, parseArgs } from '../task-1181-english-only-prompt-migration';

const OLD = 'old text';
const NEW = 'new text';
const base = { latestVersionNumber: 3, status: 'APPROVED', approvedVersionNumber: 3 };

describe('decideClone', () => {
  it('adds when the latest version is the old seeded text and the approved pointer is the latest', () => {
    expect(decideClone({ ...base, latestContent: OLD }, OLD, NEW)).toEqual({ action: 'add', bumpApproved: true });
  });
  it('adds without touching the approved pointer when the template is not APPROVED', () => {
    expect(decideClone({ ...base, latestContent: OLD, status: 'DRAFT', approvedVersionNumber: null }, OLD, NEW)).toEqual({
      action: 'add',
      bumpApproved: false,
    });
  });
  it('is idempotent: the new text is already-done', () => {
    expect(decideClone({ ...base, latestContent: NEW }, OLD, NEW)).toEqual({ action: 'already-done' });
  });
  it('skips a tenant-edited copy, including a one-byte difference', () => {
    expect(decideClone({ ...base, latestContent: `${OLD} ` }, OLD, NEW)).toEqual({ action: 'skip', reason: 'tenant-edited' });
    expect(decideClone({ ...base, latestContent: 'something else' }, OLD, NEW)).toEqual({ action: 'skip', reason: 'tenant-edited' });
  });
  it('skips when the served (approved) version is not the old-text latest', () => {
    expect(decideClone({ ...base, latestContent: OLD, approvedVersionNumber: 2 }, OLD, NEW)).toEqual({
      action: 'skip',
      reason: 'approved-differs-from-latest',
    });
  });
});

describe('targets and args', () => {
  it('two targets, each with distinct old and new text', () => {
    expect(MIGRATION_TARGETS).toHaveLength(2);
    for (const t of MIGRATION_TARGETS) expect(t.oldText).not.toBe(t.newText);
  });
  it('defaults to dry run', () => {
    expect(parseArgs([])).toEqual({ apply: false, tenantId: null });
    expect(parseArgs(['--apply', '--tenant', 't1'])).toEqual({ apply: true, tenantId: 't1' });
    expect(() => parseArgs(['--nope'])).toThrow();
  });
});
