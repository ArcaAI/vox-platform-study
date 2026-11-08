/**
 * TASK-1165 — `vllm.pools` and `vllm.placement` are written only by their own service (the gateway
 * refuses the generic registry route with 400 "managed by …"), so the registry drawer must not offer
 * a raw editor for them; it points to the vLLM pools panel instead.
 */

import { describe, expect, it } from 'vitest';
import type { SettingCatalogItem } from '../../api/types';
import { writeBlockFor } from '../governance';

function item(key: string): SettingCatalogItem {
  return { key, tier: 'global-kv', dataType: 'json', sensitivity: 'internal', maxScope: 'system', editableBy: 'GlobalSetting', category: 'vLLM' };
}

describe('writeBlockFor — service-managed vLLM keys (TASK-1165)', () => {
  it.each(['vllm.pools', 'vllm.placement', 'vllm.placement.status'])('blocks %s and links the vLLM pools panel', (key) => {
    const block = writeBlockFor(item(key), true);
    expect(block?.label).toBe('Managed by the vLLM pools panel');
    expect(block?.reason).toContain('capacity');
    expect(block?.link).toEqual({ href: '/model-residency', label: 'vLLM pools' });
  });

  it('leaves the other vLLM keys editable here', () => {
    expect(writeBlockFor(item('vllm.capacity.headroomGiB'), true)).toBeNull();
    expect(writeBlockFor(item('vllm.placement.repo.servicePools'), true)).toBeNull();
  });
});
