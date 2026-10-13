/**
 * A loop-cancel that reaches a loop which is no longer running is an expected miss, not a failure.
 *
 * ## What was observed (consultation `01a133e1-ebcc-…`, `hope-v2-dev`, 2026-10-13)
 *
 * A governed consultation cancels its default-engine loop at EVERY stop (substrate exclusivity). The
 * first stop's cancel completes the loop (`harness.loop.signal_loop_cancel`, 06:13:49); the stops of
 * encounters 2 and 3 cancel the same, now closed, workflow and the harness answers 409 "workflow
 * already closed" (`signal_loop_cancel_not_running already_closed=true`, 06:18:44 / 06:22:53). The
 * gateway logged each as a WARN "Failed to signal loop-cancel (best-effort)" — noise that looks like
 * a fault on every multi-encounter visit.
 *
 * Pinned here: 409 (already closed) and 404 (never started) are a debug-level no-op; any other
 * failure stays a warning.
 */
import { describe, it, expect, vi } from 'vitest';
import { TenantSettingsService } from '../../../settings-registry/tenant-settings.service';
import { LoopContextSignalService } from '../loop-context-signal.service';

function buildDeps() {
  const harnessGatewayService = {
    signalContextAdded: vi.fn().mockResolvedValue({ signaled: true }),
    signalConsultationEnding: vi.fn().mockResolvedValue({ signaled: true }),
    signalLoopCancel: vi.fn().mockResolvedValue({ signaled: true }),
  };
  const appSettings = { getValueFromCache: () => null, getTenantValueFromCache: () => null };
  const service = new LoopContextSignalService(
    harnessGatewayService as any,
    new TenantSettingsService(appSettings as any),
    { isFeatureEnabled: vi.fn(async () => true) } as any,
    { get: (key: string) => (key === 'tenantId' ? 'tenant-1' : null) } as any,
  );
  const logger = (service as unknown as { logger: { warn: (...a: unknown[]) => void; debug: (...a: unknown[]) => void } }).logger;
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  const debug = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  return { service, harnessGatewayService, warn, debug };
}

/** The shape axios rejects with for a non-2xx answer. */
function httpError(status: number, detail: string): Error {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data: { detail } },
  });
}

describe('signalLoopCancel — a loop that is no longer running', () => {
  it('409 "workflow already closed" (a later encounter’s stop) is a debug no-op, not a warning', async () => {
    const { service, harnessGatewayService, warn, debug } = buildDeps();
    harnessGatewayService.signalLoopCancel.mockRejectedValue(httpError(409, 'workflow already closed: consultation-loop-consultation-1'));

    await expect(service.signalLoopCancel('consultation-1', { reason: 'substrate-exclusivity' })).resolves.toBeUndefined();

    expect(warn).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledTimes(1);
  });

  it('404 "workflow not found" (no loop was ever started) is a debug no-op too', async () => {
    const { service, harnessGatewayService, warn, debug } = buildDeps();
    harnessGatewayService.signalLoopCancel.mockRejectedValue(httpError(404, 'workflow not found: consultation-loop-consultation-1'));

    await service.signalLoopCancel('consultation-1', {});

    expect(warn).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledTimes(1);
  });

  it('a real failure (5xx, unreachable) still warns', async () => {
    const { service, harnessGatewayService, warn } = buildDeps();
    harnessGatewayService.signalLoopCancel.mockRejectedValueOnce(httpError(500, 'boom'));
    await service.signalLoopCancel('consultation-1', {});
    harnessGatewayService.signalLoopCancel.mockRejectedValueOnce(new Error('harness unreachable'));
    await service.signalLoopCancel('consultation-1', {});

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]?.[0]).toMatchObject({ message: 'Failed to signal loop-cancel (best-effort)' });
  });
});
