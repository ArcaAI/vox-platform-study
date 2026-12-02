/**
 * TASK-1166 — shared fixtures for the redesigned Providers screens: sessions, rows shaped like the
 * gateway's list read, and ONE fetch router every screen test stubs. Mock data is placeholder
 * (`MOCK-DATA.md` of the design), never business logic.
 */
import { vi } from 'vitest';
import type { PermissionRule } from '@/shared/auth/ability';
import type { ProviderConnection } from '../../api/types';

export const SYSTEM_TENANT = '00000000-0000-0000-0000-000000000000';
export const NILAVU = 'tnt-nilavu';
export const KAYAL = 'tnt-kayal';

const ALL: PermissionRule[] = [{ action: 'manage', subject: 'all' }];
const TENANT_ADMIN_RULES: PermissionRule[] = [
  { action: 'read', subject: 'GlobalSetting' },
  { action: 'manage', subject: 'GlobalSetting' },
  { action: 'read', subject: 'AiModel' },
];

const SUPER = { id: 'u-meera', username: 'meera', email: 'meera@hope.example', roles: ['SUPER_ADMIN'] };

/** Elevated, no working tenant → the platform view. */
export const PLATFORM_SESSION = {
  user: SUPER,
  isElevated: true,
  workingTenantId: null as string | null,
  workingTenantName: null as string | null,
  impersonatingUserId: null,
  impersonatingUsername: null,
  effectiveUser: { ...SUPER, tenantId: null as string | null, departmentId: null },
  effectiveIsElevated: true,
  effectiveTenantId: null as string | null,
};

/** Elevated, acting as Nilavu → the tenant view, with the "Acting on" banner. */
export const ACTING_SESSION = {
  ...PLATFORM_SESSION,
  workingTenantId: NILAVU as string | null,
  workingTenantName: 'Nilavu Care Hospital' as string | null,
  effectiveTenantId: NILAVU as string | null,
};

const PRIYA = { id: 'u-priya', username: 'priya', email: 'priya@nilavu.example', roles: ['TENANT_ADMIN'], tenantId: NILAVU };

/** A tenant admin of Nilavu Care Hospital. */
export const TENANT_SESSION = {
  user: PRIYA,
  isElevated: false,
  workingTenantId: null as string | null,
  workingTenantName: null as string | null,
  impersonatingUserId: null,
  impersonatingUsername: null,
  effectiveUser: { ...PRIYA, departmentId: null },
  effectiveIsElevated: false,
  effectiveTenantId: NILAVU as string | null,
};

export type TestSession = typeof PLATFORM_SESSION | typeof TENANT_SESSION;

export function providerRow(over: Partial<ProviderConnection>): ProviderConnection {
  return {
    id: over.id ?? `${over.tenantId ?? SYSTEM_TENANT}:${over.service ?? 'llm'}:${over.slug ?? over.provider ?? 'x'}`,
    tenantId: SYSTEM_TENANT,
    service: 'llm',
    provider: 'openai-compatible',
    slug: over.slug ?? over.provider ?? 'x',
    name: null,
    isDefault: true,
    baseUrl: null,
    region: null,
    apiVersion: null,
    deploymentName: null,
    hasKey: false,
    keyVersion: null,
    enabled: true,
    extraJson: null,
    maxConcurrent: null,
    rpmLimit: null,
    tpmLimit: null,
    timeoutS: null,
    version: 1,
    providerType: null,
    healthStatus: 'NOT_TESTED',
    healthCheckedAt: null,
    ...over,
  };
}

/** The built-in providers of the design's mock data (platform view: full rows). */
export const BUILT_IN_ROWS: ProviderConnection[] = [
  providerRow({ service: 'llm', provider: 'vllm', slug: 'vllm', name: 'HOPE vLLM', baseUrl: 'https://vllm.hope.example/v1', healthStatus: 'HEALTHY', healthCheckedAt: '2026-11-08T08:58:00Z' }),
  providerRow({ service: 'stt', provider: 'vllm', slug: 'vllm', name: 'HOPE vLLM', baseUrl: 'https://vllm.hope.example/v1', healthStatus: 'HEALTHY' }),
  providerRow({ service: 'llm', provider: 'lmstudio', slug: 'lmstudio', name: 'LM Studio (lab)', baseUrl: 'https://lmstudio.hope.example:1234/v1', healthStatus: 'DEGRADED', hasKey: true, keyVersion: 3 }),
  providerRow({ service: 'llm', provider: 'openai-compatible', providerType: 'ollama', slug: 'ollama-gpu-2', name: 'Ollama (GPU-2)', baseUrl: 'https://ollama.hope.example/v1', healthStatus: 'UNREACHABLE' }),
  providerRow({ service: 'tts', provider: 'openai-compatible', providerType: 'custom', slug: 'speech-pool', name: 'Speech pool', baseUrl: 'https://tts.hope.example/v1', healthStatus: 'HEALTHY' }),
  providerRow({ service: 'llm', provider: 'azure', slug: 'azure', name: 'Azure OpenAI', hasKey: true, keyVersion: 1, healthStatus: 'HEALTHY' }),
  providerRow({ service: 'llm', provider: 'anthropic', slug: 'anthropic', name: 'Anthropic', healthStatus: 'NOT_TESTED' }),
];

/** Nilavu's own endpoints (tenant rows). */
export const NILAVU_ENDPOINT_ROWS: ProviderConnection[] = [
  providerRow({
    tenantId: NILAVU,
    service: 'llm',
    provider: 'openai-compatible',
    providerType: 'custom',
    slug: 'nilavu-gpu',
    name: 'Nilavu GPU server',
    baseUrl: 'https://llm.nilavu-care.example/v1',
    hasKey: true,
    keyVersion: 1,
    healthStatus: 'HEALTHY',
    timeoutS: 60,
  }),
  providerRow({ tenantId: NILAVU, service: 'llm', provider: 'azure', slug: 'azure', name: 'Nilavu Azure', hasKey: true, keyVersion: 2, healthStatus: 'HEALTHY' }),
];

/** What a TENANT is shown for the platform's built-ins: name, type, status, models — no address, no key. */
export function tenantBuiltInView(row: ProviderConnection): ProviderConnection {
  return {
    ...row,
    managedBy: 'platform',
    kind: 'self-hosted',
    baseUrl: null,
    hasKey: false,
    keyVersion: null,
    modelCount: row.provider === 'openai-compatible' ? 2 : undefined,
  };
}

export interface RecordedCall {
  url: string;
  path: string;
  method: string;
  search: URLSearchParams;
  body: unknown;
}

export interface StubOptions {
  session?: TestSession;
  permissions?: PermissionRule[];
  /** Rows per tenant id (`SYSTEM_TENANT` for the platform). */
  rows?: Record<string, ProviderConnection[]>;
  /** `GET admin/inference-activity/providers` → `data`. */
  activity?: unknown[];
  summary?: unknown;
  discover?: unknown;
  actions?: unknown[];
  optOuts?: unknown;
  tenants?: { id: string; name: string }[];
  /** First match wins; return undefined to fall through to the defaults. */
  override?: (call: RecordedCall) => Response | Promise<Response> | undefined;
  /** Make every list read fail with this status. */
  listStatus?: number;
  /** TASK-1168 — `GET admin/ai-services/hope-services`; a number answers that status. */
  hopeServices?: unknown;
  /** TASK-1188 lane 2c — `GET admin/inference-engines`; a number answers that status. Default: one engine per provider type. */
  engines?: unknown;
}

/** TASK-1188 lane 2c — registered engines for every provider type (placeholder data). */
export const ENGINES = ['lmstudio', 'vllm', 'ollama', 'llama-cpp', 'external-openai-compatible'].map((engineType, index) => ({
  id: `eng-${index}`,
  tenantId: '00000000-0000-0000-0000-000000000000',
  slug: engineType,
  name: engineType,
  engineType,
  servedTasks: ['llm'],
  acceptedFormats: ['GGUF'],
  mode: 'placed',
  healthProbe: null,
  status: 'REGISTERED',
  statusChangedAt: null,
  statusDetail: null,
  connectionId: `conn-${index}`,
  version: 1,
  createdAt: '2026-11-23T00:00:00.000Z',
  updatedAt: '2026-11-23T00:00:00.000Z',
}));

/** TASK-1168 — the five HOPE services as the frozen lane-B contract shapes them (placeholder data). */
export const HOPE_SERVICES = {
  checkedAt: '2026-11-10T08:58:00.000Z',
  services: [
    {
      id: 'stt',
      status: 'HEALTHY',
      detail: null,
      version: '2.3.4',
      checkedAt: '2026-11-10T08:58:00.000Z',
      models: [{ id: 'm-whisper', slug: 'whisper-large-v3', name: 'Whisper large v3' }],
      reachedThrough: { connectionId: 'c-vllm', slug: 'vllm', name: 'HOPE vLLM' },
      queue: null,
    },
    {
      id: 'stt-worker',
      status: 'HEALTHY',
      detail: null,
      version: '2.3.4',
      checkedAt: '2026-11-10T08:58:00.000Z',
      models: [],
      reachedThrough: null,
      queue: { name: 'stt_batch', depth: null, oldestAgeMs: null },
    },
    {
      id: 'nlp',
      status: 'HEALTHY',
      detail: null,
      version: '2.3.4',
      checkedAt: '2026-11-10T08:58:00.000Z',
      models: [{ id: 'm-ner', slug: 'hope-med-ner-v2', name: null }],
      reachedThrough: null,
      queue: null,
    },
    {
      id: 'guardrail',
      status: 'DEGRADED',
      detail: 'Injection checks slower than usual since 13:40',
      version: '2.3.4',
      checkedAt: '2026-11-10T08:58:00.000Z',
      models: [{ id: 'm-gliner', slug: 'gliner2-guardrails-pii-multi', name: null }],
      reachedThrough: null,
      queue: null,
    },
    {
      id: 'tts',
      status: 'NOT_CHECKED',
      detail: null,
      version: null,
      checkedAt: null,
      models: [{ id: 'm-kokoro', slug: 'kokoro-82m', name: null }],
      reachedThrough: { connectionId: 'c-speech', slug: 'speech-pool', name: 'Speech pool' },
      queue: null,
    },
  ],
};

export function stubProviderFetch(options: StubOptions = {}): RecordedCall[] {
  const { session = PLATFORM_SESSION, rows = {}, override } = options;
  const permissions = options.permissions ?? (session.effectiveIsElevated ? ALL : TENANT_ADMIN_RULES);
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const raw = String(input);
      const url = new URL(raw, 'http://test.local');
      const call: RecordedCall = {
        url: raw,
        path: url.pathname,
        method: init?.method ?? 'GET',
        search: url.searchParams,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      };
      calls.push(call);

      const overridden = await override?.(call);
      if (overridden) return overridden;

      if (raw === '/api/auth/session') return Response.json(session);
      if (raw === '/api/auth/working-tenant') return new Response(null, { status: 204 });
      if (call.path === '/api/hope/users/me/permission-checks') return Response.json({ userId: session.user.id, tenantId: NILAVU, permissions });
      if (call.path === '/api/hope/admin/tenants') {
        const tenants = options.tenants ?? [
          { id: NILAVU, name: 'Nilavu Care Hospital' },
          { id: KAYAL, name: 'Kayal Health Network' },
        ];
        return Response.json({ data: tenants.map((t) => ({ ...t, key: t.id })), count: tenants.length, limit: 500, page: 0 });
      }
      if (call.path === '/api/hope/admin/settings/features/effective') return Response.json({ items: [] });
      if (call.path === '/api/hope/admin/ai-services/hope-services') {
        const hope = options.hopeServices ?? { services: [], checkedAt: null };
        return typeof hope === 'number' ? Response.json({ message: 'nope' }, { status: hope }) : Response.json(hope);
      }
      if (call.path === '/api/hope/admin/inference-engines') {
        const engines = options.engines ?? ENGINES;
        return typeof engines === 'number' ? Response.json({ message: 'nope' }, { status: engines }) : Response.json(engines);
      }
      if (call.path === '/api/hope/admin/ai-services/readiness/refresh' && call.method === 'POST') return Response.json({ checkedAt: '2026-11-10T09:00:00.000Z' });
      if (call.path === '/api/hope/admin/inference-activity/providers') {
        return Response.json({ from: call.search.get('from'), to: call.search.get('to'), data: options.activity ?? [], truncated: false });
      }
      if (call.path === '/api/hope/admin/inference-activity/summary') {
        return Response.json(
          options.summary ?? {
            from: call.search.get('from'),
            to: call.search.get('to'),
            bucketSeconds: 3600,
            requests: 0,
            attempts: 0,
            failedRequests: 0,
            failurePct: null,
            fallbackServedPct: null,
            p95LatencyMs: null,
            buckets: [],
          },
        );
      }
      if (call.path === '/api/hope/admin/ai-models/opt-outs') {
        if (call.method === 'PUT') return new Response(null, { status: 204 });
        return Response.json(options.optOuts ?? []);
      }
      if (call.path === '/api/hope/admin/ai-models/register-from-provider') {
        const body = call.body as { connectionId: string; models: { wireModelId: string }[] };
        return Response.json(
          { connectionId: body.connectionId, models: body.models.map((m, i) => ({ id: `m-${i}`, slug: m.wireModelId, name: m.wireModelId })) },
          { status: 201 },
        );
      }
      if (call.path.startsWith('/api/hope/admin/providers/')) {
        const [service, slug, action] = call.path.replace('/api/hope/admin/providers/', '').split('/').map(decodeURIComponent);
        const tenantId = call.search.get('tenantId') ?? session.effectiveTenantId ?? SYSTEM_TENANT;
        const tenantRows = rows[tenantId] ?? [];
        if (slug === undefined) {
          if (options.listStatus) return Response.json({ message: 'nope' }, { status: options.listStatus });
          return Response.json(tenantRows.filter((r) => r.service === service));
        }
        if (slug === 'platform-defaults') return Response.json({ service, tenantId, entitled: true, connections: [] });
        const found = tenantRows.find((r) => r.service === service && (r.slug ?? r.provider) === slug);
        if (action === 'discover') return Response.json(options.discover ?? { ok: true, message: 'ok', connectionId: found?.id, service, slug, provider: found?.provider, providerType: found?.providerType ?? null, models: [] });
        if (action === 'actions') return Response.json(options.actions ?? []);
        if (action === 'test') return Response.json({ ok: true, message: 'Connected', probe: 'auth', source: 'request', discoveredModels: [] });
        if (action === 'suspend' || action === 'restore') {
          return Response.json({ service, slug, tenantId, status: action === 'suspend' ? 'SUSPENDED' : 'ENABLED', changed: true, action: null });
        }
        if (call.method === 'DELETE') return new Response(null, { status: 204 });
        if (call.method === 'PUT') {
          const body = call.body as Partial<ProviderConnection>;
          return Response.json(providerRow({ ...found, ...body, tenantId, service: service as ProviderConnection['service'], slug, version: (found?.version ?? 0) + 1 }), {
            headers: { etag: `"${(found?.version ?? 0) + 1}"` },
          });
        }
        // The gateway answers a missing row with a `version: 0` placeholder (no ETag), not a 404.
        if (!found) return Response.json(providerRow({ tenantId, service: service as ProviderConnection['service'], slug, provider: slug, version: 0, enabled: false }));
        return Response.json(found, { headers: { etag: `"${found.version}"` } });
      }
      return Response.json({ message: `unhandled ${call.method} ${call.path}` }, { status: 404 });
    }),
  );
  return calls;
}

// ── Tenant-view helpers (lane W5-C1-T) ───────────────────────────────────────

/** What a tenant admin's list read returns: its own endpoints plus the platform's built-ins, masked. */
export function nilavuTenantRows(own: ProviderConnection[] = NILAVU_ENDPOINT_ROWS): ProviderConnection[] {
  return [...own, ...BUILT_IN_ROWS.map(tenantBuiltInView)];
}

/** The scope a tenant admin of Nilavu resolves to. */
export const NILAVU_TENANT_SCOPE = { tier: 'tenant', tenantId: NILAVU, label: 'Nilavu Care Hospital', elevated: false, isLoading: false } as const;

/** The scope a platform admin acting as Nilavu resolves to. */
export const NILAVU_ACTING_SCOPE = { ...NILAVU_TENANT_SCOPE, elevated: true } as const;

/** A JSON error body shaped like the gateway's structured refusals (`{ code, message, … }`). */
export function gatewayRefusal(status: number, body: Record<string, unknown>): Response {
  return Response.json({ statusCode: status, error: status === 409 ? 'Conflict' : 'Bad Request', ...body }, { status });
}
