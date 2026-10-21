import { describe, expect, it } from 'vitest';
import { formatDateTime } from '@/shared/format';
import { formatDurationMs, formatHistoryTime, historyActionLabel, historyActorLabel, historyOutcomeLabel } from '../residency-history-display';

describe('historyActionLabel', () => {
  it('names every audited residency action in plain words', () => {
    expect(historyActionLabel('model-residency.load')).toBe('Load requested');
    expect(historyActionLabel('model-residency.load.succeeded')).toBe('Load finished');
    expect(historyActionLabel('model-residency.load.failed')).toBe('Load failed');
    expect(historyActionLabel('model-residency.replace')).toBe('Reload requested');
    expect(historyActionLabel('model-residency.replace.succeeded')).toBe('Reload finished');
    expect(historyActionLabel('model-residency.replace.failed')).toBe('Reload failed');
    expect(historyActionLabel('model-residency.unload')).toBe('Unloaded');
    expect(historyActionLabel('model-residency.pin')).toBe('Pinned');
    expect(historyActionLabel('model-residency.unpin')).toBe('Unpinned');
    expect(historyActionLabel('model-residency.link')).toBe('Runtime key linked');
    expect(historyActionLabel('model-residency.default-device')).toBe('Default device set');
    expect(historyActionLabel('model-residency.suggestion.dismiss')).toBe('Recommendation dismissed');
    expect(historyActionLabel('model-residency.policy.unload')).toBe('Unloaded by policy');
    expect(historyActionLabel('model-residency.policy.pin')).toBe('Pinned by policy');
    expect(historyActionLabel('model-residency.policy.unpin')).toBe('Unpinned by policy');
    expect(historyActionLabel('model-residency.policy.create')).toBe('Keep policy created');
    expect(historyActionLabel('model-residency.policy.update')).toBe('Keep policy changed');
    expect(historyActionLabel('model-residency.policy.delete')).toBe('Keep policy removed');
  });

  it('shows an action it does not know by its own name rather than hiding it', () => {
    expect(historyActionLabel('model-residency.future.thing')).toBe('future.thing');
  });
});

describe('historyActorLabel', () => {
  it('a user by display name, falling back to the id; the controller and service accounts by role', () => {
    expect(historyActorLabel({ kind: 'user', id: 'u-1', displayName: 'Tap Huynh' })).toBe('Tap Huynh');
    expect(historyActorLabel({ kind: 'user', id: 'u-1', displayName: null })).toBe('u-1');
    expect(historyActorLabel({ kind: 'system', id: null, displayName: null })).toBe('Residency controller');
    expect(historyActorLabel({ kind: 'service_account', id: 'sa-1', displayName: null })).toBe('Service account sa-1');
  });
});

describe('historyOutcomeLabel', () => {
  it('words and tones', () => {
    expect(historyOutcomeLabel('failed')).toEqual({ label: 'Failed', tone: 'destructive' });
    expect(historyOutcomeLabel('succeeded')).toEqual({ label: 'Succeeded', tone: 'secondary' });
    expect(historyOutcomeLabel('accepted')).toEqual({ label: 'Accepted', tone: 'outline' });
    expect(historyOutcomeLabel('not_loaded')).toEqual({ label: 'Was not loaded', tone: 'outline' });
    expect(historyOutcomeLabel('something_new')).toEqual({ label: 'something_new', tone: 'outline' });
  });
});

describe('formatHistoryTime', () => {
  const now = new Date('2026-10-21T12:00:00Z');
  it('within a day: relative, with the local absolute time beside it', () => {
    const at = '2026-10-21T11:55:00Z';
    expect(formatHistoryTime(at, now)).toEqual({ primary: '5 min ago', absolute: formatDateTime(at) });
  });
  it('older than a day: the local date and time, no relative form', () => {
    const at = '2026-10-10T08:00:00Z';
    expect(formatHistoryTime(at, now)).toEqual({ primary: formatDateTime(at, 'date'), absolute: formatDateTime(at) });
  });
});

describe('formatDurationMs', () => {
  it('milliseconds, seconds, minutes', () => {
    expect(formatDurationMs(420)).toBe('420 ms');
    expect(formatDurationMs(6800)).toBe('6.8 s');
    expect(formatDurationMs(98_400)).toBe('1 min 38 s');
    expect(formatDurationMs(120_000)).toBe('2 min');
    expect(formatDurationMs(null)).toBe('—');
  });
});
