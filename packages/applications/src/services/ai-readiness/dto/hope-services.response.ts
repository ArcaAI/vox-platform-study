import { ApiProperty } from '@nestjs/swagger';

/** The five HOPE-run services the platform admin sees (TASK-1168 OD-4). */
export const HOPE_SERVICE_IDS = ['stt', 'stt-worker', 'nlp', 'guardrail', 'tts'] as const;
export type HopeServiceId = (typeof HOPE_SERVICE_IDS)[number];

export const HOPE_SERVICE_STATUSES = ['HEALTHY', 'DEGRADED', 'UNREACHABLE', 'NOT_CHECKED'] as const;
export type HopeServiceStatus = (typeof HOPE_SERVICE_STATUSES)[number];

export class HopeServiceModelResponse {
  @ApiProperty() id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ nullable: true, type: String }) name!: string | null;
}

export class HopeServiceConnectionResponse {
  @ApiProperty() connectionId!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
}

export class HopeServiceQueueResponse {
  @ApiProperty({ example: 'stt_batch', description: 'The Dramatiq queue name.' }) name!: string;
  @ApiProperty({ nullable: true, type: Number, description: 'Jobs waiting. `null` = the service does not report it.' }) depth!: number | null;
  @ApiProperty({ nullable: true, type: Number, description: 'Age of the oldest waiting job in ms. `null` = not reported.' }) oldestAgeMs!:
    number | null;
}

export class HopeServiceResponse {
  @ApiProperty({ enum: HOPE_SERVICE_IDS }) id!: HopeServiceId;

  @ApiProperty({ enum: HOPE_SERVICE_STATUSES, description: '`NOT_CHECKED` = no observation exists, which is not the same as down.' })
  status!: HopeServiceStatus;

  @ApiProperty({ nullable: true, type: String }) detail!: string | null;

  @ApiProperty({ nullable: true, type: String, description: 'Service version. `null` = not reported.' }) version!: string | null;

  @ApiProperty({ nullable: true, type: String, description: 'ISO time of the readiness observation this status comes from.' }) checkedAt!:
    string | null;

  @ApiProperty({ type: [HopeServiceModelResponse], description: 'SYSTEM `AiModel` rows this service serves.' })
  models!: HopeServiceModelResponse[];

  @ApiProperty({
    nullable: true,
    type: HopeServiceConnectionResponse,
    description: 'The SYSTEM provider connection the models are served through, if any.',
  })
  reachedThrough!: HopeServiceConnectionResponse | null;

  @ApiProperty({ nullable: true, type: HopeServiceQueueResponse }) queue!: HopeServiceQueueResponse | null;
}

export class HopeServicesResponse {
  @ApiProperty({ type: [HopeServiceResponse] }) services!: HopeServiceResponse[];

  @ApiProperty({ nullable: true, type: String, description: 'When the underlying readiness observation was taken; `null` when there is none.' })
  checkedAt!: string | null;
}
