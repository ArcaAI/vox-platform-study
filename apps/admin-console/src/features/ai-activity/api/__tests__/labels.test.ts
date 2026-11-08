import { describe, expect, it } from 'vitest';
import { attemptLabel, errorClassLabel, tierLabel, windowRange } from '../labels';

describe('activity labels', () => {
  it('names the serving tier with its step number', () => {
    expect(tierLabel('primary')).toBe('1 · Selected');
    expect(tierLabel('platform-default')).toBe('4 · Platform default');
    expect(tierLabel(null)).toBe('—');
  });

  it('labels retries after the first attempt', () => {
    expect(attemptLabel(1)).toBe('1');
    expect(attemptLabel(3)).toBe('Retry 2');
  });

  it('turns an error class into words, preferring the HTTP status', () => {
    expect(errorClassLabel('ConnectError', null)).toBe('Connect');
    expect(errorClassLabel('ReadTimeout', null)).toBe('Read Timeout');
    expect(errorClassLabel('HttpStatusError', 503)).toBe('HTTP 503');
    expect(errorClassLabel(null, null)).toBe('—');
  });

  it('anchors a window on the minute and never exceeds seven days', () => {
    const now = Date.parse('2026-11-08T09:00:42.500Z');
    const day = windowRange('24h', now);
    expect(day.to).toBe('2026-11-08T09:00:00.000Z');
    expect(day.from).toBe('2026-11-07T09:00:00.000Z');
    const week = windowRange('7d', now);
    expect(Date.parse(week.to) - Date.parse(week.from)).toBeLessThanOrEqual(7 * 86_400_000);
  });
});
