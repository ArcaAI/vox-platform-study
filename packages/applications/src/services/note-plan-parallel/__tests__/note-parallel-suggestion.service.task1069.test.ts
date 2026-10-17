import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { NoteParallelSuggestionService } from '../note-parallel-suggestion.service';

/** TASK-1069 P-11 — the suggestion read: super admin only, per serving node, current values beside it. */

const PRELOAD = {
  slug: 'gemma-4-e2b-it-qat',
  contextLength: 65536,
  parallel: 8,
  flashAttention: true,
  gpuSplit: null,
  gpu: 1,
  kvCacheQuant: null,
};

function service(roles: string[], values: Record<string, unknown> = {}) {
  const effectiveConfig = {
    resolveForService: vi.fn(async (name: string) =>
      name === 'lmstudio'
        ? {
            service: 'lmstudio',
            generatedAt: 'x',
            lmStudioServing: {
              defaults: {},
              preload: [PRELOAD],
              profiles: [PRELOAD, { ...PRELOAD, slug: 'big', contextLength: 262144, parallel: 16, gpu: 0 }],
            },
          }
        : {
            service: 'text',
            generatedAt: 'x',
            lmStudioServing: {
              parallel: 8,
              liveLaneSlots: 2,
              liveLaneQueueTimeoutS: 90,
              liveLaneContextTokens: 32768,
              finalizeKvBudgetTokens: 32768,
            },
          },
    ),
  };
  const effectiveSettings = {
    resolveEffective: vi.fn(async (key: string) => ({ value: key in values ? values[key] : null })),
  };
  const cls = { get: vi.fn((key: string) => (key === 'user' ? { roles } : undefined)) };
  return new NoteParallelSuggestionService(effectiveConfig as never, effectiveSettings as never, cls as never);
}

describe('NoteParallelSuggestionService', () => {
  it('refuses anyone but a platform administrator (403)', async () => {
    await expect(service(['TENANT_ADMIN']).suggest()).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('suggests per serving node (deduped) and recommends the most conservative across them', async () => {
    const result = await service(['SUPER_ADMIN'], {
      'notePlan.parallel.enabled': false,
      'notePlan.parallel.maxGroups': 3,
      'notePlan.parallel.maxConcurrentNotes': 0,
      'lmStudio.serving.finalizeKvBudgetFraction': 0.5,
    }).suggest();

    expect(result.current).toEqual({ enabled: false, maxGroups: 3, maxConcurrentNotes: 0 });
    expect(result.nodes.map((node) => node.slug)).toEqual(['gemma-4-e2b-it-qat', 'big']);
    expect(result.nodes[0]).toMatchObject({ maxGroups: 3, maxConcurrentNotes: 1, liveLaneSlots: 2 });
    expect(result.recommended).toEqual({ enabled: true, maxGroups: 3, maxConcurrentNotes: 1 });
    expect(result.nodes[0].arithmetic.length).toBeGreaterThan(3);
  });

  it('uses a measured throughput when one is given', async () => {
    const result = await service(['SUPER_ADMIN']).suggest({ perStreamTokS: 60, aggregateTokS: 61 });
    expect(result.nodes[0].gain.source).toBe('measured');
    expect(result.recommended?.enabled).toBe(false);
  });
});
