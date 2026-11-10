/**
 * `GET admin/ai-services/hope-services` (TASK-1168 AC-12..AC-14): the guard is the class-level
 * platform gate shared with `readiness`, and the route only delegates to the assembling service.
 */
import { describe, it, expect, vi } from 'vitest';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { API_KEY_FORBIDDEN } from '@arcaai/applications';
import { AiServiceAdminController } from '../ai-service-admin.controller';

const BODY = {
  checkedAt: '2026-11-10T10:00:00.000Z',
  services: [{ id: 'stt', status: 'HEALTHY', detail: null, version: null, checkedAt: '2026-11-10T10:00:00.000Z', models: [], reachedThrough: null, queue: null }],
};

function make() {
  const hope = { get: vi.fn().mockResolvedValue(BODY) };
  return { controller: new AiServiceAdminController({} as never, {} as never, {} as never, hope as never), hope };
}

describe('hope-services route', () => {
  it('is mounted at hope-services as a GET', () => {
    const handler = (AiServiceAdminController.prototype as unknown as Record<string, unknown>).hopeServices as never;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe('hope-services');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(0);
  });

  it('is guarded exactly like readiness: class-level manage:all, API keys forbidden, no route-level override', () => {
    const proto = AiServiceAdminController.prototype as unknown as Record<string, unknown>;
    expect(Reflect.getMetadata('required_permissions', AiServiceAdminController)).toEqual([{ action: 'manage', subject: 'all' }]);
    expect(Reflect.getMetadata(API_KEY_FORBIDDEN, AiServiceAdminController)).toBe(true);
    expect(Reflect.getMetadata('required_permissions', proto.hopeServices as never)).toBe(Reflect.getMetadata('required_permissions', proto.readiness as never));
  });

  it('returns the assembled body unchanged', async () => {
    const { controller, hope } = make();
    expect(await controller.hopeServices()).toEqual(BODY);
    expect(hope.get).toHaveBeenCalledTimes(1);
  });
});
