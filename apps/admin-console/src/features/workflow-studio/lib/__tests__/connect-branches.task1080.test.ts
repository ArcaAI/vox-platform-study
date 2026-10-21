/**
 * TASK-1080 F-03 — the keyboard "Connect to…" path must reach every branch handle a pointer can
 * (WCAG 2.5.7): a condition's branches + else, a classifier's classes + otherwise, a review's three
 * outcomes, a loop's each / done.
 */
import { describe, expect, it } from 'vitest';
import { connectBranchesOf } from '../connect-branches';

describe('connectBranchesOf', () => {
  it('lists a condition’s branches (by label when authored) and else', () => {
    expect(connectBranchesOf('core.condition', { branches: [{ key: 'urgent', label: 'Urgent' }, { key: 'routine' }] })).toEqual([
      { handle: 'urgent', label: 'Urgent' },
      { handle: 'routine', label: 'routine' },
      { handle: 'else', label: 'Else' },
    ]);
  });

  it('lists a classifier’s classes and otherwise', () => {
    expect(connectBranchesOf('core.classify', { classes: [{ key: 'cardio', label: 'Cardiology' }] }).map((branch) => branch.handle)).toEqual([
      'cardio',
      'otherwise',
    ]);
  });

  it('lists a review’s outcomes and a loop’s each / done', () => {
    expect(connectBranchesOf('core.humanReview', {}).map((branch) => branch.label)).toEqual(['Approved', 'Rejected', 'Timed out']);
    expect(connectBranchesOf('core.loop', {})).toEqual([
      { handle: 'each', label: 'Each item' },
      { handle: 'done', label: 'When done' },
    ]);
  });

  it('is empty for a step without branches', () => {
    expect(connectBranchesOf('core.agent', {})).toEqual([]);
  });
});
