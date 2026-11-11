/**
 * TASK-1176 (RV-11) — `wordTimestamps` leaves a provenance entry when somebody asked for it,
 * so `stampUnsupportedKnobs` can turn it into `unsupported:<library>` on engines that return none.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ResolvedAgent } from '@arcaai/types';
import { describe, expect, it } from 'vitest';
import { buildResolvedAsrSpec } from '../build-resolved-asr-spec';

interface FixtureCase {
  input: { agent: ResolvedAgent; fallbackAgent: ResolvedAgent | null };
}
const FIXTURE_PATH = resolve(__dirname, '../../../../../../../tests/contracts/resolved-asr-spec.fixture.json');
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf-8')) as Record<string, FixtureCase>;
const base = fixture.platformDefault.input.agent;

const withEngine = (libraryName: string, decoding: Record<string, unknown>): ResolvedAgent => ({
  ...base,
  models: base.models.map((m) => (m.role === 'primary' ? { ...m, libraryName } : m)),
  compiledConfig: { ...base.compiledConfig, parameters: { ...(base.compiledConfig.parameters as object), decoding } },
});

describe('buildResolvedAsrSpec — wordTimestamps provenance (TASK-1176 RV-11)', () => {
  it.each(['vllm', 'sarvam', 'openai'])('stamps wordTimestamps unsupported on %s, keeps the value, names the AGENT', (lib) => {
    const rejections: string[] = [];
    const spec = buildResolvedAsrSpec({
      agent: withEngine(lib, { languageMode: 'en', wordTimestamps: true }),
      fallbackAgent: null,
      onProfileRejection: (e) => rejections.push(...e.rejected),
    });
    expect(spec.decoding.wordTimestamps).toBe(true);
    expect(spec.decoding.sources?.wordTimestamps).toBe(`unsupported:${lib}`);
    expect(rejections).toEqual(expect.arrayContaining([expect.stringContaining('decoding.wordTimestamps (set by the AGENT')]));
  });

  it('attributes wordTimestamps to the agent on whisper.cpp, which returns them', () => {
    const rejections: string[] = [];
    const spec = buildResolvedAsrSpec({
      agent: withEngine('whisper.cpp', { languageMode: 'en', wordTimestamps: true }),
      fallbackAgent: null,
      onProfileRejection: (e) => rejections.push(...e.rejected),
    });
    expect(spec.decoding.sources?.wordTimestamps).toBe('agent');
    expect(rejections.join('\n')).not.toContain('wordTimestamps');
  });

  it.each([false, undefined])('records nothing when wordTimestamps is %s', (value) => {
    const spec = buildResolvedAsrSpec({
      agent: withEngine('vllm', { languageMode: 'en', ...(value === undefined ? {} : { wordTimestamps: value }) }),
      fallbackAgent: null,
    });
    expect(spec.decoding.wordTimestamps).toBe(false);
    expect(spec.decoding.sources ?? {}).not.toHaveProperty('wordTimestamps');
  });
});
