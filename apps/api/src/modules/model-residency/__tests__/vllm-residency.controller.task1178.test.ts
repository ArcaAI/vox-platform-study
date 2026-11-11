import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BadRequestException, HttpStatus, RequestMethod, ValidationPipe } from '@nestjs/common';
import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import {
  API_KEY_FORBIDDEN,
  REQUIRED_PERMISSIONS_KEY,
  SERVICE_ACCOUNT_REQUIRED_SCOPES,
  VllmAutoscalePolicyRequest,
  VllmAutoscaleViewResponse,
} from '@arcaai/applications';
import { VllmResidencyController } from '../vllm-residency.controller';

/**
 * TASK-1178 C-4 (AC-7, AC-12) — `GET|PUT admin/model-residency/vllm/pools/:pool/autoscale`, beside the
 * TASK-1165 `PUT pools/:pool`, with the same class gate (platform admin, `@ForbidApiKey`,
 * manage:ModelResidencyPolicy, the residency svc scope). The imperative SUPER_ADMIN / tenant-less gate
 * lives in `VllmAutoscaleService`.
 */

const FIXTURE = JSON.parse(readFileSync(resolve(__dirname, '../../../../../../tests/contracts/vllm-autoscale.fixture.json'), 'utf8')) as {
  put: { path: string; body: Record<string, unknown> & { reason: string } };
  response: Record<string, unknown>;
};
const API_RESPONSE_METADATA = 'swagger/apiResponse';
const API_OPERATION_METADATA = 'swagger/apiOperation';
const GLOBAL_PIPE = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true });
const proto = VllmResidencyController.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
const CLASS_PATH = Reflect.getMetadata(PATH_METADATA, VllmResidencyController) as string;

const ROUTES: Array<[string, RequestMethod, string[]]> = [
  ['autoscale', RequestMethod.GET, ['403', '404']],
  ['putAutoscale', RequestMethod.PUT, ['400', '403', '404', '412']],
];

describe('VllmResidencyController — autoscale policy (TASK-1178 C-4)', () => {
  it('mounts GET and PUT on pools/:pool/autoscale, the fixture path under /api/v1', () => {
    for (const [handler, method, statuses] of ROUTES) {
      expect(Reflect.getMetadata(METHOD_METADATA, proto[handler]), handler).toBe(method);
      expect(Reflect.getMetadata(PATH_METADATA, proto[handler]), handler).toBe('pools/:pool/autoscale');
      expect((Reflect.getMetadata(API_OPERATION_METADATA, proto[handler]) as { summary?: string }).summary, handler).toBeTruthy();
      const responses = Reflect.getMetadata(API_RESPONSE_METADATA, proto[handler]) as Record<string, { type?: unknown }>;
      expect(Object.keys(responses), handler).toEqual(expect.arrayContaining(['200', ...statuses]));
      expect(responses['200'].type, handler).toBe(VllmAutoscaleViewResponse);
    }
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.putAutoscale)).toBe(HttpStatus.OK);
    const [verb, path] = FIXTURE.put.path.split(' ');
    expect(verb).toBe('PUT');
    expect(`/api/v1/${CLASS_PATH}/pools/:pool/autoscale`.replace(':pool', 'asr')).toBe(path);
  });

  it('carries the same gates as PUT pools/:pool: API keys forbidden, manage:ModelResidencyPolicy, the residency svc scope', () => {
    const reflector = new Reflector();
    for (const handler of ['autoscale', 'putAutoscale', 'putPool']) {
      expect(reflector.getAllAndOverride(API_KEY_FORBIDDEN, [proto[handler], VllmResidencyController]), handler).toBe(true);
      expect(reflector.getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [proto[handler], VllmResidencyController]), handler).toEqual([
        { action: 'manage', subject: 'ModelResidencyPolicy' },
      ]);
      expect(reflector.getAllAndOverride(SERVICE_ACCOUNT_REQUIRED_SCOPES, [proto[handler], VllmResidencyController]), handler).toEqual([
        'svc:admin:model-residency:manage',
      ]);
    }
  });

  it('delegates to the autoscale service, splitting the reason off the policy', async () => {
    const autoscale = { get: vi.fn().mockResolvedValue(FIXTURE.response), put: vi.fn().mockResolvedValue(FIXTURE.response), listViews: vi.fn() };
    const controller = new VllmResidencyController({} as never, {} as never, {} as never, autoscale as never);
    await expect(controller.autoscale('asr')).resolves.toEqual(FIXTURE.response);
    expect(autoscale.get).toHaveBeenCalledWith('asr');
    const body = FIXTURE.put.body as unknown as VllmAutoscalePolicyRequest;
    await expect(controller.putAutoscale('asr', body)).resolves.toEqual(FIXTURE.response);
    const { reason, ...policy } = FIXTURE.put.body;
    expect(autoscale.put).toHaveBeenCalledWith('asr', policy, reason);
  });

  describe('request body — the global pipe', () => {
    const validate = (body: unknown) => GLOBAL_PIPE.transform(body, { type: 'body', metatype: VllmAutoscalePolicyRequest as never });

    it('accepts the fixture body', async () => {
      await expect(validate(FIXTURE.put.body)).resolves.toBeInstanceOf(VllmAutoscalePolicyRequest);
    });

    for (const [what, body] of [
      ['a missing reason', { ...FIXTURE.put.body, reason: undefined }],
      ['a blank reason', { ...FIXTURE.put.body, reason: '   ' }],
      ['a missing target', { ...FIXTURE.put.body, target: undefined }],
      ['a string replica count', { ...FIXTURE.put.body, maxReplicas: '3' }],
      ['an unknown field', { ...FIXTURE.put.body, enforced: true }],
    ] as const) {
      it(`refuses ${what}`, async () => {
        await expect(validate(body)).rejects.toBeInstanceOf(BadRequestException);
      });
    }
  });
});
