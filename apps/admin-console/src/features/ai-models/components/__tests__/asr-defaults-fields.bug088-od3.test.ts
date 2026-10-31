/**
 * BUG-058 OD-3 + BUG-088 OD-1 — the ASR defaults form must round-trip the four new members,
 * or a save from the edit sheet would ERASE the seeded values (the form rebuilds the profile
 * from its own fields).
 */
import { describe, expect, it } from 'vitest';
import { AI_MODEL_ASR_PROFILE_BATCH_RANGES } from '../../api/types';
import { asrValuesFromProfile, hasAsrValidationError, toAsrProfileRequest } from '../asr-defaults-fields';

describe('ASR defaults form — batch cadence + supportsRealtime', () => {
  it('round-trips the four members', () => {
    const profile = {
      maxDecodeWindowSec: 30,
      batchPollIntervalSec: 2,
      batchPollMaxIntervalSec: 15,
      batchDeadlineMarginSec: 15,
      supportsRealtime: true,
    };
    expect(toAsrProfileRequest(asrValuesFromProfile(profile))).toEqual(profile);
  });

  it('keeps an explicit supportsRealtime=false and omits the members nobody set', () => {
    const values = asrValuesFromProfile({ supportsRealtime: false });
    expect(toAsrProfileRequest(values)).toEqual({ supportsRealtime: false });
    expect(toAsrProfileRequest(asrValuesFromProfile({}))).toBeNull();
  });

  it('flags an out-of-range cadence', () => {
    expect(AI_MODEL_ASR_PROFILE_BATCH_RANGES.batchPollIntervalSec).toEqual({ min: 1, max: 60 });
    expect(hasAsrValidationError({ ...asrValuesFromProfile({}), batchPollIntervalSec: '0' })).toBe(true);
  });
});
