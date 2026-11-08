/** TASK-1166 W5-C2 — wire shapes of the registry's provider-plane calls. fetch is stubbed at the network boundary. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AI_PLANS, availabilityLabel, changeModelAvailability, discoverProviderModels, listTenantOptOuts, planLabel, registerFromProvider, setTenantOptOut } from '../platform-models';

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

function stub(respond: (call: Call) => Response): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call: Call = { url: String(input), method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
      calls.push(call);
      return respond(call);
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe('availability wording', () => {
  it('names plans as the product does and never claims "all tenants" for an unreported value', () => {
    expect(AI_PLANS).toEqual(['STARTER', 'PRO', 'ENTERPRISE']);
    expect(planLabel('PRO')).toBe('Clinical Pro');
    expect(availabilityLabel([])).toBe('All tenants');
    expect(availabilityLabel(['ENTERPRISE', 'PRO'])).toBe('Clinical Pro, Enterprise');
    expect(availabilityLabel(undefined)).toBe('Not reported');
  });
});

describe('discover + register from a provider', () => {
  it('discovers on the SYSTEM tier by service and slug', async () => {
    const calls = stub(() => Response.json({ ok: true, models: [] }));
    await discoverProviderModels('llm', 'llama-pool');
    expect(calls[0]?.method).toBe('GET');
    expect(calls[0]?.url).toContain('admin/providers/llm/llama-pool/discover');
    expect(calls[0]?.url).toContain('tenantId=00000000-0000-0000-0000-000000000000');
  });

  it('posts connection and models in one request', async () => {
    const calls = stub(() => Response.json({ connectionId: 'c', models: [] }, { status: 201 }));
    await registerFromProvider({ connectionId: 'c', models: [{ wireModelId: 'phi-4', contextLength: 16384, limitedToPlans: ['PRO'] }] });
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.url).toContain('admin/ai-models/register-from-provider');
    expect(calls[0]?.body).toEqual({ connectionId: 'c', models: [{ wireModelId: 'phi-4', contextLength: 16384, limitedToPlans: ['PRO'] }] });
  });
});

describe('changeModelAvailability', () => {
  const change = { modelId: 'm', slug: 's', limitedToPlans: ['PRO'], previousLimitedToPlans: [], losingPlans: ['STARTER'], applied: false, version: 4, impact: { tenantCount: 1, agentCount: 2, tenants: [], agents: [] } };

  it('reads the row for its ETag, then PATCHes with If-Match and the version in the body', async () => {
    const calls = stub((call) =>
      call.method === 'GET' ? new Response(JSON.stringify({ id: 'm' }), { headers: { 'content-type': 'application/json', etag: '"4"' } }) : Response.json(change),
    );
    const result = await changeModelAvailability('m', ['PRO'], true);
    expect(result.losingPlans).toEqual(['STARTER']);
    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.url).toContain('admin/ai-models/m/availability');
    expect(patch?.headers.get('if-match')).toBe('"4"');
    expect(patch?.body).toEqual({ limitedToPlans: ['PRO'], dryRun: true, expectedVersion: 4 });
  });

  it('refuses to write when the row has no version to match, rather than sending an unconditional change', async () => {
    const calls = stub(() => Response.json({ id: 'm' }));
    await expect(changeModelAvailability('m', ['PRO'], false)).rejects.toThrow(/was not changed/);
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
  });
});

describe('tenant opt-outs', () => {
  it('lists, and sets exactly one target', async () => {
    const calls = stub(() => Response.json([]));
    await listTenantOptOuts();
    await setTenantOptOut({ modelId: 'm-1' }, true);
    expect(calls[0]?.url).toContain('admin/ai-models/opt-outs');
    expect(calls[1]?.method).toBe('PUT');
    expect(calls[1]?.body).toEqual({ modelId: 'm-1', optedOut: true });
  });
});
