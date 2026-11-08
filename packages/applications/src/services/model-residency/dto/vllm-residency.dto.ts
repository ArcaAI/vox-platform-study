import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import type { VllmReplicaStatus } from '../vllm-residency';

/**
 * TASK-1164 lane A — `/api/v1/admin/model-residency/vllm/*`: DECLARATIVE residency for the shared
 * vLLM pools (OD-2). Load / pin / unload write the pool's `pins` / `evict` in `vllm.pools`; every
 * replica converges and reports through its Redis heartbeat, which `replicas` aggregates.
 */

const VLLM_POOL_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const REPLICA_STATUSES: VllmReplicaStatus[] = ['loaded', 'loading', 'unloading', 'reloading', 'absent'];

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

  @ApiProperty({
    enum: REPLICA_STATUSES,
    description: 'Where the model stands on that replica, from its last heartbeat (≤ 10 s old). `reloading` = re-warming to a new shape (TASK-1165).',
  })
  status!: VllmReplicaStatus;
}

/** TASK-1165 C-3 — an engine's size. `null` fields are left to the engine default. */
export class VllmEngineShapeResponse {
  @ApiProperty({ example: 5 })
  vramGiB!: number;

  @ApiProperty({ nullable: true, type: Number, example: 64 })
  maxNumSeqs!: number | null;

  @ApiProperty({ nullable: true, type: Boolean, example: false })
  enforceEager!: boolean | null;
}

/** TASK-1165 AC-4 — a model on one replica: its status plus the shape that replica BUILT it with. */
export class VllmPoolModelReplicaStatus extends VllmReplicaModelStatus {
  @ApiProperty({
    type: VllmEngineShapeResponse,
    nullable: true,
    description: 'The built shape; null when not resident or the replica runs heartbeat v1.',
  })
  builtShape!: VllmEngineShapeResponse | null;

  @ApiProperty({
    nullable: true,
    type: Boolean,
    description: 'Whether the built shape is the row`s desired one (a desired field left to the engine default matches anything); null when unknown.',
  })
  shapeCurrent!: boolean | null;
}

/** TASK-1165 C-3 — the card a replica runs on (NVML). */
export class VllmReplicaGpuResponse {
  @ApiProperty({ description: 'CUDA ordinal (PCI-bus order) as the replica sees it.' })
  index!: number;

  @ApiProperty({ description: 'NVML UUID; the join key with DCGM.' })
  uuid!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  totalMiB!: number;

  @ApiProperty()
  usedMiB!: number;

  @ApiProperty()
  freeMiB!: number;
}

/** TASK-1165 C-3 — an engine being re-warmed (drain, rebuild, swap). */
export class VllmReloadingEngineResponse {
  @ApiProperty()
  runtimeKey!: string;

  @ApiProperty()
  slug!: string;

  @ApiProperty({ type: VllmEngineShapeResponse })
  fromShape!: VllmEngineShapeResponse;

  @ApiProperty({ type: VllmEngineShapeResponse })
  toShape!: VllmEngineShapeResponse;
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

  @ApiProperty({ type: VllmEngineShapeResponse, nullable: true, description: 'The shape the engine was BUILT with; null on heartbeat v1.' })
  shape!: VllmEngineShapeResponse | null;
}

export class VllmReplicaResponse {
  @ApiProperty({ example: 'hope-vllm-asr-7c9d8f6b5-x2k4p' })
  pod!: string;

  @ApiProperty({ description: 'Heartbeat schema: 1 (TASK-1164) or 2 (TASK-1165, carries `gpu`, shapes and `reloading`).', example: 2 })
  schemaVersion!: number;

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

  @ApiProperty({ type: VllmReplicaGpuResponse, nullable: true, description: 'The card this replica runs on; null on heartbeat v1 or without NVML.' })
  gpu!: VllmReplicaGpuResponse | null;

  @ApiProperty({ type: [VllmReloadingEngineResponse], description: 'Engines being re-warmed to a new shape.' })
  reloading!: VllmReloadingEngineResponse[];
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

  @ApiProperty({
    type: VllmEngineShapeResponse,
    nullable: true,
    description: 'The shape the catalogue row asks for (`_metadata.serving`); null when the row is missing or not servable.',
  })
  desiredShape!: VllmEngineShapeResponse | null;

  @ApiProperty({ type: [VllmPoolModelReplicaStatus] })
  replicas!: VllmPoolModelReplicaStatus[];
}

export class VllmCardPoolResponse {
  @ApiProperty({ example: 'asr' })
  pool!: string;

  @ApiProperty({ description: 'Replicas `vllm.placement` puts on the card.' })
  replicas!: number;

  @ApiProperty()
  vramBudgetGiB!: number;
}

export class VllmCardReplicaResponse {
  @ApiProperty()
  pool!: string;

  @ApiProperty()
  pod!: string;

  @ApiProperty()
  residentGiB!: number;
}

/** TASK-1165 AC-1 — one GPU: DCGM's reading joined with the vllm replicas whose heartbeat names it. */
export class VllmGpuCardResponse {
  @ApiProperty({ description: 'Physical index (DCGM `gpu`), the one `vllm.placement` pins by.' })
  index!: number;

  @ApiProperty({ nullable: true, type: String })
  uuid!: string | null;

  @ApiProperty()
  name!: string;

  @ApiProperty({ enum: ['dcgm', 'heartbeat'], description: '`heartbeat` = only a replica reports this card; other use is unknown.' })
  source!: 'dcgm' | 'heartbeat';

  @ApiProperty()
  totalMiB!: number;

  @ApiProperty()
  usedMiB!: number;

  @ApiProperty()
  freeMiB!: number;

  @ApiProperty({ type: [VllmCardPoolResponse], description: 'The pools placed on this card.' })
  pools!: VllmCardPoolResponse[];

  @ApiProperty({ type: [VllmCardReplicaResponse], description: 'The live replicas on this card.' })
  replicas!: VllmCardReplicaResponse[];

  @ApiProperty({ description: 'MiB the vllm replicas on the card claim.' })
  vllmResidentMiB!: number;

  @ApiProperty({ nullable: true, type: Number, description: 'Current use by non-vLLM workloads; null without DCGM.' })
  otherWorkloadsMiB!: number | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Observed 24 h peak of non-vLLM workloads (DCGM 24 h max minus the current vLLM share); null without DCGM.',
  })
  otherWorkloadsPeakMiB24h!: number | null;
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

  @ApiProperty({ enum: ['live', 'unavailable'], description: 'TASK-1165 — whether DCGM per-card readings were available.' })
  dcgm!: 'live' | 'unavailable';

  @ApiProperty({ description: 'TASK-1165 — `vllm.capacity.headroomGiB`, the GiB kept free per card in capacity checks.', example: 1 })
  headroomGiB!: number;

  @ApiProperty({ type: [VllmGpuCardResponse], description: 'TASK-1165 — every GPU with its vLLM pools and replicas and its other workloads.' })
  cards!: VllmGpuCardResponse[];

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
