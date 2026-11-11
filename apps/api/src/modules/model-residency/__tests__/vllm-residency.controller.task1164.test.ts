import 'reflect-metadata';
import { BadRequestException, HttpStatus, RequestMethod, ValidationPipe } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import {
  API_KEY_FORBIDDEN,
  REQUIRED_PERMISSIONS_KEY,
  SERVICE_ACCOUNT_REQUIRED_SCOPES,
  VllmResidencyLoadRequest,
  VllmResidencyPinRequest,
  VllmResidencyUnloadRequest,
} from '@arcaai/applications';
import { VllmResidencyController } from '../vllm-residency.controller';

/**
 * TASK-1164 lane A — `/api/v1/admin/model-residency/vllm/*`, the declarative vllm residency routes.
 * The real gate (SUPER_ADMIN, tenant-less) is imperative in `VllmResidencyService` and tested there;
 * this pins the declarative layer the boot audits and the route manifest read.
 */

const API_RESPONSE_METADATA = 'swagger/apiResponse';
const API_OPERATION_METADATA = 'swagger/apiOperation';
const API_TAGS_METADATA = 'swagger/apiUseTags';
const GLOBAL_PIPE = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true });
const proto = VllmResidencyController.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;

const ROUTES: Array<[string, RequestMethod, string]> = [
  ['view', RequestMethod.GET, '/'],
  ['load', RequestMethod.POST, 'load'],
  ['unload', RequestMethod.POST, 'unload'],
  ['pin', RequestMethod.PUT, 'pins'],
];

describe('VllmResidencyController (TASK-1164)', () => {
  it('mounts under admin/model-residency/vllm', () => {
    expect(Reflect.getMetadata(PATH_METADATA, VllmResidencyController)).toBe('admin/model-residency/vllm');
    for (const [handler, method, path] of ROUTES) {
      expect(Reflect.getMetadata(METHOD_METADATA, proto[handler]), handler).toBe(method);
      expect(Reflect.getMetadata(PATH_METADATA, proto[handler]), handler).toBe(path);
    }
  });

  it('is admin-plane only: @ForbidApiKey, manage:ModelResidencyPolicy, and the residency svc scope on every route', () => {
    const reflector = new Reflector();
    expect(reflector.getAllAndOverride(API_KEY_FORBIDDEN, [proto.view, VllmResidencyController])).toBe(true);
    for (const [handler] of ROUTES) {
      expect(reflector.getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [proto[handler], VllmResidencyController]), handler).toEqual([
        { action: 'manage', subject: 'ModelResidencyPolicy' },
      ]);
      expect(reflector.getAllAndOverride(SERVICE_ACCOUNT_REQUIRED_SCOPES, [proto[handler], VllmResidencyController]), handler).toEqual([
        'svc:admin:model-residency:manage',
      ]);
    }
  });

  it('documents every route with the residency tag, a summary, a 403 and another 4xx', () => {
    expect(Reflect.getMetadata(API_TAGS_METADATA, VllmResidencyController)).toEqual(['admin-model-residency']);
    for (const [handler] of ROUTES) {
      expect((Reflect.getMetadata(API_OPERATION_METADATA, proto[handler]) as { summary?: string }).summary, handler).toBeTruthy();
      const statuses = Object.keys(Reflect.getMetadata(API_RESPONSE_METADATA, proto[handler]) ?? {});
      expect(statuses, handler).toContain('403');
    }
    for (const handler of ['load', 'unload', 'pin']) {
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto[handler]), handler).toBe(HttpStatus.OK);
      expect(Object.keys(Reflect.getMetadata(API_RESPONSE_METADATA, proto[handler])), handler).toEqual(expect.arrayContaining(['404', '409']));
    }
  });

  it('delegates every route to the service', async () => {
    const service = {
      getView: vi.fn().mockResolvedValue({ pools: [] }),
      load: vi.fn().mockResolvedValue({ outcome: 'pinned' }),
      unload: vi.fn().mockResolvedValue({ outcome: 'evicted' }),
      pin: vi.fn().mockResolvedValue({ outcome: 'unpinned' }),
    };
    const controller = new VllmResidencyController(service as never, {} as never, {} as never, {} as never);
    await expect(controller.view()).resolves.toEqual({ pools: [] });
    await controller.load({ modelRef: 'w' });
    expect(service.load).toHaveBeenCalledWith({ modelRef: 'w' });
    await controller.unload({ modelRef: 'w', force: true });
    expect(service.unload).toHaveBeenCalledWith({ modelRef: 'w', force: true });
    await controller.pin({ modelRef: 'w', pinned: false });
    expect(service.pin).toHaveBeenCalledWith({ modelRef: 'w', pinned: false });
  });

  describe('request bodies — the global pipe', () => {
    const validate = (metatype: unknown, body: unknown) => GLOBAL_PIPE.transform(body, { type: 'body', metatype: metatype as never });

    it('accepts the declared fields', async () => {
      await expect(validate(VllmResidencyLoadRequest, { modelRef: 'w', pool: 'asr', reason: null })).resolves.toBeInstanceOf(
        VllmResidencyLoadRequest,
      );
      await expect(validate(VllmResidencyUnloadRequest, { modelRef: 'w', force: true, reason: 'x' })).resolves.toBeInstanceOf(
        VllmResidencyUnloadRequest,
      );
      await expect(validate(VllmResidencyPinRequest, { modelRef: 'w', pinned: true })).resolves.toBeInstanceOf(VllmResidencyPinRequest);
    });

    for (const [what, metatype, body] of [
      ['a bad pool name', VllmResidencyLoadRequest, { modelRef: 'w', pool: 'ASR*' }],
      ['force on a load', VllmResidencyLoadRequest, { modelRef: 'w', force: true }],
      ['a pin without pinned', VllmResidencyPinRequest, { modelRef: 'w' }],
      ['an empty modelRef', VllmResidencyUnloadRequest, { modelRef: '' }],
    ] as const) {
      it(`refuses ${what}`, async () => {
        await expect(validate(metatype, body)).rejects.toBeInstanceOf(BadRequestException);
      });
    }
  });
});
