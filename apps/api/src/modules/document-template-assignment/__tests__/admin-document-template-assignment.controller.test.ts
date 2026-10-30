/**
 * TASK-1102 T10 — gates and plumbing of `admin/document-template-assignments`.
 *
 * Decorators are asserted through `Reflect` (the same metadata the guards read), so the 428 / API-key /
 * service-account contract is pinned without booting the app.
 */
import { API_KEY_FORBIDDEN, SERVICE_ACCOUNT_REQUIRED_SCOPES } from '@arcaai/applications';
import { PipelinePolicyScope } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';
import { REQUIRES_IF_MATCH_KEY } from '../../../decorators/requiresIfMatch.decorator';
import { AdminDocumentTemplateAssignmentController } from '../admin-document-template-assignment.controller';

const REQUIRED_PERMISSIONS_KEY = 'required_permissions';

function make() {
  const service = {
    list: vi.fn(async () => []),
    getById: vi.fn(async () => ({ id: 'a1' })),
    create: vi.fn(async () => ({ id: 'a1' })),
    update: vi.fn(async () => ({ id: 'a1' })),
    remove: vi.fn(async () => ({ id: 'a1' })),
    resolve: vi.fn(async () => ({ slug: 's' })),
  };
  return { controller: new AdminDocumentTemplateAssignmentController(service as never), service };
}

describe('AdminDocumentTemplateAssignmentController — gates', () => {
  it('is gated by manage:DocumentTemplateAssignment at the class level', () => {
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, AdminDocumentTemplateAssignmentController)).toEqual([
      { action: 'manage', subject: 'DocumentTemplateAssignment' },
    ]);
  });

  it('forbids API keys and requires the admin document-template service scope', () => {
    expect(Reflect.getMetadata(API_KEY_FORBIDDEN, AdminDocumentTemplateAssignmentController)).toBe(true);
    expect(Reflect.getMetadata(SERVICE_ACCOUNT_REQUIRED_SCOPES, AdminDocumentTemplateAssignmentController)).toEqual([
      'svc:admin:document-template:manage',
    ]);
  });

  it('requires If-Match on PATCH and DELETE (428 on a missing header), and on nothing else', () => {
    const proto = AdminDocumentTemplateAssignmentController.prototype;
    expect(Reflect.getMetadata(REQUIRES_IF_MATCH_KEY, proto.update)).toBe(true);
    expect(Reflect.getMetadata(REQUIRES_IF_MATCH_KEY, proto.remove)).toBe(true);
    for (const handler of [proto.list, proto.resolve, proto.fetchById, proto.create]) {
      expect(Reflect.getMetadata(REQUIRES_IF_MATCH_KEY, handler)).toBeUndefined();
    }
  });

  it('declares `resolve` before `:id`, so the literal path is not swallowed by the param route', () => {
    const names = Object.getOwnPropertyNames(AdminDocumentTemplateAssignmentController.prototype);
    expect(names.indexOf('resolve')).toBeGreaterThan(-1);
    expect(names.indexOf('resolve')).toBeLessThan(names.indexOf('fetchById'));
  });
});

describe('AdminDocumentTemplateAssignmentController — plumbing', () => {
  it('passes the list filters through', async () => {
    const { controller, service } = make();
    await controller.list({ scope: PipelinePolicyScope.DEPARTMENT, visitTypeKey: 'revisit' });
    expect(service.list).toHaveBeenCalledWith({ scope: PipelinePolicyScope.DEPARTMENT, visitTypeKey: 'revisit' });
  });

  it('threads the If-Match version into update and remove', async () => {
    const { controller, service } = make();
    await controller.update('a1', { documentTemplateSlug: 'x' }, 7);
    expect(service.update).toHaveBeenCalledWith('a1', { documentTemplateSlug: 'x' }, 7);
    await controller.remove('a1', 9);
    expect(service.remove).toHaveBeenCalledWith('a1', 9);
  });

  it('forwards the resolve dry-run query untouched', async () => {
    const { controller, service } = make();
    await controller.resolve({ doctorId: 'd', departmentId: 'x', visitTypeKey: 'new-visit' });
    expect(service.resolve).toHaveBeenCalledWith({ doctorId: 'd', departmentId: 'x', visitTypeKey: 'new-visit' });
  });
});
