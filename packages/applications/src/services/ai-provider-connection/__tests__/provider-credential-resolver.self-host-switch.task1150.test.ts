/**
 * TASK-1150 7c — `tenantSelfHostedInference.enabled` off stops SAVED connections at run time, not
 * just new ones: the binding answers `null` with a logged reason, so the chain walks on.
 */
import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { ProviderCredentialResolver } from '../provider-credential-resolver';

const TENANT = 'tenant-1';
const row = (over: Record<string, unknown> = {}) => ({
  id: 'conn-1',
  tenantId: TENANT,
  enabled: true,
  encryptedApiKey: 'x',
  isDefault: true,
  ...over,
});

function make(enabled: boolean, rows = { tenantRows: [row()], systemRows: [] as unknown[] }) {
  const connections = {
    assertResolvable: vi.fn(),
    cascadeRows: vi.fn(async () => ({ ...rows, vetoed: new Set<string>(), platformDefault: null })),
    toOverrideEntry: vi.fn(async () => ({ api_key: 'k', funding: 'tenant' })),
    isSelfHostedInferenceEnabled: vi.fn(() => enabled),
  };
  const resolver = new ProviderCredentialResolver(connections as never);
  const warn = vi.fn();
  (resolver as unknown as { logger: { warn: typeof warn } }).logger = { warn } as never;
  return { resolver, connections, warn };
}

describe('ProviderCredentialResolver — the self-hosted switch', () => {
  it('off: a binding by id answers null, decrypts nothing, and says why', async () => {
    const { resolver, connections, warn } = make(false);
    await expect(resolver.resolve('llm', 'openai-compatible', TENANT, { connectionId: 'conn-1' })).resolves.toBeNull();
    expect(connections.toOverrideEntry).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ provider: 'openai-compatible', reason: 'tenant-self-hosted-inference-off' }));
  });

  it('off: a by-name read answers null too', async () => {
    const { resolver, connections } = make(false);
    await expect(resolver.resolve('stt', 'openai-compatible', TENANT)).resolves.toBeNull();
    expect(connections.toOverrideEntry).not.toHaveBeenCalled();
  });

  it('on: the saved connection serves', async () => {
    const { resolver } = make(true);
    await expect(resolver.resolve('tts', 'openai-compatible', TENANT, { connectionId: 'conn-1' })).resolves.toMatchObject({ connectionId: 'conn-1' });
  });

  it('a cloud vendor is not behind this switch', async () => {
    const { resolver, connections } = make(false);
    await expect(resolver.resolve('llm', 'openai', TENANT)).resolves.toMatchObject({ connectionId: 'conn-1' });
    expect(connections.isSelfHostedInferenceEnabled).not.toHaveBeenCalled();
  });

  it('a platform self-hosted row is not behind it either', async () => {
    const { resolver } = make(false, { tenantRows: [], systemRows: [row({ tenantId: SYSTEM_TENANT_ID, id: 'sys-1' })] });
    await expect(resolver.resolve('stt', 'vllm', TENANT)).resolves.toMatchObject({ connectionId: 'sys-1' });
  });
});
