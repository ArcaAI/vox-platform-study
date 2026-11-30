// TASK-1184 W2c (OD-9, E-2) — the audio-writer topology is GOVERNED, not a rebuild.
//
// E-2 compares one connection, one connection with autopipelining, and N pinned connections. Each
// variant is one SYSTEM setting a platform admin writes and the gateway reads once at start — no
// env var, no code literal, and a missing row is exactly today's single writer.

import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import {
  STT_AUDIO_WRITER_DEFAULTS,
  STT_AUDIO_WRITER_MODE_KEY,
  STT_AUDIO_WRITER_MODES,
  STT_AUDIO_WRITER_POOL_SIZE_KEY,
} from '../descriptors/stt-gateway.descriptors';

describe('TASK-1184 W2c — audio writer topology settings', () => {
  it.each([STT_AUDIO_WRITER_MODE_KEY, STT_AUDIO_WRITER_POOL_SIZE_KEY])('%s is platform-owned and degrades to its default', (key) => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
    expect(descriptor.tier).toBe('global-kv');
    expect(descriptor.maxScope).toBe('system');
    expect(descriptor.editableBy).toBe('GlobalSetting');
    expect(descriptor.globalOnly).toBe(true);
    expect(descriptor.failMode).toBe('open-to-default');
    expect(descriptor.consumedBy).toBeUndefined();
    expect(descriptor.envOverride).toBeUndefined();
    // Read once when the bridge connects: the description must say a restart applies it.
    expect(descriptor.description).toMatch(/restart/i);
  });

  it('the mode is an enum of single | autopipeline | pool, default single (today’s writer)', () => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_AUDIO_WRITER_MODE_KEY);
    expect(descriptor.key).toBe('sttStreaming.audioWriter.mode');
    expect(descriptor.dataType).toBe('enum');
    expect([...STT_AUDIO_WRITER_MODES]).toEqual(['single', 'autopipeline', 'pool']);
    expect(descriptor.default).toBe('single');
    expect(STT_AUDIO_WRITER_DEFAULTS[STT_AUDIO_WRITER_MODE_KEY]).toBe('single');
    const validate = descriptor.validate!;
    for (const mode of STT_AUDIO_WRITER_MODES) expect(validate(mode)).toBeUndefined();
    expect(validate('turbo')).toEqual(expect.any(String));
    expect(validate(2)).toEqual(expect.any(String));
  });

  it('the pool size is a whole number from 2 to 16, default 2', () => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_AUDIO_WRITER_POOL_SIZE_KEY);
    expect(descriptor.key).toBe('sttStreaming.audioWriter.poolSize');
    expect(descriptor.dataType).toBe('number');
    expect(descriptor.default).toBe(2);
    expect(STT_AUDIO_WRITER_DEFAULTS[STT_AUDIO_WRITER_POOL_SIZE_KEY]).toBe(2);
    const validate = descriptor.validate!;
    expect(validate(2)).toBeUndefined();
    expect(validate(16)).toBeUndefined();
    expect(validate(1)).toEqual(expect.any(String));
    expect(validate(17)).toEqual(expect.any(String));
    expect(validate(2.5)).toEqual(expect.any(String));
    expect(validate('4')).toEqual(expect.any(String));
  });
});
