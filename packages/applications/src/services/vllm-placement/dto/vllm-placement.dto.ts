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

/**
 * TASK-1165 lane T — the SYSTEM `AiProviderConnection(deployment, gitlab)` the placement commits
 * through, as the console may see it: whether a token is stored and the row enabled, and where it
 * points. The token itself is never returned. Set under AI providers → Deployment repository (GitLab).
 */
export class VllmPlacementCredentialResponse {
  @ApiProperty({ description: 'Whether the connection holds an access token (its value is never returned).' })
  configured!: boolean;

  @ApiProperty({ description: 'Whether the connection is enabled. Placement is refused (503) while it is disabled.' })
  enabled!: boolean;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'https://gitlab.example.com',
    description: 'The GitLab server; null with no connection.',
  })
  baseUrl!: string | null;

  @ApiProperty({ nullable: true, type: String, example: 'arca/hope-v2-deployment', description: 'The deployment repository path.' })
  project!: string | null;

  @ApiProperty({ nullable: true, type: String, example: 'dev', description: 'The overlay: `deployment/k8s/overlays/<env>/vllm`.' })
  env!: string | null;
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

  @ApiProperty({
    type: [String],
    description: '`vllm.placement.repo.servicePools` — only these pools may be placed (each has a Service in the repo base).',
  })
  servicePools!: string[];

  @ApiProperty({
    type: VllmPlacementCredentialResponse,
    description:
      'The deployment-repo connection (SYSTEM `AiProviderConnection(deployment, gitlab)`): token configured, enabled, base URL, project, env. Never the token.',
  })
  credential!: VllmPlacementCredentialResponse;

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
