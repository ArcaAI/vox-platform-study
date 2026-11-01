/**
 * TASK-1100 L1 — the coded 400s of a capture-group `start` (AC-2). The existing 409 vocabulary
 * (`STT_SESSION_NOT_ACTIVE` for a session that is not live) is unchanged.
 */
import { BadRequestException, ConflictException } from '@nestjs/common';
import { CAPTURE_GROUP_ERROR_CODES } from '@arcaai/types';
import { describe, expect, it } from 'vitest';
import { LifecycleBadRequestCode, LifecycleConflictCode, lifecycleBadRequest, lifecycleConflict } from '../lifecycle-errors';

describe('TASK-1100 — lifecycle 400 codes', () => {
  it('names the three start refusals, verbatim and equal to the shared contract', () => {
    expect(LifecycleBadRequestCode).toEqual({
      START_SESSION_TARGET_CONFLICT: 'START_SESSION_TARGET_CONFLICT',
      CAPTURE_GROUP_INVALID: 'CAPTURE_GROUP_INVALID',
      CAPTURE_GROUP_TOO_LARGE: 'CAPTURE_GROUP_TOO_LARGE',
    });
    expect(LifecycleBadRequestCode.START_SESSION_TARGET_CONFLICT).toBe(CAPTURE_GROUP_ERROR_CODES.START_SESSION_TARGET_CONFLICT);
    expect(LifecycleBadRequestCode.CAPTURE_GROUP_INVALID).toBe(CAPTURE_GROUP_ERROR_CODES.CAPTURE_GROUP_INVALID);
    expect(LifecycleBadRequestCode.CAPTURE_GROUP_TOO_LARGE).toBe(CAPTURE_GROUP_ERROR_CODES.CAPTURE_GROUP_TOO_LARGE);
  });

  it('lifecycleBadRequest is a 400 whose body carries code, message and details', () => {
    const error = lifecycleBadRequest(LifecycleBadRequestCode.CAPTURE_GROUP_TOO_LARGE, 'Too many microphones.', { max: 3, requested: 4 });
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getStatus()).toBe(400);
    expect(error.getResponse()).toEqual({ code: 'CAPTURE_GROUP_TOO_LARGE', message: 'Too many microphones.', max: 3, requested: 4 });
  });

  it('a session that is not live stays a 409 STT_SESSION_NOT_ACTIVE', () => {
    const error = lifecycleConflict(LifecycleConflictCode.STT_SESSION_NOT_ACTIVE, 'not live');
    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({ code: 'STT_SESSION_NOT_ACTIVE' });
  });
});
