/** TASK-1157 AC-17 — the provider preselected for a new agent is one that has a model. */
import { describe, expect, it } from 'vitest';
import { defaultProviderId } from '../model-picker';

describe('TASK-1157 defaultProviderId', () => {
  const providers = [{ id: 'byo' }, { id: 'hope' }];

  it('skips a provider with no model for the task', () => {
    expect(defaultProviderId(providers, [{ providerId: 'hope' }])).toBe('hope');
  });

  it('keeps the listed order when several have models', () => {
    expect(defaultProviderId(providers, [{ providerId: 'hope' }, { providerId: 'byo' }])).toBe('byo');
  });

  it('falls back to the first provider when none has a model', () => {
    expect(defaultProviderId(providers, [])).toBe('byo');
  });

  it('answers an empty id with no providers', () => {
    expect(defaultProviderId([], [])).toBe('');
  });
});
