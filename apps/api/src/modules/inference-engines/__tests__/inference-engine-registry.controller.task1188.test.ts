/**
 * TASK-1188 C-1 — `admin/inference-engines` (list, get, create, PATCH with If-Match, POST :id/retire).
 *
 * The controller holds no logic: it validates the body with the SAME global pipe `main.ts` installs,
 * hands the If-Match version to the service, and carries the route metadata the authz matrix and the
 * docs read. The SUPER_ADMIN gate (404 for everyone else) is the service's, pinned in applications.
 */
import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { RegisterInferenceEngineRequest, UpdateInferenceEngineRequest } from '@arcaai/applications';
import { REQUIRES_IF_MATCH_KEY } from '../../../decorators/requiresIfMatch.decorator';
import { InferenceEngineRegistryController } from '../inference-engine-registry.controller';
import { InferenceEnginesModule } from '../inference-engines.module';

const GLOBAL_PIPE = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true });
const body = (metatype: new () => object, value: unknown) => GLOBAL_PIPE.transform(value, { type: 'body', metatype });

const ENGINE = { id: 'e-1', slug: 'lm-studio', version: 3 };

function controller() {
  const service = {
    list: vi.fn(async () => [ENGINE]),
    get: vi.fn(async () => ENGINE),
    register: vi.fn(async () => ENGINE),
    update: vi.fn(async () => ENGINE),
    retire: vi.fn(async () => ({ ...ENGINE, status: 'RETIRED' })),
  };
  return { ctrl: new InferenceEngineRegistryController(service as never), service };
}

const proto = InferenceEngineRegistryController.prototype as unknown as Record<string, () => unknown>;
const route = (name: string) => ({
  method: Reflect.getMetadata(METHOD_METADATA, proto[name]!),
  path: Reflect.getMetadata(PATH_METADATA, proto[name]!),
  ifMatch: Reflect.getMetadata(REQUIRES_IF_MATCH_KEY, proto[name]!) === true,
});

describe('InferenceEngineRegistryController (TASK-1188)', () => {
  it('mounts at admin/inference-engines and is registered in the module next to the LM Studio controller', () => {
    expect(Reflect.getMetadata(PATH_METADATA, InferenceEngineRegistryController)).toBe('admin/inference-engines');
    expect(Reflect.getMetadata('controllers', InferenceEnginesModule)).toContain(InferenceEngineRegistryController);
  });

  it.each([
    ['list', RequestMethod.GET, '/', false],
    ['get', RequestMethod.GET, ':id', false],
    ['register', RequestMethod.POST, '/', false],
    ['update', RequestMethod.PATCH, ':id', true],
    ['retire', RequestMethod.POST, ':id/retire', false],
  ])('%s is %s %s (If-Match required: %s)', (name, method, path, ifMatch) => {
    expect(route(name)).toEqual({ method, path, ifMatch });
  });

  it('PATCH hands the If-Match version to the service, and the header wins over the body', async () => {
    const { ctrl, service } = controller();
    const req = (await body(UpdateInferenceEngineRequest, { name: 'x', expectedVersion: 1 })) as UpdateInferenceEngineRequest;
    await ctrl.update('e-1', req, 3);
    expect(service.update).toHaveBeenCalledWith('e-1', req, 3);
  });

  it('list passes includeRetired through', async () => {
    const { ctrl, service } = controller();
    await ctrl.list({ includeRetired: true });
    expect(service.list).toHaveBeenCalledWith({ includeRetired: true });
  });

  it('the create body is validated by the global pipe: unknown engine types and stray fields are refused', async () => {
    const ok = {
      slug: 'lmstudio-gpu-2',
      engineType: 'lmstudio',
      servedTasks: ['llm'],
      acceptedFormats: ['GGUF'],
      mode: 'placed',
      connection: { service: 'llm', baseUrl: 'http://hope-lmstudio-2:1234/v1' },
    };
    await expect(body(RegisterInferenceEngineRequest, ok)).resolves.toBeInstanceOf(RegisterInferenceEngineRequest);
    await expect(body(RegisterInferenceEngineRequest, { ...ok, engineType: 'triton' })).rejects.toThrow();
    await expect(body(RegisterInferenceEngineRequest, { ...ok, acceptedFormats: ['TARBALL'] })).rejects.toThrow();
    await expect(body(RegisterInferenceEngineRequest, { ...ok, tenantId: 'x' })).rejects.toThrow();
    await expect(body(RegisterInferenceEngineRequest, { ...ok, connection: { ...ok.connection, service: 'embeddings' } })).rejects.toThrow();
    await expect(body(RegisterInferenceEngineRequest, { ...ok, healthProbe: { path: 'http://evil/', expectStatus: 200 } })).rejects.toThrow();
  });

  it('the PATCH body refuses immutable fields', async () => {
    await expect(body(UpdateInferenceEngineRequest, { slug: 'renamed' })).rejects.toThrow();
    await expect(body(UpdateInferenceEngineRequest, { engineType: 'vllm' })).rejects.toThrow();
    await expect(body(UpdateInferenceEngineRequest, { connectionId: 'x' })).rejects.toThrow();
  });
});
