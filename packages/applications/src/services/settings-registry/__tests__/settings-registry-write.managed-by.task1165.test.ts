/**
 * TASK-1165 — a key OWNED by a service (`SettingDescriptor.managedBy`) is written only by that
 * service. `vllm.pools` carries a GPU-capacity check that is async and needs the fleet's
 * inventory, so the generic registry route (a sync, value-only lane) must not be a way around it.
 * Descriptor-driven like `validate`: the write service names no key.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import { SettingsRegistryWriteService } from '../settings-registry-write.service';

const appSettings = { getFromCache: vi.fn(), getValueFromCache: vi.fn(), refreshCache: vi.fn().mockResolvedValue(undefined) };
const globalSettings = { update: vi.fn(), create: vi.fn() };
const globalSettingRepository = { findFirst: vi.fn() };
const SUPER_ADMIN = { id: 'user-1', roles: ['SUPER_ADMIN'] };
const cls = {
  get: vi.fn((k: string) => (k === 'user' ? SUPER_ADMIN : undefined)),
  set: vi.fn(),
  run: vi.fn(async (fn: () => unknown) => fn()),
};

function buildService() {
  return new SettingsRegistryWriteService(appSettings as never, globalSettings as never, { emit: vi.fn() } as never, cls as never, globalSettingRepository as never);
}

const POOLS = { asr: { acceptedKinds: ['asr'], vramBudgetGiB: 6, maxResidentEngines: 1, pins: [] } };

beforeEach(() => {
  vi.clearAllMocks();
  globalSettingRepository.findFirst.mockResolvedValue(null);
  globalSettings.create.mockResolvedValue({ id: 'row-1', version: 1 });
});

describe('SettingsRegistryWriteService — managedBy', () => {
  it('declares vllm.pools and vllm.placement as service-owned keys', () => {
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow('vllm.pools').managedBy).toBe('vllm-pools');
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow('vllm.placement').managedBy).toBe('vllm-placement');
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow('vllm.placement.status').managedBy).toBe('vllm-placement');
  });

  it('refuses a generic write of a managed key, naming the owner', async () => {
    await expect(buildService().write('vllm.pools', POOLS, { scope: 'system' })).rejects.toThrow(/managed by 'vllm-pools'/);
    expect(globalSettings.create).not.toHaveBeenCalled();
  });

  it('refuses a generic reset of a managed key', async () => {
    await expect(buildService().reset('vllm.pools', { scope: 'system' })).rejects.toThrow(/managed by 'vllm-pools'/);
  });

  it('accepts the write when the owning service makes it', async () => {
    await buildService().write('vllm.pools', POOLS, { scope: 'system', managedBy: 'vllm-pools' });
    expect(globalSettings.create).toHaveBeenCalledTimes(1);
  });

  it('refuses the wrong owner', async () => {
    await expect(buildService().write('vllm.pools', POOLS, { scope: 'system', managedBy: 'vllm-placement' })).rejects.toThrow(/managed by 'vllm-pools'/);
  });

  it('leaves keys without managedBy unaffected', async () => {
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow('rateLimit.maxRequests').managedBy).toBeUndefined();
  });
});
