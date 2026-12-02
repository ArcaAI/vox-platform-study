import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { ResourceStatusType } from '@arcaai/domains';

/**
 * TASK-1188 C-4 — edit a cap's amount, thresholds, or switch it off (`DISABLED`) and on. The target
 * (service, provider, connection) is the cap's identity and is not editable: delete and create instead.
 */
export class UpdateProviderSpendCapRequest {
  @ApiPropertyOptional({ description: 'The monthly cap in integer micros (SELL side).', example: 500000000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  monthlyCapMicros?: number;

  @ApiPropertyOptional({ description: 'Percent thresholds (1–100) that notify the tenant’s admins.', example: [80, 100], type: [Number] })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(5)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(100, { each: true })
  notifyAtPct?: number[];

  @ApiPropertyOptional({
    description: 'Switch the cap off (`DISABLED`) or back on (`ENABLED`). A disabled cap refuses nothing.',
    enum: ['ENABLED', 'DISABLED'],
  })
  @IsOptional()
  @IsIn([ResourceStatusType.ENABLED, ResourceStatusType.DISABLED])
  resourceStatus?: ResourceStatusType;

  @ApiProperty({
    description: 'The version read from the cap GET. The `If-Match` header overrides it when both are sent; drift is 412.',
    example: 3,
  })
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}
