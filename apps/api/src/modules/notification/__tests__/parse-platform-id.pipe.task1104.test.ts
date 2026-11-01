import { describe, expect, it } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { ParsePlatformIdPipe } from '../pipes/parse-platform-id.pipe';

describe('ParsePlatformIdPipe (TASK-1104)', () => {
  const SEEDED = '70000000-0000-0000-0000-000000000040';
  it('accepts platform ids without an RFC version nibble', () => {
    expect(new ParsePlatformIdPipe().transform(SEEDED)).toBe(SEEDED);
  });
  it('rejects non-ids with a 400', () => {
    expect(() => new ParsePlatformIdPipe().transform('nope')).toThrow(BadRequestException);
  });
  it('optional: undefined passes through; required: undefined is a 400', () => {
    expect(new ParsePlatformIdPipe({ optional: true }).transform(undefined)).toBeUndefined();
    expect(() => new ParsePlatformIdPipe().transform(undefined)).toThrow(BadRequestException);
  });
});
