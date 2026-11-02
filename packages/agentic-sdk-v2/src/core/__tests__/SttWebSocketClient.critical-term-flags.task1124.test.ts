/**
 * TASK-1124 — the browser SDK keeps the critical-term flags on a final and never touches its text.
 *
 * @vitest-environment jsdom
 */

import { describe, expect, it } from 'vitest';
import { SttWebSocketClient } from '../SttWebSocketClient';

const normalize = (msg: Record<string, unknown>) =>
  (SttWebSocketClient as unknown as { normalizeTranscript(m: unknown): Record<string, unknown> }).normalizeTranscript({
    type: 'transcript',
    text: 'now abouts 366kg',
    startTime: 0,
    endTime: 1,
    isFinal: true,
    ...msg,
  });

const FLAG = { kind: 'quantity_out_of_band', reason: 'weight_kg', start: 11, end: 16, text: '366kg' };

describe('normalizeTranscript — criticalTermFlags', () => {
  it('keeps well-formed flags beside unchanged text', () => {
    const result = normalize({ criticalTermFlags: [FLAG] });
    expect(result.text).toBe('now abouts 366kg');
    expect(result.criticalTermFlags).toEqual([FLAG]);
  });

  it.each([[undefined], ['x'], [[]], [[{ kind: 1 }]]])('%j adds no key and keeps the caption', (value) => {
    const result = normalize({ criticalTermFlags: value });
    expect(result.text).toBe('now abouts 366kg');
    expect(result).not.toHaveProperty('criticalTermFlags');
  });
});
