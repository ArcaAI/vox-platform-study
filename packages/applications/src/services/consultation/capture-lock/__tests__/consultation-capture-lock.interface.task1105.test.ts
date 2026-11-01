/**
 * TASK-1105 L0 — the frozen capture-lock service contract: the DI token, the holder identity
 * (a capture GROUP is ONE holder, TASK-1100), the principal vocabulary (PB-1) and the result
 * unions every lane codes against. The takeover reason on the existing supersede event.
 */
import type { CaptureHolderCredentialClass } from '@arcaai/types';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ClinicalCredentialClass } from '../../summary/clinician-attribution';
import {
  STT_SESSION_TAKEOVER_REASON,
  type SttSessionSupersededEvent,
  type SttSessionSupersedeReason,
} from '../../consultation/stt-session-superseded.event';
import {
  IConsultationCaptureLockServiceToken,
  captureHolderKey,
  isSameCaptureHolder,
  isSameCapturePrincipal,
  type CaptureClaimResult,
  type CaptureLease,
  type CaptureLockPolicy,
  type CapturePeekResult,
  type CapturePrincipal,
  type CaptureReleaseResult,
  type CaptureRenewResult,
  type IConsultationCaptureLockService,
} from '../consultation-capture-lock.interface';

describe('DI token', () => {
  it('is a unique symbol', () => {
    expect(typeof IConsultationCaptureLockServiceToken).toBe('symbol');
    expect(IConsultationCaptureLockServiceToken.toString()).toBe('Symbol(IConsultationCaptureLockService)');
  });
});

describe('holder identity — a capture group is ONE holder', () => {
  it('a grouped session holds as its group; an ungrouped one as itself', () => {
    expect(captureHolderKey({ sessionId: 'stt_a', captureGroupId: 'g-1' })).toBe('group:g-1');
    expect(captureHolderKey({ sessionId: 'stt_a' })).toBe('session:stt_a');
    expect(captureHolderKey({ sessionId: 'stt_a', captureGroupId: null })).toBe('session:stt_a');
    expect(captureHolderKey({ sessionId: 'stt_a', captureGroupId: '' })).toBe('session:stt_a');
  });

  it('siblings of one group (and a mic hot-swap inside it) are the same holder; another group or a lone session is not', () => {
    const sibling = { sessionId: 'stt_b', captureGroupId: 'g-1' };
    expect(isSameCaptureHolder({ sessionId: 'stt_a', captureGroupId: 'g-1' }, sibling)).toBe(true);
    expect(isSameCaptureHolder({ sessionId: 'stt_a', captureGroupId: 'g-2' }, sibling)).toBe(false);
    expect(isSameCaptureHolder({ sessionId: 'stt_b' }, sibling)).toBe(false);
    expect(isSameCaptureHolder({ sessionId: 'stt_a' }, { sessionId: 'stt_a' })).toBe(true);
    expect(isSameCaptureHolder({ sessionId: 'stt_a' }, { sessionId: 'stt_b' })).toBe(false);
  });
});

describe('principal (OD-4, AC-11, PB-1)', () => {
  it('reuses ClinicalCredentialClass, which equals the wire vocabulary', () => {
    expectTypeOf<CapturePrincipal['credentialClass']>().toEqualTypeOf<ClinicalCredentialClass>();
    expectTypeOf<ClinicalCredentialClass>().toEqualTypeOf<CaptureHolderCredentialClass>();
    expectTypeOf<CapturePrincipal>().toEqualTypeOf<{ credentialClass: ClinicalCredentialClass; principalId: string }>();
  });

  it("a service account acting for clinician X and X's JWT are different principals", () => {
    const jwt: CapturePrincipal = { credentialClass: 'jwt', principalId: 'user-x' };
    expect(isSameCapturePrincipal(jwt, { credentialClass: 'jwt', principalId: 'user-x' })).toBe(true);
    expect(isSameCapturePrincipal(jwt, { credentialClass: 'service-account', principalId: 'user-x' })).toBe(false);
    expect(isSameCapturePrincipal(jwt, { credentialClass: 'jwt', principalId: 'user-y' })).toBe(false);
  });
});

describe('service contract (types)', () => {
  it('claim / renew / release / peek / resolvePolicy, all resolving (never throwing)', () => {
    expectTypeOf<IConsultationCaptureLockService['claim']>().returns.toEqualTypeOf<Promise<CaptureClaimResult>>();
    expectTypeOf<IConsultationCaptureLockService['renew']>().returns.toEqualTypeOf<Promise<CaptureRenewResult>>();
    expectTypeOf<IConsultationCaptureLockService['release']>().returns.toEqualTypeOf<Promise<CaptureReleaseResult>>();
    expectTypeOf<IConsultationCaptureLockService['peek']>().returns.toEqualTypeOf<Promise<CapturePeekResult>>();
    expectTypeOf<IConsultationCaptureLockService['resolvePolicy']>().returns.toEqualTypeOf<Promise<CaptureLockPolicy>>();
  });

  it('names every outcome', () => {
    expectTypeOf<CaptureClaimResult['outcome']>().toEqualTypeOf<'acquired' | 'joined' | 'taken_over' | 'held' | 'unavailable'>();
    expectTypeOf<CaptureRenewResult['outcome']>().toEqualTypeOf<'renewed' | 'lost' | 'absent' | 'unavailable'>();
    expectTypeOf<CaptureReleaseResult['outcome']>().toEqualTypeOf<'released' | 'retained' | 'not_holder' | 'absent' | 'unavailable'>();
    expectTypeOf<CapturePeekResult['outcome']>().toEqualTypeOf<'held' | 'free' | 'unavailable'>();
    expectTypeOf<Extract<CaptureClaimResult, { outcome: 'taken_over' }>['replaced']>().toEqualTypeOf<CaptureLease>();
    expectTypeOf<CaptureLockPolicy>().toEqualTypeOf<{ exclusive: boolean; leaseSeconds: number }>();
  });
});

describe('STT_SESSION_SUPERSEDED_EVENT — takeover reason (AC-4)', () => {
  it('carries an optional reason; absent = a plain re-bind, takeover = a capture takeover', () => {
    expect(STT_SESSION_TAKEOVER_REASON).toBe('takeover');
    expectTypeOf<SttSessionSupersedeReason>().toEqualTypeOf<'takeover'>();
    expectTypeOf<SttSessionSupersededEvent['reason']>().toEqualTypeOf<SttSessionSupersedeReason | undefined>();
  });
});
