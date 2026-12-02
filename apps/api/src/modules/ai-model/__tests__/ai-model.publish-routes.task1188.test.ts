/**
 * TASK-1188 C-3 — `PATCH admin/ai-models/connections/:connectionId/availability`: publish a SYSTEM
 * connection to a list of tenants, on the platform plane (`manage:all` + the service's imperative
 * tenant-less platform-admin gate), If-Match, `dryRun`.
 */
import { describe, expect, it, vi } from 'vitest';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { REQUIRED_PERMISSIONS_KEY } from '@arcaai/applications';
import { AiModelAdminController } from '../ai-model-admin.controller';
import { REQUIRES_IF_MATCH_KEY } from '../../../decorators/requiresIfMatch.decorator';

const admin = AiModelAdminController.prototype as unknown as Record<string, object>;
const statuses = (fn: object) => Object.keys((Reflect.getMetadata('swagger/apiResponse', fn) as Record<string, unknown>) ?? {});

describe('TASK-1188 PATCH admin/ai-models/connections/:connectionId/availability', () => {
  it('is a PATCH on the platform plane with If-Match', () => {
    expect(Reflect.getMetadata(PATH_METADATA, admin.setConnectionAvailability)).toBe('connections/:connectionId/availability');
    expect(Reflect.getMetadata(METHOD_METADATA, admin.setConnectionAvailability)).toBe(RequestMethod.PATCH);
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, AiModelAdminController)).toEqual([{ action: 'manage', subject: 'all' }]);
    expect(Reflect.getMetadata(REQUIRES_IF_MATCH_KEY, admin.setConnectionAvailability)).toBe(true);
    for (const s of ['200', '400', '403', '404', '412', '428']) expect(statuses(admin.setConnectionAvailability)).toContain(s);
  });

  it('delegates to ModelAvailabilityAdminService with the If-Match version', async () => {
    const setConnectionAvailability = vi.fn().mockResolvedValue({ applied: false });
    const controller = new AiModelAdminController({} as never, {} as never, {} as never, {} as never, { setConnectionAvailability } as never);
    await controller.setConnectionAvailability('c-1', { limitedToTenants: ['t'], dryRun: true }, 7);
    expect(setConnectionAvailability).toHaveBeenCalledWith('c-1', { limitedToTenants: ['t'], dryRun: true }, 7);
  });
});
