/**
 * TASK-1068 — the governing-run watcher follows the consultation's auto-close, not a fixed 6 h.
 */
import { describe, expect, it } from 'vitest';
import { GOVERNING_RUN_WATCH_BACKSTOP_MS, GOVERNING_RUN_WATCH_GRACE_MS, governingRunWatchDeadline } from '../governing-run-watch';

const NOW = new Date('2026-10-14T10:00:00Z');
const MIN = 60_000;

describe('governingRunWatchDeadline', () => {
  it('idle mode: last activity + idle window + grace', () => {
    const lastActivityAt = new Date(NOW.getTime() - 10 * MIN);
    const deadline = governingRunWatchDeadline({
      autoClose: { mode: 'idle', idleMinutes: 120, dailyAt: null },
      timeZone: 'UTC',
      lastActivityAt,
      closedAt: null,
      now: NOW,
      watchStartedAt: NOW,
    });
    expect(deadline.getTime()).toBe(lastActivityAt.getTime() + 120 * MIN + GOVERNING_RUN_WATCH_GRACE_MS);
  });

  it('an invalid or absent policy serves the platform default (12 h idle)', () => {
    const deadline = governingRunWatchDeadline({
      autoClose: undefined,
      timeZone: undefined,
      lastActivityAt: NOW,
      closedAt: null,
      now: NOW,
      watchStartedAt: NOW,
    });
    expect(deadline.getTime()).toBe(NOW.getTime() + 720 * MIN + GOVERNING_RUN_WATCH_GRACE_MS);
  });

  it('daily mode: the next dailyAt in the tenant time zone + grace', () => {
    // 10:00Z is 15:30 in Asia/Kolkata; the next 18:00 there is 12:30Z the same day.
    const deadline = governingRunWatchDeadline({
      autoClose: { mode: 'daily', idleMinutes: 720, dailyAt: '18:00' },
      timeZone: 'Asia/Kolkata',
      lastActivityAt: NOW,
      closedAt: null,
      now: NOW,
      watchStartedAt: NOW,
    });
    expect(deadline.toISOString()).toBe(new Date(Date.parse('2026-10-14T12:30:00Z') + GOVERNING_RUN_WATCH_GRACE_MS).toISOString());
  });

  it('a closed consultation keeps the watcher only for the grace window after the close', () => {
    const closedAt = new Date(NOW.getTime() - 5 * MIN);
    const deadline = governingRunWatchDeadline({
      autoClose: { mode: 'idle', idleMinutes: 10_080, dailyAt: null },
      timeZone: 'UTC',
      lastActivityAt: closedAt,
      closedAt,
      now: NOW,
      watchStartedAt: NOW,
    });
    expect(deadline.getTime()).toBe(closedAt.getTime() + GOVERNING_RUN_WATCH_GRACE_MS);
  });

  it('never past the backstop (7 days + grace from when the watcher attached), however recent the activity', () => {
    const watchStartedAt = new Date(NOW.getTime() - 7 * 24 * 60 * MIN);
    const deadline = governingRunWatchDeadline({
      autoClose: { mode: 'idle', idleMinutes: 10_080, dailyAt: null },
      timeZone: 'UTC',
      lastActivityAt: NOW,
      closedAt: null,
      now: NOW,
      watchStartedAt,
    });
    expect(deadline.getTime()).toBe(watchStartedAt.getTime() + GOVERNING_RUN_WATCH_BACKSTOP_MS);
    expect(GOVERNING_RUN_WATCH_BACKSTOP_MS).toBe(10_080 * MIN + 30 * MIN);
  });
});
