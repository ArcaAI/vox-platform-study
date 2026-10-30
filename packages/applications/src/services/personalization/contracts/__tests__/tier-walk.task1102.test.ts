import { describe, expect, it, vi } from 'vitest';

import { walkTiers, type TierStep } from '../tier-walk';

// TASK-1102 stage C (T0): the one tier walk both resolvers use (OD-10 c).
describe('walkTiers', () => {
  const fallback = { tier: 'default', via: 'builtin', value: 'SOAP' } as const;

  it('returns the first step that yields an accepted value, with its provenance', async () => {
    const steps: TierStep<string>[] = [
      { tier: 'doctor', via: 'binding', matchedKey: 'new-visit', label: 'doctor+dept exact', load: () => null },
      { tier: 'doctor', via: 'binding', matchedKey: '', label: 'doctor+dept any', load: () => 'dr-any' },
      { tier: 'department', via: 'binding', matchedKey: 'new-visit', label: 'dept exact', load: () => 'dept-exact' },
    ];

    const result = await walkTiers(steps, fallback);

    expect(result).toEqual({ value: 'dr-any', tier: 'doctor', via: 'binding', matchedKey: '', label: 'doctor+dept any', skipped: [] });
  });

  it('keeps strict step order: a later, more specific step never beats an earlier tier', async () => {
    const steps: TierStep<string>[] = [
      { tier: 'doctor', via: 'binding', matchedKey: '', label: 'doctor any', load: () => 'doctor-any' },
      { tier: 'department', via: 'binding', matchedKey: 'new-visit', label: 'dept exact', load: () => 'dept-exact' },
    ];

    expect((await walkTiers(steps, fallback)).value).toBe('doctor-any');
  });

  it('skips a value the step rejects (e.g. no longer servable), records why, and continues', async () => {
    const onSkip = vi.fn();
    const steps: TierStep<string>[] = [
      {
        tier: 'department',
        via: 'binding',
        matchedKey: '',
        label: 'dept any',
        load: () => 'unpublished',
        accept: (value) => value !== 'unpublished',
      },
      { tier: 'tenant', via: 'binding', matchedKey: '', label: 'tenant any', load: async () => 'tenant-any' },
    ];

    const result = await walkTiers(steps, fallback, { onSkip });

    expect(result.value).toBe('tenant-any');
    expect(result.tier).toBe('tenant');
    expect(result.skipped).toEqual([{ label: 'dept any', reason: 'rejected' }]);
    expect(onSkip).toHaveBeenCalledWith({ label: 'dept any', reason: 'rejected' });
  });

  it('never throws: a step whose load fails is skipped as an error', async () => {
    const steps: TierStep<string>[] = [
      { tier: 'doctor', via: 'binding', matchedKey: '', label: 'doctor any', load: () => Promise.reject(new Error('db down')) },
      {
        tier: 'tenant',
        via: 'binding',
        matchedKey: '',
        label: 'tenant any',
        load: () => {
          throw new Error('sync boom');
        },
      },
    ];

    const result = await walkTiers(steps, fallback);

    expect(result).toEqual({
      value: 'SOAP',
      tier: 'default',
      via: 'builtin',
      matchedKey: null,
      label: null,
      skipped: [
        { label: 'doctor any', reason: 'error' },
        { label: 'tenant any', reason: 'error' },
      ],
    });
  });

  it('a throwing accept() is also skipped as an error, not propagated', async () => {
    const steps: TierStep<string>[] = [
      {
        tier: 'doctor',
        via: 'binding',
        matchedKey: '',
        label: 'doctor any',
        load: () => 'x',
        accept: () => {
          throw new Error('check failed');
        },
      },
    ];

    const result = await walkTiers(steps, fallback);

    expect(result.value).toBe('SOAP');
    expect(result.skipped).toEqual([{ label: 'doctor any', reason: 'error' }]);
  });

  it('returns the fallback when there are no steps', async () => {
    expect(await walkTiers([], { tier: 'none', via: 'profile', value: null })).toEqual({
      value: null,
      tier: 'none',
      via: 'profile',
      matchedKey: null,
      label: null,
      skipped: [],
    });
  });

  it('treats undefined like null (no candidate at this step)', async () => {
    const steps: TierStep<string>[] = [
      { tier: 'doctor', via: 'binding', matchedKey: '', label: 'doctor any', load: () => undefined },
    ];

    const result = await walkTiers(steps, fallback);

    expect(result.value).toBe('SOAP');
    expect(result.skipped).toEqual([]);
  });
});
