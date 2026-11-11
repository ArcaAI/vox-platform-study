import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, Matches } from 'class-validator';

import { INFERENCE_MODEL_PATTERN, INFERENCE_TOKEN_PATTERN } from '../inference-attempt.constants';
import { InferenceActivityWindowQuery } from './inference-activity.dto';

/*
 * TASK-1178 C-3: the workload breakdown of `GET admin/inference-activity/breakdown`. Ids, names and
 * numbers only, like every activity read.
 */

export const INFERENCE_BREAKDOWN_GROUP_BYS = ['service', 'model', 'operation', 'tenant'] as const;
export type InferenceBreakdownGroupByValue = (typeof INFERENCE_BREAKDOWN_GROUP_BYS)[number];

export const INFERENCE_BREAKDOWN_MEASURES = ['requests', 'gpuSeconds', 'failures'] as const;
export type InferenceBreakdownMeasureValue = (typeof INFERENCE_BREAKDOWN_MEASURES)[number];

/** Groups kept before the rest fold into `other`. */
export const INFERENCE_BREAKDOWN_TOP_GROUPS = 8;

export class InferenceActivityBreakdownQuery extends InferenceActivityWindowQuery {
  @ApiProperty({
    enum: INFERENCE_BREAKDOWN_GROUP_BYS,
    description: 'What requests are grouped by. For `tenant` the key is the tenant id and the label its name.',
  })
  @IsIn(INFERENCE_BREAKDOWN_GROUP_BYS)
  groupBy!: InferenceBreakdownGroupByValue;

  @ApiPropertyOptional({
    enum: INFERENCE_BREAKDOWN_MEASURES,
    default: 'requests',
    description: 'What ranks the groups when only the top 8 are kept.',
  })
  @IsOptional()
  @IsIn(INFERENCE_BREAKDOWN_MEASURES)
  measure?: InferenceBreakdownMeasureValue;

  @ApiPropertyOptional({ description: 'Only requests of this inference service (text, stt, tts, nlp, guardrail, harness).' })
  @IsOptional()
  @Matches(new RegExp(INFERENCE_TOKEN_PATTERN))
  service?: string;

  @ApiPropertyOptional({ description: 'Only requests of this model id (matches a request when any of its attempts used it).' })
  @IsOptional()
  @Matches(new RegExp(INFERENCE_MODEL_PATTERN))
  model?: string;

  @ApiPropertyOptional({ description: 'Only requests of this operation, for example generate or transcribe.stream.' })
  @IsOptional()
  @Matches(new RegExp(INFERENCE_TOKEN_PATTERN))
  operation?: string;
}
