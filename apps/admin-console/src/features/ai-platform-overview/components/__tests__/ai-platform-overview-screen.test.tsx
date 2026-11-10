/**
 * TASK-1166 AC-F6 / Journeys 1 and 4 — the AI Platform Overview: what is unhealthy now, activity
 * over 24 hours, built-in providers, tenant endpoints, the task defaults, and the setup checklist
 * when nothing is set up. Tenant admins do not get an Overview.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { renderWithProviders } from '@/test/render';

import { AiPlatformOverviewScreen } from '../ai-platform-overview-screen';

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace, push: vi.fn() }) }));

const SYSTEM = '00000000-0000-0000-0000-000000000000';

const PLATFORM_SESSION = {
  user: { id: 'u-1', username: 'meera', email: 'm@arca.ai', roles: ['SUPER_ADMIN'] },
  isElevated: true,
  workingTenantId: null,
  workingTenantName: null,
  impersonatingUserId: null,
  impersonatingUsername: null,
  effectiveUser: { id: 'u-1', username: 'meera', email: 'm@arca.ai', roles: ['SUPER_ADMIN'], tenantId: null, departmentId: null },
  effectiveIsElevated: true,
  effectiveTenantId: null,
};
const TENANT_SESSION = {
  ...PLATFORM_SESSION,
  isElevated: false,
  effectiveIsElevated: false,
  effectiveTenantId: 'tnt-1',
  effectiveUser: { ...PLATFORM_SESSION.effectiveUser, tenantId: 'tnt-1', roles: ['TENANT_ADMIN'] },
};

const conn = (over: Record<string, unknown>) => ({ tenantId: SYSTEM, enabled: true, healthStatus: 'HEALTHY', name: null, ...over });
const DIRECTORY: Record<string, unknown[]> = {
  llm: [
    conn({ id: 'conn-ollama', service: 'llm', slug: 'ollama-gpu-2', provider: 'openai-compatible', providerType: 'ollama', name: 'Ollama (GPU-2)', healthStatus: 'UNREACHABLE', modelCount: 3 }),
    conn({ id: 'conn-lm', service: 'llm', slug: 'lm-studio-lab', provider: 'openai-compatible', providerType: 'lm-studio', name: 'LM Studio (lab)', healthStatus: 'DEGRADED', modelCount: 4 }),
    conn({ id: 'conn-llama', service: 'llm', slug: 'llama-cpp', provider: 'llama-cpp', providerType: 'hope-llama-cpp', name: 'HOPE llama.cpp', modelCount: 2 }),
  ],
  stt: [conn({ id: 'conn-vllm', service: 'stt', slug: 'vllm', provider: 'vllm', providerType: 'hope-vllm', name: 'HOPE vLLM', modelCount: 3 })],
  tts: [],
  embeddings: [],
};

const SUMMARY = {
  from: 'a',
  to: 'b',
  bucketSeconds: 3600,
  requests: 48210,
  attempts: 51904,
  failedRequests: 920,
  failurePct: 1.9,
  fallbackServedPct: 3.1,
  p95LatencyMs: 2800,
  buckets: [],
};

const ACTIVITY = {
  from: 'a',
  to: 'b',
  truncated: false,
  data: [
    { connectionId: 'conn-ollama', provider: 'openai-compatible', service: 'llm', slug: 'ollama-gpu-2', name: 'Ollama (GPU-2)', kind: 'built-in', tenantId: SYSTEM, tenantName: null, attempts: 1284, errors: 412, errorRatePct: 32.1, p95LatencyMs: null, healthStatus: 'UNREACHABLE', healthCheckedAt: '2026-11-08T08:00:00.000Z', enabled: true, suspended: false },
    { connectionId: 'conn-llama', provider: 'llama-cpp', service: 'llm', slug: 'llama-cpp', name: 'HOPE llama.cpp', kind: 'built-in', tenantId: SYSTEM, tenantName: null, attempts: 9870, errors: 58, errorRatePct: 0.6, p95LatencyMs: 3100, healthStatus: 'HEALTHY', healthCheckedAt: '2026-11-08T08:00:00.000Z', enabled: true, suspended: false },
    { connectionId: 'c-kayal', provider: 'openai-compatible', service: 'llm', slug: 'kayal-ollama', name: 'Kayal Ollama', kind: 'tenant', tenantId: 'tnt-k', tenantName: 'Kayal Health Network', attempts: 2306, errors: 189, errorRatePct: 8.2, p95LatencyMs: 4900, healthStatus: 'DEGRADED', healthCheckedAt: '2026-11-08T08:00:00.000Z', enabled: true, suspended: false },
    { connectionId: 'c-sahya', provider: 'openai', service: 'llm', slug: 'sahya-openai', name: 'Sahya OpenAI', kind: 'tenant', tenantId: 'tnt-s', tenantName: 'Sahya Heart Institute', attempts: 37, errors: 37, errorRatePct: 100, p95LatencyMs: null, healthStatus: 'UNREACHABLE', healthCheckedAt: '2026-11-08T08:00:00.000Z', enabled: true, suspended: false },
  ],
};

const row = (id: string, taskKey: string, modelId: string, over: Record<string, unknown> = {}) => ({
  id,
  tenantId: SYSTEM,
  taskKey,
  displayName: null,
  providerConnectionId: null,
  modelId,
  isDefault: true,
  enabled: true,
  status: 'ACTIVE',
  priority: 0,
  policyVersion: 1,
  version: 1,
  resourceStatus: 'ENABLED',
  ...over,
});
const ROUTING = [row('r1', 'text.generation', 'm-medgemma'), row('r2', 'stt.transcribe', 'm-whisper'), row('r3', 'tts.synthesize', 'm-parler')];

const CATALOGUE = {
  providers: [{ id: 'hope', group: 'hope', name: 'HOPE', providerClass: 'engine-served', connectionId: null, usable: true, reason: null, modelCount: 3 }],
  models: [
    { id: 'm-medgemma', slug: 'medgemma-7b-q4', name: 'medgemma-7b-q4', taskType: 'TEXT_GENERATION', providerId: 'hope', provider: 'HOPE llama.cpp', usable: true },
    { id: 'm-whisper', slug: 'whisper-large-v3', name: 'whisper-large-v3', taskType: 'AUTOMATIC_SPEECH_RECOGNITION', providerId: 'hope', provider: 'HOPE vLLM', usable: true },
    { id: 'm-parler', slug: 'indic-parler-tts', name: 'indic-parler-tts', taskType: 'TEXT_TO_SPEECH', providerId: 'hope', provider: 'Speech pool', usable: true },
  ],
};

interface Stub {
  session?: unknown;
  directory?: Record<string, unknown[]>;
  routing?: unknown[];
  catalogue?: unknown;
  activity?: unknown;
  fail?: string[];
  /** TASK-1168 — `GET admin/ai-services/hope-services`. */
  hope?: unknown;
}

const hopeService = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  status: 'HEALTHY',
  detail: null,
  version: '2.3.4',
  checkedAt: '2026-11-10T08:58:00.000Z',
  models: [],
  reachedThrough: null,
  queue: null,
  ...over,
});
const HOPE_HEALTHY = { checkedAt: '2026-11-10T08:58:00.000Z', services: ['stt', 'stt-worker', 'nlp', 'guardrail', 'tts'].map((id) => hopeService(id)) };

function stubFetch({ session = PLATFORM_SESSION, directory = DIRECTORY, routing = ROUTING, catalogue = CATALOGUE, activity = ACTIVITY, fail = [], hope = HOPE_HEALTHY }: Stub = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://localhost');
      const path = url.pathname;
      if (fail.some((fragment) => path.includes(fragment))) return Response.json({ message: 'Down' }, { status: 503 });
      if (path === '/api/auth/session') return Response.json(session);
      if (path === '/api/hope/admin/inference-activity/summary') return Response.json(SUMMARY);
      if (path === '/api/hope/admin/inference-activity/providers') return Response.json(activity);
      if (path === '/api/hope/admin/routing-policies') return Response.json(routing);
      if (path === '/api/hope/admin/ai-models/catalogue') return Response.json(catalogue);
      if (path === '/api/hope/admin/ai-services/hope-services') return Response.json(hope);
      if (path === '/api/hope/admin/tenants') return Response.json({ data: [], count: 0, limit: 500, page: 1 });
      if (path.startsWith('/api/hope/admin/providers/')) return Response.json(directory[path.split('/').pop()!] ?? []);
      throw new Error(`Unhandled fetch: ${path}`);
    }),
  );
}

beforeEach(() => replace.mockClear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AiPlatformOverviewScreen — platform view', () => {
  it('summarises provider health in the header and the 24-hour numbers in a strip', async () => {
    stubFetch();
    renderWithProviders(<AiPlatformOverviewScreen />);
    expect(screen.getByRole('heading', { level: 1, name: 'AI Platform' })).toBeDefined();
    expect(await screen.findByText(/1 Unreachable · 1 Degraded/)).toBeDefined();
    const strip = await screen.findByRole('region', { name: 'Activity, last 24 hours' });
    expect(within(strip).getByText('48,210')).toBeDefined();
    expect(within(strip).getByText('1.9%')).toBeDefined();
    expect(within(strip).getByText('3.1%')).toBeDefined();
    expect(within(strip).getByText('2.8 s')).toBeDefined();
  });

  it('lists what needs attention, most severe first, with the failed attempts', async () => {
    stubFetch();
    renderWithProviders(<AiPlatformOverviewScreen />);
    const attention = await screen.findByRole('region', { name: 'Needs attention' });
    const items = await within(attention).findAllByRole('listitem');
    expect(within(items[0]!).getByText('Unreachable')).toBeDefined();
    expect(within(items[0]!).getByText(/Ollama \(GPU-2\)/)).toBeDefined();
    expect(within(items[0]!).getByText(/412 failed attempts in 24 h/)).toBeDefined();
    expect(within(items[0]!).getByRole('link', { name: /Open provider/ }).getAttribute('href')).toBe('/ai-providers/ollama-gpu-2');
    // TASK-1166 L4: a tenant endpoint ranks by its persisted health, like a built-in provider.
    expect(within(items[1]!).getByText('Unreachable')).toBeDefined();
    expect(within(items[1]!).getByText(/Sahya OpenAI/)).toBeDefined();
    expect(within(items[1]!).getByText(/Tenant provider · Sahya Heart Institute/)).toBeDefined();
    expect(within(items[1]!).getByText(/37 failed attempts in 24 h/)).toBeDefined();
    expect(within(items[2]!).getByText('Degraded')).toBeDefined();
    expect(within(items[3]!).getByText('Degraded')).toBeDefined();
    expect(within(items[3]!).getByText(/Kayal Ollama/)).toBeDefined();
    expect(items).toHaveLength(4);
  });

  it('says nothing needs attention when every provider is healthy', async () => {
    stubFetch({ directory: { llm: [DIRECTORY.llm![2]], stt: [], tts: [], embeddings: [] }, activity: { ...ACTIVITY, data: [ACTIVITY.data[1]] } });
    renderWithProviders(<AiPlatformOverviewScreen />);
    expect(await screen.findByText('Nothing needs attention')).toBeDefined();
  });

  it('shows built-in providers with status, attempts, failures, p95 and models', async () => {
    stubFetch();
    renderWithProviders(<AiPlatformOverviewScreen />);
    const table = await screen.findByRole('table', { name: 'Built-in providers' });
    const ollama = within(table).getByRole('row', { name: /Ollama \(GPU-2\)/ });
    expect(within(ollama).getByText('Unreachable')).toBeDefined();
    expect(within(ollama).getByText('1,284')).toBeDefined();
    expect(within(ollama).getByText('32.1%')).toBeDefined();
    expect(within(ollama).getByText('3')).toBeDefined();
    expect(within(within(table).getByRole('row', { name: /HOPE llama.cpp/ })).getByText('Healthy')).toBeDefined();
  });

  it('counts providers as the Providers screen groups them, and names only enabled ones as Not tested (F-6)', async () => {
    stubFetch({
      directory: {
        llm: [conn({ id: 'c-az-llm', service: 'llm', slug: 'azure', provider: 'azure', name: 'Azure OpenAI', healthStatus: 'NOT_TESTED' }), conn({ id: 'c-off-llm', service: 'llm', slug: 'anthropic', provider: 'anthropic', name: 'Anthropic', healthStatus: 'NOT_TESTED', enabled: false })],
        stt: [],
        tts: [conn({ id: 'c-az-tts', service: 'tts', slug: 'azure', provider: 'azure', name: 'Azure OpenAI', healthStatus: 'NOT_TESTED' })],
        embeddings: [],
      },
    });
    renderWithProviders(<AiPlatformOverviewScreen />);
    const section = await screen.findByRole('region', { name: 'Built-in providers' });
    expect(within(section).getByRole('heading', { name: /Built-in providers 2/ })).toBeDefined();
    const attention = await screen.findByRole('region', { name: 'Needs attention' });
    expect(within(attention).getByText(/Also: Azure OpenAI is Not tested/)).toBeDefined();
    expect(within(attention).queryByText(/Anthropic/)).toBeNull();
  });

  it('shows one row per provider with its capabilities, and the heading count agrees (N-2)', async () => {
    stubFetch({
      directory: {
        llm: [conn({ id: 'v-llm', service: 'llm', slug: 'vllm', provider: 'vllm', providerType: 'hope-vllm', name: 'HOPE vLLM' })],
        stt: [conn({ id: 'v-stt', service: 'stt', slug: 'vllm', provider: 'vllm', providerType: 'hope-vllm', name: 'HOPE vLLM' })],
        tts: [conn({ id: 'k-tts', service: 'tts', slug: 'kokoro', provider: 'kokoro', name: 'Kokoro' })],
        embeddings: [],
      },
    });
    renderWithProviders(<AiPlatformOverviewScreen />);
    const section = await screen.findByRole('region', { name: 'Built-in providers' });
    expect(within(section).getByRole('heading', { name: /Built-in providers 2/ })).toBeDefined();
    const table = within(section).getByRole('table', { name: 'Built-in providers' });
    expect(within(table).getAllByRole('row')).toHaveLength(3); // header + 2 providers
    expect(within(within(table).getByRole('row', { name: /HOPE vLLM/ })).getByText('LLM, Speech-to-text')).toBeDefined();
  });

  it('never shows the hidden built-in row in the table or the Not tested line (N-2)', async () => {
    stubFetch({
      directory: {
        llm: [conn({ id: 'c-bi', service: 'llm', slug: 'built-in', provider: 'built-in', name: null, healthStatus: 'NOT_TESTED' })],
        stt: [],
        tts: [conn({ id: 'k-tts', service: 'tts', slug: 'kokoro', provider: 'kokoro', name: 'Kokoro', healthStatus: 'NOT_TESTED' })],
        embeddings: [],
      },
    });
    renderWithProviders(<AiPlatformOverviewScreen />);
    const attention = await screen.findByRole('region', { name: 'Needs attention' });
    expect(within(attention).getByText(/Also: Kokoro is Not tested/)).toBeDefined();
    expect(attention.textContent).not.toMatch(/built-in/);
    const table = await screen.findByRole('table', { name: 'Built-in providers' });
    expect(within(table).getAllByRole('row')).toHaveLength(2);
  });

  it('shows a provider whose capabilities disagree as Degraded per capability, not as Unreachable (N-2)', async () => {
    stubFetch({
      directory: {
        llm: [conn({ id: 'v-llm', service: 'llm', slug: 'vllm', provider: 'vllm', providerType: 'hope-vllm', name: 'HOPE vLLM', healthStatus: 'UNREACHABLE' })],
        stt: [conn({ id: 'v-stt', service: 'stt', slug: 'vllm', provider: 'vllm', providerType: 'hope-vllm', name: 'HOPE vLLM', healthStatus: 'HEALTHY' })],
        tts: [],
        embeddings: [],
      },
      activity: { ...ACTIVITY, data: [] },
    });
    renderWithProviders(<AiPlatformOverviewScreen />);
    const attention = await screen.findByRole('region', { name: 'Needs attention' });
    const items = await within(attention).findAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(within(items[0]!).getByText('Degraded')).toBeDefined();
    expect(within(items[0]!).queryByText('Unreachable')).toBeNull();
    expect(within(items[0]!).getByText(/LLM unreachable, Speech-to-text healthy/)).toBeDefined();
    const table = await screen.findByRole('table', { name: 'Built-in providers' });
    expect(within(table).getByText('LLM unreachable, Speech-to-text healthy')).toBeDefined();
    expect(await screen.findByText(/1 Degraded/)).toBeDefined();
    expect(screen.queryByText(/Unreachable ·|1 Unreachable/)).toBeNull();
  });

  it('says "1 request", not "1 requests", on the failed-requests card (F-7)', async () => {
    const fetchSpy = stubFetch;
    fetchSpy();
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (new URL(String(input), 'http://localhost').pathname === '/api/hope/admin/inference-activity/summary') return Response.json({ ...SUMMARY, failedRequests: 1 });
      return original(input, init);
    }));
    renderWithProviders(<AiPlatformOverviewScreen />);
    const strip = await screen.findByRole('region', { name: 'Activity, last 24 hours' });
    expect(within(strip).getByText('1 request')).toBeDefined();
  });

  it('shows tenant endpoints with their tenant', async () => {
    stubFetch();
    renderWithProviders(<AiPlatformOverviewScreen />);
    const table = await screen.findByRole('table', { name: 'Tenant providers' });
    const kayal = within(table).getByRole('row', { name: /Kayal Ollama/ });
    expect(within(kayal).getByText('Kayal Health Network')).toBeDefined();
    expect(within(kayal).getByText('8.2%')).toBeDefined();
    // TASK-1166 L4: the persisted health of each tenant endpoint, not an attempts-only stand-in.
    expect(within(table).getByRole('columnheader', { name: 'Status' })).toBeDefined();
    expect(within(kayal).getByText('Degraded')).toBeDefined();
    expect(within(within(table).getByRole('row', { name: /Sahya OpenAI/ })).getByText('Unreachable')).toBeDefined();
  });

  it('flags an idle tenant endpoint whose health check fails, and shows a suspended one as Suspended', async () => {
    const idle = { connectionId: 'c-idle', provider: 'openai-compatible', service: 'llm', slug: 'mb-gpu', name: 'Meadowbrook GPU', kind: 'tenant', tenantId: 'tnt-m', tenantName: 'Meadowbrook Clinics', attempts: 0, errors: 0, errorRatePct: 0, p95LatencyMs: null, healthStatus: 'UNREACHABLE', healthCheckedAt: '2026-11-08T08:00:00.000Z', enabled: true, suspended: false };
    const suspended = { ...idle, connectionId: 'c-susp', name: 'Meadowbrook speech', healthStatus: 'HEALTHY', suspended: true };
    stubFetch({ activity: { ...ACTIVITY, data: [ACTIVITY.data[1], idle, suspended] } });
    renderWithProviders(<AiPlatformOverviewScreen />);
    const attention = await screen.findByRole('region', { name: 'Needs attention' });
    const items = await within(attention).findAllByRole('listitem');
    expect(items.some((item) => within(item).queryByText(/Meadowbrook GPU/) && within(item).queryByText('The last health check failed.'))).toBe(true);
    const table = await screen.findByRole('table', { name: 'Tenant providers' });
    expect(within(within(table).getByRole('row', { name: /Meadowbrook speech/ })).getByText('Suspended')).toBeDefined();
  });

  it('shows the platform task defaults and says when one is not set', async () => {
    stubFetch({ routing: ROUTING.slice(0, 2) });
    renderWithProviders(<AiPlatformOverviewScreen />);
    const card = await screen.findByRole('region', { name: 'Platform task defaults' });
    expect(await within(card).findByText('medgemma-7b-q4')).toBeDefined();
    expect(within(card).getByText('whisper-large-v3')).toBeDefined();
    const tts = within(card).getByText('Text-to-speech').closest('li')!;
    expect(within(tts).getByText('Not set')).toBeDefined();
    expect(within(card).getByRole('link', { name: 'Open Task defaults' }).getAttribute('href')).toBe('/task-defaults');
  });

  it('keeps the page and offers Try again when activity cannot load', async () => {
    stubFetch({ fail: ['inference-activity/summary'] });
    renderWithProviders(<AiPlatformOverviewScreen />);
    expect(await screen.findByText('Activity could not load')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
    expect(await screen.findByRole('table', { name: 'Built-in providers' })).toBeDefined();
  });

  it('shows skeletons while loading', () => {
    stubFetch();
    renderWithProviders(<AiPlatformOverviewScreen />);
    expect(screen.getByRole('status', { name: 'Loading AI Platform' })).toBeDefined();
  });

  it('is axe-clean', async () => {
    stubFetch();
    const { container } = renderWithProviders(<AiPlatformOverviewScreen />);
    await screen.findByRole('table', { name: 'Built-in providers' });
    expect((await axe(container)).violations).toEqual([]);
  });
});

describe('AiPlatformOverviewScreen — first run', () => {
  const EMPTY = { directory: { llm: [], stt: [], tts: [], embeddings: [] }, routing: [], catalogue: { providers: [], models: [] }, activity: { ...ACTIVITY, data: [] } };

  it('shows the setup checklist at 0 of 3 with only the first step available', async () => {
    stubFetch(EMPTY);
    renderWithProviders(<AiPlatformOverviewScreen />);
    const checklist = await screen.findByRole('region', { name: 'Set up AI for your tenants' });
    expect(within(checklist).getByText('0 of 3 done')).toBeDefined();
    expect(within(checklist).getByRole('link', { name: 'Register provider' }).getAttribute('href')).toBe('/ai-providers');
    expect(within(checklist).getAllByText(/Available after step/).length).toBe(2);
    expect(within(checklist).queryByRole('link', { name: 'Open Model registry' })).toBeNull();
  });

  it('opens step 2 once a provider exists and counts completed steps', async () => {
    stubFetch({ ...EMPTY, directory: DIRECTORY, catalogue: { providers: [], models: [] } });
    renderWithProviders(<AiPlatformOverviewScreen />);
    const checklist = await screen.findByRole('region', { name: 'Set up AI for your tenants' });
    expect(await within(checklist).findByText('1 of 3 done')).toBeDefined();
    expect(within(checklist).getByRole('link', { name: 'Open Model registry' }).getAttribute('href')).toBe('/ai-models');
  });

  it('is axe-clean', async () => {
    stubFetch(EMPTY);
    const { container } = renderWithProviders(<AiPlatformOverviewScreen />);
    await screen.findByRole('region', { name: 'Set up AI for your tenants' });
    expect((await axe(container)).violations).toEqual([]);
  });
});

describe('AiPlatformOverviewScreen — tenant admin', () => {
  it('sends a tenant admin to Providers: the Overview is for platform admins', async () => {
    stubFetch({ session: TENANT_SESSION });
    renderWithProviders(<AiPlatformOverviewScreen />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/ai-providers'));
    expect(screen.queryByRole('table', { name: 'Built-in providers' })).toBeNull();
  });
});

describe('AiPlatformOverviewScreen — HOPE services (TASK-1168 AC-18)', () => {
  const degradedGuardrail = {
    ...HOPE_HEALTHY,
    services: HOPE_HEALTHY.services.map((service) =>
      service.id === 'guardrail' ? { ...service, status: 'DEGRADED', detail: 'Injection checks slower than usual since 13:40' } : service,
    ),
  };

  it('counts HOPE services in the health summary and its own section', async () => {
    stubFetch({ hope: degradedGuardrail });
    renderWithProviders(<AiPlatformOverviewScreen />);
    expect(await screen.findByText(/1 Unreachable · 2 Degraded \(including 1 HOPE service\)/)).toBeDefined();
    const section = await screen.findByRole('region', { name: 'HOPE services' });
    expect(within(section).getByText(/5 services · 4 Healthy · 1 Degraded/)).toBeDefined();
    expect(within(section).getByRole('link', { name: 'All HOPE services' }).getAttribute('href')).toBe('/ai-providers');
  });

  it('lists a degraded HOPE service in Needs attention with a link to its page', async () => {
    stubFetch({ hope: degradedGuardrail });
    renderWithProviders(<AiPlatformOverviewScreen />);
    const attention = await screen.findByRole('region', { name: 'Needs attention' });
    const item = (await within(attention).findAllByRole('listitem')).find((li) => within(li).queryByText('Guardrail'))!;
    expect(item).toBeDefined();
    expect(within(item).getByText('Degraded')).toBeDefined();
    expect(within(item).getByText('HOPE service · Version 2.3.4')).toBeDefined();
    expect(within(item).getByText(/Injection checks slower than usual since 13:40/)).toBeDefined();
    expect(within(item).getByRole('link', { name: 'Open service' }).getAttribute('href')).toBe('/ai-providers/hope/guardrail');
  });

  it('ranks an unreachable HOPE service with the unreachable providers', async () => {
    const down = { ...HOPE_HEALTHY, services: HOPE_HEALTHY.services.map((service) => (service.id === 'nlp' ? { ...service, status: 'UNREACHABLE', detail: null } : service)) };
    stubFetch({ hope: down });
    renderWithProviders(<AiPlatformOverviewScreen />);
    const attention = await screen.findByRole('region', { name: 'Needs attention' });
    await within(attention).findByText('NLP');
    const items = within(attention).getAllByRole('listitem');
    const nlp = items.findIndex((li) => within(li).queryByText('NLP'));
    const firstDegraded = items.findIndex((li) => within(li).queryByText('Degraded'));
    expect(nlp).toBeLessThan(firstDegraded);
    expect(within(items[nlp]!).getByText('The last health check failed.')).toBeDefined();
  });

  it('keeps the page when the HOPE services cannot be read', async () => {
    stubFetch({ fail: ['/hope-services'] });
    renderWithProviders(<AiPlatformOverviewScreen />);
    const section = await screen.findByRole('region', { name: 'HOPE services' });
    expect(await within(section).findByText('HOPE services didn’t load.')).toBeDefined();
    expect(screen.getByRole('region', { name: 'Needs attention' })).toBeDefined();
  });
});
