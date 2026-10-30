/**
 * TASK-1102 AC-11/AC-13 — `PATCH admin/workflow-assignments/:id/default` swaps a set's default.
 * The service owns the swap (one transaction); the route owns the If-Match contract (428/412).
 */
import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import { REQUIRES_IF_MATCH_KEY } from '../../../decorators/requiresIfMatch.decorator';
import { WorkflowAssignmentController } from '../workflow-assignment.controller';

function makeController() {
  const service = {
    listForPalette: vi.fn(async () => []),
    getById: vi.fn(async () => ({ id: 'a1' })),
    upsert: vi.fn(async () => ({ id: 'a1' })),
    remove: vi.fn(async () => ({ id: 'a1' })),
    setDefault: vi.fn(async () => ({ id: 'a1', isDefault: true })),
    resolve: vi.fn(),
  };
  return { controller: new WorkflowAssignmentController(service as never), service };
}

describe('WorkflowAssignmentController.setDefault', () => {
  it('threads the id, the If-Match version and the reason into the service', async () => {
    const { controller, service } = makeController();
    await expect(controller.setDefault('a1', 4, 'pre-op is the norm')).resolves.toEqual({ id: 'a1', isDefault: true });
    expect(service.setDefault).toHaveBeenCalledWith('a1', 4, 'pre-op is the norm');
  });

  it('is mounted as PATCH :id/default', () => {
    const handler = WorkflowAssignmentController.prototype.setDefault;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(':id/default');
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.PATCH);
  });

  it('carries @RequiresIfMatch() (428 on a missing header)', () => {
    expect(Reflect.getMetadata(REQUIRES_IF_MATCH_KEY, WorkflowAssignmentController.prototype.setDefault)).toBe(true);
  });
});
