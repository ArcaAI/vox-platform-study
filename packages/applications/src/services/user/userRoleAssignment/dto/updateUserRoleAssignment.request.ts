import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsOptional, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { BaseRequest } from '../../../../common';
import { RoleAssignmentScopeOverridesRequest } from './roleAssignmentScopeOverrides.request';

export class UpdateUserRoleAssignmentRequest extends BaseRequest {
  @ApiProperty({ description: 'ID of the user', required: false })
  @IsString()
  @IsOptional()
  userId?: string;

  @ApiPropertyOptional({
    description: 'TASK-1102 — scope overrides; only `departmentIds` is writable.',
    type: () => RoleAssignmentScopeOverridesRequest,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => RoleAssignmentScopeOverridesRequest)
  scopeOverrides?: RoleAssignmentScopeOverridesRequest;
}
