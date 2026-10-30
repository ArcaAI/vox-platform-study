/**
 * TASK-1102 (AC-13) — `admin/dna-writing-styles/house-styles`: the admin CRUD + activate surface
 * over department and tenant house styles. The service owns tenancy and the department-admin
 * narrowing; this pins the route contract (gate, If-Match, metadata-only reads).
 */
import 'reflect-metadata';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { RequestMethod } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { API_KEY_FORBIDDEN, REQUIRED_PERMISSIONS_KEY, SERVICE_ACCOUNT_REQUIRED_SCOPES } from '@arcaai/applications';

import { REQUIRES_IF_MATCH_KEY } from '../../../decorators';
import { DnaHouseStyleController } from '../house-style.controller';
import { DnaWritingStyleModule } from '../dna-writing-style.module';
import { DnaWritingStyleAdminController } from '../dna-writing-style-admin.controller';

const service = {
  list: vi.fn(async () => []),
  getById: vi.fn(async () => ({ id: 'hs-1' })),
  create: vi.fn(async () => ({ id: 'hs-1' })),
  update: vi.fn(async () => ({ id: 'hs-1' })),
  remove: vi.fn(async () => ({ id: 'hs-1' })),
  activate: vi.fn(async () => ({ id: 'hs-1' })),
};

const controller = () => new DnaHouseStyleController(service as never);
const proto = DnaHouseStyleController.prototype as unknown as Record<string, object>;
const handlers = ['list', 'getById', 'create', 'update', 'remove', 'activate'] as const;

beforeEach(() => vi.clearAllMocks());

describe('route surface', () => {
  it('is mounted at admin/dna-writing-styles/house-styles', () => {
    expect(Reflect.getMetadata('path', DnaHouseStyleController)).toBe('admin/dna-writing-styles/house-styles');
  });

  it('is manage:DnaWritingStyleReport, API keys forbidden, the admin DNA svc scope', () => {
    const reflector = new Reflector();
    expect(reflector.get(API_KEY_FORBIDDEN, DnaHouseStyleController)).toBe(true);
    expect(reflector.get(SERVICE_ACCOUNT_REQUIRED_SCOPES, DnaHouseStyleController)).toEqual(['svc:admin:dna-writing-style:manage']);
    for (const handler of handlers) {
      const permissions = reflector.getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [proto[handler] as () => void, DnaHouseStyleController]);
      expect(permissions).toEqual([{ action: 'manage', subject: 'DnaWritingStyleReport' }]);
    }
  });

  it('every write requires If-Match', () => {
    for (const handler of ['update', 'remove', 'activate'] as const) {
      expect(Reflect.getMetadata(REQUIRES_IF_MATCH_KEY, proto[handler])).toBe(true);
    }
  });

  it('methods and paths', () => {
    const route = (handler: (typeof handlers)[number]) => [
      Reflect.getMetadata('method', proto[handler]),
      Reflect.getMetadata('path', proto[handler]),
    ];
    expect(route('list')).toEqual([RequestMethod.GET, '/']);
    expect(route('getById')).toEqual([RequestMethod.GET, ':id']);
    expect(route('create')).toEqual([RequestMethod.POST, '/']);
    expect(route('update')).toEqual([RequestMethod.PATCH, ':id']);
    expect(route('remove')).toEqual([RequestMethod.DELETE, ':id']);
    expect(route('activate')).toEqual([RequestMethod.POST, ':id/activate']);
  });

  it('is registered BEFORE the admin controller, so the literal segment wins over `:reportId`', () => {
    const controllers = Reflect.getMetadata('controllers', DnaWritingStyleModule) as unknown[];
    expect(controllers).toContain(DnaHouseStyleController);
    expect(controllers.indexOf(DnaHouseStyleController)).toBeLessThan(controllers.indexOf(DnaWritingStyleAdminController));
  });
});

describe('delegation', () => {
  it('GET :id is metadata only unless include=content', async () => {
    await controller().getById('hs-1');
    expect(service.getById).toHaveBeenLastCalledWith('hs-1', { includeContent: false });

    await controller().getById('hs-1', 'content');
    expect(service.getById).toHaveBeenLastCalledWith('hs-1', { includeContent: true });

    await controller().getById('hs-1', 'something-else');
    expect(service.getById).toHaveBeenLastCalledWith('hs-1', { includeContent: false });
  });

  it('PATCH passes the If-Match version (header wins over the body)', async () => {
    await controller().update('hs-1', { name: 'x', expectedVersion: 1 }, 4);
    expect(service.update).toHaveBeenCalledWith('hs-1', { name: 'x', expectedVersion: 1 }, 4);
  });

  it('DELETE and activate pass the If-Match version', async () => {
    await controller().remove('hs-1', 5);
    expect(service.remove).toHaveBeenCalledWith('hs-1', 5);

    await controller().activate('hs-1', 6);
    expect(service.activate).toHaveBeenCalledWith('hs-1', 6);
  });

  it('POST creates', async () => {
    const body = { scope: 'TENANT', name: 'Hospital' };
    await controller().create(body as never);
    expect(service.create).toHaveBeenCalledWith(body);
  });
});
