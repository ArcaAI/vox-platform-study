/**
 * TASK-1180 TS-1 — the two live log-level settings.
 *
 * `logLevel` declares the six contract levels (an unvalidated `WARN` once
 * silenced the gateway), and `logLevels` maps a logger-name prefix to a level.
 * Both are platform-only `global-kv` keys.
 */
import { describe, expect, it } from 'vitest';

import { HOPE_SETTINGS_REGISTRY } from '../registry';

describe('logLevel / logLevels descriptors (TASK-1180)', () => {
  const logLevel = HOPE_SETTINGS_REGISTRY.getOrThrow('logLevel');
  const logLevels = HOPE_SETTINGS_REGISTRY.getOrThrow('logLevels');

  it.each(['trace', 'debug', 'info', 'warn', 'error', 'fatal'])('logLevel accepts %s', (level) => {
    expect(logLevel.validate?.(level)).toBeUndefined();
  });

  it.each(['WARN', 'verbose', 'warning', '', 3])('logLevel refuses %j', (bad) => {
    expect(logLevel.validate?.(bad)).toMatch(/trace, debug, info, warn, error, fatal/);
  });

  it('logLevels is a platform-only json map defaulting to empty', () => {
    expect(logLevels).toMatchObject({ tier: 'global-kv', dataType: 'json', maxScope: 'system', globalOnly: true, default: {} });
  });

  it('logLevels accepts a prefix → level map', () => {
    expect(logLevels.validate?.({ SttWsGateway: 'debug', prisma: 'warn' })).toBeUndefined();
    expect(logLevels.validate?.({})).toBeUndefined();
  });

  it.each([
    ['an array', ['debug']],
    ['an invalid level', { SttWsGateway: 'verbose' }],
    ['an empty prefix', { '': 'debug' }],
    ['a non-string level', { X: 1 }],
  ])('logLevels refuses %s', (_label, bad) => {
    expect(logLevels.validate?.(bad)).toEqual(expect.any(String));
  });
});
