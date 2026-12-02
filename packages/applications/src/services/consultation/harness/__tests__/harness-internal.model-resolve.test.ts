/**
 * F11 — `GET /internal/harness/models/resolve`, the registry-model resolve the
 * durable `core.classify` node has been calling since TASK-864 against a route
 * that did not exist (measured against `apps/api/route-manifest.json`: the only
 * internal resolve routes were `/internal/agents/resolve` and
 * `/internal/harness/prompt-templates/:id/resolved`).
 *
 * The resolution is the platform's standard catalogue cascade — the tenant's own
 * BYO row first, the SYSTEM catalogue on ABSENCE only — mirroring
 * `AgentResolverService.modelBySlug`. It is NOT a widening: a slug that exists
 * only under another tenant resolves nothing and answers 404, exactly like an
 * unknown slug (404-over-403).
 */
import { BadRequestException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { isSuperAdminOnlyTaskKey } from '../../../ai-routing-policy/constants';
import { HARNESS_RESOLVABLE_TASK_KEYS, HarnessInternalService } from '../harness-internal.service';
import { permissiveAvailabilityFor, permissivePlatformTaskGate } from '../../../ai-model/__tests__/permissive-model-gate';

const TENANT = '50000000-0000-0000-0000-000000000000';

function makeCls() {
  const set = vi.fn();
  return {
    cls: { run: vi.fn(async (cb: () => unknown) => cb()), set, get: vi.fn() },
    set,
  };
}

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'b0000000-0000-0000-0000-000000000001',
    tenantId: SYSTEM_TENANT_ID,
    slug: 'gliner2-guardrails-pii-multi',
    taskType: 'TOKEN_CLASSIFICATION',
    sourceUri: 'fastino/GLiNER2-Guardrails-PII-Multi',
    sourceRevision: 'main',
    format: 'SAFETENSOR',
    libraryName: 'gliner2',
    servedBy: 'nlp',
    provider: 'built-in',
    wireModelId: null,
    computeType: 'float32',
    bucketPrefix: 'nlp/gliner2-guardrails-pii-multi/',
    primaryObject: null,
    metaData: { labelTaxonomy: { threshold: 0.5, labels: ['person', 'email'] } },
    ...overrides,
  };
}

/** The credential resolver that opens the tenant model gate (TASK-1188). Default: a gate that admits. */
function buildService(aiModelRepository: unknown, cls = makeCls().cls, routingPolicies?: unknown, credentials: unknown = { availabilityFor: permissiveAvailabilityFor() }) {
  const service = new HarnessInternalService(
    {} as never, // contextItemRepository
    {} as never, // consultationRepository
    {} as never, // namedEntityRepository
    {} as never, // summaryMetaRepository
    {} as never, // promptAssemblyService
    {} as never, // promptTemplateRepository
    {} as never, // harnessAuditService
    cls as never, // cls
    undefined as never, // jobService
    undefined as never, // highlightRepository
    undefined as never, // assuranceService
    undefined as never, // configResolver
    undefined as never, // contextItemVersionRepository
    undefined as never, // secretsService
    undefined as never, // redisCache
    undefined as never, // transcriptSegmentRepository
    undefined as never, // harnessPolicyService
    undefined as never, // mcpServerRepository
    undefined as never, // usageLedgerService
    undefined as never, // notificationService
    undefined as never, // providerConnectionService
    undefined as never, // visitTypes
    aiModelRepository as never, // aiModelRepository
    undefined as never, // progressService
    undefined as never, // eventEmitter
    routingPolicies as never, // routingPolicies
  );
  // The constructor's LAST optional slot; set by name rather than counting twenty positional slots.
  return Object.assign(service, { modelGates: credentials }) as HarnessInternalService;
}

describe('HarnessInternalService.resolveRegistryModel', () => {
  it('resolves the tenant BYO row first and never consults SYSTEM when it exists', async () => {
    const findBySlug = vi.fn(async (tenantId: string) => (tenantId === TENANT ? makeRow({ tenantId: TENANT, sourceUri: 'byo/pii' }) : makeRow()));
    const service = buildService({ findBySlug });

    const resolved = await service.resolveRegistryModel('gliner2-guardrails-pii-multi', TENANT);

    expect(resolved.sourceUri).toBe('byo/pii');
    expect(resolved.tenantId).toBe(TENANT);
    expect(findBySlug).toHaveBeenCalledTimes(1);
    expect(findBySlug).toHaveBeenCalledWith(TENANT, 'gliner2-guardrails-pii-multi');
  });

  it('widens to the SYSTEM catalogue ONLY on absence of a tenant row', async () => {
    const findBySlug = vi.fn(async (tenantId: string) => (tenantId === SYSTEM_TENANT_ID ? makeRow() : null));
    const service = buildService({ findBySlug });

    const resolved = await service.resolveRegistryModel('gliner2-guardrails-pii-multi', TENANT);

    expect(resolved.tenantId).toBe(SYSTEM_TENANT_ID);
    expect(findBySlug).toHaveBeenNthCalledWith(1, TENANT, 'gliner2-guardrails-pii-multi');
    expect(findBySlug).toHaveBeenNthCalledWith(2, SYSTEM_TENANT_ID, 'gliner2-guardrails-pii-multi');
  });

  it('projects the wire shape the core.classify node consumes', async () => {
    const service = buildService({ findBySlug: vi.fn(async () => makeRow()) });

    const resolved = await service.resolveRegistryModel('gliner2-guardrails-pii-multi', TENANT);

    expect(resolved).toMatchObject({
      slug: 'gliner2-guardrails-pii-multi',
      taskType: 'TOKEN_CLASSIFICATION',
      sourceUri: 'fastino/GLiNER2-Guardrails-PII-Multi',
      sourceRevision: 'main',
      // DERIVED from the bucket identity (TASK-890 §3.11), never a column read.
      localPath: '/mnt/models-bucket/nlp/gliner2-guardrails-pii-multi/',
      servedBy: 'nlp',
      provider: 'built-in',
      wireModelId: null,
      format: 'SAFETENSOR',
      computeType: 'float32',
      labelTaxonomy: { threshold: 0.5, labels: ['person', 'email'] },
    });
  });

  it('omits labelTaxonomy entirely when the row declares none — never an invented default', async () => {
    const service = buildService({ findBySlug: vi.fn(async () => makeRow({ metaData: {} })) });

    const resolved = await service.resolveRegistryModel('gliner2-guardrails-pii-multi', TENANT);

    expect(resolved.labelTaxonomy).toBeUndefined();
  });

  it('answers 404 for an unknown slug — the same answer a foreign tenant’s row gets', async () => {
    const service = buildService({ findBySlug: vi.fn(async () => null) });

    await expect(service.resolveRegistryModel('ghost', TENANT)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('answers 404 when the resolved row does not carry the REQUESTED task', async () => {
    const service = buildService({ findBySlug: vi.fn(async () => makeRow()) });

    await expect(service.resolveRegistryModel('gliner2-guardrails-pii-multi', TENANT, 'TEXT_CLASSIFICATION')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('accepts a matching task filter', async () => {
    const service = buildService({ findBySlug: vi.fn(async () => makeRow()) });

    await expect(service.resolveRegistryModel('gliner2-guardrails-pii-multi', TENANT, 'TOKEN_CLASSIFICATION')).resolves.toMatchObject({
      taskType: 'TOKEN_CLASSIFICATION',
    });
  });

  it('refuses a tenant-less or slug-less resolve (400) rather than reading SYSTEM unconditionally', async () => {
    const findBySlug = vi.fn();
    const service = buildService({ findBySlug });

    await expect(service.resolveRegistryModel('some-slug', '')).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.resolveRegistryModel('', TENANT)).rejects.toBeInstanceOf(BadRequestException);
    expect(findBySlug).not.toHaveBeenCalled();
  });

  it('reads INSIDE a CLS tenant context — a service-token request carries none', async () => {
    const { cls, set } = makeCls();
    const service = buildService({ findBySlug: vi.fn(async () => makeRow()) }, cls);

    await service.resolveRegistryModel('gliner2-guardrails-pii-multi', TENANT);

    expect(cls.run).toHaveBeenCalled();
    expect(set).toHaveBeenCalledWith('tenantId', TENANT);
  });

  // TASK-1188 Phase 2 follow-up — the by-slug resolve passes the FULL tenant gate (plan, opt-outs,
  // suspended connection, engine): a harness node runs tenant work on the tenant's behalf.
  it('a model the tenant may not use is refused (409, the reason as the code), never returned', async () => {
    const check = vi.fn(async () => ({ available: false, reason: 'NOT_IN_PLAN' }));
    const availabilityFor = vi.fn(async () => ({ prefetch: vi.fn(), check }));
    const service = buildService({ findBySlug: vi.fn(async () => makeRow()) }, makeCls().cls, undefined, { availabilityFor });

    const error = await service.resolveRegistryModel('gliner2-guardrails-pii-multi', TENANT).catch((e: unknown) => e);

    expect((error as { getStatus(): number }).getStatus()).toBe(409);
    expect((error as { getResponse(): unknown }).getResponse()).toMatchObject({ code: 'MODEL_NOT_IN_PLAN', reason: 'NOT_IN_PLAN' });
    expect(availabilityFor).toHaveBeenCalledWith(TENANT);
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ slug: 'gliner2-guardrails-pii-multi', tenantId: SYSTEM_TENANT_ID }), null);
  });

  it('an engine that is not serving refuses the model too', async () => {
    const check = vi.fn(async () => ({ available: false, reason: 'ENGINE_UNHEALTHY' }));
    const service = buildService({ findBySlug: vi.fn(async () => makeRow()) }, makeCls().cls, undefined, {
      availabilityFor: vi.fn(async () => ({ prefetch: vi.fn(), check })),
    });

    await expect(service.resolveRegistryModel('gliner2-guardrails-pii-multi', TENANT)).rejects.toMatchObject({
      status: 409,
      response: { code: 'ENGINE_UNHEALTHY' },
    });
  });

  it('opens the gate inside the request tenant CLS scope (a service-token request carries none)', async () => {
    const { cls, set } = makeCls();
    const availabilityFor = vi.fn(async () => {
      expect(set).toHaveBeenCalledWith('tenantId', TENANT);
      return { prefetch: vi.fn(), check: vi.fn(async () => ({ available: true })) };
    });
    const service = buildService({ findBySlug: vi.fn(async () => makeRow()) }, cls, undefined, { availabilityFor });

    await expect(service.resolveRegistryModel('gliner2-guardrails-pii-multi', TENANT)).resolves.toMatchObject({ slug: 'gliner2-guardrails-pii-multi' });
    expect(availabilityFor).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no credential resolver', null],
    ['availabilityFor answers null', { availabilityFor: vi.fn(async () => null) }],
  ])('an unwired gate (%s) fails closed: 503 ELIGIBILITY_GATE_UNAVAILABLE', async (_label, credentials) => {
    const service = buildService({ findBySlug: vi.fn(async () => makeRow()) }, makeCls().cls, undefined, credentials);

    await expect(service.resolveRegistryModel('gliner2-guardrails-pii-multi', TENANT)).rejects.toMatchObject({
      status: 503,
      response: { code: 'ELIGIBILITY_GATE_UNAVAILABLE' },
    });
  });

  it('fails CLOSED with a 404 when the registry plane is unwired — selection is never substituted', async () => {
    const service = buildService(undefined);

    await expect(service.resolveRegistryModel('gliner2-guardrails-pii-multi', TENANT)).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('HarnessInternalService.resolveTaskModel', () => {
  const CLINICAL_TAXONOMY = { tokenClassifier: { aggregationStrategy: 'simple' }, assertion: { triggers: { ABSENT: ['denies'] } } };

  function nerRow(overrides: Record<string, unknown> = {}) {
    return makeRow({
      slug: 'medical-ner',
      sourceUri: 'blaze999/Medical-NER',
      libraryName: 'transformers',
      bucketPrefix: 'nlp/medical-ner/',
      metaData: { clinicalTaxonomy: CLINICAL_TAXONOMY },
      ...overrides,
    });
  }

  function routingReturning(model: unknown) {
    return { openPlatformTaskGate: permissivePlatformTaskGate(), resolveDefault: vi.fn().mockResolvedValue({ tenantId: SYSTEM_TENANT_ID, taskKey: 'nlp.ner', source: 'system', model }) };
  }

  it('resolves nlp.ner from the SYSTEM election and projects the same shape as a slug resolve', async () => {
    const { cls, set } = makeCls();
    const routing = routingReturning(nerRow());
    const service = buildService(undefined, cls, routing);

    const resolved = await service.resolveTaskModel('nlp.ner', TENANT);

    expect(routing.resolveDefault).toHaveBeenCalledWith(SYSTEM_TENANT_ID, 'nlp.ner', { systemOnly: true });
    expect(set).toHaveBeenCalledWith('tenantId', SYSTEM_TENANT_ID);
    expect(resolved).toMatchObject({
      slug: 'medical-ner',
      taskType: 'TOKEN_CLASSIFICATION',
      tenantId: SYSTEM_TENANT_ID,
      sourceUri: 'blaze999/Medical-NER',
      localPath: '/mnt/models-bucket/nlp/medical-ner/',
      servedBy: 'nlp',
      format: 'SAFETENSOR',
      clinicalTaxonomy: CLINICAL_TAXONOMY,
    });
    expect(resolved.labelTaxonomy).toBeUndefined();
  });

  it('forwards a declared labelTaxonomy beside the clinical taxonomy', async () => {
    const labelTaxonomy = { labels: ['medication', 'dosage'] };
    const service = buildService(undefined, makeCls().cls, routingReturning(nerRow({ metaData: { labelTaxonomy } })));

    const resolved = await service.resolveTaskModel('nlp.ner', TENANT);

    expect(resolved.labelTaxonomy).toEqual(labelTaxonomy);
    expect(resolved.clinicalTaxonomy).toBeUndefined();
  });

  it('refuses a task key the worker may not resolve (400) before any read', async () => {
    const routing = routingReturning(nerRow());
    const service = buildService(undefined, makeCls().cls, routing);

    await expect(service.resolveTaskModel('harness.judge', TENANT)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.resolveTaskModel('nlp.nope', TENANT)).rejects.toBeInstanceOf(BadRequestException);
    expect(routing.resolveDefault).not.toHaveBeenCalled();
  });

  it('refuses a tenant-less resolve (400)', async () => {
    const routing = routingReturning(nerRow());
    const service = buildService(undefined, makeCls().cls, routing);

    await expect(service.resolveTaskModel('nlp.ner', '')).rejects.toBeInstanceOf(BadRequestException);
    expect(routing.resolveDefault).not.toHaveBeenCalled();
  });

  it('fails CLOSED with a 503 naming the key when no ENABLED model is elected', async () => {
    const service = buildService(undefined, makeCls().cls, routingReturning(null));

    await expect(service.resolveTaskModel('nlp.ner', TENANT)).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(service.resolveTaskModel('nlp.ner', TENANT)).rejects.toThrow("'nlp.ner'");
  });

  it('fails CLOSED with a 503 when the routing plane is unwired', async () => {
    const service = buildService(undefined, makeCls().cls, undefined);

    await expect(service.resolveTaskModel('nlp.ner', TENANT)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('allow-lists only SYSTEM-only keys — the read never consults a tenant row', () => {
    expect(HARNESS_RESOLVABLE_TASK_KEYS).toContain('nlp.ner');
    for (const key of HARNESS_RESOLVABLE_TASK_KEYS) {
      expect(isSuperAdminOnlyTaskKey(key)).toBe(true);
    }
  });
});
