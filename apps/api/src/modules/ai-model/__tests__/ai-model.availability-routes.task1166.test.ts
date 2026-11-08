/**
 * TASK-1166 — the W2 routes on the two ai-model controllers:
 *  - `PATCH admin/ai-models/:id/availability` on the platform plane (`manage:all`, If-Match);
 *  - `GET` / `PUT admin/ai-models/opt-outs` on the tenant-reachable catalogue controller, with
 *    METHOD-level permissions (the class carries none), never reachable by an API key.
 */
import { describe, expect, it, vi } from 'vitest';
import { METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { REQUIRED_PERMISSIONS_KEY } from '@arcaai/applications';
import { AiModelAdminController } from '../ai-model-admin.controller';
import { AiModelCatalogueController } from '../ai-model-catalogue.controller';
import { REQUIRES_IF_MATCH_KEY } from '../../../decorators/requiresIfMatch.decorator';
import { NO_OPTIMISTIC_CONCURRENCY_KEY } from '../../../decorators/noOptimisticConcurrency.decorator';

const admin = AiModelAdminController.prototype as unknown as Record<string, object>;
const catalogue = AiModelCatalogueController.prototype as unknown as Record<string, object>;
const statuses = (fn: object) => Object.keys((Reflect.getMetadata('swagger/apiResponse', fn) as Record<string, unknown>) ?? {});

describe('TASK-1166 PATCH admin/ai-models/:id/availability', () => {
  it('is a PATCH on the platform plane with If-Match', () => {
    expect(Reflect.getMetadata(PATH_METADATA, admin.setAvailability)).toBe(':id/availability');
    expect(Reflect.getMetadata(METHOD_METADATA, admin.setAvailability)).toBe(RequestMethod.PATCH);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, AiModelAdminController)).toEqual([{ action: 'manage', subject: 'all' }]);
    expect(Reflect.getMetadata(REQUIRES_IF_MATCH_KEY, admin.setAvailability)).toBe(true);
    for (const s of ['200', '400', '403', '404', '412', '428']) expect(statuses(admin.setAvailability)).toContain(s);
  });

  it('delegates to ModelAvailabilityAdminService with the If-Match version', async () => {
    const setAvailability = vi.fn().mockResolvedValue({ applied: false });
    const controller = new AiModelAdminController({} as never, {} as never, {} as never, {} as never, { setAvailability } as never);
    await controller.setAvailability('m-1', { limitedToPlans: ['PRO'] as never, dryRun: true }, 7);
    expect(setAvailability).toHaveBeenCalledWith('m-1', { limitedToPlans: ['PRO'], dryRun: true }, 7);
  });
});

describe('TASK-1166 GET / PUT admin/ai-models/opt-outs', () => {
  it('GET opt-outs: read:AiModel at the method', () => {
    expect(Reflect.getMetadata(PATH_METADATA, catalogue.listOptOuts)).toBe('opt-outs');
    expect(Reflect.getMetadata(METHOD_METADATA, catalogue.listOptOuts)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, catalogue.listOptOuts)).toEqual([{ action: 'read', subject: 'AiModel' }]);
  });

  it('PUT opt-outs: manage:GlobalSetting at the method (the provider-connection write ability), no If-Match', () => {
    expect(Reflect.getMetadata(PATH_METADATA, catalogue.setOptOut)).toBe('opt-outs');
    expect(Reflect.getMetadata(METHOD_METADATA, catalogue.setOptOut)).toBe(RequestMethod.PUT);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, catalogue.setOptOut)).toEqual([{ action: 'manage', subject: 'GlobalSetting' }]);
    expect(Reflect.getMetadata(NO_OPTIMISTIC_CONCURRENCY_KEY, catalogue.setOptOut)).toBeTruthy();
    for (const s of ['200', '400', '403', '404']) expect(statuses(catalogue.setOptOut)).toContain(s);
    const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, AiModelCatalogueController, 'setOptOut') as Record<string, unknown>;
    expect(Object.keys(args)).toHaveLength(1);
  });

  it('the class still carries no permission of its own (the boundary stays per method)', () => {
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, AiModelCatalogueController)).toBeUndefined();
  });

  it('delegates to the tenant opt-out service', async () => {
    const optOuts = { list: vi.fn().mockResolvedValue([]), set: vi.fn().mockResolvedValue({ optedOut: true }) };
    const controller = new AiModelCatalogueController({} as never, {} as never, optOuts as never);
    await controller.listOptOuts();
    await controller.setOptOut({ modelId: 'm', optedOut: true });
    expect(optOuts.set).toHaveBeenCalledWith({ modelId: 'm', optedOut: true });
  });
});
