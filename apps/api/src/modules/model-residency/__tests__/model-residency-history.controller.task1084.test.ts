import 'reflect-metadata';
import { BadRequestException, RequestMethod, SetMetadata, ValidationPipe } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { API_KEY_FORBIDDEN, ModelResidencyHistoryQuery, REQUIRED_PERMISSIONS_KEY, SERVICE_ACCOUNT_REQUIRED_SCOPES } from '@arcaai/applications';
import { API_TAGS } from '../../../openapi/tags';
import { ModelResidencyHistoryController } from '../model-residency-history.controller';

// Same shim as the sibling controller test: an unregistered scope is recorded as plain metadata so the file can import.
vi.mock('@arcaai/applications', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@arcaai/applications')>();
  return {
    ...actual,
    RequiredSvcScopes: (...scopes: string[]) =>
      scopes.every((scope) => actual.isValidServiceAccountScope(scope))
        ? actual.RequiredSvcScopes(...scopes)
        : SetMetadata(actual.SERVICE_ACCOUNT_REQUIRED_SCOPES, scopes),
  };
});

/** TASK-1084 — `GET /api/v1/admin/model-residency/history`. The real gate (platform admin, tenant-less) is imperative in the service. */

const API_RESPONSE_METADATA = 'swagger/apiResponse';
const API_OPERATION_METADATA = 'swagger/apiOperation';
const API_TAGS_METADATA = 'swagger/apiUseTags';
const PIPE = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true });
const proto = ModelResidencyHistoryController.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;

describe('ModelResidencyHistoryController (TASK-1084)', () => {
  it('mounts GET admin/model-residency/history', () => {
    expect(Reflect.getMetadata(PATH_METADATA, ModelResidencyHistoryController)).toBe('admin/model-residency');
    expect(Reflect.getMetadata(METHOD_METADATA, proto.history)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, proto.history)).toBe('history');
  });

  it('is admin-plane only like its siblings: @ForbidApiKey, manage:ModelResidencyPolicy, the one residency svc scope', () => {
    const reflector = new Reflector();
    expect(reflector.getAllAndOverride(API_KEY_FORBIDDEN, [proto.history, ModelResidencyHistoryController])).toBe(true);
    expect(reflector.getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [proto.history, ModelResidencyHistoryController])).toEqual([
      { action: 'manage', subject: 'ModelResidencyPolicy' },
    ]);
    expect(reflector.getAllAndOverride<string[]>(SERVICE_ACCOUNT_REQUIRED_SCOPES, [proto.history, ModelResidencyHistoryController])).toEqual([
      'svc:admin:model-residency:manage',
    ]);
  });

  it('is documented: the residency tag, a summary, 200 and a 403, and states it is read-only', () => {
    expect(Reflect.getMetadata(API_TAGS_METADATA, ModelResidencyHistoryController)).toEqual(['admin-model-residency']);
    expect(API_TAGS.map((t) => t.name)).toContain('admin-model-residency');
    const operation = Reflect.getMetadata(API_OPERATION_METADATA, proto.history) as { summary?: string; description?: string };
    expect(operation.summary).toBeTruthy();
    expect(operation.description).toMatch(/read-only/i);
    expect(Object.keys(Reflect.getMetadata(API_RESPONSE_METADATA, proto.history))).toEqual(expect.arrayContaining(['200', '403']));
  });

  it('hands the validated query to the service and returns its page untouched', async () => {
    const page = { data: [], nextCursor: null, hasMore: false, limit: 10 };
    const service = { history: vi.fn().mockResolvedValue(page) };
    const controller = new ModelResidencyHistoryController(service as never);
    const query = { modelKey: 'gemma-4-e2b-it-qat', service: 'lm-studio' as const, limit: 25 };
    await expect(controller.history(query)).resolves.toBe(page);
    expect(service.history).toHaveBeenCalledWith(query);
  });

  describe('query — the global pipe', () => {
    const validate = (query: unknown) => PIPE.transform(query, { type: 'query', metatype: ModelResidencyHistoryQuery as never });

    it('accepts every declared key and coerces limit from the query string', async () => {
      const out = (await validate({
        modelKey: 'k',
        service: 'stt',
        from: '2026-10-01T00:00:00Z',
        to: '2026-10-21T00:00:00Z',
        cursor: 'abc',
        limit: '25',
      })) as ModelResidencyHistoryQuery;
      expect(out).toBeInstanceOf(ModelResidencyHistoryQuery);
      expect(out.limit).toBe(25);
    });

    it('accepts a vLLM pool filter (service vllm + device) — TASK-1178 w3', async () => {
      const out = (await validate({ service: 'vllm', device: 'asr' })) as ModelResidencyHistoryQuery;
      expect([out.service, out.device]).toEqual(['vllm', 'asr']);
    });

    for (const [what, query] of [
      ['an undeclared key', { modelKey: 'k', foo: 1 }],
      // TASK-1178 w3: the filter takes every service a history entry can name (vllm, ollama, stt-worker too); harness names none.
      ['a service with no residency trail', { service: 'harness' }],
      ['an empty device', { service: 'vllm', device: '' }],
      ['a device over 64 characters', { service: 'vllm', device: 'x'.repeat(65) }],
      ['a malformed from', { from: 'yesterday' }],
      ['a limit above 100', { limit: '500' }],
      ['an empty modelKey', { modelKey: '' }],
    ] as const) {
      it(`refuses ${what} with 400`, async () => {
        await expect(validate(query)).rejects.toBeInstanceOf(BadRequestException);
      });
    }
  });
});
