/**
 * TASK-1094 M11 (OD-1) — `POST admin/agents/:slug/archive` and `POST admin/agents/:slug/restore`:
 * state transitions on a whole lineage (200, no If-Match — a lineage has no single `_version`),
 * inheriting the class gate (`manage:Agent`, API key forbidden), delegating to the service.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { AgentAdminController } from '../agent-admin.controller';

describe('AgentAdminController — lineage archive/restore', () => {
  it('declares both routes as 200 state transitions addressed by slug', () => {
    const proto = AgentAdminController.prototype as unknown as Record<string, unknown>;
    expect(Reflect.getMetadata('path', proto.archiveLineage as object)).toBe(':slug/archive');
    expect(Reflect.getMetadata('path', proto.restoreLineage as object)).toBe(':slug/restore');
    expect(Reflect.getMetadata('__httpCode__', proto.archiveLineage as object)).toBe(200);
    expect(Reflect.getMetadata('__httpCode__', proto.restoreLineage as object)).toBe(200);
  });

  it('delegates to the service', async () => {
    const service = {
      archiveLineage: vi.fn(async (slug: string) => ({ slug, archived: true, versionCount: 2 })),
      restoreLineage: vi.fn(async (slug: string) => ({ slug, archived: false, versionCount: 2 })),
    };
    const controller = new AgentAdminController(service as never) as unknown as {
      archiveLineage(slug: string): Promise<unknown>;
      restoreLineage(slug: string): Promise<unknown>;
    };
    await expect(controller.archiveLineage('scribe')).resolves.toEqual({ slug: 'scribe', archived: true, versionCount: 2 });
    await expect(controller.restoreLineage('scribe')).resolves.toEqual({ slug: 'scribe', archived: false, versionCount: 2 });
    expect(service.archiveLineage).toHaveBeenCalledWith('scribe');
    expect(service.restoreLineage).toHaveBeenCalledWith('scribe');
  });
});
