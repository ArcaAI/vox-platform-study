/**
 * TASK-1166 AC-B2–B5 — `POST admin/ai-models/register-from-provider`: route metadata, the class-level
 * platform-admin gate it inherits, its documented responses, and plain delegation to
 * `AiModelService.registerFromProvider`. `POST discovery/register` stays 410 (AC-B5) — pinned in
 * `ai-model-discovery.controller.test.ts`, which is kept unchanged.
 */
import { describe, expect, it, vi } from 'vitest';
import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { HttpStatus, RequestMethod } from '@nestjs/common';
import { RegisterFromProviderRequest, REQUIRED_PERMISSIONS_KEY } from '@arcaai/applications';
import { AiModelRegistrationController } from '../ai-model-registration.controller';

const proto = AiModelRegistrationController.prototype as unknown as Record<string, object>;

describe('AiModelRegistrationController — register-from-provider (TASK-1166)', () => {
  it('is POST admin/ai-models/register-from-provider → 201', () => {
    expect(Reflect.getMetadata(PATH_METADATA, proto.registerFromProvider)).toBe('register-from-provider');
    expect(Reflect.getMetadata(METHOD_METADATA, proto.registerFromProvider)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.registerFromProvider)).toBe(HttpStatus.CREATED);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, AiModelRegistrationController)).toEqual([{ action: 'manage', subject: 'all' }]);
  });

  it('documents its 400, 403, 404 and 409 responses', () => {
    const op = Reflect.getMetadata('swagger/apiOperation', proto.registerFromProvider) as { summary?: string; description?: string };
    expect(op?.summary).toBeTruthy();
    expect(op?.description).toContain('MODEL_ALREADY_REGISTERED');
    const responses = Reflect.getMetadata('swagger/apiResponse', proto.registerFromProvider) as Record<string, unknown>;
    for (const status of ['201', '400', '403', '404', '409']) expect(Object.keys(responses)).toContain(status);
  });

  it('binds the body as one DTO the validation pipe polices', () => {
    expect(RegisterFromProviderRequest).toBeTypeOf('function');
    const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, AiModelRegistrationController, 'registerFromProvider') as Record<string, unknown>;
    expect(Object.keys(args)).toHaveLength(1);
  });

  it('delegates verbatim to AiModelService.registerFromProvider', async () => {
    const registerFromProvider = vi.fn().mockResolvedValue({ connectionId: 'c1', models: [] });
    const controller = new AiModelRegistrationController({} as never, { registerFromProvider } as never);
    const body = { connectionId: 'c1', models: [{ wireModelId: 'llama-3' }] };
    expect(await controller.registerFromProvider(body)).toEqual({ connectionId: 'c1', models: [] });
    expect(registerFromProvider).toHaveBeenCalledWith(body);
  });
});
