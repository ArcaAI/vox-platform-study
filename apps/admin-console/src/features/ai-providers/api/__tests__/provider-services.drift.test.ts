/**
 * Drift gate for the provider-connection capability list.
 *
 * The console cannot import `@arcaai/applications` (BFF boundary), so its copy
 * of `ProviderService` has to live in the app. The failure that produced this
 * test is what happens NEXT: P1-C.1 widened the gateway's `service` union from
 * three values to six, and the console's two hand-typed copies stayed at three
 * — so `embeddings`, `rerank` and `vector` had a working API and no button for
 * an entire phase, with nothing anywhere to say so.
 *
 * This asserts the console's list against the gateway's OWN declaration: the
 * `:service` path-parameter enum in the committed admin OpenAPI projection.
 * The assertion is deliberately two-directional and order-sensitive — a
 * SUPERSET is just as wrong as a subset (it would render a tab whose route
 * 400s), and the order is the one an admin reads left-to-right in the tab bar.
 *
 * When this fails after a gateway change, the fix is to update
 * `../services.ts` to match the snapshot — never to relax the assertion.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import adminSpec from '@/server/api-docs/openapi.admin.json';
import { PROVIDER_SERVICES, isProviderService } from '../services';
import { CLOUD_BYO_PROVIDERS, SELF_HOST_TASKS, SELF_HOST_TASK_MODEL_TYPES, TENANT_SELF_HOST_PROVIDERS, isReservedConnectionSlug } from '../types';

const SERVICE_ROUTE = '/api/v1/admin/providers/{service}';

interface OpenApiParameter {
  name: string;
  in: string;
  schema?: { enum?: string[] };
}

interface OpenApiSpec {
  paths: Record<string, Record<string, { parameters?: OpenApiParameter[] }>>;
}

/** The `:service` enum exactly as the gateway declares it. */
function gatewayServiceEnum(): string[] {
  const spec = adminSpec as unknown as OpenApiSpec;
  const operation = spec.paths[SERVICE_ROUTE]?.get;
  // A missing route is itself drift worth failing on: it means the connection
  // plane moved and this gate is now watching nothing.
  expect(operation, `${SERVICE_ROUTE} is absent from the admin OpenAPI projection`).toBeDefined();

  const parameter = operation?.parameters?.find((p) => p.name === 'service' && p.in === 'path');
  expect(parameter?.schema?.enum, '`service` path parameter declares no enum').toBeDefined();
  return parameter!.schema!.enum!;
}

describe('PROVIDER_SERVICES is derived from the gateway contract', () => {
  it('matches the `:service` enum in the committed admin OpenAPI projection, exactly and in order', () => {
    expect([...PROVIDER_SERVICES]).toEqual(gatewayServiceEnum());
  });

  it('covers the capabilities  P1-C.1 added, not just the original three', () => {
    // Named explicitly so a regression to {llm,stt,tts} reads as the specific
    // bug it is, rather than as an opaque array mismatch.
    expect(PROVIDER_SERVICES).toContain('embeddings');
    expect(PROVIDER_SERVICES).toContain('rerank');
    expect(PROVIDER_SERVICES).toContain('vector');
  });

  // D-4 (nlp is platform-shared, no tenant BYO) still holds: the gateway refuses a tenant `nlp` row
  // (`CLOUD_BYO_PROVIDERS.nlp` is empty). TASK-1188 P3-OD-5 (owner, 2026-11-23) adds the plane only
  // for the SYSTEM row the `hope-nlp` inference engine owns, the `deployment` / `model-registry` shape.
  it('carries `nlp` as a platform-only plane (P3-OD-5), last in the gateway order', () => {
    expect(PROVIDER_SERVICES.at(-1)).toBe('nlp');
  });

  it('narrows an untrusted string', () => {
    expect(isProviderService('vector')).toBe(true);
    expect(isProviderService('nlp')).toBe(true);
    expect(isProviderService('guardrail')).toBe(false);
    expect(isProviderService('')).toBe(false);
  });
});

describe('the tenant provider lists (TASK-1150)', () => {
  it('lets a tenant self-host exactly llm, stt and tts, and every one is a real capability', () => {
    expect(Object.keys(TENANT_SELF_HOST_PROVIDERS)).toEqual(['llm', 'stt', 'tts']);
    for (const service of Object.keys(TENANT_SELF_HOST_PROVIDERS)) expect(isProviderService(service)).toBe(true);
    for (const ids of Object.values(TENANT_SELF_HOST_PROVIDERS)) expect(ids).toEqual(['openai-compatible']);
  });

  it('keeps openai-compatible out of the cloud vendor lists, which the entitlement gate reads', () => {
    for (const ids of Object.values(CLOUD_BYO_PROVIDERS)) expect(ids).not.toContain('openai-compatible');
  });

  it('refuses it as a connection name: that name belongs to the provider’s own default connection', () => {
    expect(isReservedConnectionSlug('openai-compatible')).toBe(true);
  });
});

describe('the model task types each task default offers', () => {
  // The vocabulary reaches no OpenAPI projection, so the gateway's own source is the reference.
  const source = readFileSync(resolve(process.cwd(), '../../packages/applications/src/services/ai-routing-policy/constants.ts'), 'utf8');

  it.each(SELF_HOST_TASKS.map((task) => task.taskKey))('%s offers exactly what the gateway accepts', (taskKey) => {
    const declared = new RegExp(`'${taskKey.replace('.', '\\.')}': \\[([^\\]]*)\\]`).exec(source);
    expect(declared, `${taskKey} is not declared in AI_TASK_MODEL_TASK_TYPES`).not.toBeNull();
    const accepted = declared![1].split(',').map((entry) => entry.trim().replace('ModelTaskType.', '')).filter(Boolean);
    expect([...SELF_HOST_TASK_MODEL_TYPES[taskKey]].sort()).toEqual(accepted.sort());
  });
});
