/**
 * BUG-058 OD-3 + BUG-088 OD-1 — two model facts on `AiModel._metadata.asr`:
 *
 * - the async batch poll cadence (`batchPollIntervalSec`, `batchPollMaxIntervalSec`,
 *   `batchDeadlineMarginSec`) — tuning, so an out-of-range value is dropped and named and the
 *   runtime's own constant stands;
 * - `supportsRealtime` — whether an OPENAI-format endpoint speaks the Realtime WebSocket.
 *   Absent = REST-only (OD-2); only a boolean is accepted.
 */
import { describe, expect, it } from 'vitest';
import { AI_MODEL_ASR_PROFILE_BATCH_RANGES, parseAiModelAsrProfile } from '../asr-model-profile.js';

describe('parseAiModelAsrProfile — batch poll cadence (BUG-058 OD-3)', () => {
  it('publishes one range table for the API validator and the admin UI', () => {
    expect(AI_MODEL_ASR_PROFILE_BATCH_RANGES).toEqual({
      batchPollIntervalSec: { min: 1, max: 60 },
      batchPollMaxIntervalSec: { min: 1, max: 300 },
      batchDeadlineMarginSec: { min: 0, max: 300 },
    });
  });

  it('keeps in-range values beside the decode window', () => {
    const raw = { maxDecodeWindowSec: 30, batchPollIntervalSec: 2, batchPollMaxIntervalSec: 15, batchDeadlineMarginSec: 15 };
    expect(parseAiModelAsrProfile(raw)).toEqual({ profile: raw, rejected: [] });
  });

  it.each([
    ['batchPollIntervalSec', 0],
    ['batchPollIntervalSec', 61],
    ['batchPollMaxIntervalSec', 301],
    ['batchDeadlineMarginSec', -1],
    ['batchDeadlineMarginSec', '15'],
  ])('drops and names %s = %j', (key, value) => {
    expect(parseAiModelAsrProfile({ [key]: value })).toEqual({ profile: {}, rejected: [key] });
  });
});

describe('parseAiModelAsrProfile — supportsRealtime (BUG-088 OD-1)', () => {
  it.each([true, false])('keeps %s', (supportsRealtime) => {
    expect(parseAiModelAsrProfile({ supportsRealtime })).toEqual({ profile: { supportsRealtime }, rejected: [] });
  });

  it.each(['true', 1, null])('drops and names a non-boolean %j', (supportsRealtime) => {
    expect(parseAiModelAsrProfile({ supportsRealtime })).toEqual({ profile: {}, rejected: ['supportsRealtime'] });
  });
});
