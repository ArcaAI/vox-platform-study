/**
 * TASK-1151 — the capture flags the gateway resolved ride on the spec, so `apps/stt` stores and
 * registers exactly what the tenant chose. Omitted when the caller resolved none: `apps/stt` reads
 * absent as capture off, and the strict pydantic half must accept a spec without the field.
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
const FIXTURE = JSON.parse(readFileSync(FIXTURE_PATH, 'utf-8')) as Record<string, FixtureCase | string>;
const { agent } = (FIXTURE.platformDefault as FixtureCase).input;

describe('buildResolvedAsrSpec — capture', () => {
  it.each([
    [{ raw: true, processed: true }],
    [{ raw: true, processed: false }],
    [{ raw: false, processed: true }],
    [{ raw: false, processed: false }],
  ])('carries %j verbatim', (capture) => {
    expect(buildResolvedAsrSpec({ agent, capture }).capture).toEqual(capture);
  });

  it('omits the field when the caller resolved none', () => {
    expect(buildResolvedAsrSpec({ agent })).not.toHaveProperty('capture');
  });

  it('puts capture on the session, never on a fallback engine', () => {
    const cloud = (FIXTURE.cloudWithAgentFallback as FixtureCase).input;
    const spec = buildResolvedAsrSpec({ ...cloud, capture: { raw: true, processed: true } });
    expect(spec.fallback.chain.length).toBeGreaterThan(0);
    for (const core of spec.fallback.chain) expect(core).not.toHaveProperty('capture');
  });
});
