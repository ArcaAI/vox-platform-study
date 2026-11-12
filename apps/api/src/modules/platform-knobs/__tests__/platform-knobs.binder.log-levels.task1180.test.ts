/**
 * TASK-1180 TS-1 — the binder applies `logLevel` AND `logLevels` live, and an
 * invalid value is neither applied nor retried on every settings refresh.
 */
import type { ILoggingService, TenantSettingsService } from '@arcaai/applications';
import { describe, expect, it, vi } from 'vitest';

import { PlatformKnobsBinder } from '../platform-knobs.binder';

function settings(values: Record<string, unknown>): TenantSettingsService {
  return {
    resolvePlatform: vi.fn((key: string) => ({ key, value: values[key], source: 'system' })),
  } as unknown as TenantSettingsService;
}

function logging(): ILoggingService & { setLevel: ReturnType<typeof vi.fn>; setLoggerLevels: ReturnType<typeof vi.fn> } {
  return {
    setLevel: vi.fn((level: string) => ['trace', 'debug', 'info', 'warn', 'error', 'fatal'].includes(level)),
    setLoggerLevels: vi.fn(() => true),
  } as unknown as ILoggingService & { setLevel: ReturnType<typeof vi.fn>; setLoggerLevels: ReturnType<typeof vi.fn> };
}

describe('PlatformKnobsBinder — log levels (TASK-1180)', () => {
  it('applies logLevel and logLevels at init', () => {
    const log = logging();
    new PlatformKnobsBinder(settings({ logLevel: 'warn', logLevels: { SttWsGateway: 'debug' } }), log).onModuleInit();

    expect(log.setLevel).toHaveBeenCalledWith('warn');
    expect(log.setLoggerLevels).toHaveBeenCalledWith({ SttWsGateway: 'debug' });
  });

  it('re-applies only what changed on a settings refresh', () => {
    const values: Record<string, unknown> = { logLevel: 'info', logLevels: {} };
    const log = logging();
    const binder = new PlatformKnobsBinder(settings(values), log);
    binder.onModuleInit();

    binder.onSettingsRefreshed();
    expect(log.setLevel).toHaveBeenCalledTimes(1);
    expect(log.setLoggerLevels).toHaveBeenCalledTimes(1);

    values.logLevels = { prisma: 'error' };
    binder.onSettingsRefreshed();
    expect(log.setLevel).toHaveBeenCalledTimes(1);
    expect(log.setLoggerLevels).toHaveBeenLastCalledWith({ prisma: 'error' });
  });

  it('an invalid level is handed over once (the logger warns once), not on every refresh', () => {
    const log = logging();
    const binder = new PlatformKnobsBinder(settings({ logLevel: 'WARN', logLevels: {} }), log);
    binder.onModuleInit();
    binder.onSettingsRefreshed();
    binder.onSettingsRefreshed();

    expect(log.setLevel).toHaveBeenCalledTimes(1);
  });

  it('a non-object logLevels is treated as an empty map', () => {
    const log = logging();
    new PlatformKnobsBinder(settings({ logLevel: 'info', logLevels: 'debug' }), log).onModuleInit();
    expect(log.setLoggerLevels).toHaveBeenCalledWith({});
  });
});
