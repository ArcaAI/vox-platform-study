import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { SERVING_KINDS } from '@arcaai/types';
import { ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, MaxLength, Min } from 'class-validator';

/**
 * TASK-1165 (work item 4, AC-2) — `PUT|DELETE /api/v1/admin/model-residency/vllm/pools/:pool`: a
 * per-field pool form instead of the raw `vllm.pools` JSON. `pins` / `evict` stay with the
 * load / pin / unload routes; a PUT keeps them (and `inflightFactor`) as they are.
 */
export class VllmPoolUpsertRequest {
  @ApiProperty({ type: [String], enum: SERVING_KINDS, description: 'The model kinds the pool serves.', example: ['asr'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsIn(SERVING_KINDS as unknown as string[], { each: true })
  acceptedKinds!: string[];

  @ApiProperty({
    description: 'GiB of GPU memory each replica of the pool may fill with engines. Checked against every card the pool is placed on.',
    example: 6,
  })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(Number.MIN_VALUE)
  vramBudgetGiB!: number;

  @ApiProperty({ description: 'Resident engines per replica; the idle least-recently-used one is evicted beyond it.', example: 1, minimum: 1 })
  @IsInt()
  @Min(1)
  maxResidentEngines!: number;

  @ApiPropertyOptional({
    description:
      'Apply even when a card the pool is placed on cannot be measured (409 `GPU_INVENTORY_UNAVAILABLE` otherwise). Audited. Never waives `GPU_CAPACITY_EXCEEDED`.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  force?: boolean;

  @ApiPropertyOptional({ description: 'Why — recorded on the audit event.', nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string | null;
}

export class VllmPoolConfigResponse {
  @ApiProperty({ type: [String] })
  acceptedKinds!: string[];

  @ApiProperty()
  vramBudgetGiB!: number;

  @ApiProperty()
  maxResidentEngines!: number;

  @ApiProperty({ type: [String] })
  pins!: string[];

  @ApiProperty({ type: [String] })
  evict!: string[];

  @ApiPropertyOptional({ nullable: true, type: Number })
  inflightFactor!: number | null;
}

export type VllmPoolChangeOutcome = 'created' | 'updated' | 'deleted';
export type VllmCapacityCheck = 'checked' | 'not_required' | 'forced';

export class VllmPoolChangeResponse {
  @ApiProperty({ enum: ['created', 'updated', 'deleted'] })
  outcome!: VllmPoolChangeOutcome;

  @ApiProperty({ example: 'asr' })
  pool!: string;

  @ApiProperty({ type: VllmPoolConfigResponse, nullable: true, description: 'The pool after the change; null once deleted.' })
  config!: VllmPoolConfigResponse | null;

  @ApiProperty({
    enum: ['checked', 'not_required', 'forced'],
    description:
      '`not_required` = the change puts no more GiB on any card (unplaced pool, or a lower budget); `forced` = some card could not be measured and `force` was passed.',
  })
  capacity!: VllmCapacityCheck;

  @ApiProperty({ type: [Number], description: 'GPU indices measured against.' })
  checkedGpus!: number[];

  @ApiProperty({ type: [Number], description: 'GPU indices that could not be measured (only with `capacity: forced`).' })
  unavailableGpus!: number[];
}
