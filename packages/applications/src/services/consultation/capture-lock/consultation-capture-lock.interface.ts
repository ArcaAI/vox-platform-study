/**
 * TASK-1105 — the EXCLUSIVE CAPTURE LOCK contract (frozen in lane L0; the Redis implementation is
 * lane L1's `ConsultationCaptureLockService`, the gateway renew/release is lane L2's).
 *
 * ## What is locked
 *
 * One lease per consultation, held by ONE holder: the live capture of that consultation. Since
 * TASK-1100 a consultation's capture may be a capture GROUP of N member sessions (one per mic,
 * one `captureGroupId`), so the holder is the GROUP when the session is grouped and the session
 * itself otherwise ({@link captureHolderKey}). Siblings of the holding group never conflict with
 * each other, and a mic hot-swap inside the group (a new member on the same `micId`) is the same
 * holder — the durable supersede still finalizes the old member (TASK-1100 rule, unchanged).
 * "A live group other than mine" is therefore `!isSameCaptureHolder(theirs, mine)`.
 *
 * ## Storage (owner OD-1; implementation detail of L1, recorded here so every lane agrees)
 *
 * - Key `consultation:capture:{tenantId}:{consultationId}` (tenant id in the key, rule 09).
 * - Value JSON `{ holderKey, captureGroupId?, sids: string[], credentialClass, principalId, since }`.
 *   No PHI. `principalId` is a credential id and never leaves the server (the holder mapper
 *   lives with L1; the wire allow-list is `CAPTURE_HELD_HOLDER_KEYS` in `@arcaai/types`).
 * - TTL = `consultation.capture.leaseSeconds` (system, `globalOnly`, default 45 s ≥ 2 × the WS
 *   resume grace). The gateway renews every `leaseSeconds / 3` per member session.
 * - Every write is an owner-checked compare-and-set Lua script through `IRedisCacheService.eval`:
 *   claim (SET if absent / same holder / takeover), renew (EXPIRE only if the caller is a member),
 *   release (remove the caller's sids; DEL only when no member is left), steal (replace a holder
 *   apps/stt reports not `active`, only if the stored value is still the one read).
 *
 * ## Settings (L1 registers the descriptors in `consultation-lifecycle.descriptors.ts`)
 *
 * | Key | Type | Scope | Default |
 * |---|---|---|---|
 * | `consultation.capture.exclusive` | boolean | tenant | `false` |
 * | `consultation.capture.leaseSeconds` | number 20–300 | system, `globalOnly` | `45` |
 * | `consultation.capture.stopIsFinal` | boolean | tenant | `false` (read by the lifecycle, not by this service) |
 *
 * ## Failure posture
 *
 * No method throws. A Redis error resolves `{ outcome: 'unavailable' }`; the lifecycle then falls
 * back to the DERIVED check (AC-10: refuse when a verified-active bound STREAMING session of
 * another holder and another principal exists — PB-3 lets the same principal through), and the
 * gateway simply keeps streaming.
 */
import type { ClinicalCredentialClass } from '../summary/clinician-attribution';

/** WHO holds the capture: the credential that claimed it (OD-4, AC-11). Never on the wire. */
export interface CapturePrincipal {
  credentialClass: ClinicalCredentialClass;
  /** The CREDENTIAL's id (`ClinicalCaller.principalId`): a user id, a `ServiceAccount.id` or an `ApiKey.id`. */
  principalId: string;
}

/** Class AND id: a service account acting for clinician X is NOT X's JWT (AC-11). */
export function isSameCapturePrincipal(a: CapturePrincipal, b: CapturePrincipal): boolean {
  return a.credentialClass === b.credentialClass && a.principalId === b.principalId;
}

/** The lease holder's identity: its capture group, or (ungrouped) its one session. */
export type CaptureHolderKey = `group:${string}` | `session:${string}`;

/** A member session of a capture, as the lifecycle (start) or the gateway (renew/release) knows it. */
export interface CaptureMemberRef {
  sessionId: string;
  /** TASK-1100 — the session's capture group; absent / null / empty for an ungrouped session. */
  captureGroupId?: string | null;
}

export function captureHolderKey(member: CaptureMemberRef): CaptureHolderKey {
  return member.captureGroupId ? `group:${member.captureGroupId}` : `session:${member.sessionId}`;
}

/** Same holder: two members of one group, or one ungrouped session with itself. */
export function isSameCaptureHolder(a: CaptureMemberRef, b: CaptureMemberRef): boolean {
  return captureHolderKey(a) === captureHolderKey(b);
}

/** The consultation a lease is for. The tenant always comes from the resolved consultation, never from a body. */
export interface CaptureLockTarget {
  tenantId: string;
  consultationId: string;
}

/** A lease as stored. Server-side only: map it to `CaptureHeldHolder` by the allow-list before it reaches a client. */
export interface CaptureLease {
  holderKey: CaptureHolderKey;
  captureGroupId?: string;
  /** The member sessions currently holding (renewing) it; at least one while the key exists. */
  sessionIds: readonly string[];
  principal: CapturePrincipal;
  /** ISO-8601 — first claim by this holder (kept across renewals and joins). */
  since: string;
  /** ISO-8601 — now + the remaining TTL when read. */
  leaseExpiresAt: string;
}

/** What `start` claims with: the session(s) it binds (one, or every named member of one group) and the caller. */
export interface CaptureClaimant {
  /** At least one. A group start names members that share `captureGroupId`. */
  sessionIds: readonly string[];
  captureGroupId?: string;
  principal: CapturePrincipal;
}

export interface CaptureClaimOptions {
  /** OD-5 — replace a different live holder (the caller already passed `verifyConsultationOwnership`). */
  takeover?: boolean;
}

/**
 * - `acquired` — the key was free, expired, or held by a STALE holder (no member reported `active`
 *   by apps/stt, AC-7) which was replaced by CAS; `replaced` is that stale holder. The only outcome
 *   a failed `start` undoes (`release(target, { sessionIds })`).
 * - `joined` — the same holder (AC-5 resume / idempotent repeat, a sibling of the holding group):
 *   the claimant's sessions were added and the TTL refreshed. Never undone by a failed start.
 * - `taken_over` — `takeover: true` replaced a different live holder; the caller must supersede
 *   `replaced.sessionIds` with reason `takeover` and publish `capture_taken_over` (AC-4).
 * - `held` — a different live holder and no takeover: answer 409 `CONSULTATION_CAPTURE_HELD`.
 * - `unavailable` — Redis failed; use the derived fallback (AC-10).
 */
export type CaptureClaimResult =
  | { outcome: 'acquired'; lease: CaptureLease; replaced?: CaptureLease }
  | { outcome: 'joined'; lease: CaptureLease }
  | { outcome: 'taken_over'; lease: CaptureLease; replaced: CaptureLease }
  | { outcome: 'held'; holder: CaptureLease }
  | { outcome: 'unavailable'; reason: string };

/**
 * - `renewed` — the caller is a member (its sid is stored, or it is a member of the holding group,
 *   in which case its sid is added): TTL extended.
 * - `lost` — the lease is held by a DIFFERENT holder: the gateway finalizes the session and closes
 *   it 4409 `CAPTURE_TAKEN_OVER`.
 * - `absent` — no lease (expired, flushed, released). Nothing is re-created (the gateway does not
 *   know the credential principal); the session keeps streaming, and the next `start` re-claims.
 * - `unavailable` — Redis failed; keep streaming.
 */
export type CaptureRenewResult =
  { outcome: 'renewed'; leaseExpiresAt: string } | { outcome: 'lost' } | { outcome: 'absent' } | { outcome: 'unavailable'; reason: string };

/**
 * - `released` — the key was deleted (no member left, or an unconditional release).
 * - `retained` — the named sessions were removed; siblings still hold the lease.
 * - `not_holder` — none of the named sessions is a member: nothing changed (compare-and-delete).
 * - `absent` — there was no lease.
 * - `unavailable` — Redis failed; the lease lapses on its TTL.
 */
export type CaptureReleaseResult =
  | { outcome: 'released' }
  | { outcome: 'retained'; lease: CaptureLease }
  | { outcome: 'not_holder' }
  | { outcome: 'absent' }
  | { outcome: 'unavailable'; reason: string };

export type CapturePeekResult = { outcome: 'held'; lease: CaptureLease } | { outcome: 'free' } | { outcome: 'unavailable'; reason: string };

/** The tenant's effective lock policy (tenant → SYSTEM → code default; `open-to-default`). */
export interface CaptureLockPolicy {
  /** `consultation.capture.exclusive`. When false nothing is claimed, renewed or released. */
  exclusive: boolean;
  /** `consultation.capture.leaseSeconds`. */
  leaseSeconds: number;
}

export interface IConsultationCaptureLockService {
  /** OD-1/OD-5 — claim the lease for the claimant (see {@link CaptureClaimResult}). Only `start` claims (OD-3). */
  claim(target: CaptureLockTarget, claimant: CaptureClaimant, options?: CaptureClaimOptions): Promise<CaptureClaimResult>;
  /** Extend the lease for one member session (the WS gateway, every `leaseSeconds / 3`). */
  renew(target: CaptureLockTarget, member: CaptureMemberRef): Promise<CaptureRenewResult>;
  /**
   * AC-8. With `scope`: remove those member sessions, deleting the key when none is left (the WS
   * finalize of a member, a failed start's undo). Without: delete unconditionally (`stop`,
   * `close`, `approve`, after persist).
   */
  release(target: CaptureLockTarget, scope?: { sessionIds: readonly string[] }): Promise<CaptureReleaseResult>;
  /** Read the lease without changing it (OD-4 no-`sessionId` start, `GET consultations/:id` `capture`, AC-9 `captureHeld`). */
  peek(target: CaptureLockTarget): Promise<CapturePeekResult>;
  /** The tenant's policy, so a caller (the gateway at handshake) needs no settings read of its own. */
  resolvePolicy(tenantId: string): Promise<CaptureLockPolicy>;
}

export const IConsultationCaptureLockServiceToken = Symbol('IConsultationCaptureLockService');
