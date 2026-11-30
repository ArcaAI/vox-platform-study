/**
 * TASK-1188 Phase 2 follow-up — an EXPLICIT gate that admits every model, for suites that test
 * something other than eligibility.
 *
 * An unwired gate now fails closed (503 `ELIGIBILITY_GATE_UNAVAILABLE`), so a fixture that used to
 * get "admit everything" by wiring nothing must say so. These helpers are that statement; the
 * eligibility rules themselves are proven by the `*.availability.*` suites and the J1 contract test.
 */
import { vi } from 'vitest';

/** A model gate whose every check admits. */
export const permissiveModelGate = () => ({
  prefetch: vi.fn(async () => undefined),
  check: vi.fn(async () => ({ available: true as const })),
});

/** The `availabilityFor` a credential-resolver fake adds so the tenant gate opens and admits. */
export const permissiveAvailabilityFor = () => vi.fn(async () => permissiveModelGate());

/** The `openPlatformTaskGate` a routing-policy fake adds so the platform-task gate opens and admits. */
export const permissivePlatformTaskGate = () => vi.fn(async () => permissiveModelGate());

/**
 * A credential-resolver fake for a suite that wired NONE before: the gate admits, and no
 * connection holds a credential (`resolve` answers `null`, the "no row" answer).
 */
export const gateOnlyCredentials = () => ({ availabilityFor: permissiveAvailabilityFor(), resolve: vi.fn(async () => null) });

/**
 * The text resolver `AgentInvocationService` holds, for a suite that wired none before: the primary
 * is admitted, and the chain is empty (autoSwitch off), so a primary failure stands exactly as it did
 * with no resolver wired.
 */
export const admittingTextResolver = () => ({
  admitPrimary: vi.fn(async () => ({ available: true as const })),
  resolveFromAgent: vi.fn(async () => ({ fallback: { autoSwitch: false, chain: [] } })),
});
