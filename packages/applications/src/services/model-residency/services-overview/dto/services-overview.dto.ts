import { ApiProperty } from '@nestjs/swagger';

/**
 * TASK-1178 C-2 — `GET admin/model-residency/services`, key for key
 * `tests/contracts/model-residency-services.fixture.json`.
 */

export const SERVICE_OVERVIEW_KINDS = ['model-server', 'service'] as const;
export type ServiceOverviewKind = (typeof SERVICE_OVERVIEW_KINDS)[number];
export const SERVICE_OVERVIEW_HEALTH = ['healthy', 'degraded', 'unreachable', 'starting', 'stale', 'unknown'] as const;
export type ServiceOverviewHealth = (typeof SERVICE_OVERVIEW_HEALTH)[number];
export const SERVICE_OVERVIEW_LOAD_UNITS = ['req/s', 'req/min', 'sessions', 'jobs'] as const;
export type ServiceOverviewLoadUnit = (typeof SERVICE_OVERVIEW_LOAD_UNITS)[number];
export const SERVICE_OVERVIEW_MODEL_STATES = ['loaded', 'loading', 'unloading', 'not_loaded', 'failed', 'unknown'] as const;
export type ServiceOverviewModelState = (typeof SERVICE_OVERVIEW_MODEL_STATES)[number];

export class ModelResidencyServiceReplicas {
  @ApiProperty() ready!: number;
  @ApiProperty() desired!: number;
}

export class ModelResidencyServiceCard {
  @ApiProperty({ description: 'Physical GPU index.' }) index!: number;
  @ApiProperty({ nullable: true, type: Number, description: 'vLLM reservation on this card; `null` for engines that do not reserve.' })
  reservedMiB!: number | null;
}

export class ModelResidencyServiceResources {
  @ApiProperty({ type: [ModelResidencyServiceCard] }) cards!: ModelResidencyServiceCard[];
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Sum of reservations, or the resident footprint for non-reserving engines; `null` when unknown.',
  })
  vramReservedMiB!: number | null;
  @ApiProperty({ nullable: true, type: Number, description: 'CPU requested by the service`s pods; `null` when unknown.' }) cpuCores!: number | null;
}

export class ModelResidencyServiceModel {
  @ApiProperty() modelKey!: string;
  @ApiProperty({ enum: SERVICE_OVERVIEW_MODEL_STATES }) state!: ServiceOverviewModelState;
}

export class ModelResidencyServiceLoad {
  @ApiProperty() value!: number;
  @ApiProperty({ enum: SERVICE_OVERVIEW_LOAD_UNITS }) unit!: ServiceOverviewLoadUnit;
  @ApiProperty({ nullable: true, type: Number, description: 'A MEASURED per-pool req/s limit; none exists today, so always `null`.' })
  limit!: number | null;
}

/** F-2 (C-2 amendment) — vLLM pools only: summed `hope_vllm_inflight` / `hope_vllm_inflight_limit` over the pool's instances. */
export class ModelResidencyServiceConcurrency {
  @ApiProperty({ description: 'Requests in flight across the pool.' }) inflight!: number;
  @ApiProperty({ description: 'Concurrent-request limit summed over the pool instances.' }) limit!: number;
}

export class ModelResidencyServiceCardHint {
  @ApiProperty() index!: number;
  @ApiProperty() freeMiB!: number;
}

/** The C-4 recommendation (`tests/contracts/vllm-autoscale.fixture.json`). */
export class ModelResidencyServiceRecommendation {
  @ApiProperty({ enum: ['scale_up', 'scale_down', 'none'] }) action!: 'scale_up' | 'scale_down' | 'none';
  @ApiProperty() replicas!: number;
  @ApiProperty() fitReplicas!: number;
  @ApiProperty({ nullable: true, type: ModelResidencyServiceCardHint }) cardHint!: ModelResidencyServiceCardHint | null;
  @ApiProperty() reason!: string;
}

export class ModelResidencyServiceScaling {
  @ApiProperty({ enum: ['manual', 'autoscale'] }) mode!: 'manual' | 'autoscale';
  @ApiProperty({ enum: [false], description: 'Always false: no scaler is installed (OD-3).' }) enforced!: false;
  @ApiProperty({ nullable: true, type: ModelResidencyServiceRecommendation, description: 'vLLM pools with a saved autoscale policy only.' })
  recommendation!: ModelResidencyServiceRecommendation | null;
}

export class ModelResidencyServiceControls {
  @ApiProperty({ description: 'Replica / card edits through the placement merge request (vLLM pools only).' }) placement!: boolean;
  @ApiProperty({ description: 'Models can be attached.' }) attach!: boolean;
  @ApiProperty({ description: 'Load / unload through residency.' }) load!: boolean;
}

export class ModelResidencyServiceRow {
  @ApiProperty({
    example: 'vllm:asr',
    description: '`vllm:<pool>`, `lmstudio:<slug>`, `ollama:<slug>`, `tts`, `stt`, `stt-worker`, `nlp`, `guardrail`, `text`, `harness`.',
  })
  key!: string;
  @ApiProperty({ enum: SERVICE_OVERVIEW_KINDS }) kind!: ServiceOverviewKind;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: SERVICE_OVERVIEW_HEALTH }) health!: ServiceOverviewHealth;
  @ApiProperty({ nullable: true, type: String }) lastReportAt!: string | null;
  @ApiProperty({ nullable: true, type: ModelResidencyServiceReplicas }) replicas!: ModelResidencyServiceReplicas | null;
  @ApiProperty({ type: ModelResidencyServiceResources }) resources!: ModelResidencyServiceResources;
  @ApiProperty({ type: [ModelResidencyServiceModel] }) models!: ModelResidencyServiceModel[];
  @ApiProperty({ type: [String], description: 'Keys of other rows this service depends on.' }) uses!: string[];
  @ApiProperty({ nullable: true, type: ModelResidencyServiceLoad }) load!: ModelResidencyServiceLoad | null;
  @ApiProperty({ type: ModelResidencyServiceScaling }) scaling!: ModelResidencyServiceScaling;
  @ApiProperty({ type: ModelResidencyServiceControls }) controls!: ModelResidencyServiceControls;
  @ApiProperty({
    nullable: true,
    type: ModelResidencyServiceConcurrency,
    description: 'vLLM pools with live in-flight series; `null` otherwise and for every non-vLLM row.',
  })
  concurrency!: ModelResidencyServiceConcurrency | null;
}

export class ModelResidencyServicesResponse {
  @ApiProperty() observedAt!: string;
  @ApiProperty({ type: [ModelResidencyServiceRow], description: 'Model servers first (vLLM pools, LM Studio, Ollama, tts), then services.' })
  data!: ModelResidencyServiceRow[];
}
