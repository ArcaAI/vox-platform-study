import type { CaptureHeldHolder, ConsultationCaptureView, ConsultationStatus } from '@arcaai/types';
import { isSameCapturePrincipal, type CaptureLease, type CapturePrincipal } from './consultation-capture-lock.interface';

/**
 * TASK-1105 (AC-3) — the holder a refused caller may learn, built field by field from the
 * allow-list (`CAPTURE_HELD_HOLDER_KEYS`): never a session id, group id or principal id.
 */
export function toCaptureHeldHolder(lease: CaptureLease, caller: CapturePrincipal | undefined, status: ConsultationStatus): CaptureHeldHolder {
  return {
    heldSince: lease.since,
    leaseExpiresAt: lease.leaseExpiresAt,
    credentialClass: lease.principal.credentialClass,
    heldByCaller: caller ? isSameCapturePrincipal(lease.principal, caller) : false,
    status,
  };
}

/** AC-9 — `GET consultations/:id` `capture`: the lease as the reader may see it. */
export function toCaptureView(lease: CaptureLease | null, caller: CapturePrincipal | undefined): ConsultationCaptureView {
  if (!lease) return { held: false };
  return {
    held: true,
    heldSince: lease.since,
    leaseExpiresAt: lease.leaseExpiresAt,
    heldByCaller: caller ? isSameCapturePrincipal(lease.principal, caller) : false,
  };
}
