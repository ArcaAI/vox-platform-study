import 'reflect-metadata';
import { BadRequestException, RequestMethod, SetMetadata, ValidationPipe } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { API_KEY_FORBIDDEN, ModelResidencyCapacityQuery, REQUIRED_PERMISSIONS_KEY, SERVICE_ACCOUNT_REQUIRED_SCOPES } from '@arcaai/applications';
import { ModelResidencyOverviewController } from '../model-residency-overview.controller';

// Same shim as the sibling controller tests: an unregistered scope is recorded as plain metadata so the file can import.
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

/** TASK-1178 C-1 / C-2 — `GET admin/model-residency/capacity` and `GET admin/model-residency/services` (AC-12 gate). */

const API_RESPONSE_METADATA = 'swagger/apiResponse';
const API_TAGS_METADATA = 'swagger/apiUseTags';
const PIPE = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true });
const proto = ModelResidencyOverviewController.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;

describe('ModelResidencyOverviewController (TASK-1178)', () => {
  it.each([
    ['capacity', 'capacity'],
    ['services', 'services'],
  ])('mounts GET admin/model-residency/%s', (method, path) => {
    expect(Reflect.getMetadata(PATH_METADATA, ModelResidencyOverviewController)).toBe('admin/model-residency');
    expect(Reflect.getMetadata(METHOD_METADATA, proto[method])).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, proto[method])).toBe(path);
  });

  it.each(['capacity', 'services'])('%s is admin-plane only like its siblings: @ForbidApiKey, manage:ModelResidencyPolicy, the one residency svc scope', (method) => {
    const reflector = new Reflector();
    const targets = [proto[method], ModelResidencyOverviewController];
    expect(reflector.getAllAndOverride(API_KEY_FORBIDDEN, targets)).toBe(true);
    expect(reflector.getAllAndOverride(REQUIRED_PERMISSIONS_KEY, targets)).toEqual([{ action: 'manage', subject: 'ModelResidencyPolicy' }]);
    expect(reflector.getAllAndOverride<string[]>(SERVICE_ACCOUNT_REQUIRED_SCOPES, targets)).toEqual(['svc:admin:model-residency:manage']);
  });

  it.each(['capacity', 'services'])('%s is documented: the residency tag, 200 and 403', (method) => {
    expect(Reflect.getMetadata(API_TAGS_METADATA, ModelResidencyOverviewController)).toEqual(['admin-model-residency']);
    expect(Object.keys(Reflect.getMetadata(API_RESPONSE_METADATA, proto[method]))).toEqual(expect.arrayContaining(['200', '403']));
  });

  it('hands the window to the capacity service (1h by default) and the services read through untouched', async () => {
    const capacityBody = { window: '6h' };
    const servicesBody = { observedAt: 'x', data: [] };
    const capacity = { getCapacity: vi.fn().mockResolvedValue(capacityBody) };
    const services = { getOverview: vi.fn().mockResolvedValue(servicesBody) };
    const controller = new ModelResidencyOverviewController(capacity as never, services as never);
    await expect(controller.capacity({ window: '6h' })).resolves.toBe(capacityBody);
    expect(capacity.getCapacity).toHaveBeenCalledWith('6h');
    await controller.capacity({});
    expect(capacity.getCapacity).toHaveBeenLastCalledWith('1h');
    await expect(controller.services()).resolves.toBe(servicesBody);
  });

  describe('capacity query — the global pipe', () => {
    const validate = (query: unknown) => PIPE.transform(query, { type: 'query', metatype: ModelResidencyCapacityQuery as never });

    it.each(['1h', '6h', '24h'])('accepts window=%s', async (window) => {
      await expect(validate({ window })).resolves.toMatchObject({ window });
    });

    it('rejects an unknown window and an undeclared key', async () => {
      await expect(validate({ window: '7d' })).rejects.toBeInstanceOf(BadRequestException);
      await expect(validate({ step: '60' })).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
