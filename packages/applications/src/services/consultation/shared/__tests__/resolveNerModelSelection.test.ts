/**
 * Unit tests for the shared `nlp.ner` model-injection resolver.
 *
 * Covers the contract: fail-CLOSED on any resolution hiccup (throws
 * `ServiceUnavailableException` naming the key, rather than posting without
 * `model_name` and taking the same 503 back from NLP one hop later), and the
 * SYSTEM-pin CLS discipline (the SYSTEM-only read must not depend on — or leak
 * into — the caller's ambient CLS tenant).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { resolveNerModelInjection, resolveSystemTaskModel, NLP_NER_TASK_KEY } from '../resolveNerModelSelection';
import { permissivePlatformTaskGate } from '../../../ai-model/__tests__/permissive-model-gate';

// Mirrors the mock ClsService double used across the processor test suites
// (see ner.processor.test.ts) — a bare passthrough `run()`, with `set`/`get`
// backed by a shared Map so call ORDER can be asserted.
function createMockClsService(seed: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(seed));
  const setOrder: Array<[string, unknown]> = [];
  return {
    run: vi.fn((callback: () => unknown) => callback()),
    set: vi.fn((key: string, value: unknown) => {
      setOrder.push([key, value]);
      store.set(key, value);
    }),
    get: vi.fn((key?: string) => (key === undefined ? Object.fromEntries(store) : store.get(key))),
    setOrder,
  };
}

describe('resolveNerModelInjection', () => {
  let logger: Logger;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logger = new Logger('test');
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  it('throws naming the key when the routing-policy service is not wired — fail-closed', async () => {
    const cls = createMockClsService({ tenantId: 'tenant-real' });

    await expect(resolveNerModelInjection(undefined, cls as any, logger)).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(resolveNerModelInjection(undefined, cls as any, logger)).rejects.toThrow(NLP_NER_TASK_KEY);
    expect(cls.run).not.toHaveBeenCalled();
  });

  it('throws naming the key when there is no CLS scope to pin the SYSTEM-only read to — fail-closed', async () => {
    const routingPolicies = {
      openPlatformTaskGate: permissivePlatformTaskGate(), resolveDefault: vi.fn().mockResolvedValue({ model: { sourceUri: 'some/model' } }),
    };

    await expect(resolveNerModelInjection(routingPolicies as any, undefined, logger)).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(resolveNerModelInjection(routingPolicies as any, undefined, logger)).rejects.toThrow(NLP_NER_TASK_KEY);
    // The SYSTEM row is never read under whatever ambient tenant happens to apply.
    expect(routingPolicies.resolveDefault).not.toHaveBeenCalled();
  });

  it('resolves model_name from the SYSTEM nlp.ner routing election', async () => {
    const cls = createMockClsService({ tenantId: 'tenant-real' });
    const routingPolicies = {
      openPlatformTaskGate: permissivePlatformTaskGate(), resolveDefault: vi.fn().mockResolvedValue({
        tenantId: SYSTEM_TENANT_ID,
        taskKey: NLP_NER_TASK_KEY,
        modelSlug: 'blaze-medical-ner',
        source: 'system',
        model: { sourceUri: 'blaze999/Medical-NER', slug: 'blaze-medical-ner', provider: 'built-in' },
      }),
    };

    const result = await resolveNerModelInjection(routingPolicies as any, cls as any, logger);

    expect(result).toEqual({ model_name: 'blaze999/Medical-NER' });
    expect(routingPolicies.resolveDefault).toHaveBeenCalledWith(SYSTEM_TENANT_ID, NLP_NER_TASK_KEY, { systemOnly: true });
  });

  it('pins the read to a nested CLS scope with tenantId=SYSTEM_TENANT_ID rather than the ambient caller tenant', async () => {
    const cls = createMockClsService({ tenantId: 'tenant-real' });
    const routingPolicies = {
      openPlatformTaskGate: permissivePlatformTaskGate(), resolveDefault: vi.fn().mockResolvedValue({ model: { sourceUri: 'some/model' } }),
    };

    await resolveNerModelInjection(routingPolicies as any, cls as any, logger);

    // A NESTED cls.run() scope was opened for the read (not a bare ambient call).
    expect(cls.run).toHaveBeenCalledTimes(1);
    // Inside it, tenantId was explicitly pinned to SYSTEM — never left to whatever
    // the ambient (real, non-SYSTEM) tenant happened to be.
    expect(cls.setOrder).toContainEqual(['tenantId', SYSTEM_TENANT_ID]);
  });

  it('throws naming the key when the elected routing row names no ENABLED model — fail-closed', async () => {
    const cls = createMockClsService({ tenantId: 'tenant-real' });
    const routingPolicies = {
      openPlatformTaskGate: permissivePlatformTaskGate(), resolveDefault: vi.fn().mockResolvedValue({ model: null }),
    };

    await expect(resolveNerModelInjection(routingPolicies as any, cls as any, logger)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(resolveNerModelInjection(routingPolicies as any, cls as any, logger)).rejects.toThrow(NLP_NER_TASK_KEY);
  });

  it('throws naming the key, and logs, when resolution fails — fail-closed', async () => {
    const cls = createMockClsService({ tenantId: 'tenant-real' });
    const routingPolicies = {
      openPlatformTaskGate: permissivePlatformTaskGate(), resolveDefault: vi.fn().mockRejectedValue(new Error('registry read failed')),
    };

    await expect(resolveNerModelInjection(routingPolicies as any, cls as any, logger)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(resolveNerModelInjection(routingPolicies as any, cls as any, logger)).rejects.toThrow(NLP_NER_TASK_KEY);
    expect(warnSpy).toHaveBeenCalled();
  });
});

describe('resolveSystemTaskModel', () => {
  let logger: Logger;

  beforeEach(() => {
    logger = new Logger('test');
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  it('returns the model row the SYSTEM election for the given key names, read under a SYSTEM-pinned scope', async () => {
    const cls = createMockClsService({ tenantId: 'tenant-real' });
    const model = { sourceUri: 'blaze999/Medical-NER', slug: 'medical-ner' };
    const routingPolicies = { openPlatformTaskGate: permissivePlatformTaskGate(), resolveDefault: vi.fn().mockResolvedValue({ model }) };

    const result = await resolveSystemTaskModel(routingPolicies as any, cls as any, logger, NLP_NER_TASK_KEY);

    expect(result).toBe(model);
    expect(routingPolicies.resolveDefault).toHaveBeenCalledWith(SYSTEM_TENANT_ID, NLP_NER_TASK_KEY, { systemOnly: true });
    expect(cls.setOrder).toContainEqual(['tenantId', SYSTEM_TENANT_ID]);
  });

  it('names the REQUESTED key when it fails closed', async () => {
    const cls = createMockClsService();
    const routingPolicies = { openPlatformTaskGate: permissivePlatformTaskGate(), resolveDefault: vi.fn().mockResolvedValue({ model: null }) };

    await expect(resolveSystemTaskModel(routingPolicies as any, cls as any, logger, 'nlp.diagnosis')).rejects.toThrow("'nlp.diagnosis'");
    await expect(resolveSystemTaskModel(undefined, cls as any, logger, 'nlp.diagnosis')).rejects.toThrow("'nlp.diagnosis'");
    await expect(resolveSystemTaskModel(routingPolicies as any, undefined, logger, 'nlp.diagnosis')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
