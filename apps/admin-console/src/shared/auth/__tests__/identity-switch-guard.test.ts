import { afterEach, describe, expect, it, vi } from 'vitest';
import { completeIdentitySwitch, prepareIdentitySwitch, registerIdentitySwitchGuard } from '../identity-switch-guard';

/**
 * BUG-103 follow-up (2026-11-11): ending or switching an impersonation while a recording was live
 * left the recording running and sent the screen's next Stop as the operator (403 "Only the
 * assigned doctor"). The guard lets a screen stop its own work before the bearer is swapped.
 */
describe('identity switch guard', () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    while (cleanups.length) cleanups.pop()!();
  });

  it('allows the switch when nothing is registered', async () => {
    await expect(prepareIdentitySwitch()).resolves.toBe(true);
  });

  it('runs every beforeSwitch and allows the switch when all succeed', async () => {
    const a = vi.fn(async () => true);
    const b = vi.fn(async () => true);
    cleanups.push(registerIdentitySwitchGuard({ beforeSwitch: a }), registerIdentitySwitchGuard({ beforeSwitch: b }));

    await expect(prepareIdentitySwitch()).resolves.toBe(true);
    expect(a).toHaveBeenCalledOnce();
    expect(b).toHaveBeenCalledOnce();
  });

  it('blocks the switch when a beforeSwitch reports failure', async () => {
    cleanups.push(registerIdentitySwitchGuard({ beforeSwitch: async () => false }));
    await expect(prepareIdentitySwitch()).resolves.toBe(false);
  });

  it('blocks the switch when a beforeSwitch throws', async () => {
    cleanups.push(
      registerIdentitySwitchGuard({
        beforeSwitch: async () => {
          throw new Error('stop failed');
        },
      }),
    );
    await expect(prepareIdentitySwitch()).resolves.toBe(false);
  });

  it('runs afterSwitch hooks on completion', () => {
    const after = vi.fn();
    cleanups.push(registerIdentitySwitchGuard({ afterSwitch: after }));
    completeIdentitySwitch();
    expect(after).toHaveBeenCalledOnce();
  });

  it('forgets a guard once it is unregistered', async () => {
    const before = vi.fn(async () => false);
    const unregister = registerIdentitySwitchGuard({ beforeSwitch: before });
    unregister();
    await expect(prepareIdentitySwitch()).resolves.toBe(true);
    expect(before).not.toHaveBeenCalled();
  });
});
