/**
 * TASK-1150 AC-1, AC-3, AC-4 — Test connection is an SSRF surface. A tenant target goes through
 * `public_only`, connects only to the addresses that were validated, and a redirect fails the
 * probe. A SYSTEM target stays as it was. `node:dns/promises` is replaced, so no test does DNS.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { AiProviderConnectionFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { ProviderConnectionProbe } from '../provider-connection-probe';
import { pinnedRequest } from '../../../common/egress/pinned-request';

const dns = vi.hoisted(() => ({ answers: {} as Record<string, string[]> }));

vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(async (hostname: string) => {
    const answers = dns.answers[hostname];
    if (!answers) throw new Error('ENOTFOUND');
    return answers.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  }),
}));

vi.mock('../../../common/egress/pinned-request', () => ({ pinnedRequest: vi.fn() }));

const TENANT = 'tenant-abc';
const pinned = vi.mocked(pinnedRequest);

function connections(row: unknown = null) {
  return {
    assertResolvable: vi.fn(),
    findRow: vi.fn(async () => row),
    findDefaultRow: vi.fn(async () => null),
  };
}

const secrets = { decrypt: vi.fn(async () => Buffer.from('stored-key', 'utf8')), supportsTransit: vi.fn(() => true) };

function probe(row: unknown = null) {
  return new ProviderConnectionProbe(connections(row) as any, secrets as any);
}

function answer(status: number, body: unknown = null) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

beforeEach(() => {
  vi.clearAllMocks();
  dns.answers = {
    'api.tenant.example.com': ['203.0.113.30'],
    'api.openai.com': ['203.0.113.31', '203.0.113.32'],
    'evil.tenant.example.com': ['10.0.0.5'],
    'split.tenant.example.com': ['203.0.113.33', '169.254.169.254'],
  };
  pinned.mockResolvedValue(answer(200) as any);
});

afterEach(() => vi.unstubAllGlobals());

describe('a tenant target', () => {
  it('connects only to the addresses the guard validated', async () => {
    const res = await probe().test('llm', 'openai', TENANT, { apiKey: 'k', baseUrl: 'https://api.tenant.example.com/v1' });

    expect(res.ok).toBe(true);
    const [target, init, addresses] = pinned.mock.calls[0]!;
    expect(String(target)).toBe('https://api.tenant.example.com/v1/models');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer k');
    expect(addresses).toEqual(['203.0.113.30']);
  });

  it('the vendor default URL takes the same path', async () => {
    await probe().test('llm', 'openai', TENANT, { apiKey: 'k' });
    expect(pinned.mock.calls[0]![2]).toEqual(['203.0.113.31', '203.0.113.32']);
  });

  it.each([
    ['a name resolving to a private address', 'https://evil.tenant.example.com/v1', /evil\.tenant\.example\.com/],
    ['one blocked answer among several', 'https://split.tenant.example.com/v1', /split\.tenant\.example\.com/],
    ['a name that does not resolve', 'https://nx.tenant.example.com/v1', /nx\.tenant\.example\.com/],
    ['plain http', 'http://api.tenant.example.com/v1', /https/],
    ['the metadata literal', 'https://169.254.169.254/v1', /169\.254\.169\.254/],
    ['userinfo', 'https://u:p@api.tenant.example.com/v1', /[Cc]redentials/],
  ])('refuses %s with a 400 and no network call', async (_label, baseUrl, message) => {
    const refusal = probe().test('llm', 'openai', TENANT, { apiKey: 'k', baseUrl });
    await expect(refusal).rejects.toBeInstanceOf(BadRequestException);
    await expect(refusal).rejects.toThrow(message);
    expect(pinned).not.toHaveBeenCalled();
  });

  it('a refusal never echoes the URL', async () => {
    const refusal = probe().test('llm', 'openai', TENANT, { apiKey: 'k', baseUrl: 'https://evil.tenant.example.com/v1?token=SUPERSECRET' });
    await expect(refusal).rejects.not.toThrow(/SUPERSECRET|token=/);
  });

  it('a malformed URL is still the same named 400', async () => {
    await expect(probe().test('llm', 'openai', TENANT, { apiKey: 'k', baseUrl: 'not a url' })).rejects.toThrow(/baseUrl must be a valid URL/);
  });

  it('a stored row whose name now resolves privately is refused, and its key is never presented', async () => {
    const row = AiProviderConnectionFactory.CreateAiProviderConnection({
      tenantId: TENANT,
      service: 'llm',
      provider: 'openai',
      baseUrl: 'https://evil.tenant.example.com/v1',
      enabled: true,
      encryptedApiKey: Buffer.from('vault:v3:cipher', 'utf8'),
      keyVersion: 3,
    });
    await expect(probe(row).test('llm', 'openai', TENANT, {})).rejects.toBeInstanceOf(BadRequestException);
    expect(pinned).not.toHaveBeenCalled();
  });

  it('judges every probe again: DNS that moves between two clicks is caught on the second', async () => {
    const p = probe();
    await p.test('llm', 'openai', TENANT, { apiKey: 'k', baseUrl: 'https://api.tenant.example.com/v1' });
    dns.answers['api.tenant.example.com'] = ['169.254.169.254'];
    await expect(p.test('llm', 'openai', TENANT, { apiKey: 'k', baseUrl: 'https://api.tenant.example.com/v1' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(pinned).toHaveBeenCalledTimes(1);
  });
});

describe('a redirect fails the probe, on every probe that takes a URL (AC-3)', () => {
  const cases: Array<[string, () => Promise<any>]> = [
    ['bearer list', () => probe().test('llm', 'openai', TENANT, { apiKey: 'k', baseUrl: 'https://api.tenant.example.com/v1' })],
    ['anthropic', () => probe().test('llm', 'anthropic', TENANT, { apiKey: 'k', baseUrl: 'https://api.tenant.example.com' })],
    ['azure openai', () => probe().test('llm', 'azure', TENANT, { apiKey: 'k', baseUrl: 'https://api.tenant.example.com' })],
    ['qdrant', () => probe().test('vector', 'qdrant', TENANT, { apiKey: 'k', baseUrl: 'https://api.tenant.example.com' })],
    ['reachability', () => probe().test('stt', 'sarvam', TENANT, { apiKey: 'k', baseUrl: 'https://api.tenant.example.com' })],
    ['azure foundry', () => probe().test('stt', 'azure-speech', TENANT, { apiKey: 'k', baseUrl: 'https://api.tenant.example.com', region: '' })],
  ];

  it.each(cases)('%s: a 302 is a failure that says so, and only one request was made', async (_label, run) => {
    pinned.mockResolvedValue(answer(302) as any);
    const res = await run();
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/redirect/i);
    expect(pinned).toHaveBeenCalledTimes(1);
  });
});

describe('the classic Azure Speech region probe', () => {
  it('its vendor host takes the same guarded path', async () => {
    dns.answers['eastus.api.cognitive.microsoft.com'] = ['203.0.113.40'];
    const res = await probe().test('stt', 'azure-speech', TENANT, { apiKey: 'az', region: 'eastus', baseUrl: '' });
    expect(res.ok).toBe(true);
    const [target, init, addresses] = pinned.mock.calls[0]!;
    expect(String(target)).toBe('https://eastus.api.cognitive.microsoft.com/sts/v1.0/issuetoken');
    expect(init.method).toBe('POST');
    expect(addresses).toEqual(['203.0.113.40']);
  });

  it('a redirect fails it', async () => {
    dns.answers['eastus.api.cognitive.microsoft.com'] = ['203.0.113.40'];
    pinned.mockResolvedValue(answer(307) as any);
    const res = await probe().test('stt', 'azure-speech', TENANT, { apiKey: 'az', region: 'eastus', baseUrl: '' });
    expect(res).toMatchObject({ ok: false });
    expect(res.message).toMatch(/redirect/i);
  });
});

describe('a SYSTEM target stays as it was (AC-4)', () => {
  it('reaches an in-cluster http engine through plain fetch, with no lookup and no pinning', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const res = await probe().test('llm', 'lm-studio', SYSTEM_TENANT_ID, { apiKey: 'placeholder', baseUrl: 'http://hope-lmstudio:1234/v1' });
    expect(res.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(pinned).not.toHaveBeenCalled();
  });

  it('reaches a private literal for SYSTEM', async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    await probe().test('vector', 'qdrant', SYSTEM_TENANT_ID, { apiKey: 'k', baseUrl: 'http://10.0.0.9:6333' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
