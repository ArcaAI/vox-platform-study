/**
 * TASK-1105 L0 — the vox-node mirror of the exclusive-capture-lock / stop-is-final contract: the
 * shared runtime constants (re-exported from `@arcaai/types`, which the build inlines), the 409
 * bodies, the `captureHeld` flag, the `capture` read block and the `takeover` start option — all
 * reachable from the PACKAGE ROOT.
 */
import * as types from '@arcaai/types';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  CAPTURE_HOLDER_CREDENTIAL_CLASSES,
  CAPTURE_LIFECYCLE_EVENT_TYPES,
  CAPTURE_LOCK_ERROR_CODES,
  CAPTURE_TAKEN_OVER_CLOSE_CODE,
  CAPTURE_TAKEN_OVER_CLOSE_REASON,
  type CaptureHeldConflictBody,
  type CaptureHeldHolder,
  type CaptureHolderCredentialClass,
  type CaptureLifecycleEventType,
  type CaptureLockErrorCode,
  type CaptureState,
  type ConsultationCaptureView,
  type ConsultationLifecycleFields,
  type LifecycleEvent,
  type LifecycleEventType,
  type StartCaptureOptions,
  type StopFinalConflictBody,
} from '../consultation-lifecycle';
import * as typesBarrel from '../index';
import * as root from '../../index';

describe('vox-node capture-lock contract (TASK-1105)', () => {
  it('re-exports the shared runtime half unchanged', () => {
    expect(CAPTURE_LOCK_ERROR_CODES).toBe(types.CAPTURE_LOCK_ERROR_CODES);
    expect(CAPTURE_LIFECYCLE_EVENT_TYPES).toBe(types.CAPTURE_LIFECYCLE_EVENT_TYPES);
    expect(CAPTURE_HOLDER_CREDENTIAL_CLASSES).toBe(types.CAPTURE_HOLDER_CREDENTIAL_CLASSES);
    expect(CAPTURE_TAKEN_OVER_CLOSE_CODE).toBe(4409);
    expect(CAPTURE_TAKEN_OVER_CLOSE_REASON).toBe('CAPTURE_TAKEN_OVER');
  });

  it('is reachable from the types barrel and the package root', () => {
    for (const barrel of [typesBarrel, root] as const) {
      expect(barrel.CAPTURE_LOCK_ERROR_CODES).toBe(types.CAPTURE_LOCK_ERROR_CODES);
      expect(barrel.CAPTURE_LIFECYCLE_EVENT_TYPES).toBe(types.CAPTURE_LIFECYCLE_EVENT_TYPES);
      expect(barrel.CAPTURE_HOLDER_CREDENTIAL_CLASSES).toBe(types.CAPTURE_HOLDER_CREDENTIAL_CLASSES);
      expect(barrel.CAPTURE_TAKEN_OVER_CLOSE_CODE).toBe(types.CAPTURE_TAKEN_OVER_CLOSE_CODE);
      expect(barrel.CAPTURE_TAKEN_OVER_CLOSE_REASON).toBe(types.CAPTURE_TAKEN_OVER_CLOSE_REASON);
    }
    expectTypeOf<root.CaptureHeldHolder>().toEqualTypeOf<types.CaptureHeldHolder>();
    expectTypeOf<root.CaptureHeldConflictBody>().toEqualTypeOf<types.CaptureHeldConflictBody>();
    expectTypeOf<root.StopFinalConflictBody>().toEqualTypeOf<types.StopFinalConflictBody>();
    expectTypeOf<root.ConsultationCaptureView>().toEqualTypeOf<types.ConsultationCaptureView>();
    expectTypeOf<root.CaptureLockErrorCode>().toEqualTypeOf<types.CaptureLockErrorCode>();
    expectTypeOf<root.CaptureLifecycleEventType>().toEqualTypeOf<types.CaptureLifecycleEventType>();
    expectTypeOf<root.CaptureHolderCredentialClass>().toEqualTypeOf<types.CaptureHolderCredentialClass>();
    expectTypeOf<root.StartCaptureOptions['takeover']>().toEqualTypeOf<boolean | undefined>();
  });

  it('types the 409 bodies, the holder and the events as the gateway does', () => {
    expectTypeOf<CaptureHeldConflictBody['holder']>().toEqualTypeOf<CaptureHeldHolder>();
    expectTypeOf<CaptureHeldHolder['credentialClass']>().toEqualTypeOf<CaptureHolderCredentialClass | null>();
    expectTypeOf<StopFinalConflictBody['code']>().toEqualTypeOf<'CONSULTATION_STOP_FINAL'>();
    expectTypeOf<CaptureLockErrorCode>().toEqualTypeOf<'CONSULTATION_CAPTURE_HELD' | 'CONSULTATION_STOP_FINAL'>();
    expectTypeOf<CaptureLifecycleEventType>().toMatchTypeOf<LifecycleEventType>();
    expectTypeOf<LifecycleEvent['captureHeld']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<CaptureState['captureHeld']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<ConsultationLifecycleFields['capture']>().toEqualTypeOf<ConsultationCaptureView | undefined>();
  });

  it('start accepts takeover', () => {
    const options: StartCaptureOptions = { takeover: true };
    expect(options.takeover).toBe(true);
    expectTypeOf<StartCaptureOptions['takeover']>().toEqualTypeOf<boolean | undefined>();
  });
});
