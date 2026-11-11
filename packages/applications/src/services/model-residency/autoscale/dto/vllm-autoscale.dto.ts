import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsNumber, IsString, Matches, MaxLength } from 'class-validator';
import type {
  VllmAutoscaleAction,
  VllmAutoscaleMode,
  VllmAutoscalePolicy,
  VllmAutoscaleRecommendation,
  VllmAutoscaleSignal,
  VllmAutoscaleSignalName,
  VllmAutoscaleView,
} from '../IVllmAutoscaleService';

const MODES: VllmAutoscaleMode[] = ['manual', 'autoscale'];
const SIGNALS: VllmAutoscaleSignalName[] = ['final_text_p95', 'rps_per_replica', 'queue_depth'];
const ACTIONS: VllmAutoscaleAction[] = ['scale_up', 'scale_down', 'none'];
const RANGES = 'Ranges, enums and min <= max are checked by the service and refused 400 `AUTOSCALE_POLICY_INVALID` with the offending `field`.';

/**
 * TASK-1178 C-4 — `PUT /api/v1/admin/model-residency/vllm/pools/:pool/autoscale` body
 * (tests/contracts/vllm-autoscale.fixture.json `put.body`): the policy fields plus a non-empty `reason`.
 * The pipe checks presence and types only; value rules answer the coded 400 from the service.
 */
export class VllmAutoscalePolicyRequest {
  @ApiProperty({
    enum: MODES,
    example: 'autoscale',
    description: `\`manual\`: replicas are changed by hand; \`autoscale\`: the policy drives the recommendation. ${RANGES}`,
  })
  @IsString()
  mode!: VllmAutoscaleMode;

  @ApiProperty({ example: 1, minimum: 0, maximum: 16, description: 'Fewest replicas the recommendation asks for.' })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  minReplicas!: number;

  @ApiProperty({ example: 3, minimum: 0, maximum: 16, description: 'Most replicas the recommendation asks for; at least `minReplicas`.' })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  maxReplicas!: number;

  @ApiProperty({
    enum: SIGNALS,
    example: 'final_text_p95',
    description: 'What the recommendation follows: final-text p95 (s), requests per replica (req/s) or engine queue depth (requests).',
  })
  @IsString()
  signal!: VllmAutoscaleSignalName;

  @ApiProperty({ example: 1.0, exclusiveMinimum: true, minimum: 0, description: 'The signal value to hold, in the signal`s unit; greater than 0.' })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  target!: number;

  @ApiProperty({
    example: 120,
    minimum: 30,
    maximum: 3600,
    description: 'Seconds the signal must stay above target before the recommendation is to scale up.',
  })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  scaleUpAfterSeconds!: number;

  @ApiProperty({
    example: 900,
    minimum: 30,
    maximum: 3600,
    description: 'Seconds the signal must stay below target before the recommendation is to scale down.',
  })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  scaleDownAfterSeconds!: number;

  @ApiProperty({ example: 'Clinic peak pushes final-text p95 over 1 s', maxLength: 500, description: 'Why — required, recorded on the audit event.' })
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, { message: 'reason must not be blank' })
  @MaxLength(500)
  reason!: string;
}

export class VllmAutoscalePolicyResponse implements VllmAutoscalePolicy {
  @ApiProperty({ enum: MODES }) mode!: VllmAutoscaleMode;
  @ApiProperty({ example: 1 }) minReplicas!: number;
  @ApiProperty({ example: 3 }) maxReplicas!: number;
  @ApiProperty({ enum: SIGNALS }) signal!: VllmAutoscaleSignalName;
  @ApiProperty({ example: 1.0 }) target!: number;
  @ApiProperty({ example: 120 }) scaleUpAfterSeconds!: number;
  @ApiProperty({ example: 900 }) scaleDownAfterSeconds!: number;
}

export class VllmAutoscaleSignalResponse implements VllmAutoscaleSignal {
  @ApiProperty({ enum: SIGNALS }) name!: VllmAutoscaleSignalName;

  @ApiProperty({ type: Number, nullable: true, example: 1.44, description: 'The latest value; `null` when Prometheus has no series for the pool.' })
  value!: number | null;

  @ApiProperty({ enum: ['s', 'req/s', 'requests'], example: 's' }) unit!: string;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 720,
    description: 'How long the signal has been above target (0 when it is not); `null` without a series.',
  })
  aboveTargetSeconds!: number | null;
}

export class VllmAutoscaleCardHintResponse {
  @ApiProperty({ example: 2, description: 'DCGM GPU index.' }) index!: number;
  @ApiProperty({ example: 39834, description: 'The card`s total minus used memory, MiB.' }) freeMiB!: number;
}

export class VllmAutoscaleRecommendationResponse implements VllmAutoscaleRecommendation {
  @ApiProperty({ enum: ACTIONS }) action!: VllmAutoscaleAction;

  @ApiProperty({ example: 3, description: 'The replica count the recommendation asks for, within [min, max] and `fitReplicas`.' })
  replicas!: number;

  @ApiProperty({ example: 3, description: 'Running replicas plus the extra copies that fit under the headroom line of some card now.' })
  fitReplicas!: number;

  @ApiProperty({
    type: VllmAutoscaleCardHintResponse,
    nullable: true,
    description: 'The card with the most free memory that fits one more copy; only on `scale_up`.',
  })
  cardHint!: VllmAutoscaleCardHintResponse | null;

  @ApiProperty({ example: 'Final-text p95 has been 1.44 s, above the 1.0 s target, for 12 min. 3 replicas fit now: the 2 running plus 1 on GPU 2.' })
  reason!: string;
}

/** C-4 response of `GET|PUT …/vllm/pools/:pool/autoscale`. Nothing scales on its own (OD-3). */
export class VllmAutoscaleViewResponse implements VllmAutoscaleView {
  @ApiProperty({ example: 'asr' }) pool!: string;

  @ApiProperty({ type: VllmAutoscalePolicyResponse, nullable: true, description: '`null` when no policy is saved for the pool.' })
  policy!: VllmAutoscalePolicyResponse | null;

  @ApiProperty({ enum: [false], description: 'Always false: the policy only drives a recommendation.' })
  enforced!: false;

  @ApiProperty({ enum: [false], description: 'Always false: no autoscaler is installed.' })
  scalerInstalled!: false;

  @ApiProperty({ type: VllmAutoscaleSignalResponse }) signal!: VllmAutoscaleSignalResponse;

  @ApiProperty({ type: VllmAutoscaleRecommendationResponse }) recommendation!: VllmAutoscaleRecommendationResponse;
}
