/**
 * TASK-1150 C-2 — the private-endpoint allow-list. The party it constrains is the tenant, so the
 * platform writes it, per tenant; and an unreadable value denies.
 */
import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import { INFERENCE_EGRESS_ALLOWED_PRIVATE_HOSTS_KEY } from '../descriptors/inference-egress.descriptors';

const descriptor = () => HOPE_SETTINGS_REGISTRY.getOrThrow(INFERENCE_EGRESS_ALLOWED_PRIVATE_HOSTS_KEY);

describe('inference.egress.allowedPrivateHosts', () => {
  it('is registered under the agreed key', () => {
    expect(INFERENCE_EGRESS_ALLOWED_PRIVATE_HOSTS_KEY).toBe('inference.egress.allowedPrivateHosts');
    expect(descriptor().key).toBe(INFERENCE_EGRESS_ALLOWED_PRIVATE_HOSTS_KEY);
  });

  it('a platform admin writes it, per tenant; it fails closed; it defaults to empty', () => {
    const d = descriptor();
    expect(d.tier).toBe('global-kv');
    expect(d.maxScope).toBe('tenant');
    expect(d.globalOnly).toBe(true);
    expect(d.failMode).toBe('closed');
    expect(d.default).toEqual([]);
    expect(d.consumedBy).toBeUndefined();
  });

  it.each([
    [['gpu.internal.example.com'], true],
    [['GPU.internal.example.com', '10.20.0.5'], true],
    [[], true],
    ['gpu.internal.example.com', false],
    [[''], false],
    [['http://gpu.internal.example.com'], false],
    [['gpu.internal.example.com:8000'], false],
    [['gpu.internal.example.com/v1'], false],
    [['*.internal.example.com'], false],
    [['a.example.com,b.example.com'], false],
    [['.internal.example.com'], false],
  ])('validates %j', (value, ok) => {
    const verdict = descriptor().validate?.(value);
    if (ok) expect(verdict).toBeUndefined();
    else expect(typeof verdict).toBe('string');
  });
});
