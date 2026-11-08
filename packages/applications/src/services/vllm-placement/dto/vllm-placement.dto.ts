import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import {
  VLLM_PLACEMENT_STATUSES,
  type VllmPlacementConfig,
  type VllmPlacementStatus,
} from '../../settings-registry/descriptors/vllm-placement.descriptors';

/**
 * TASK-1165 AC-3 (C-4) — `GET|PUT /api/v1/admin/model-residency/vllm/placement`. The body's
 * `placement` is validated against the C-4 rules by the service (one message naming every problem),
 * because a map keyed by pool name has no fixed class shape.
 */

const PLACEMENT_SCHEMA = {
  type: 'object',
  description: '`{<pool>: {instances: [{gpu, replicas}]}}` — gpu: physical index (≥ 0, once per pool); replicas: 0..4.',
  additionalProperties: {
    type: 'object',
    required: ['instances'],
    properties: {
      instances: {
        type: 'array',
        items: {
          type: 'object',
          required: ['gpu', 'replicas'],
          properties: { gpu: { type: 'integer', minimum: 0 }, replicas: { type: 'integer', minimum: 0, maximum: 4 } },
        },
      },
    },
  },
  example: { asr: { instances: [{ gpu: 0, replicas: 1 }] }, default: { instances: [] } },
} as const;

export class VllmPlacementUpdateRequest {
  @ApiProperty(PLACEMENT_SCHEMA as never)
  @IsObject()
  placement!: VllmPlacementConfig;

  @ApiPropertyOptional({
    description:
      'Apply even when a placed card cannot be measured (409 `GPU_INVENTORY_UNAVAILABLE` otherwise). Audited. Never waives `GPU_CAPACITY_EXCEEDED`.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  force?: boolean;

  @ApiPropertyOptional({ description: 'Why — recorded on the audit event and in the merge request.', nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string | null;
}

export class VllmPlacementRepoResponse {
  @ApiProperty({ example: 'https://git.taphuynh.dev' })
  baseUrl!: string;

  @ApiProperty({ example: 'arca/hope-v2-deployment' })
  project!: string;

  @ApiProperty({ example: 'dev' })
  env!: string;
}

export class VllmPlacementRequestResponse {
  @ApiProperty()
  requestId!: string;

  @ApiProperty({
    enum: VLLM_PLACEMENT_STATUSES,
    description: 'requested → committed (branch pushed) → merged (MR merged after CI) → synced → running; or failed.',
  })
  status!: VllmPlacementStatus;

  @ApiProperty()
  requestedAt!: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  requestedBy!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  updatedAt!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  reason!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  env!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, example: 'vllm-placement/0f0e…' })
  branch!: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  commitSha!: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  mergeRequestIid!: number | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  mergeRequestUrl!: string | null;

  @ApiProperty({ description: 'Whether the MR is set to merge when its pipeline succeeds (retried on read until it is).' })
  autoMergeSet!: boolean;

  @ApiPropertyOptional({ nullable: true, type: String })
  mergeCommitSha!: string | null;

  @ApiProperty({ ...PLACEMENT_SCHEMA, description: 'The placement this request applies.', nullable: true } as never)
  placement!: VllmPlacementConfig | null;

  @ApiPropertyOptional({ nullable: true, type: String, description: 'Why it failed (MR closed, CI failed, GitLab refused).' })
  failureReason!: string | null;
}

export class VllmPlacementViewResponse {
  @ApiProperty(PLACEMENT_SCHEMA as never)
  placement!: VllmPlacementConfig;

  @ApiProperty({ type: VllmPlacementRepoResponse })
  repo!: VllmPlacementRepoResponse;

  @ApiProperty({
    type: [String],
    description: '`vllm.placement.repo.servicePools` — only these pools may be placed (each has a Service in the repo base).',
  })
  servicePools!: string[];

  @ApiProperty({
    enum: ['present', 'missing'],
    description: 'Whether the GitLab token is in Vault (`VLLM_PLACEMENT_GITLAB_TOKEN`). Its value is never returned.',
  })
  credential!: 'present' | 'missing';

  @ApiProperty({ type: VllmPlacementRequestResponse, nullable: true, description: 'The last placement request, its status refreshed on read.' })
  request!: VllmPlacementRequestResponse | null;

  @ApiProperty({
    enum: ['heartbeats'],
    description: 'Where `synced` / `running` come from: the instance heartbeats (the gateway has no Argo client).',
  })
  statusSource!: 'heartbeats';
}

export class VllmPlacementFileActionResponse {
  @ApiProperty({ enum: ['create', 'update', 'delete'] })
  action!: 'create' | 'update' | 'delete';

  @ApiProperty({ example: 'deployment/k8s/overlays/dev/vllm/asr-gpu0/kustomization.yaml' })
  filePath!: string;
}

export class VllmPlacementApplyResponse {
  @ApiProperty({ enum: ['requested', 'unchanged'], description: '`unchanged` = the repo already holds this placement; nothing committed.' })
  outcome!: 'requested' | 'unchanged';

  @ApiProperty({ type: VllmPlacementRequestResponse, nullable: true })
  request!: VllmPlacementRequestResponse | null;

  @ApiProperty({ enum: ['checked', 'not_required', 'forced'] })
  capacity!: 'checked' | 'not_required' | 'forced';

  @ApiProperty({ type: [Number] })
  checkedGpus!: number[];

  @ApiProperty({ type: [Number] })
  unavailableGpus!: number[];

  @ApiProperty({ type: [VllmPlacementFileActionResponse], description: 'The file actions of the commit.' })
  actions!: VllmPlacementFileActionResponse[];

  @ApiProperty({ type: [String], description: 'Hand-written instance files no longer placed, left in the repo (never deleted).' })
  keptFiles!: string[];
}
