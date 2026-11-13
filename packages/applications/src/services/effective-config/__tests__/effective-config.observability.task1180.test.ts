/**
 * TASK-1180 (frozen contract, consumed by lane B) — every service's
 * effective-config carries `observability: { logLevel, logLevels }`, resolved
 * from the SAME platform settings the gateway applies through
 * `PlatformKnobsBinder`, so one write raises the level fleet-wide.
 */
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { EFFECTIVE_CONFIG_SERVICES } from '../IEffectiveConfigService';
import { EffectiveConfigService } from '../effective-config.service';
import type { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import { HOPE_SETTINGS_REGISTRY } from '../../settings-registry/registry';

function settingsStub(overrides: Record<string, unknown> = {}, failing: string[] = []) {
  return {
    resolveEffective: vi.fn(async (key: string) => {
      if (failing.includes(key)) throw new Error('control plane down');
      return {
        key,
        tier: 'global-kv',
        value: key in overrides ? overrides[key] : HOPE_SETTINGS_REGISTRY.get(key)?.default,
        sourceScope: key in overrides ? 'global-kv' : 'code-default',
      };
    }),
  } as unknown as EffectiveSettingsService;
}

describe('effective-config observability (TASK-1180)', () => {
  it.each([...EFFECTIVE_CONFIG_SERVICES])('serves %s the platform log level and per-logger map', async (service) => {
    const svc = new EffectiveConfigService(settingsStub({ logLevel: 'warn', logLevels: { 'stt.streaming': 'debug' } }));

    const response = await svc.resolveForService(service);

    expect(response.observability).toEqual({ logLevel: 'warn', logLevels: { 'stt.streaming': 'debug' } });
  });

  it('serves the descriptor defaults when no row exists', async () => {
    const response = await new EffectiveConfigService(settingsStub()).resolveForService('stt');
    expect(response.observability).toEqual({ logLevel: 'info', logLevels: {} });
  });

  it('never serves an invalid level: an invalid logLevel falls back to the default, invalid map entries are dropped', async () => {
    const response = await new EffectiveConfigService(
      settingsStub({ logLevel: 'WARN', logLevels: { good: 'debug', bad: 'verbose', also: 3 } }),
    ).resolveForService('nlp');
    expect(response.observability).toEqual({ logLevel: 'info', logLevels: { good: 'debug' } });
  });

  it('a control-plane read failure still serves a usable block, never a failed pull', async () => {
    const response = await new EffectiveConfigService(settingsStub({}, ['logLevel', 'logLevels'])).resolveForService('text');
    expect(response.observability).toEqual({ logLevel: 'info', logLevels: {} });
  });
});

// Noise budget (contract §4.1, OD-12): every service re-pulls effective-config on its readiness
// probe, so a key that stays degraded must not write the same warning on every pull.
describe('effective-config degradation is logged on change, not on every pull (TASK-1180)', () => {
  it('warns once per degraded key, says once when it resolves again, and warns again if it recurs', async () => {
    const failing = new Set(['logLevel']);
    const stub = {
      resolveEffective: vi.fn(async (key: string) => {
        if (failing.has(key)) throw new Error('control plane down');
        return { key, tier: 'global-kv', value: HOPE_SETTINGS_REGISTRY.get(key)?.default, sourceScope: 'code-default' };
      }),
    } as unknown as EffectiveSettingsService;
    const svc = new EffectiveConfigService(stub);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const info = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const about = (spy: typeof warn | typeof info) =>
      spy.mock.calls.filter(([entry]) => (entry as { key?: string }).key === 'logLevel').length;

    await svc.resolveForService('stt');
    await svc.resolveForService('stt');
    await svc.resolveForService('nlp');
    expect(about(warn)).toBe(1);

    failing.clear();
    await svc.resolveForService('stt');
    await svc.resolveForService('stt');
    expect(about(info)).toBe(1);

    failing.add('logLevel');
    await svc.resolveForService('stt');
    expect(about(warn)).toBe(2);

    warn.mockRestore();
    info.mockRestore();
  });
});
