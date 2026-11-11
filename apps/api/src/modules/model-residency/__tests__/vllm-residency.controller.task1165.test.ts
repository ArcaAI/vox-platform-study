import 'reflect-metadata';
import { BadRequestException, HttpStatus, RequestMethod, ValidationPipe } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { REQUIRED_PERMISSIONS_KEY, SERVICE_ACCOUNT_REQUIRED_SCOPES, VllmPlacementUpdateRequest, VllmPoolUpsertRequest } from '@arcaai/applications';
import { VllmResidencyController } from '../vllm-residency.controller';

/**
 * TASK-1165 — the structured pool routes (work item 4) and the placement routes (AC-3) beside the
 * TASK-1164 residency routes. Platform-admin only like them (the imperative gate lives in the
 * services); this pins the declarative layer the boot audit and the route manifest read.
 */

const API_RESPONSE_METADATA = 'swagger/apiResponse';
const API_OPERATION_METADATA = 'swagger/apiOperation';
const GLOBAL_PIPE = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true });
const proto = VllmResidencyController.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;

const ROUTES: Array<[string, RequestMethod, string, string[]]> = [
  ['putPool', RequestMethod.PUT, 'pools/:pool', ['400', '403', '409', '412']],
  ['deletePool', RequestMethod.DELETE, 'pools/:pool', ['403', '404', '409']],
  ['placement', RequestMethod.GET, 'placement', ['403']],
  ['applyPlacement', RequestMethod.PUT, 'placement', ['400', '403', '409', '502', '503']],
];

describe('VllmResidencyController — pools and placement (TASK-1165)', () => {
  it('mounts the routes with their verbs and documents each with a summary and its refusals', () => {
    for (const [handler, method, path, statuses] of ROUTES) {
      expect(Reflect.getMetadata(METHOD_METADATA, proto[handler]), handler).toBe(method);
      expect(Reflect.getMetadata(PATH_METADATA, proto[handler]), handler).toBe(path);
      expect((Reflect.getMetadata(API_OPERATION_METADATA, proto[handler]) as { summary?: string }).summary, handler).toBeTruthy();
      expect(Object.keys(Reflect.getMetadata(API_RESPONSE_METADATA, proto[handler]) ?? {}), handler).toEqual(expect.arrayContaining(statuses));
    }
    for (const handler of ['putPool', 'deletePool', 'applyPlacement'])
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto[handler]), handler).toBe(HttpStatus.OK);
  });

  it('is admin-plane only: manage:ModelResidencyPolicy and the residency svc scope on every route', () => {
    const reflector = new Reflector();
    for (const [handler] of ROUTES) {
      expect(reflector.getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [proto[handler], VllmResidencyController]), handler).toEqual([
        { action: 'manage', subject: 'ModelResidencyPolicy' },
      ]);
      expect(reflector.getAllAndOverride(SERVICE_ACCOUNT_REQUIRED_SCOPES, [proto[handler], VllmResidencyController]), handler).toEqual([
        'svc:admin:model-residency:manage',
      ]);
    }
  });

  it('delegates to the pools and placement services', async () => {
    const pools = { putPool: vi.fn().mockResolvedValue({ outcome: 'updated' }), deletePool: vi.fn().mockResolvedValue({ outcome: 'deleted' }) };
    const placement = { getView: vi.fn().mockResolvedValue({ placement: {} }), apply: vi.fn().mockResolvedValue({ outcome: 'requested' }) };
    const controller = new VllmResidencyController({} as never, pools as never, placement as never, {} as never);
    const body = { acceptedKinds: ['asr'], vramBudgetGiB: 6, maxResidentEngines: 1 };
    await expect(controller.putPool('asr', body)).resolves.toEqual({ outcome: 'updated' });
    expect(pools.putPool).toHaveBeenCalledWith('asr', body);
    await controller.deletePool('asr');
    expect(pools.deletePool).toHaveBeenCalledWith('asr');
    await expect(controller.placement()).resolves.toEqual({ placement: {} });
    await controller.applyPlacement({ placement: {}, force: true });
    expect(placement.apply).toHaveBeenCalledWith({ placement: {}, force: true });
  });

  describe('request bodies — the global pipe', () => {
    const validate = (metatype: unknown, body: unknown) => GLOBAL_PIPE.transform(body, { type: 'body', metatype: metatype as never });

    it('accepts a pool form and a placement', async () => {
      await expect(
        validate(VllmPoolUpsertRequest, { acceptedKinds: ['asr'], vramBudgetGiB: 6, maxResidentEngines: 1, force: true, reason: 'x' }),
      ).resolves.toBeInstanceOf(VllmPoolUpsertRequest);
      await expect(validate(VllmPlacementUpdateRequest, { placement: { asr: { instances: [{ gpu: 0, replicas: 1 }] } } })).resolves.toBeInstanceOf(
        VllmPlacementUpdateRequest,
      );
    });

    for (const [what, metatype, body] of [
      ['an unknown kind', VllmPoolUpsertRequest, { acceptedKinds: ['video'], vramBudgetGiB: 6, maxResidentEngines: 1 }],
      ['a zero budget', VllmPoolUpsertRequest, { acceptedKinds: ['asr'], vramBudgetGiB: 0, maxResidentEngines: 1 }],
      ['pins in the pool form', VllmPoolUpsertRequest, { acceptedKinds: ['asr'], vramBudgetGiB: 6, maxResidentEngines: 1, pins: ['x'] }],
      ['a non-object placement', VllmPlacementUpdateRequest, { placement: 'asr' }],
    ] as const) {
      it(`refuses ${what}`, async () => {
        await expect(validate(metatype, body)).rejects.toBeInstanceOf(BadRequestException);
      });
    }
  });
});
