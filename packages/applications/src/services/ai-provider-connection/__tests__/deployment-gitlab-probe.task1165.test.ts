/**
 * TASK-1165 lane T — "Test connection" for the SYSTEM `deployment:gitlab` connection: the token the
 * vLLM placement service commits with. OK only when GitLab says the token is active and unexpired,
 * carries `api` + `write_repository`, and can see the project; otherwise one precise reason.
 * A fake HTTP client stands in for GitLab; the checker holds no state.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AiProviderConnectionFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { checkGitLabDeploymentToken } from '../deployment-gitlab-probe';
import { ProviderConnectionProbe } from '../provider-connection-probe';

const NOW = new Date('2026-11-08T12:00:00Z');
const TOKEN = 'glpat-secret-value';
const SELF = { id: 7, name: 'hope-placement', revoked: false, active: true, expires_at: '2027-01-31', scopes: ['api', 'write_repository'] };

interface FakeRoute {
  status: number;
  body?: unknown;
}

function fakeGitLab(routes: { self?: FakeRoute; project?: FakeRoute }) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetch = vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, headers: init?.headers ?? {} });
    const route = url.includes('/personal_access_tokens/self')
      ? (routes.self ?? { status: 200, body: SELF })
      : (routes.project ?? { status: 200, body: { id: 12, path_with_namespace: 'arca/hope-v2-deployment' } });
    return { ok: route.status >= 200 && route.status < 300, status: route.status, json: async () => route.body };
  });
  return { fetch, calls };
}

const check = (gitlab: ReturnType<typeof fakeGitLab>, over: Partial<Parameters<typeof checkGitLabDeploymentToken>[0]> = {}) =>
  checkGitLabDeploymentToken({
    baseUrl: 'https://git.taphuynh.dev/',
    project: 'arca/hope-v2-deployment',
    token: TOKEN,
    fetch: gitlab.fetch,
    now: NOW,
    ...over,
  });

describe('checkGitLabDeploymentToken', () => {
  it('ok: active, unexpired, api + write_repository, project visible', async () => {
    const gitlab = fakeGitLab({});
    await expect(check(gitlab)).resolves.toEqual({
      ok: true,
      message: 'Connected — token active (expires 2027-01-31) with api and write_repository; arca/hope-v2-deployment is visible',
      probe: 'auth',
    });
    expect(gitlab.calls.map((c) => c.url)).toEqual([
      'https://git.taphuynh.dev/api/v4/personal_access_tokens/self',
      'https://git.taphuynh.dev/api/v4/projects/arca%2Fhope-v2-deployment',
    ]);
    expect(gitlab.calls.every((c) => c.headers['PRIVATE-TOKEN'] === TOKEN)).toBe(true);
  });

  it('ok with no expiry date', async () => {
    const gitlab = fakeGitLab({ self: { status: 200, body: { ...SELF, expires_at: null } } });
    await expect(check(gitlab)).resolves.toMatchObject({ ok: true, message: expect.stringContaining('no expiry') });
  });

  it('401: the token is rejected; the project is never asked for', async () => {
    const gitlab = fakeGitLab({ self: { status: 401, body: { message: '401 Unauthorized' } } });
    await expect(check(gitlab)).resolves.toEqual({ ok: false, message: 'Rejected — GitLab does not accept this token (401)', probe: 'auth' });
    expect(gitlab.calls).toHaveLength(1);
  });

  it('expired: by date, or reported inactive', async () => {
    const expired = await check(fakeGitLab({ self: { status: 200, body: { ...SELF, expires_at: '2026-11-01' } } }));
    expect(expired).toMatchObject({ ok: false, message: 'Expired — the token expired on 2026-11-01' });
    const inactive = await check(fakeGitLab({ self: { status: 200, body: { ...SELF, active: false } } }));
    expect(inactive).toMatchObject({ ok: false, message: expect.stringMatching(/^Expired/) });
  });

  it('revoked', async () => {
    await expect(check(fakeGitLab({ self: { status: 200, body: { ...SELF, revoked: true } } }))).resolves.toMatchObject({
      ok: false,
      message: 'Revoked — this token was revoked in GitLab',
    });
  });

  it('missing scope: names every missing one', async () => {
    const one = await check(fakeGitLab({ self: { status: 200, body: { ...SELF, scopes: ['api', 'read_repository'] } } }));
    expect(one).toMatchObject({ ok: false, message: 'Missing scope write_repository — the token has api, read_repository' });
    const both = await check(fakeGitLab({ self: { status: 200, body: { ...SELF, scopes: ['read_api'] } } }));
    expect(both).toMatchObject({ ok: false, message: 'Missing scopes api, write_repository — the token has read_api' });
  });

  it('project not found (or not visible to this token)', async () => {
    await expect(check(fakeGitLab({ project: { status: 404, body: { message: '404 Project Not Found' } } }))).resolves.toEqual({
      ok: false,
      message: 'Project not found — arca/hope-v2-deployment does not exist or this token cannot see it',
      probe: 'auth',
    });
  });

  it('a network failure is reported without the token', async () => {
    const fetch = vi.fn(async () => {
      throw new Error(`connect ECONNREFUSED (header ${TOKEN})`);
    });
    const res = await checkGitLabDeploymentToken({ baseUrl: 'https://git.taphuynh.dev', project: 'a/b', token: TOKEN, fetch, now: NOW });
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/^Could not reach GitLab/);
    expect(res.message).not.toContain(TOKEN);
  });
});

describe('ProviderConnectionProbe — deployment/gitlab', () => {
  afterEach(() => vi.unstubAllGlobals());

  const makeRow = (keyed: boolean) =>
    AiProviderConnectionFactory.CreateAiProviderConnection({
      tenantId: SYSTEM_TENANT_ID,
      service: 'deployment',
      provider: 'gitlab',
      baseUrl: 'https://git.taphuynh.dev',
      enabled: true,
      extraJson: { project: 'arca/hope-v2-deployment', env: 'dev' },
      encryptedApiKey: keyed ? Buffer.from('vault:v1:cipher', 'utf8') : null,
      keyVersion: keyed ? 1 : null,
    } as any);
  const row = makeRow(true);
  const connections = {
    assertResolvable: vi.fn(),
    findRow: vi.fn(async () => row),
    findDefaultRow: vi.fn(async () => row),
  };
  const secrets = { decrypt: vi.fn(async () => Buffer.from(TOKEN, 'utf8')), supportsTransit: vi.fn(() => true) };

  it('tests the STORED token against the stored project', async () => {
    const gitlab = fakeGitLab({});
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: URL, init: any) => gitlab.fetch(String(url), init)),
    );
    const probe = new ProviderConnectionProbe(connections as any, secrets as any);
    await expect(probe.test('deployment', 'gitlab', SYSTEM_TENANT_ID, {})).resolves.toMatchObject({ ok: true, probe: 'auth', source: 'platform' });
    expect(gitlab.calls[1].url).toBe('https://git.taphuynh.dev/api/v4/projects/arca%2Fhope-v2-deployment');
  });

  it('a typed project and token win over the stored ones', async () => {
    const gitlab = fakeGitLab({ project: { status: 404 } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: URL, init: any) => gitlab.fetch(String(url), init)),
    );
    const probe = new ProviderConnectionProbe(connections as any, secrets as any);
    const res = await probe.test('deployment', 'gitlab', SYSTEM_TENANT_ID, { apiKey: 'glpat-typed', project: 'arca/other' });
    expect(res).toMatchObject({ ok: false, message: expect.stringContaining('arca/other'), source: 'request' });
    expect(gitlab.calls[0].headers['PRIVATE-TOKEN']).toBe('glpat-typed');
  });

  it('no token anywhere → a precise refusal, GitLab never called', async () => {
    const keyless = { ...connections, findRow: vi.fn(async () => makeRow(false)) };
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const probe = new ProviderConnectionProbe(keyless as any, secrets as any);
    await expect(probe.test('deployment', 'gitlab', SYSTEM_TENANT_ID, {})).resolves.toMatchObject({ ok: false, probe: 'auth' });
    expect(fetch).not.toHaveBeenCalled();
  });
});
