/**
 * TASK-1102 AC-10 (OD-11) — the effective department at consultation open.
 *
 * requested department → must be one of the doctor's memberships (400 DEPARTMENT_NOT_ASSIGNED);
 * none requested → the doctor's default (`isPrimary`) membership; memberships but no default →
 * 400 DEPARTMENT_REQUIRED; no memberships → `{ id: null, source: 'none' }` (tenant tier).
 */
import { BadRequestException } from '@nestjs/common';
import { ResourceStatusType } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';
import { PersonalizationErrorCode } from '../../../personalization/contracts';
import { EffectiveDepartmentService } from '../effective-department.service';

const TENANT = 'tenant-1';
const DOCTOR = 'doctor-1';

function membership(departmentId: string, isPrimary = false) {
  return { id: `ud-${departmentId}`, tenantId: TENANT, userId: DOCTOR, departmentId, isPrimary, resourceStatus: ResourceStatusType.ENABLED };
}

function make(memberships: ReturnType<typeof membership>[], liveDepartments?: string[]) {
  const userDepartmentRepository = { findAll: vi.fn().mockResolvedValue(memberships) };
  const live = liveDepartments ?? memberships.map((m) => m.departmentId);
  const departmentRepository = {
    findAll: vi.fn(async (args: { where: { id: { in: string[] } } }) => args.where.id.in.filter((id) => live.includes(id)).map((id) => ({ id, tenantId: TENANT }))),
  };
  const service = new EffectiveDepartmentService(userDepartmentRepository as never, departmentRepository as never);
  return { service, userDepartmentRepository, departmentRepository };
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  const error = await promise.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(BadRequestException);
  return ((error as BadRequestException).getResponse() as { code?: string }).code;
}

describe('EffectiveDepartmentService.resolve', () => {
  it('accepts a requested department that is one of the doctor’s memberships → source request', async () => {
    const { service } = make([membership('dept-a', true), membership('dept-b')]);
    await expect(service.resolve(TENANT, DOCTOR, 'dept-b')).resolves.toEqual({ id: 'dept-b', source: 'request' });
  });

  it('refuses a requested department the doctor does not belong to → 400 DEPARTMENT_NOT_ASSIGNED', async () => {
    const { service } = make([membership('dept-a', true)]);
    expect(await codeOf(service.resolve(TENANT, DOCTOR, 'dept-x'))).toBe(PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED);
  });

  it('refuses a requested department for a doctor with no membership at all → 400 DEPARTMENT_NOT_ASSIGNED', async () => {
    const { service } = make([]);
    expect(await codeOf(service.resolve(TENANT, DOCTOR, 'dept-a'))).toBe(PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED);
  });

  it('uses the default (isPrimary) membership when none is requested → source default', async () => {
    const { service } = make([membership('dept-a'), membership('dept-b', true)]);
    await expect(service.resolve(TENANT, DOCTOR, null)).resolves.toEqual({ id: 'dept-b', source: 'default' });
  });

  it('refuses an open with memberships but no default → 400 DEPARTMENT_REQUIRED (never a silent pick)', async () => {
    const { service } = make([membership('dept-a'), membership('dept-b')]);
    expect(await codeOf(service.resolve(TENANT, DOCTOR, null))).toBe(PersonalizationErrorCode.DEPARTMENT_REQUIRED);
  });

  it('resolves no department for a doctor with no membership → tenant tier', async () => {
    const { service } = make([]);
    await expect(service.resolve(TENANT, DOCTOR, null)).resolves.toEqual({ id: null, source: 'none' });
  });

  it('reads only the doctor’s ENABLED memberships of the request tenant', async () => {
    const { service, userDepartmentRepository } = make([membership('dept-a', true)]);
    await service.resolve(TENANT, DOCTOR, null);
    expect(userDepartmentRepository.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: TENANT, userId: DOCTOR, resourceStatus: ResourceStatusType.ENABLED } }),
    );
  });

  it('ignores a membership whose department is no longer live', async () => {
    const { service } = make([membership('dept-gone', true)], []);
    await expect(service.resolve(TENANT, DOCTOR, null)).resolves.toEqual({ id: null, source: 'none' });
    expect(await codeOf(service.resolve(TENANT, DOCTOR, 'dept-gone'))).toBe(PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED);
  });
});
