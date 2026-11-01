/**
 * TASK-1105 L0 — the frozen exclusive-capture-lock and "stop is final" wire contract: the two
 * 409 codes and their bodies, the PHI-free holder allow-list (AC-3, PB-1), the two state-only
 * capture events (AC-4, AC-8; PB-2), the `captureHeld` flag (AC-9), the GET `capture` block and the
 * takeover close frame (AC-4). Types and constants only.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  CAPTURE_HELD_HOLDER_KEYS,
  CAPTURE_HOLDER_CREDENTIAL_CLASSES,
  CAPTURE_LIFECYCLE_EVENT_TYPES,
  CAPTURE_LOCK_ERROR_CODES,
  CAPTURE_TAKEN_OVER_CLOSE_CODE,
  CAPTURE_TAKEN_OVER_CLOSE_REASON,
  LIFECYCLE_EVENT_TYPES,
  type CaptureHeldConflictBody,
  type CaptureHeldHolder,
  type CaptureHolderCredentialClass,
  type CaptureLifecycleEventType,
  type CaptureState,
  type ConsultationCaptureView,
  type ConsultationLifecycleFields,
  type ConsultationStatus,
  type LifecycleEvent,
  type LifecycleEventType,
  type StopFinalConflictBody,
} from '../consultation-lifecycle.js';
import * as barrel from '../index.js';

describe('capture-lock refusal codes', () => {
  it('names exactly the two 409 codes', () => {
    expect(CAPTURE_LOCK_ERROR_CODES).toEqual({
      CONSULTATION_CAPTURE_HELD: 'CONSULTATION_CAPTURE_HELD',
      CONSULTATION_STOP_FINAL: 'CONSULTATION_STOP_FINAL',
    });
  });

  it('types the two 409 bodies', () => {
    expectTypeOf<CaptureHeldConflictBody>().toEqualTypeOf<{
      code: 'CONSULTATION_CAPTURE_HELD';
      message: string;
      holder: CaptureHeldHolder;
    }>();
    expectTypeOf<StopFinalConflictBody>().toEqualTypeOf<{
      code: 'CONSULTATION_STOP_FINAL';
      message: string;
      status: 'STOPPED';
    }>();
  });
});

describe('holder (AC-3, PB-1): an allow-list with no ids and no PHI', () => {
  it('carries exactly heldSince, leaseExpiresAt, credentialClass, heldByCaller, status', () => {
    expect([...CAPTURE_HELD_HOLDER_KEYS]).toEqual(['heldSince', 'leaseExpiresAt', 'credentialClass', 'heldByCaller', 'status']);
    expectTypeOf<keyof CaptureHeldHolder>().toEqualTypeOf<(typeof CAPTURE_HELD_HOLDER_KEYS)[number]>();
  });

  it('types each field; the lease and credential fields are null for a derived (Redis-down) holder', () => {
    expectTypeOf<CaptureHeldHolder>().toEqualTypeOf<{
      heldSince: string;
      leaseExpiresAt: string | null;
      credentialClass: CaptureHolderCredentialClass | null;
      heldByCaller: boolean;
      status: ConsultationStatus;
    }>();
  });

  it('reuses the clinical credential-class vocabulary (jwt / service-account / api-key)', () => {
    expect([...CAPTURE_HOLDER_CREDENTIAL_CLASSES]).toEqual(['jwt', 'service-account', 'api-key']);
    expectTypeOf<CaptureHolderCredentialClass>().toEqualTypeOf<'jwt' | 'service-account' | 'api-key'>();
  });
});

describe('capture events (AC-4, AC-8)', () => {
  it('are capture_taken_over and capture_released, both members of the lifecycle event list', () => {
    expect([...CAPTURE_LIFECYCLE_EVENT_TYPES]).toEqual(['capture_taken_over', 'capture_released']);
    for (const type of CAPTURE_LIFECYCLE_EVENT_TYPES) expect(LIFECYCLE_EVENT_TYPES).toContain(type);
    expectTypeOf<CaptureLifecycleEventType>().toEqualTypeOf<'capture_taken_over' | 'capture_released'>();
    expectTypeOf<CaptureLifecycleEventType>().toMatchTypeOf<LifecycleEventType>();
  });
});

describe('captureHeld (AC-9)', () => {
  it('is an optional boolean on lifecycle frames and on CaptureState', () => {
    expectTypeOf<LifecycleEvent['captureHeld']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<CaptureState['captureHeld']>().toEqualTypeOf<boolean | undefined>();
  });

  it('GET consultations/:id exposes an optional capture block', () => {
    expectTypeOf<ConsultationLifecycleFields['capture']>().toEqualTypeOf<ConsultationCaptureView | undefined>();
    expectTypeOf<ConsultationCaptureView>().toEqualTypeOf<{
      held: boolean;
      heldSince?: string;
      leaseExpiresAt?: string;
      heldByCaller?: boolean;
    }>();
  });
});

describe('takeover close frame (AC-4)', () => {
  it('is close code 4409 with reason CAPTURE_TAKEN_OVER', () => {
    expect(CAPTURE_TAKEN_OVER_CLOSE_CODE).toBe(4409);
    expect(CAPTURE_TAKEN_OVER_CLOSE_REASON).toBe('CAPTURE_TAKEN_OVER');
  });
});

describe('package barrel', () => {
  it('re-exports the runtime half', () => {
    expect(barrel.CAPTURE_LOCK_ERROR_CODES).toBe(CAPTURE_LOCK_ERROR_CODES);
    expect(barrel.CAPTURE_HELD_HOLDER_KEYS).toBe(CAPTURE_HELD_HOLDER_KEYS);
    expect(barrel.CAPTURE_HOLDER_CREDENTIAL_CLASSES).toBe(CAPTURE_HOLDER_CREDENTIAL_CLASSES);
    expect(barrel.CAPTURE_LIFECYCLE_EVENT_TYPES).toBe(CAPTURE_LIFECYCLE_EVENT_TYPES);
    expect(barrel.CAPTURE_TAKEN_OVER_CLOSE_CODE).toBe(CAPTURE_TAKEN_OVER_CLOSE_CODE);
    expect(barrel.CAPTURE_TAKEN_OVER_CLOSE_REASON).toBe(CAPTURE_TAKEN_OVER_CLOSE_REASON);
  });
});
