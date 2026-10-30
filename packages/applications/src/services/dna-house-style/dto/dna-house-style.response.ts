import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PipelinePolicyScope } from '@arcaai/domains';

/** TASK-1102 — a house style's METADATA. The text and rules are never part of it. */
export class DnaHouseStyleResponse {
  @ApiProperty() id!: string;
  @ApiProperty() tenantId!: string;
  @ApiProperty({ enum: [PipelinePolicyScope.DEPARTMENT, PipelinePolicyScope.TENANT] }) scope!: PipelinePolicyScope;
  @ApiPropertyOptional({ nullable: true }) departmentId!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'The one active profile of its owner (department or tenant).' }) isActive!: boolean;
  @ApiProperty({ description: 'Whether style text is stored (the text itself is not returned).' }) hasStyleText!: boolean;
  @ApiProperty({ description: 'Whether redaction rules are stored (the rules themselves are not returned).' }) hasRedactionRules!: boolean;
  /** `_version` — echo back via `If-Match: "<version>"`. */
  @ApiProperty() version!: number;
  @ApiProperty({ description: 'ISO timestamp' }) createdAt!: string;
  @ApiProperty({ description: 'ISO timestamp' }) updatedAt!: string;
  @ApiPropertyOptional({ nullable: true }) createdBy!: string | null;
  @ApiPropertyOptional({ nullable: true }) updatedBy!: string | null;
}

/** `GET …/house-styles/:id?include=content` only. Decrypted content for the authoring screen. */
export class DnaHouseStyleContentResponse extends DnaHouseStyleResponse {
  @ApiPropertyOptional({ nullable: true }) styleText!: string | null;
  @ApiPropertyOptional({ nullable: true, description: '{ rules: [...] }' }) redactionRules!: Record<string, unknown> | null;
}
