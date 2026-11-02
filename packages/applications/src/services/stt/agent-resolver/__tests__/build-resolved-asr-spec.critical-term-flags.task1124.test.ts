/** TASK-1124 AC-10 — the row's flag rules ride the spec; a row with none adds no key. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ResolvedAgent } from '@arcaai/types';
import { describe, expect, it } from 'vitest';
import { buildResolvedAsrSpec } from '../build-resolved-asr-spec';

const FIXTURE_PATH = resolve(__dirname, '../../../../../../../tests/contracts/resolved-asr-spec.fixture.json');
const base = JSON.parse(readFileSync(FIXTURE_PATH, 'utf-8')).platformDefault.input.agent as ResolvedAgent;
const RULES = { quantityBands: [{ id: 'weight_kg', units: ['kg'], min: 0.1, max: 300 }], script: { minRunLetters: 2 } };

const withAsr = (asr: Record<string, unknown>): ResolvedAgent => ({
  ...base,
  models: base.models.map((m) => (m.role === 'primary' ? { ...m, metaData: { asr } } : m)),
});

describe('buildResolvedAsrSpec — criticalTermFlags', () => {
  it('carries the rules on models.asr.metadata', () => {
    const spec = buildResolvedAsrSpec({ agent: withAsr({ criticalTermFlags: RULES }), fallbackAgent: null });
    expect(spec.models.asr.metadata).toEqual({ criticalTermFlags: RULES });
  });

  it('omits them when the row declares none', () => {
    const spec = buildResolvedAsrSpec({ agent: withAsr({ maxDecodeWindowSec: 7 }), fallbackAgent: null });
    expect(spec.models.asr.metadata).not.toHaveProperty('criticalTermFlags');
  });
});
