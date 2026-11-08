/**
 * TASK-1166 (AC-A6) — the AI Platform screens name provider types from ONE table keyed by the
 * `@arcaai/types` ids, and the shared provider directory reads it rather than its own literal list.
 */
import { LEGACY_ENGINE_PROVIDER_IDS, PROVIDER_TYPE_IDS } from '@arcaai/types';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLOUD_VENDOR_COPY, PROVIDER_TYPE_COPY } from '../provider-types';
import { PROVIDER_TYPE_LABEL, providerKindLabel } from '../use-provider-directory';

describe('provider type labels (AC-A6)', () => {
  it('labels exactly the @arcaai/types ids', () => {
    expect(Object.keys(PROVIDER_TYPE_COPY)).toEqual([...PROVIDER_TYPE_IDS]);
  });

  it('the directory label map is derived from the one table', () => {
    for (const id of PROVIDER_TYPE_IDS) expect(PROVIDER_TYPE_LABEL[id]).toBe(PROVIDER_TYPE_COPY[id].label);
    for (const [vendor, copy] of Object.entries(CLOUD_VENDOR_COPY)) expect(PROVIDER_TYPE_LABEL[vendor]).toBe(copy.label);
  });

  it('every legacy engine id reads as Self-hosted', () => {
    for (const provider of LEGACY_ENGINE_PROVIDER_IDS) expect(providerKindLabel({ provider, providerType: null })).toBe('Self-hosted');
    expect(providerKindLabel({ provider: 'anthropic', providerType: null })).toBe('Cloud');
  });

  it('keeps no second literal list of type or engine ids in the directory', () => {
    const source = readFileSync(join(__dirname, '..', 'use-provider-directory.ts'), 'utf8');
    expect(source).not.toMatch(/'hope-llama-cpp'|'lmstudio'/);
  });
});
