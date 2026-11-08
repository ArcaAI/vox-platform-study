import { ApiProperty } from '@nestjs/swagger';
import { VllmCardPoolResponse } from './vllm-residency.dto';

/**
 * TASK-1165 AC-2 — the body of a 409 `GPU_CAPACITY_EXCEEDED` (`cards[]`), documented for the
 * console: the card and every number of the sum that failed.
 */
export class VllmGpuCapacityOverrunResponse {
  @ApiProperty({ description: 'Physical GPU index.' })
  gpu!: number;

  @ApiProperty({ nullable: true, type: String })
  uuid!: string | null;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  totalGiB!: number;

  @ApiProperty({ description: 'Σ budget × replicas of the pools placed on the card.' })
  poolsGiB!: number;

  @ApiProperty({ type: [VllmCardPoolResponse] })
  pools!: VllmCardPoolResponse[];

  @ApiProperty({ description: 'Observed 24 h peak of non-vLLM workloads on the card.' })
  otherWorkloadsPeakGiB!: number;

  @ApiProperty()
  headroomGiB!: number;

  @ApiProperty()
  requiredGiB!: number;

  @ApiProperty()
  overByGiB!: number;
}
