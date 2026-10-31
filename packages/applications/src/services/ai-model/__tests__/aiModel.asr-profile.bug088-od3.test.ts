/**
 * BUG-058 OD-3 + BUG-088 OD-1 — the admin write side of the four new `_metadata.asr` members.
 * The DTO validates against the SAME range table `parseAiModelAsrProfile` reads with.
 */
import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AsrProfileRequest } from '../dto';

describe('AsrProfileRequest — batch poll cadence + supportsRealtime', () => {
  it('accepts the four members within range', async () => {
    const dto = plainToInstance(AsrProfileRequest, {
      batchPollIntervalSec: 2,
      batchPollMaxIntervalSec: 15,
      batchDeadlineMarginSec: 0,
      supportsRealtime: true,
    });
    expect(await validate(dto)).toHaveLength(0);
  });

  it.each([
    ['batchPollIntervalSec', 0],
    ['batchPollIntervalSec', 61],
    ['batchPollMaxIntervalSec', 301],
    ['batchDeadlineMarginSec', -1],
    ['supportsRealtime', 'yes'],
  ])('rejects %s = %j', async (field, value) => {
    const errors = await validate(plainToInstance(AsrProfileRequest, { [field]: value }));
    expect(errors.map((e) => e.property)).toEqual([field]);
  });
});
