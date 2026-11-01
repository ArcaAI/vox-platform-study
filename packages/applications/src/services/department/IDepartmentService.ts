import { DepartmentResponse, CreateDepartmentRequest, UpdateDepartmentRequest, UpdateDepartmentPromptConfigRequest, UpdateDepartmentSummaryTriggerRequest } from './dto';
import { PaginatedQuery } from '../../common';
import { PaginatedUserResponse } from '../user/user/dto';

export abstract class IDepartmentService {
  abstract getAll(options?: { includeDisabled?: boolean }): Promise<DepartmentResponse[]>;
  abstract getById(id: string): Promise<DepartmentResponse | null>;
  abstract getByCode(code: string): Promise<DepartmentResponse | null>;
  abstract getRootDepartments(): Promise<DepartmentResponse[]>;
  abstract getChildren(parentId: string): Promise<DepartmentResponse[]>;
  // Reverse listing of a department's users.
  abstract getDepartmentUsers(departmentId: string, query: PaginatedQuery): Promise<PaginatedUserResponse>;
  abstract create(dto: CreateDepartmentRequest): Promise<DepartmentResponse>;
  abstract update(id: string, dto: UpdateDepartmentRequest): Promise<DepartmentResponse>;
  abstract updatePromptConfig(id: string, dto: UpdateDepartmentPromptConfigRequest): Promise<DepartmentResponse>;
  /**
   * TASK-1101 (AC-12) — narrow writer: sets ONLY `Department.summaryTrigger` (null clears), OCC on
   * `dto.expectedVersion`. Tenant-scoped (foreign row -> 404), then `IDepartmentAdminGuard.assertMayManageDepartment`
   * (department-limited caller outside its departments -> 403 DEPARTMENT_ADMIN_SCOPE). The route's gate
   * (`AuthorizeAny`) is the caller's job.
   */
  abstract updateSummaryTrigger(id: string, dto: UpdateDepartmentSummaryTriggerRequest): Promise<DepartmentResponse>;
  abstract deleteById(id: string): Promise<DepartmentResponse>;
}
