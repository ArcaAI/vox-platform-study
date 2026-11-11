import { ApiProperty } from '@nestjs/swagger';

import { InferenceBreakdownGroupByValue, INFERENCE_BREAKDOWN_GROUP_BYS } from './inference-activity-breakdown.dto';

export class InferenceBreakdownBucketResponse {
  @ApiProperty({ description: 'Start of the bucket (ISO 8601).' })
  bucketStart!: string;

  @ApiProperty({ description: 'Requests that started in the bucket.' })
  requests!: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Estimated GPU seconds in the bucket; null for a group served only by remote providers.',
  })
  gpuSeconds!: number | null;
}

export class InferenceBreakdownTotalsResponse {
  @ApiProperty({ description: 'Requests in the whole filtered window, not only the top groups.' })
  requests!: number;

  @ApiProperty({ description: 'Requests whose final status is error or timeout.' })
  failedRequests!: number;

  @ApiProperty({ type: Number, nullable: true, description: 'failedRequests / requests x 100, one decimal; null with no requests.' })
  failurePct!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: 'p95 request latency in ms over every request; null with no requests.' })
  p95LatencyMs!: number | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'ESTIMATED GPU seconds: attempt processing time on HOPE-hosted local engines, an upper bound under batching. Null when none ran locally.',
  })
  gpuSeconds!: number | null;
}

export class InferenceBreakdownGroupResponse {
  @ApiProperty({ description: 'The group key: service, model, operation or tenant id.' })
  key!: string;

  @ApiProperty({ description: 'Display label; the tenant name for groupBy=tenant, otherwise the key.' })
  label!: string;

  @ApiProperty() requests!: number;
  @ApiProperty() failedRequests!: number;
  @ApiProperty({ type: Number, nullable: true }) failurePct!: number | null;
  @ApiProperty({ type: Number, nullable: true }) p95LatencyMs!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: 'Estimated GPU seconds; null when the group was served only by remote providers.' })
  gpuSeconds!: number | null;

  @ApiProperty({ type: Number, nullable: true, description: 'gpuSeconds / totals.gpuSeconds x 100; null when gpuSeconds is null.' })
  gpuSharePct!: number | null;

  @ApiProperty({ description: 'True when the group ran only on remote (cloud or tenant-hosted) providers.' })
  remote!: boolean;

  @ApiProperty({ type: [InferenceBreakdownBucketResponse], description: 'Every bucket of the window, zero-filled.' })
  buckets!: InferenceBreakdownBucketResponse[];
}

/** The folded remainder: the group shape without a key. */
export class InferenceBreakdownOtherResponse {
  @ApiProperty({ example: 'Other' }) label!: string;
  @ApiProperty() requests!: number;
  @ApiProperty() failedRequests!: number;
  @ApiProperty({ type: Number, nullable: true }) failurePct!: number | null;
  @ApiProperty({ type: Number, nullable: true }) p95LatencyMs!: number | null;
  @ApiProperty({ type: Number, nullable: true }) gpuSeconds!: number | null;
  @ApiProperty({ type: Number, nullable: true }) gpuSharePct!: number | null;
  @ApiProperty() remote!: boolean;
  @ApiProperty({ type: [InferenceBreakdownBucketResponse] }) buckets!: InferenceBreakdownBucketResponse[];
}

export class InferenceActivityBreakdownResponse {
  @ApiProperty({ description: 'Start of the window (ISO 8601).' }) from!: string;
  @ApiProperty({ description: 'End of the window (ISO 8601).' }) to!: string;
  @ApiProperty({ description: '3600 for windows up to 48 h, otherwise 21600.' }) bucketSeconds!: number;
  @ApiProperty({ enum: INFERENCE_BREAKDOWN_GROUP_BYS }) groupBy!: InferenceBreakdownGroupByValue;
  @ApiProperty({ type: InferenceBreakdownTotalsResponse }) totals!: InferenceBreakdownTotalsResponse;
  @ApiProperty({ type: [InferenceBreakdownGroupResponse], description: 'The top 8 groups by the measure.' })
  groups!: InferenceBreakdownGroupResponse[];

  @ApiProperty({
    type: InferenceBreakdownOtherResponse,
    nullable: true,
    description: 'Everything past the top 8, folded; null when nothing is left.',
  })
  other!: InferenceBreakdownOtherResponse | null;
}
