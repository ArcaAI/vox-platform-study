/**
 * TASK-1086 — `GET admin/agents/:slug/runs` and `GET admin/agents/:slug/runs/:runId`.
 *
 * Gated exactly like the sibling admin agent routes (admin path, manage:Agent, off the API-key
 * surface, the derived svc scope); pure delegation to `AgentRunHistoryService`, which owns the
 * tenancy (404-over-403), the mask and the reveal audit.
 */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { REQUIRED_PERMISSIONS_KEY } from '@arcaai/applications';
import { Reflector } from '@nestjs/core';
import { RequestMethod } from '@nestjs/common';
import { AgentRunHistoryController } from '../agent-run-history.controller';

function make() {
  const service = {
    list: vi.fn(async () => ({ data: [], nextCursor: null, hasMore: false, limit: 20 })),
    get: vi.fn(async (_slug: string, runId: string, reveal: boolean) => ({ runId, masked: !reveal })),
  };
  return { controller: new AgentRunHistoryController(service as never), service };
}

describe('AgentRunHistoryController — metadata', () => {
  it('mounts at admin/agents with the sibling admin gates (manage:Agent, ForbidApiKey, svc:admin:agent:manage)', () => {
    expect(Reflect.getMetadata('path', AgentRunHistoryController)).toBe('admin/agents');
    const permissions = new Reflector().getAllAndOverride(REQUIRED_PERMISSIONS_KEY, [
      AgentRunHistoryController.prototype.list,
      AgentRunHistoryController,
    ]);
    expect(permissions).toEqual([{ action: 'manage', subject: 'Agent' }]);
    const values = Reflect.getMetadataKeys(AgentRunHistoryController).map((key) => Reflect.getMetadata(key, AgentRunHistoryController));
    expect(values).toContainEqual(['svc:admin:agent:manage']);
    expect(values.filter((value) => value === true).length).toBeGreaterThanOrEqual(1);
  });

  it('declares the two GET routes', () => {
    const proto = AgentRunHistoryController.prototype;
    expect(Reflect.getMetadata('path', proto.list)).toBe(':slug/runs');
    expect(Reflect.getMetadata('method', proto.list)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata('path', proto.get)).toBe(':slug/runs/:runId');
    expect(Reflect.getMetadata('method', proto.get)).toBe(RequestMethod.GET);
  });
});

describe('AgentRunHistoryController — delegation', () => {
  it('passes the query through to the list', async () => {
    const { controller, service } = make();
    await controller.list('scribe', { status: 'FAILED', kind: 'test', limit: 10, cursor: 'c' });
    expect(service.list).toHaveBeenCalledWith('scribe', { status: 'FAILED', kind: 'test', limit: 10, cursor: 'c' });
  });

  it('masks by default and reveals only on reveal=true', async () => {
    const { controller, service } = make();
    await controller.get('scribe', 'r1', {});
    expect(service.get).toHaveBeenLastCalledWith('scribe', 'r1', false);
    await controller.get('scribe', 'r1', { reveal: true });
    expect(service.get).toHaveBeenLastCalledWith('scribe', 'r1', true);
  });
});
