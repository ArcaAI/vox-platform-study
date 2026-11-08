import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, IsUUID } from 'class-validator';

/** TASK-1166 — `PUT admin/ai-models/opt-outs`. Exactly one of `modelId` / `connectionId`. */
export class SetTenantAiOptOutRequest {
  @ApiPropertyOptional({ description: 'A built-in (SYSTEM) model id. Exactly one of `modelId` / `connectionId`.', format: 'uuid' })
  @IsOptional()
  @IsString()
  // 'loose': seeded SYSTEM rows use deterministic ids with no RFC version digit.
  @IsUUID('loose')
  modelId?: string;

  @ApiPropertyOptional({
    description:
      'A built-in (SYSTEM) SELF-HOSTED provider connection id. Every model it serves is switched off with it. Exactly one of `modelId` / `connectionId`.',
    format: 'uuid',
  })
  @IsOptional()
  @IsString()
  // 'loose': seeded SYSTEM rows use deterministic ids with no RFC version digit.
  @IsUUID('loose')
  connectionId?: string;

  @ApiProperty({ description: '`true` switches the target off for your tenant; `false` switches it back on.' })
  @IsBoolean()
  optedOut!: boolean;
}
