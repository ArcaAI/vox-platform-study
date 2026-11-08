import { ApiProperty } from '@nestjs/swagger';

/** TASK-1166 — one tenant switch-off row. `id` is null for a target that was never switched off. */
export class TenantAiOptOutResponse {
  @ApiProperty({ nullable: true, description: 'The row id; null when the target was never switched off (nothing was written).' }) id!: string | null;
  @ApiProperty() tenantId!: string;
  @ApiProperty({ nullable: true, description: 'The built-in model switched off, when the target is a model.' }) modelId!: string | null;
  @ApiProperty({ nullable: true, description: 'The built-in self-hosted provider connection switched off, when the target is a provider.' })
  connectionId!: string | null;
  @ApiProperty({ description: 'Whether the target is currently switched off for this tenant.' }) optedOut!: boolean;
  @ApiProperty({ nullable: true, description: 'ISO time of the last change.' }) updatedAt!: string | null;
}
