// TASK-1150 — the injectable's `public_only` door. It reads no settings, because this mode has
// no allow-list, and it leaves the MCP door (`assertUrlAllowed`) exactly as it was.

/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import { EgressPolicyService } from '../egress-policy.service';

function makeService(resolve: (h: string) => Promise<string[]> = async () => ['203.0.113.10']) {
  const appSettings = { getValueFromCache: vi.fn(() => null) };
  const svc = new EgressPolicyService(appSettings as any);
  (svc as any).resolveHost = vi.fn(resolve);
  return { svc, appSettings };
}

describe('EgressPolicyService.assertPublicEndpointAllowed', () => {
  it('allows a public host without reading any allow-list', async () => {
    const { svc, appSettings } = makeService();
    await expect(svc.assertPublicEndpointAllowed('https://api.tenant.example.com/v1', { tenantId: 't' })).resolves.toBeUndefined();
    expect(appSettings.getValueFromCache).not.toHaveBeenCalled();
  });

  it('refuses a name resolving to a private address with a 400 naming the host', async () => {
    const { svc } = makeService(async () => ['10.0.0.5']);
    const refusal = svc.assertPublicEndpointAllowed('https://evil.example.com/v1?token=SUPERSECRET', { tenantId: 't' });
    await expect(refusal).rejects.toBeInstanceOf(ArgumentInvalidException);
    await expect(refusal).rejects.toThrow(/evil\.example\.com/);
    await expect(refusal).rejects.not.toThrow(/SUPERSECRET|token=|https:\/\//);
  });

  it('refuses http, userinfo and an unresolvable host', async () => {
    const { svc } = makeService();
    await expect(svc.assertPublicEndpointAllowed('http://api.tenant.example.com/v1')).rejects.toThrow(/https/);
    await expect(svc.assertPublicEndpointAllowed('https://u:p@api.tenant.example.com/v1')).rejects.toBeInstanceOf(ArgumentInvalidException);
    const nx = makeService(async () => []);
    await expect(nx.svc.assertPublicEndpointAllowed('https://nx.example.com/v1')).rejects.toThrow(/nx\.example\.com/);
  });

  it('passes the approved private hosts through', async () => {
    const { svc } = makeService(async () => ['10.20.0.5']);
    await expect(
      svc.assertPublicEndpointAllowed('https://gpu.corp.example.org/v1', {}, { allowedPrivateHosts: ['gpu.corp.example.org'] }),
    ).resolves.toBeUndefined();
  });

  it('logs the tenant, actor and host, and never the URL', async () => {
    const { svc } = makeService(async () => ['10.0.0.5']);
    const logged: any[] = [];
    (svc as any).logger = { warn: (msg: string, meta: unknown) => logged.push({ msg, meta }) };

    await expect(
      svc.assertPublicEndpointAllowed('https://evil.example.com/v1?token=SUPERSECRET', { tenantId: 't-1', actorUserId: 'u-1' }),
    ).rejects.toThrow();

    expect(logged).toHaveLength(1);
    expect(logged[0].msg).toBe('provider.egress.rejected');
    expect(logged[0].meta).toMatchObject({ tenantId: 't-1', actorUserId: 'u-1', host: 'evil.example.com', reason: 'blocked_address' });
    expect(JSON.stringify(logged[0])).not.toContain('SUPERSECRET');
  });
});
