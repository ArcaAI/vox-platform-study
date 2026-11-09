/**
 * TASK-1166 AC-B1 — `GET admin/providers/:service/:slug/discover`. The route is thin: it validates the
 * `:service` segment, scopes the tenant like every route here, and delegates to the probe's `discover`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ProviderConnectionController } from '../ai-provider-connection.controller';

const SYSTEM = '00000000-0000-0000-0000-000000000000';
type Ctx = { user?: { roles?: string[] | null; tenantId?: string } | null; tenantId?: string };

function makeController(ctx: Ctx) {
  const probe = { test: vi.fn(), discover: vi.fn() };
  const cls = { get: vi.fn((key: string) => (ctx as Record<string, unknown>)[key]) };
  const controller = new ProviderConnectionController({} as never, probe as never, cls as never, {} as never);
  return { controller, probe };
}

describe('ProviderConnectionController — discover (AC-B1)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lets a super admin discover a SYSTEM provider via ?tenantId=', async () => {
    const { controller, probe } = makeController({ user: { roles: ['SUPER_ADMIN'] } });
    const listing = { ok: true, message: 'ok', connectionId: 'c1', service: 'llm', slug: 'llama-pool', provider: 'openai-compatible', providerType: 'custom', models: [] };
    probe.discover.mockResolvedValue(listing);
    await expect(controller.discover('llm', 'llama-pool', SYSTEM)).resolves.toEqual(listing);
    expect(probe.discover).toHaveBeenCalledWith('llm', 'llama-pool', SYSTEM);
  });

  it('pins a tenant admin to their own tenant', async () => {
    const { controller, probe } = makeController({ user: { roles: ['TENANT_ADMIN'], tenantId: 't1' }, tenantId: 't1' });
    await controller.discover('llm', 'hospital-gpu', undefined);
    expect(probe.discover).toHaveBeenCalledWith('llm', 'hospital-gpu', 't1');
  });

  it('rejects a tenant admin naming another tenant, before the probe runs', async () => {
    const { controller, probe } = makeController({ user: { roles: ['TENANT_ADMIN'], tenantId: 't1' }, tenantId: 't1' });
    await expect(controller.discover('llm', 'gpu-pool', SYSTEM)).rejects.toBeInstanceOf(ForbiddenException);
    expect(probe.discover).not.toHaveBeenCalled();
  });

  it('400s an unknown service segment', async () => {
    const { controller, probe } = makeController({ user: { roles: ['SUPER_ADMIN'] } });
    await expect(controller.discover('nope', 'gpu-pool', SYSTEM)).rejects.toBeInstanceOf(BadRequestException);
    expect(probe.discover).not.toHaveBeenCalled();
  });
});
