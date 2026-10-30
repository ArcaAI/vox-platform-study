import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsOptional, IsString } from 'class-validator';

/**
 * TASK-1102 (D-W0-1 c) — the writable part of `UserRoleAssignment.scopeOverrides`.
 *
 * Only `departmentIds` is accepted: the departments a `DEPARTMENT_ADMIN` assignment administers.
 * Each id is checked against the assignment tenant's live departments on write (400 otherwise).
 * The other `scopeOverrides` keys (`additionalRules`, `excludedPolicies`) stay unwritable here —
 * arbitrary CASL rules would let any assigner widen a grant past its role.
 */
export class RoleAssignmentScopeOverridesRequest {
  @ApiPropertyOptional({
    description: 'Departments of this tenant the assignment administers (DEPARTMENT_ADMIN). An empty list removes them all.',
    type: [String],
    example: ['01960000-0000-7000-8000-000000000001'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  departmentIds?: string[];
}
