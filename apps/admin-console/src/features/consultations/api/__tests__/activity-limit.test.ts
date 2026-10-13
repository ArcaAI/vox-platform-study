/** The gateway's activity feed pages at most 100 entries (a larger `limit` is a 400); the console never asks for more. */
import { describe, expect, it } from 'vitest';
import { ACTIVITY_MAX_LIMIT, buildActivityParams } from '../activity';

describe('buildActivityParams limit', () => {
  it('caps the page size at the gateway maximum', () => {
    expect(ACTIVITY_MAX_LIMIT).toBe(100);
    expect(buildActivityParams({ limit: 200 }).limit).toBe(100);
  });

  it('passes a limit within range through and leaves an absent one absent', () => {
    expect(buildActivityParams({ limit: 40 }).limit).toBe(40);
    expect(buildActivityParams({}).limit).toBeUndefined();
  });
});
