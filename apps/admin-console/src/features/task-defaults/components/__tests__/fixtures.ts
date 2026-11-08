import { vi } from 'vitest';
import type { RoutingRow } from '../../api/types';

export const SYSTEM = '00000000-0000-0000-0000-000000000000';
export const NILAVU = 'tnt-nilavu';

const BASE_SESSION = {
  user: { id: 'u-1', username: 'super_admin', email: 'a@arca.ai', roles: ['SUPER_ADMIN'] },
  isElevated: true,
  workingTenantId: null as string | null,
  workingTenantName: null as string | null,
  impersonatingUserId: null,
  impersonatingUsername: null,
  effectiveUser: { id: 'u-1', username: 'super_admin', email: 'a@arca.ai', roles: ['SUPER_ADMIN'], tenantId: null as string | null, departmentId: null },
  effectiveIsElevated: true,
  effectiveTenantId: null as string | null,
};

export const PLATFORM_SESSION = BASE_SESSION;
export const TENANT_SESSION = {
  ...BASE_SESSION,
  user: { id: 'u-2', username: 'priya', email: 'p@nilavu.example', roles: ['TENANT_ADMIN'] },
  isElevated: false,
  effectiveIsElevated: false,
  effectiveUser: { id: 'u-2', username: 'priya', email: 'p@nilavu.example', roles: ['TENANT_ADMIN'], tenantId: NILAVU, departmentId: null },
  effectiveTenantId: NILAVU,
  workingTenantName: 'Nilavu Care Hospital',
};

export function routingRow(over: Partial<RoutingRow> & { id: string }): RoutingRow {
  return {
    tenantId: SYSTEM,
    taskKey: 'text.generation',
    displayName: null,
    providerConnectionId: null,
    modelId: null,
    isDefault: false,
    enabled: true,
    status: 'ACTIVE',
    priority: 0,
    policyVersion: 1,
    version: 1,
    resourceStatus: 'ENABLED',
    ...over,
  };
}

export const CATALOGUE = {
  providers: [
    { id: 'hope', group: 'hope', name: 'HOPE llama.cpp', providerClass: 'engine-served', connectionId: null, usable: true, reason: null, modelCount: 3 },
    { id: 'azure', group: 'hope', name: 'Azure OpenAI', providerClass: 'cloud-platform', connectionId: 'conn-azure', usable: true, reason: null, modelCount: 1 },
    { id: 'byo:llm:nilavu', group: 'byo', name: 'Nilavu GPU server', providerClass: 'tenant-self-host', connectionId: 'conn-nilavu', usable: true, reason: null, modelCount: 1 },
  ],
  models: [
    { id: 'm-medgemma', slug: 'medgemma-7b-q4', name: 'medgemma-7b-q4', taskType: 'TEXT_GENERATION', providerId: 'hope', provider: 'HOPE llama.cpp', usable: true },
    { id: 'm-gpt', slug: 'gpt-4.1', name: 'gpt-4.1', taskType: 'TEXT_GENERATION', providerId: 'azure', provider: 'Azure OpenAI', usable: true },
    { id: 'm-nilavu', slug: 'nilavu-med-14b', name: 'nilavu-med-14b', taskType: 'TEXT_GENERATION', providerId: 'byo:llm:nilavu', provider: 'Nilavu GPU server', usable: true },
    { id: 'm-whisper', slug: 'whisper-large-v3', name: 'whisper-large-v3', taskType: 'AUTOMATIC_SPEECH_RECOGNITION', providerId: 'hope', provider: 'HOPE vLLM', usable: true },
    { id: 'm-parler', slug: 'indic-parler-tts', name: 'indic-parler-tts', taskType: 'TEXT_TO_SPEECH', providerId: 'hope', provider: 'Speech pool', usable: true },
    { id: 'm-bge', slug: 'bge-m3', name: 'bge-m3', taskType: 'FEATURE_EXTRACTION', providerId: 'hope', provider: 'Ollama (GPU-2)', usable: false },
  ].map((m) => ({ description: null, providerClass: 'engine-served', readiness: 'ready', readinessCheckedAt: null, readinessDetail: null, ...m })),
};

export const PLATFORM_ROWS: RoutingRow[] = [
  routingRow({ id: 'p-text-1', taskKey: 'text.generation', modelId: 'm-medgemma', displayName: 'medgemma-7b-q4 · HOPE llama.cpp', isDefault: true, priority: 0 }),
  routingRow({ id: 'p-text-2', taskKey: 'text.generation', modelId: 'm-gpt', providerConnectionId: 'conn-azure', displayName: 'gpt-4.1 · Azure OpenAI', priority: 1 }),
  routingRow({ id: 'p-stt-1', taskKey: 'stt.transcribe', modelId: 'm-whisper', displayName: 'whisper-large-v3 · HOPE vLLM', isDefault: true }),
  routingRow({ id: 'p-tts-1', taskKey: 'tts.synthesize', modelId: 'm-parler', displayName: 'indic-parler-tts · Speech pool', isDefault: true }),
];

export const TENANTS = {
  data: [
    { id: SYSTEM, name: 'SYSTEM' },
    { id: NILAVU, name: 'Nilavu Care Hospital' },
    { id: 'tnt-kayal', name: 'Kayal Health Network' },
    { id: 'tnt-sahya', name: 'Sahya Heart Institute' },
  ],
  count: 4,
  limit: 500,
  page: 1,
};

export const RETRY_SETTINGS: Record<string, { value: number; sourceScope: string }> = {
  'inference.retry.maxRetries': { value: 3, sourceScope: 'system' },
  'inference.retry.live.maxRetries': { value: 1, sourceScope: 'system' },
  'inference.retry.totalBudgetMs': { value: 60000, sourceScope: 'system' },
  'inference.retry.live.totalBudgetMs': { value: 4000, sourceScope: 'system' },
};

export interface StubOptions {
  session?: typeof BASE_SESSION;
  rows?: Record<string, RoutingRow[]>;
  agents?: Record<string, unknown[]>;
  catalogue?: unknown;
  fail?: string[];
  /** Records every non-GET call. */
  writes?: { method: string; url: string; body: unknown }[];
}

export function stubFetch(options: StubOptions = {}) {
  const { session = PLATFORM_SESSION, rows = { [SYSTEM]: PLATFORM_ROWS }, agents = {}, catalogue = CATALOGUE, fail = [], writes } = options;
  const mock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const path = url.pathname;
    const method = init?.method ?? 'GET';
    if (fail.some((fragment) => path.includes(fragment))) return Response.json({ message: 'Boom' }, { status: 500 });
    if (method !== 'GET') {
      writes?.push({ method, url: path + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (path.endsWith('/admin/routing-policies')) return Response.json({ id: `new-${writes?.length ?? 0}`, version: 1, status: 'DRAFT' }, { status: 201 });
      return Response.json({ id: 'x', version: 2 });
    }
    if (path === '/api/auth/session') return Response.json(session);
    if (path === '/api/hope/admin/routing-policies') return Response.json(rows[url.searchParams.get('tenantId') ?? ''] ?? []);
    if (path === '/api/hope/admin/ai-models/catalogue') return Response.json(catalogue);
    if (path === '/api/hope/admin/tenants') return Response.json(TENANTS);
    if (path.startsWith('/api/hope/admin/settings/registry/')) {
      const key = decodeURIComponent(path.replace('/api/hope/admin/settings/registry/', ''));
      const entry = RETRY_SETTINGS[key];
      return entry ? new Response(JSON.stringify({ key, tier: 'global-kv', ...entry, version: 1 }), { headers: { 'content-type': 'application/json', etag: '"1"' } }) : Response.json({}, { status: 404 });
    }
    if (path === '/api/hope/admin/agents') return Response.json(agents[url.searchParams.get('task') ?? ''] ?? []);
    throw new Error(`Unhandled fetch: ${method} ${path}`);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}
