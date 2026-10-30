import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength, Min } from 'class-validator';

/** TASK-1102 — edit a house style's name or content. `null` clears a payload. Owner and scope are fixed. */
export class UpdateDnaHouseStyleRequest {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({ nullable: true, description: 'New style text; `null` clears it. Encrypted at rest.' })
  @IsOptional()
  @IsString()
  styleText?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'New redaction rule set ({ rules: [...] }); `null` clears it. Validated; encrypted at rest.' })
  @IsOptional()
  @IsObject()
  redactionRules?: Record<string, unknown> | null;

  @ApiPropertyOptional({ description: 'Row version from the prior read. The `If-Match` header wins when both are sent.', example: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}
