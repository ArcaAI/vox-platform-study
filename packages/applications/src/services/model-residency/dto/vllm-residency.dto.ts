import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import type { VllmReplicaStatus } from '../vllm-residency';

/**
 * TASK-1164 lane A — `/api/v1/admin/model-residency/vllm/*`: DECLARATIVE residency for the shared
 * vLLM pools (OD-2). Load / pin / unload write the pool's `pins` / `evict` in `vllm.pools`; every
 * replica converges and reports through its Redis heartbeat, which `replicas` aggregates.
 */

const VLLM_POOL_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const REPLICA_STATUSES: VllmReplicaStatus[] = ['loaded', 'loading', 'unloading', 'absent'];

class VllmResidencyTarget {
  @ApiProperty({ description: 'The model slug (the SYSTEM catalogue row vllm serves under it).', example: 'arcaai-whisper-large-ml-en-vllm' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  modelRef!: string;

  @ApiPropertyOptional({
    description: 'The `vllm.pools` pool. Absent = the one pool whose `acceptedKinds` include the model`s kind (400 `POOL_REQUIRED` if several do).',
    nullable: true,
    example: 'asr',
  })
  @IsOptional()
  @IsString()
  @Matches(VLLM_POOL_NAME)
  pool?: string | null;
}

export class VllmResidencyLoadRequest extends VllmResidencyTarget {
  @ApiPropertyOptional({ description: 'Why — recorded on the audit event.', nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string | null;
}

export class VllmResidencyUnloadRequest extends VllmResidencyTarget {
  @ApiPropertyOptional({
    description: 'Unload a PINNED model (409 `ENGINE_PINNED` otherwise); the pin is removed in the same write.',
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

export class VllmResidencyPinRequest extends VllmResidencyTarget {
  @ApiProperty({ description: '`true` = load and keep resident (same as load); `false` = drop the pin only (the engine stays until LRU evicts it).' })
  @IsBoolean()
  pinned!: boolean;
}

export class VllmReplicaModelStatus {
  @ApiProperty({ description: 'The replica (pod name).', example: 'hope-vllm-asr-7c9d8f6b5-x2k4p' })
  pod!: string;

  @ApiProperty({ enum: REPLICA_STATUSES, description: 'Where the model stands on that replica, from its last heartbeat (≤ 10 s old).' })
  status!: VllmReplicaStatus;
}

export class VllmLoadedEngineResponse {
  @ApiProperty({ description: '`<AiModel.id>:<checksum|v<version>>`.' })
  runtimeKey!: string;

  @ApiProperty()
  slug!: string;

  @ApiProperty({ example: 'asr' })
  kind!: string;

  @ApiProperty({ description: 'GiB the engine claims of the pool budget.' })
  vramGiB!: number;

  @ApiProperty()
  pinned!: boolean;

  @ApiProperty({ description: 'Requests holding a lease on the engine.' })
  inFlight!: number;

  @ApiProperty()
  loadSeconds!: number;
}

export class VllmReplicaResponse {
  @ApiProperty({ example: 'hope-vllm-asr-7c9d8f6b5-x2k4p' })
  pod!: string;

  @ApiProperty({ type: [String] })
  acceptedKinds!: string[];

  @ApiProperty()
  maxResident!: number;

  @ApiProperty()
  vramBudgetGiB!: number;

  @ApiProperty({ description: 'GiB the replica holds or is about to hold (resident + releasing + loading).' })
  residentGiB!: number;

  @ApiProperty({ type: [VllmLoadedEngineResponse] })
  loaded!: VllmLoadedEngineResponse[];

  @ApiProperty({ type: [String], description: 'Runtime keys being built.' })
  loading!: string[];

  @ApiProperty({ type: [String], description: 'Runtime keys draining / shutting down.' })
  unloading!: string[];
}

export class VllmPoolModelResponse {
  @ApiProperty()
  modelRef!: string;

  @ApiProperty({ nullable: true, type: String, description: 'The SYSTEM catalogue row, or null when no such row exists.' })
  aiModelId!: string | null;

  @ApiProperty()
  pinned!: boolean;

  @ApiProperty()
  evicted!: boolean;

  @ApiProperty({ type: [VllmReplicaModelStatus] })
  replicas!: VllmReplicaModelStatus[];
}

export class VllmPoolResidencyResponse {
  @ApiProperty({ example: 'asr' })
  pool!: string;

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

  @ApiProperty({ type: [VllmReplicaResponse], description: 'Every replica with a live heartbeat; an expired key is a replica that is gone.' })
  replicas!: VllmReplicaResponse[];

  @ApiProperty({ type: [VllmPoolModelResponse], description: 'Every pinned, evicted or resident model of the pool, per replica.' })
  models!: VllmPoolModelResponse[];
}

const HEARTBEAT_DESCRIPTION =
  '`live` = replicas read from Redis; `unavailable` = Redis could not be read, so replica state is UNKNOWN (never "absent").';

export class VllmResidencyViewResponse {
  @ApiProperty({ enum: ['live', 'unavailable'], description: HEARTBEAT_DESCRIPTION })
  heartbeat!: 'live' | 'unavailable';

  @ApiProperty({ description: 'A replica that misses heartbeats this long drops out of `replicas`.', example: 30 })
  heartbeatTtlSeconds!: number;

  @ApiProperty({ type: [VllmPoolResidencyResponse] })
  pools!: VllmPoolResidencyResponse[];
}

export type VllmResidencyOutcome = 'pinned' | 'already_pinned' | 'unpinned' | 'not_pinned' | 'evicted' | 'already_evicted';

export class VllmResidencyChangeResponse {
  @ApiProperty({
    enum: ['pinned', 'already_pinned', 'unpinned', 'not_pinned', 'evicted', 'already_evicted'],
    description: 'What was written; the `already_*` / `not_pinned` outcomes wrote nothing.',
  })
  outcome!: VllmResidencyOutcome;

  @ApiProperty({ example: 'asr' })
  pool!: string;

  @ApiProperty()
  modelRef!: string;

  @ApiProperty({ type: [String], description: 'The pool`s pins after the change.' })
  pins!: string[];

  @ApiProperty({ type: [String], description: 'The pool`s evict list after the change.' })
  evict!: string[];

  @ApiProperty({ enum: ['live', 'unavailable'], description: HEARTBEAT_DESCRIPTION })
  heartbeat!: 'live' | 'unavailable';

  @ApiProperty({
    type: [VllmReplicaModelStatus],
    description: 'Each live replica`s status at the moment of the write — replicas converge within seconds; poll `GET vllm` for readiness.',
  })
  replicas!: VllmReplicaModelStatus[];
}
