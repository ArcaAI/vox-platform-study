import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { SPEND_CAP_SERVICES } from '../provider-spend-cap.constants';

/** TASK-1188 C-4 — a new cap on one tenant's platform-funded spend at a provider (or one SYSTEM connection). */
export class CreateProviderSpendCapRequest {
  @ApiProperty({ description: 'The connection service the capped spend is served on.', enum: SPEND_CAP_SERVICES, example: 'llm' })
  @IsIn(SPEND_CAP_SERVICES)
  service!: string;

  @ApiProperty({ description: 'The provider id within the service (as on the connection), e.g. `azure`.', example: 'azure' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  provider!: string;

  @ApiPropertyOptional({
    description:
      'A SYSTEM (platform) connection of this (service, provider) to cap on its own. Omit (or null) to cap every platform ' +
      'connection of the provider; at most one such provider-wide cap exists per (tenant, service, provider).',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  connectionId?: string | null;

  @ApiProperty({
    description: 'The monthly cap in integer micros of the tenant’s billing currency, on the SELL side (what the tenant is charged).',
    example: 250000000,
  })
  @IsInt()
  @Min(1)
  monthlyCapMicros!: number;

  @ApiPropertyOptional({
    description: 'Percent thresholds (1–100) at which the tenant’s admins are notified, once per threshold per month. Default `[80, 100]`.',
    example: [80, 100],
    type: [Number],
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(5)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(100, { each: true })
  notifyAtPct?: number[];
}
