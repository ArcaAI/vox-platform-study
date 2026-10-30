import { BadRequestException, Injectable } from '@nestjs/common';
import { DepartmentRepository, ResourceStatusType, UserDepartmentRepository } from '@arcaai/domains';

import { EffectiveDepartment, IEffectiveDepartmentService, PersonalizationErrorCode } from '../../personalization/contracts';

/** Far above any real membership count; the read is one user's rows in one tenant. */
const MEMBERSHIP_PAGE = 500;

/**
 * TASK-1102 AC-10 (OD-11, D-W0-2 a′) — which department a consultation belongs to.
 *
 * The client controls the department at open (`departmentId`, or the context schema's department
 * marker); it must be one of the doctor's memberships. Absent, the doctor's default membership
 * (`UserDepartment.isPrimary`, at most one per user) is used. A doctor with memberships but no
 * default is refused rather than given a silent pick; one with no membership runs at tenant tier.
 *
 * Read-only: it writes nothing and emits no sys-event — the caller writes the answer into
 * `Consultation.departmentId` and stamps `departmentSource`. A membership whose department is no
 * longer live does not count, so a deleted department can never become a consultation's.
 */
@Injectable()
export class EffectiveDepartmentService extends IEffectiveDepartmentService {
  constructor(
    private readonly userDepartmentRepository: UserDepartmentRepository,
    private readonly departmentRepository: DepartmentRepository,
  ) {
    super();
  }

  async resolve(tenantId: string, doctorId: string, requested: string | null): Promise<EffectiveDepartment> {
    const memberships = await this.liveMemberships(tenantId, doctorId);

    if (requested) {
      if (!memberships.some((membership) => membership.departmentId === requested)) {
        // 400, not 404: the caller already passed the tenant-scope check for this department, so
        // its existence is not the secret — the request names a department the doctor is not in.
        throw new BadRequestException({
          message:
            '`departmentId` is not one of the doctor’s departments. Send a department the clinician belongs to, or omit it to use their default.',
          code: PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED,
        });
      }
      return { id: requested, source: 'request' };
    }

    if (memberships.length === 0) return { id: null, source: 'none' };

    const primary = memberships.find((membership) => membership.isPrimary);
    if (!primary) {
      throw new BadRequestException({
        message: 'The doctor belongs to several departments and has no default. Send `departmentId` to choose one.',
        code: PersonalizationErrorCode.DEPARTMENT_REQUIRED,
      });
    }
    return { id: primary.departmentId, source: 'default' };
  }

  private async liveMemberships(tenantId: string, doctorId: string): Promise<Array<{ departmentId: string; isPrimary: boolean }>> {
    const rows = await this.userDepartmentRepository.findAll({
      where: { tenantId, userId: doctorId, resourceStatus: ResourceStatusType.ENABLED },
      page: 1,
      limit: MEMBERSHIP_PAGE,
    });
    if (rows.length === 0) return [];

    const ids = [...new Set(rows.map((row) => row.departmentId))];
    const departments = await this.departmentRepository.findAll({
      where: { id: { in: ids }, tenantId, resourceStatus: ResourceStatusType.ENABLED },
      page: 1,
      limit: ids.length,
    });
    const live = new Set(departments.map((department) => department.id));
    return rows.filter((row) => live.has(row.departmentId));
  }
}
