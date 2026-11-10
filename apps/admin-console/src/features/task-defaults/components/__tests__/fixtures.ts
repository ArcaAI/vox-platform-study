import { vi } from 'vitest';
import { chainOf } from '../../api/order';
import type { PlatformTaskDefaults, RoutingRow } from '../../api/types';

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
/** TASK-1168 AC-11 — a platform admin working as Nilavu (elevated, working tenant set). */
export const ELEVATED_TENANT_SESSION = {
  ...BASE_SESSION,
  workingTenantId: NILAVU,
  workingTenantName: 'Nilavu Care Hospital',
  effectiveTenantId: NILAVU,
};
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

/** TASK-1168 — the four `inference.platformDefaults.*` keys as the registry declares them. */
export const PLATFORM_DEFAULTS_SETTINGS: Record<string, { value: unknown; sourceScope: string }> = {
  'inference.platformDefaults.follow': { value: true, sourceScope: 'default' },
  'inference.platformDefaults.followTextGeneration': { value: 'inherit', sourceScope: 'default' },
  'inference.platformDefaults.followSpeechToText': { value: 'inherit', sourceScope: 'default' },
  'inference.platformDefaults.followTextToSpeech': { value: 'inherit', sourceScope: 'default' },
};

export interface StubOptions {
  /** Registry values that replace the defaults above, by key. */
  settings?: Record<string, { value: unknown; sourceScope: string }>;
  session?: typeof BASE_SESSION | typeof ELEVATED_TENANT_SESSION;
  rows?: Record<string, RoutingRow[]>;
  agents?: Record<string, unknown[]>;
  catalogue?: unknown;
  fail?: string[];
  /** Records every non-GET call, with its If-Match header. */
  writes?: { method: string; url: string; body: unknown; ifMatch?: string | null }[];
  /** Status the atomic replace answers with (200 when unset). */
  replaceStatus?: number;
  /** `GET admin/routing-policies/platform-defaults`; a number answers that status. */
  platformDefaults?: PlatformTaskDefaults[] | number;
  /** `GET admin/routing-policies/platform-defaults-off`; a number answers that status. */
  platformDefaultsOff?: { taskKey: string; count: number; tenants: { id: string; name: string }[] }[] | number;
}

/** The tier version every stubbed `GET …/tasks/:taskKey/defaults` reports. */
export const TIER_VERSION = 7;

/** The SYSTEM text/STT/TTS defaults as the projection names them. */
export const PLATFORM_DEFAULTS: PlatformTaskDefaults[] = [
  {
    taskKey: 'text.generation',
    models: [
      { position: 0, modelId: 'm-medgemma', modelSlug: 'medgemma-7b-q4', modelName: 'MedGemma 7B', provider: 'llama-cpp', providerName: 'HOPE llama.cpp' },
      { position: 1, modelId: 'm-gpt', modelSlug: 'gpt-4.1', modelName: 'GPT-4.1', provider: 'azure', providerName: 'Azure OpenAI' },
    ],
  },
  { taskKey: 'stt.transcribe', models: [{ position: 0, modelId: 'm-whisper', modelSlug: 'whisper-large-v3', modelName: 'Whisper', provider: 'vllm', providerName: 'HOPE vLLM' }] },
  { taskKey: 'tts.synthesize', models: [{ position: 0, modelId: 'm-parler', modelSlug: 'indic-parler-tts', modelName: 'Parler', provider: 'local', providerName: 'Speech pool' }] },
];

export function stubFetch(options: StubOptions = {}) {
  const { settings = {}, session = PLATFORM_SESSION, rows = { [SYSTEM]: PLATFORM_ROWS }, agents = {}, catalogue = CATALOGUE, fail = [], writes, replaceStatus, platformDefaults = PLATFORM_DEFAULTS, platformDefaultsOff = [] } = options;
  const tierPath = /^\/api\/hope\/admin\/routing-policies\/tasks\/([^/]+)\/defaults$/;
  const mock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const path = url.pathname;
    const method = init?.method ?? 'GET';
    if (fail.some((fragment) => path.includes(fragment))) return Response.json({ message: 'Boom' }, { status: 500 });
    if (method !== 'GET') {
      const ifMatch = new Headers(init?.headers).get('if-match');
      writes?.push({ method, url: path + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined, ifMatch });
      const replace = tierPath.exec(path);
      if (replace && method === 'PUT') {
        if (replaceStatus && replaceStatus >= 400) return Response.json({ message: 'Precondition failed' }, { status: replaceStatus });
        return Response.json({ tenantId: SYSTEM, taskKey: decodeURIComponent(replace[1]!), tier: 'system', version: TIER_VERSION + 1, candidates: [] });
      }
      return Response.json({ id: 'x', version: 2 });
    }
    if (path === '/api/auth/session') return Response.json(session);
    const tier = tierPath.exec(path);
    if (tier) {
      const taskKey = decodeURIComponent(tier[1]!);
      const tenantId = url.searchParams.get('tier') === 'system' ? SYSTEM : (url.searchParams.get('tenantId') ?? '');
      return Response.json({ tenantId, taskKey, tier: url.searchParams.get('tier'), version: TIER_VERSION, candidates: chainOf(rows[tenantId] ?? [], taskKey) });
    }
    if (path === '/api/hope/admin/routing-policies/platform-defaults') {
      return typeof platformDefaults === 'number' ? Response.json({ message: 'No' }, { status: platformDefaults }) : Response.json(platformDefaults);
    }
    if (path === '/api/hope/admin/routing-policies/platform-defaults-off') {
      return typeof platformDefaultsOff === 'number' ? Response.json({ message: 'No' }, { status: platformDefaultsOff }) : Response.json(platformDefaultsOff);
    }
    if (path === '/api/hope/admin/routing-policies/tenant-overrides') {
      const counts = ['text.generation', 'stt.transcribe', 'tts.synthesize'].map((taskKey) => {
        const tenantIds = Object.entries(rows)
          .filter(([tenantId, tenantRows]) => tenantId !== SYSTEM && chainOf(tenantRows, taskKey).length > 0)
          .map(([tenantId]) => tenantId);
        return { taskKey, tenantCount: tenantIds.length, tenantIds };
      });
      return Response.json(counts);
    }
    if (path === '/api/hope/admin/routing-policies') return Response.json(rows[url.searchParams.get('tenantId') ?? ''] ?? []);
    if (path === '/api/hope/admin/ai-models/catalogue') return Response.json(catalogue);
    if (path === '/api/hope/admin/tenants') return Response.json(TENANTS);
    if (path.startsWith('/api/hope/admin/settings/registry/')) {
      const key = decodeURIComponent(path.replace('/api/hope/admin/settings/registry/', ''));
      const entry = settings[key] ?? RETRY_SETTINGS[key] ?? PLATFORM_DEFAULTS_SETTINGS[key];
      return entry ? new Response(JSON.stringify({ key, tier: 'global-kv', ...entry, version: 1 }), { headers: { 'content-type': 'application/json', etag: '"1"' } }) : Response.json({}, { status: 404 });
    }
    if (path === '/api/hope/admin/agents') return Response.json(agents[url.searchParams.get('task') ?? ''] ?? []);
    throw new Error(`Unhandled fetch: ${method} ${path}`);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}
