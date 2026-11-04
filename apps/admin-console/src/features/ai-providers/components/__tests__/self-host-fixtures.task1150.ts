/**
 * TASK-1150 — one gateway stub for the self-hosted panel, the endpoint form, the model editor and the
 * task-default panel. It speaks the same wire as the real gateway for exactly the routes those
 * components call, and records every request so a case can assert what was (and was not) sent.
 */
import { vi } from 'vitest';

export const TENANT = 'tnt-1';

export interface RecordedCall {
  url: string;
  method: string;
  body?: unknown;
  ifMatch?: string | null;
}

export type Row = Record<string, unknown>;

export function endpointRow(service: string, slug: string, over: Row = {}): Row {
  return {
    id: `conn-${service}-${slug}`,
    tenantId: TENANT,
    service,
    provider: 'openai-compatible',
    slug,
    name: null,
    isDefault: true,
    baseUrl: 'https://llm.example.org/v1',
    region: null,
    apiVersion: null,
    deploymentName: null,
    hasKey: false,
    keyVersion: null,
    enabled: true,
    extraJson: { authMode: 'none' },
    maxConcurrent: null,
    rpmLimit: null,
    tpmLimit: null,
    timeoutS: null,
    version: 2,
    ...over,
  };
}

/** A platform built-in as a TENANT is shown it: no URL, no key state, no extras. */
export function builtInRow(service: string, provider: string, over: Row = {}): Row {
  return {
    id: '',
    tenantId: '00000000-0000-0000-0000-000000000000',
    service,
    provider,
    slug: provider,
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
    version: 0,
    managedBy: 'platform',
    ...over,
  };
}

export function declaredModel(over: Row = {}): Row {
  return {
    id: 'mdl-1',
    slug: 'lab-qwen',
    name: 'Qwen 3',
    wireModelId: 'qwen3',
    taskType: 'TEXT_GENERATION',
    capabilities: {},
    ...over,
  };
}

export interface StubOptions {
  /** Stored rows per service, keyed by slug. */
  rows?: Record<string, Record<string, Row>>;
  /** Built-ins the tenant list appends, per service. */
  builtIns?: Record<string, Row[]>;
  /** Models declared on a stored row, keyed `service/slug`. */
  models?: Record<string, Row[]>;
  /** `tenantSelfHostedInference.enabled` as the effective-features read answers it; undefined = not in the answer. */
  selfHostEnabled?: boolean;
  /** Fail the PUT of a service with this status and body. */
  putFails?: Record<string, { status: number; body: Row }>;
  /** What the test route answers, per service. */
  probe?: Record<string, Row>;
  /** Routing rows; `null` answers 403 as the SUPER_ADMIN-only plane does for a tenant admin. */
  routing?: Row[] | null;
  /** Step of the default election to refuse. */
  routingFails?: Partial<Record<'create' | 'activate' | 'default', { status: number; body: Row }>>;
}

export function stubGateway(options: StubOptions = {}): RecordedCall[] {
  const calls: RecordedCall[] = [];
  const rows = structuredClone(options.rows ?? {});
  const routing = options.routing === undefined ? [] : options.routing === null ? null : structuredClone(options.routing);

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const raw = String(input);
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      const headers = new Headers(init?.headers);
      calls.push({ url: raw, method, body, ifMatch: headers.get('if-match') });

      const url = new URL(raw, 'http://test.local');
      const path = url.pathname;

      if (path === '/api/hope/admin/settings/features/effective') {
        return Response.json({
          items:
            options.selfHostEnabled === undefined
              ? []
              : [{ key: 'tenantSelfHostedInference.enabled', value: options.selfHostEnabled, sourceScope: 'system' }],
        });
      }

      if (path.startsWith('/api/hope/admin/routing-policies')) {
        if (routing === null) return Response.json({ statusCode: 403, message: 'Routing policies are managed by super administrators only.' }, { status: 403 });
        const rest = path.replace('/api/hope/admin/routing-policies', '').split('/').filter(Boolean);
        if (method === 'GET' && rest.length === 0) return Response.json(routing);
        const step = method === 'POST' && rest.length === 0 ? 'create' : rest[1] === 'activate' ? 'activate' : 'default';
        const failure = options.routingFails?.[step];
        if (failure) return Response.json(failure.body, { status: failure.status });
        if (step === 'create') {
          const created = { id: 'cfg-new', tenantId: TENANT, status: 'DRAFT', isDefault: false, enabled: true, version: 1, priority: 0, ...(body as Row) };
          routing.push(created);
          return Response.json(created, { status: 201 });
        }
        const target = routing.find((row) => row.id === rest[0])!;
        if (step === 'activate') Object.assign(target, { status: 'ACTIVE', version: Number(target.version) + 1 });
        else {
          for (const row of routing) if (row.taskKey === target.taskKey) row.isDefault = false;
          Object.assign(target, { isDefault: true, version: Number(target.version) + 1 });
        }
        return Response.json(target, { status: 201 });
      }

      if (path.startsWith('/api/hope/admin/providers/')) {
        const [service = '', slug, action] = path.replace('/api/hope/admin/providers/', '').split('/');
        const stored = rows[service] ?? (rows[service] = {});

        if (slug === undefined) {
          return Response.json([...Object.values(stored), ...(options.builtIns?.[service] ?? [])]);
        }
        if (slug === 'platform-defaults') return Response.json({ service, tenantId: TENANT, entitled: true, connections: [] });

        if (action === 'test') return Response.json(options.probe?.[service] ?? { ok: true, message: 'Reachable', probe: 'reachability', source: 'request' });

        if (action === 'models' && method === 'PUT') {
          const requested = (body as { models: Row[] }).models;
          return Response.json({
            ...stored[slug],
            models: requested.map((model, index) => ({ id: `mdl-${index + 1}`, slug: `${slug}-${String(model.wireModelId)}`, capabilities: {}, ...model })),
          });
        }

        if (method === 'PUT') {
          const failure = options.putFails?.[service];
          if (failure) return Response.json(failure.body, { status: failure.status });
          const saved: Row = { ...endpointRow(service, slug), ...stored[slug], ...(body as Row), slug, hasKey: Boolean((body as Row).apiKey) || Boolean(stored[slug]?.hasKey) };
          delete saved.apiKey;
          delete saved.expectedVersion;
          saved.version = Number(stored[slug]?.version ?? 0) + 1;
          stored[slug] = saved;
          return Response.json(saved, { headers: { etag: `"${saved.version}"` } });
        }

        if (method === 'DELETE') {
          delete stored[slug];
          return new Response(null, { status: 200 });
        }

        const found = stored[slug];
        if (!found) return Response.json({ statusCode: 404, message: `No connection named '${slug}'` }, { status: 404 });
        return Response.json({ ...found, models: options.models?.[`${service}/${slug}`] ?? [] }, { headers: { etag: `"${found.version}"` } });
      }

      throw new Error(`Unhandled fetch: ${method} ${raw}`);
    }),
  );
  return calls;
}
