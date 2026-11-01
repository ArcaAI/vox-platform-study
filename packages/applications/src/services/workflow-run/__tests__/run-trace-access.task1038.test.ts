/**
 * TASK-1038 B3a deliverable 3 — who may open the ADMIN TRACE of a run (protocol-v2.md §5: the
 * console Test tab, and only the console). Every stored event, PHI included, so the audience is
 * narrower than `read:WorkflowRun`: a SUPER_ADMIN, or a TENANT_ADMIN of the working tenant —
 * never a doctor, never a machine credential.
 */
import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowRunTraceAccessService } from '../run-trace-access';

const TENANT = '10000000-0000-0000-0000-000000000001';
const OTHER = '10000000-0000-0000-0000-000000000002';

/**
 * The repository double behaves like the REAL scoped client: `UserRoleAssignment` is tenant-scoped,
 * so `findAll` only ever returns rows of the working tenant — a SYSTEM-tenant SUPER_ADMIN row is
 * invisible to it (TASK-1114 OD-14: the old double returned it, which hid the 403 every super admin
 * got on the live trace). The super-admin question is answered by the UNSCOPED read instead.
 */
function service(rows: Array<{ tenantId: string; Roles: Array<{ name: string }> }> | Error, superAdminAnywhere: boolean | Error = false) {
  const roleAssignments = {
    findAll: vi.fn(async ({ where }: { where: { tenantId?: string } }) => {
      if (rows instanceof Error) throw rows;
      return rows.filter((row) => row.tenantId === (where.tenantId ?? TENANT));
    }),
    hasEnabledSuperAdminAssignmentUnscoped: vi.fn(async () => {
      if (superAdminAnywhere instanceof Error) throw superAdminAnywhere;
      return superAdminAnywhere;
    }),
  };
  return { svc: new WorkflowRunTraceAccessService(roleAssignments as never), roleAssignments };
}

describe('WorkflowRunTraceAccessService.assertCanTrace', () => {
  it('a super admin by session roles passes without a role read', async () => {
    const { svc, roleAssignments } = service([]);
    await expect(svc.assertCanTrace({ user: { id: 'u', roles: ['SUPER_ADMIN'] }, tenantId: TENANT })).resolves.toBeUndefined();
    expect(roleAssignments.findAll).not.toHaveBeenCalled();
  });

  it('a TENANT_ADMIN of THIS tenant passes (read from the tenant-scoped assignments)', async () => {
    const { svc } = service([{ tenantId: TENANT, Roles: [{ name: 'TENANT_ADMIN' }] }]);
    await expect(svc.assertCanTrace({ user: { id: 'u' }, tenantId: TENANT })).resolves.toBeUndefined();
  });

  it('a SUPER_ADMIN assignment in the SYSTEM tenant passes on a ticket-restored session that carries no roles (unscoped read, TASK-1114 OD-14)', async () => {
    const { svc, roleAssignments } = service([{ tenantId: '00000000-0000-0000-0000-000000000000', Roles: [{ name: 'SUPER_ADMIN' }] }], true);
    await expect(svc.assertCanTrace({ user: { id: 'u' }, tenantId: TENANT })).resolves.toBeUndefined();
    expect(roleAssignments.hasEnabledSuperAdminAssignmentUnscoped).toHaveBeenCalledWith('u');
  });

  it('the TENANT_ADMIN read names the working tenant explicitly', async () => {
    const { svc, roleAssignments } = service([{ tenantId: TENANT, Roles: [{ name: 'TENANT_ADMIN' }] }]);
    await svc.assertCanTrace({ user: { id: 'u' }, tenantId: TENANT });
    expect(roleAssignments.findAll).toHaveBeenCalledWith({ where: expect.objectContaining({ userId: 'u', tenantId: TENANT }) });
  });

  it.each([
    ['a TENANT_ADMIN of another tenant', [{ tenantId: OTHER, Roles: [{ name: 'TENANT_ADMIN' }] }]],
    ['a doctor', [{ tenantId: TENANT, Roles: [{ name: 'DOCTOR' }] }]],
  ])('%s is 403', async (_label, rows) => {
    const { svc } = service(rows);
    await expect(svc.assertCanTrace({ user: { id: 'u' }, tenantId: TENANT })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a service account is 403 — the trace is the console only', async () => {
    const { svc } = service([]);
    await expect(svc.assertCanTrace({ user: null, serviceAccount: { id: 'sa' }, tenantId: TENANT })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('fails closed on an unreadable role list or no user', async () => {
    await expect(service(new Error('db down')).svc.assertCanTrace({ user: { id: 'u' }, tenantId: TENANT })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service([], new Error('db down')).svc.assertCanTrace({ user: { id: 'u' }, tenantId: TENANT })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service([]).svc.assertCanTrace({ user: null, tenantId: TENANT })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(new WorkflowRunTraceAccessService(undefined).assertCanTrace({ user: { id: 'u' }, tenantId: TENANT })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
