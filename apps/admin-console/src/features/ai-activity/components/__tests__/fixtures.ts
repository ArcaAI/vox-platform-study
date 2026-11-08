import { vi } from 'vitest';
import type { InferenceRequest, InferenceRequestDetail } from '../../api/types';

export const SYSTEM = '00000000-0000-0000-0000-000000000000';
export const NILAVU = 'tnt-nilavu';
export const SAHYA = 'tnt-sahya';

const ELEVATED = {
  user: { id: 'u-1', username: 'meera', email: 'm@arca.ai', roles: ['SUPER_ADMIN'] },
  isElevated: true,
  workingTenantId: null as string | null,
  workingTenantName: null as string | null,
  impersonatingUserId: null,
  impersonatingUsername: null,
  effectiveUser: { id: 'u-1', username: 'meera', email: 'm@arca.ai', roles: ['SUPER_ADMIN'], tenantId: null as string | null, departmentId: null },
  effectiveIsElevated: true,
  effectiveTenantId: null as string | null,
};
export const PLATFORM_SESSION = ELEVATED;
export const TENANT_SESSION = {
  ...ELEVATED,
  user: { id: 'u-2', username: 'priya', email: 'p@nilavu.example', roles: ['TENANT_ADMIN'] },
  isElevated: false,
  effectiveIsElevated: false,
  effectiveTenantId: NILAVU,
  workingTenantName: 'Nilavu Care Hospital',
  effectiveUser: { id: 'u-2', username: 'priya', email: 'p@nilavu.example', roles: ['TENANT_ADMIN'], tenantId: NILAVU, departmentId: null },
};

export function request(over: Partial<InferenceRequest> & { requestId: string }): InferenceRequest {
  return {
    tenantId: NILAVU,
    tenantName: 'Nilavu Care Hospital',
    startedAt: '2026-11-08T09:00:00.000Z',
    service: 'text',
    operation: 'generate',
    status: 'ok',
    servingTier: 'primary',
    servingTierIndex: 1,
    attemptCount: 1,
    totalLatencyMs: 3400,
    provider: 'openai-compatible',
    connectionId: 'conn-nilavu',
    model: 'nilavu-med-14b',
    agentSlug: null,
    ...over,
  };
}

export const REQUESTS: InferenceRequest[] = [
  request({ requestId: 'req_7c1e04b2' }),
  request({ requestId: 'req_3a9f61d0', tenantId: SAHYA, tenantName: 'Sahya Heart Institute', servingTier: 'platform-default', attemptCount: 9, totalLatencyMs: 29400, model: 'medgemma-7b-q4', provider: 'llama-cpp', connectionId: null }),
  request({ requestId: 'req_c4f0a813', tenantId: SAHYA, tenantName: 'Sahya Heart Institute', status: 'error', servingTier: null, attemptCount: 4, totalLatencyMs: 43500, model: null, provider: null, connectionId: null }),
];

export const SUMMARY = {
  from: '2026-11-07T09:00:00.000Z',
  to: '2026-11-08T09:00:00.000Z',
  bucketSeconds: 3600,
  requests: 48210,
  attempts: 51904,
  failedRequests: 920,
  failurePct: 1.9,
  fallbackServedPct: 3.1,
  p95LatencyMs: 2800,
  buckets: [
    { bucketStart: '2026-11-07T09:00:00.000Z', requests: 1200, attempts: 1300, failedRequests: 10, fallbackServed: 30, p95LatencyMs: 2500 },
    { bucketStart: '2026-11-07T10:00:00.000Z', requests: 2400, attempts: 2600, failedRequests: 40, fallbackServed: 60, p95LatencyMs: 2900 },
  ],
};

export const PROVIDERS = {
  from: SUMMARY.from,
  to: SUMMARY.to,
  truncated: false,
  data: [
    { connectionId: 'conn-ollama', provider: 'ollama', service: 'llm', slug: 'ollama-gpu-2', name: 'Ollama (GPU-2)', kind: 'built-in', tenantId: SYSTEM, tenantName: null, attempts: 1284, errors: 412, errorRatePct: 32.1, p95LatencyMs: null, healthStatus: 'UNREACHABLE', healthCheckedAt: '2026-11-08T08:55:00.000Z', enabled: true, suspended: false },
    { connectionId: 'conn-nilavu', provider: 'openai-compatible', service: 'llm', slug: 'nilavu-gpu', name: 'Nilavu GPU server', kind: 'tenant', tenantId: NILAVU, tenantName: 'Nilavu Care Hospital', attempts: 4812, errors: 25, errorRatePct: 0.5, p95LatencyMs: 2400, healthStatus: 'HEALTHY', healthCheckedAt: '2026-11-08T08:55:00.000Z', enabled: true, suspended: false },
    { connectionId: null, provider: 'whisper', service: null, slug: null, name: null, kind: 'built-in', tenantId: null, tenantName: null, attempts: 640, errors: 9, errorRatePct: 1.4, p95LatencyMs: 1100, healthStatus: null, healthCheckedAt: null, enabled: null, suspended: false },
  ],
};

export const DETAIL: InferenceRequestDetail = {
  ...REQUESTS[1]!,
  tiers: [
    {
      tier: 1,
      candidateKind: 'primary',
      provider: 'azure',
      connectionId: 'conn-az',
      model: 'gpt-4.1',
      retries: 3,
      attempts: [1, 2, 3, 4].map((n) => ({
        id: `a${n}`,
        attempt: n,
        startedAt: `2026-11-08T09:00:0${n}.000Z`,
        status: 'error',
        errorClass: 'ConnectError',
        httpStatus: null,
        queueMs: null,
        ttftMs: null,
        totalMs: 120,
        locality: 'cloud',
        pseudonymized: true,
        deployment: 'tenant-cloud',
        fundingTier: 'tenant',
        endpointHost: null,
        traceId: null,
        agentSlug: null,
        compute: { cpuSeconds: null, cpuSource: 'unavailable', gpuSeconds: null, gpuSource: 'unavailable', memoryMb: null, memorySource: 'unavailable' },
      })),
    },
    {
      tier: 4,
      candidateKind: 'platform-default',
      provider: 'llama-cpp',
      connectionId: null,
      model: 'medgemma-7b-q4',
      retries: 0,
      attempts: [
        {
          id: 'b1',
          attempt: 1,
          startedAt: '2026-11-08T09:00:30.000Z',
          status: 'ok',
          errorClass: null,
          httpStatus: null,
          queueMs: 10,
          ttftMs: 200,
          totalMs: 6100,
          locality: 'local',
          pseudonymized: false,
          deployment: 'self-hosted',
          fundingTier: 'platform',
          endpointHost: 'llamacpp.hope.example',
          traceId: '0af7651916cd43dd8448eb211c80319c',
          agentSlug: null,
          compute: { cpuSeconds: 0.9, cpuSource: 'apportioned', gpuSeconds: 5.8, gpuSource: 'measured', memoryMb: 6400, memorySource: 'measured' },
        },
      ],
    },
  ],
};

function conn(over: Record<string, unknown>) {
  return { tenantId: SYSTEM, enabled: true, healthStatus: 'HEALTHY', name: null, ...over };
}
export const DIRECTORY: Record<string, unknown[]> = {
  llm: [
    conn({ id: 'conn-ollama', service: 'llm', slug: 'ollama-gpu-2', provider: 'openai-compatible', providerType: 'ollama', name: 'Ollama (GPU-2)', healthStatus: 'UNREACHABLE', modelCount: 3 }),
    conn({ id: 'conn-lm', service: 'llm', slug: 'lm-studio-lab', provider: 'openai-compatible', providerType: 'lm-studio', name: 'LM Studio (lab)', healthStatus: 'DEGRADED', modelCount: 4 }),
    conn({ id: 'conn-llama', service: 'llm', slug: 'llama-cpp', provider: 'llama-cpp', providerType: 'hope-llama-cpp', name: 'HOPE llama.cpp', modelCount: 2 }),
    conn({ id: 'conn-anthropic', service: 'llm', slug: 'anthropic', provider: 'anthropic', providerType: null, name: 'Anthropic', healthStatus: 'NOT_TESTED', modelCount: 0 }),
  ],
  stt: [conn({ id: 'conn-vllm', service: 'stt', slug: 'vllm', provider: 'vllm', providerType: 'hope-vllm', name: 'HOPE vLLM', modelCount: 3 })],
  tts: [],
  embeddings: [],
};

export interface StubOptions {
  session?: typeof ELEVATED;
  requests?: InferenceRequest[];
  pages?: { data: InferenceRequest[]; nextCursor: string | null; hasMore: boolean }[];
  summary?: unknown;
  providers?: unknown;
  detail?: unknown;
  directory?: Record<string, unknown[]>;
  fail?: string[];
  seen?: string[];
  attempts?: unknown;
}

export function stubFetch(options: StubOptions = {}) {
  const { session = PLATFORM_SESSION, requests = REQUESTS, pages, summary = SUMMARY, providers = PROVIDERS, detail = DETAIL, directory = DIRECTORY, fail = [], seen, attempts = { data: [], nextCursor: null, hasMore: false, limit: 25 } } = options;
  const mock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input), 'http://localhost');
    const path = url.pathname;
    seen?.push(path + url.search);
    if (fail.some((fragment) => path.includes(fragment))) return Response.json({ message: 'Activity service did not respond' }, { status: 503 });
    if (path === '/api/auth/session') return Response.json(session);
    if (path === '/api/hope/admin/inference-requests') {
      const cursor = url.searchParams.get('cursor');
      if (pages) {
        const index = cursor ? Number(cursor) : 0;
        return Response.json({ ...pages[index], limit: 25 });
      }
      return Response.json({ data: requests, nextCursor: null, hasMore: false, limit: 25 });
    }
    if (path.startsWith('/api/hope/admin/inference-requests/')) return Response.json(detail);
    if (path === '/api/hope/admin/inference-activity/summary') return Response.json(summary);
    if (path === '/api/hope/admin/inference-activity/providers') return Response.json(providers);
    if (path === '/api/hope/admin/inference-activity/attempts') return Response.json(attempts);
    if (path === '/api/hope/admin/tenants') {
      return Response.json({ data: [{ id: NILAVU, name: 'Nilavu Care Hospital' }, { id: SAHYA, name: 'Sahya Heart Institute' }], count: 2, limit: 500, page: 1 });
    }
    if (path.startsWith('/api/hope/admin/providers/')) return Response.json(directory[path.split('/').pop()!] ?? []);
    throw new Error(`Unhandled fetch: ${path}`);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}
