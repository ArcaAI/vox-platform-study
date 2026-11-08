/** TASK-1166 W5-C2 — shared fixtures for the model-registry tests (catalogue rows, providers, a URL-branching fetch stub). */
import { vi } from 'vitest';

export interface Call {
  url: string;
  method: string;
  body?: unknown;
  headers?: Record<string, string>;
}

export function stubRoutes(handler: (call: Call) => Response | undefined | Promise<Response | undefined>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call: Call = {
        url: String(input),
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        headers: init?.headers as Record<string, string> | undefined,
      };
      calls.push(call);
      return (await handler(call)) ?? Response.json(null);
    }),
  );
  return calls;
}

/** A built-in (SYSTEM) provider row as `GET admin/providers/:service` serves it. */
export function providerRow(patch: Record<string, unknown> = {}) {
  return {
    id: 'conn-pool',
    tenantId: '00000000-0000-0000-0000-000000000000',
    service: 'llm',
    slug: 'llama-pool',
    provider: 'openai-compatible',
    providerType: 'custom',
    name: 'Llama pool',
    healthStatus: 'HEALTHY',
    enabled: true,
    managedBy: 'platform',
    modelCount: 1,
    ...patch,
  };
}

export function catalogueModel(id: string, patch: Record<string, unknown> = {}) {
  return {
    id,
    slug: `slug-${id}`,
    name: `Name ${id}`,
    description: null,
    taskType: 'TEXT_GENERATION',
    providerId: 'hope',
    provider: 'vllm',
    providerClass: 'platform-self-host',
    readiness: 'ready',
    readinessCheckedAt: null,
    readinessDetail: null,
    usable: true,
    unusableReason: null,
    notInPlan: false,
    optedOut: false,
    ...patch,
  };
}

export const HOPE_GROUP = { id: 'hope', group: 'hope', name: 'Hope', providerClass: null, connectionId: null, usable: true, reason: null, modelCount: 4 };
