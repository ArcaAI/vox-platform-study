import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { BaseRequest } from '../../../../common';
import { RoleAssignmentScopeOverridesRequest } from './roleAssignmentScopeOverrides.request';

export class CreateUserRoleAssignmentRequest extends BaseRequest {
  @ApiProperty({ description: 'ID of the user (set from URL)', required: false })
  @IsOptional()
  @IsString()
  userId?: string;

  @ApiProperty({ description: 'ID of the role to assign' })
  @IsString()
  roleId!: string;

  // TODO: migrate to standard UUID format and restore to @IsUUID()
  @ApiPropertyOptional({ description: 'Tenant ID for tenant-scoped assignment. Null = global assignment.' })
  @IsOptional()
  @IsString()
  tenantId?: string;

  @ApiPropertyOptional({
    description: 'TASK-1102 — scope overrides; only `departmentIds` is writable.',
    type: () => RoleAssignmentScopeOverridesRequest,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => RoleAssignmentScopeOverridesRequest)
  scopeOverrides?: RoleAssignmentScopeOverridesRequest;
}
