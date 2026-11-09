/**
 * TASK-1166 F-4 / F-9 — the admin list row carries the plan limit and the context window, both read
 * off the row itself (no extra query).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from 'vitest';
import { TenantPlan } from '@arcaai/domains';
import { AiModelDtoMapper } from '../aiModel.dto.mapper';

const row = (over: Record<string, unknown>) => ({ id: 'm1', taskType: 'TEXT_GENERATION', languages: [], tags: [], metaData: undefined, ...over }) as any;

describe('AiModelDtoMapper.toResponse — limitedToPlans and contextLength', () => {
  it('returns the plan limit and the registered context length', () => {
    const res = AiModelDtoMapper.toResponse(row({ limitedToPlans: [TenantPlan.PRO], metaData: { capabilities: { contextLength: 32768 } } }));
    expect(res.limitedToPlans).toEqual([TenantPlan.PRO]);
    expect(res.contextLength).toBe(32768);
  });

  it('an unrestricted row with no capabilities answers [] and null', () => {
    const res = AiModelDtoMapper.toResponse(row({ limitedToPlans: undefined }));
    expect(res.limitedToPlans).toEqual([]);
    expect(res.contextLength).toBeNull();
  });

  it('ignores a non-positive or non-numeric stored context length', () => {
    expect(AiModelDtoMapper.toResponse(row({ metaData: { capabilities: { contextLength: '8k' } } })).contextLength).toBeNull();
    expect(AiModelDtoMapper.toResponse(row({ metaData: { capabilities: { contextLength: 0 } } })).contextLength).toBeNull();
  });
});
