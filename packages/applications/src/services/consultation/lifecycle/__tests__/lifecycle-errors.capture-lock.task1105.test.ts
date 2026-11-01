/**
 * TASK-1105 L0 — the two coded 409s of the exclusive capture lock and "stop is final", and the
 * holder allow-list (AC-3): whatever record the caller hands in, only the five allowed keys reach
 * the wire.
 */
import { ConflictException } from '@nestjs/common';
import { CAPTURE_HELD_HOLDER_KEYS, CAPTURE_LOCK_ERROR_CODES, type CaptureHeldHolder } from '@arcaai/types';
import { describe, expect, it } from 'vitest';
import { CAPTURE_HELD_MESSAGE, LifecycleConflictCode, STOP_FINAL_MESSAGE, captureHeldConflict, stopFinalConflict } from '../lifecycle-errors';

const HOLDER: CaptureHeldHolder = {
  heldSince: '2026-10-26T09:14:02.120Z',
  leaseExpiresAt: '2026-10-26T09:15:40.000Z',
  credentialClass: 'jwt',
  heldByCaller: false,
  status: 'RECORDING',
};

describe('TASK-1105 — capture-lock 409 codes', () => {
  it('adds CONSULTATION_CAPTURE_HELD and CONSULTATION_STOP_FINAL, equal to the shared contract', () => {
    expect(LifecycleConflictCode.CONSULTATION_CAPTURE_HELD).toBe('CONSULTATION_CAPTURE_HELD');
    expect(LifecycleConflictCode.CONSULTATION_STOP_FINAL).toBe('CONSULTATION_STOP_FINAL');
    expect(LifecycleConflictCode.CONSULTATION_CAPTURE_HELD).toBe(CAPTURE_LOCK_ERROR_CODES.CONSULTATION_CAPTURE_HELD);
    expect(LifecycleConflictCode.CONSULTATION_STOP_FINAL).toBe(CAPTURE_LOCK_ERROR_CODES.CONSULTATION_STOP_FINAL);
  });

  it('keeps every pre-TASK-1105 code', () => {
    expect(LifecycleConflictCode).toMatchObject({
      CONSULTATION_CLOSED: 'CONSULTATION_CLOSED',
      CONSULTATION_NOT_RECORDABLE: 'CONSULTATION_NOT_RECORDABLE',
      STT_SESSION_NOT_ACTIVE: 'STT_SESSION_NOT_ACTIVE',
      GUARDRAIL_HOLD: 'GUARDRAIL_HOLD',
    });
  });
});

describe('captureHeldConflict (AC-2, AC-3)', () => {
  it('is a 409 { code, message, holder }', () => {
    const error = captureHeldConflict(HOLDER);
    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toEqual({ code: 'CONSULTATION_CAPTURE_HELD', message: CAPTURE_HELD_MESSAGE, holder: HOLDER });
    expect(CAPTURE_HELD_MESSAGE).toBe('Capture is held by another live session. Retry with takeover: true to take it over.');
  });

  it('serialises the holder from the allow-list only: ids, principals and extra keys never leak', () => {
    const leaky = {
      ...HOLDER,
      sessionIds: ['stt_a'],
      captureGroupId: 'g-1',
      principalId: 'user-1',
      principal: { credentialClass: 'jwt', principalId: 'user-1' },
      holderKey: 'session:stt_a',
    } as CaptureHeldHolder;
    const body = captureHeldConflict(leaky).getResponse() as { holder: Record<string, unknown> };
    expect(Object.keys(body.holder)).toEqual([...CAPTURE_HELD_HOLDER_KEYS]);
    expect(body.holder).toEqual(HOLDER);
  });

  it('carries a derived (Redis-down) holder with null lease and credential fields', () => {
    const derived: CaptureHeldHolder = { ...HOLDER, leaseExpiresAt: null, credentialClass: null };
    expect((captureHeldConflict(derived).getResponse() as { holder: unknown }).holder).toEqual(derived);
  });
});

describe('stopFinalConflict (AC-13)', () => {
  it('is a 409 { code, message, status: STOPPED } pointing at open / reopen', () => {
    const error = stopFinalConflict();
    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toEqual({ code: 'CONSULTATION_STOP_FINAL', message: STOP_FINAL_MESSAGE, status: 'STOPPED' });
    expect(STOP_FINAL_MESSAGE).toBe(
      'Capture was stopped and is final for this encounter. Open the consultation again to start a new encounter, or reopen it.',
    );
  });
});
