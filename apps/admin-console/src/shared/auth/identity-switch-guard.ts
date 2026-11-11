/**
 * Identity-switch guard (BUG-103 follow-up, 2026-11-11).
 *
 * Starting, switching or ending an impersonation swaps the bearer the BFF proxy sends. A screen
 * holding work that belongs to the CURRENT identity — today, a live consultation recording — has to
 * finish it first: once the bearer is the operator's, its Stop is refused (403 "Only the assigned
 * doctor") and the recording is left running. Dev-cluster logs on 2026-11-06/07 showed exactly that.
 *
 * Every control that swaps identity calls `prepareIdentitySwitch()` before the swap and stops if it
 * resolves false, then `completeIdentitySwitch()` once the swap succeeded and before queries are
 * refetched, so a screen can drop state that belonged to the previous identity.
 */
export interface IdentitySwitchGuard {
  /** Finish work owned by the current identity. Resolve false (or throw) to block the switch. */
  beforeSwitch?: () => Promise<boolean>;
  /** The switch happened: drop state that belonged to the previous identity. */
  afterSwitch?: () => void;
}

const guards = new Set<IdentitySwitchGuard>();

export function registerIdentitySwitchGuard(guard: IdentitySwitchGuard): () => void {
  guards.add(guard);
  return () => {
    guards.delete(guard);
  };
}

export async function prepareIdentitySwitch(): Promise<boolean> {
  for (const guard of [...guards]) {
    if (!guard.beforeSwitch) continue;
    try {
      if (!(await guard.beforeSwitch())) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function completeIdentitySwitch(): void {
  for (const guard of [...guards]) guard.afterSwitch?.();
}

export const IDENTITY_SWITCH_BLOCKED_MESSAGE = 'The recording could not be stopped, so you are still acting as this user. Stop it, then try again.';
