import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ModelTaskType } from '@arcaai/domains';
import { CONNECTION_ENABLED_SEMANTICS, PROVIDER_SERVICES, PROVIDER_TYPE_IDS, type ProviderTypeId } from '../constants';
import { ConnectionGovernanceResponse } from '../governance/dto/ai-provider-connection-governance.response';

/**
 * One model DECLARED on this connection (TASK-890 §3.7a) — a projection of the
 * tenant-owned `AiModel` rows carrying `sourceConnectionId = <this row>`.
 *
 * Deliberately NARROW: the registry's storage identity and operator trail
 * (`bucketPrefix`, `createdBy`, `availability*`, …) are not a tenant's
 * business, and the declaration only ever set four facts in the first place.
 */
export class ConnectionModelResponse {
  @ApiProperty({ description: 'Registry row id — what an agent binds as `modelId`.' })
  id!: string;

  @ApiProperty({ description: 'Server-generated routing key, stable for the life of the row.' })
  slug!: string;

  @ApiProperty({ description: 'Display name shown in pickers.' })
  name!: string;

  @ApiProperty({ description: 'The provider-native id that goes on the wire.' })
  wireModelId!: string;

  @ApiProperty({ description: 'What this model does.', enum: ModelTaskType })
  taskType!: ModelTaskType;

  @ApiProperty({ description: 'Capability flags for authoring forms.', type: Object })
  capabilities!: {
    supportedGenerationParams?: string[];
    supportsSsml?: boolean;
    // TASK-1150 C-3.
    contextLength?: number;
    supportsStreaming?: boolean;
    structuredOutput?: 'none' | 'json_object' | 'json_schema';
    voices?: string[];
    audioFormats?: ('pcm' | 'wav' | 'mp3')[];
  };
}

/**
 * Masked read view of one (tenant, provider) connection row.
 *
 * THIS CLASS NEVER CARRIES THE KEY. `encryptedApiKey` is deliberately absent
 * from the shape; presence of key material is reported as the `hasKey` boolean
 * only, mirroring the `TtsCredentialResponse` precedent. There is no
 * reveal route for provider keys.
 */
export class AiProviderConnectionResponse {
  @ApiProperty({
    description:
      'Row id — what a declared model carries as `sourceConnectionId` and what the usage ledger attributes a ' +
      'generation to. EMPTY STRING on the `version: 0` placeholder, which is the shape of a connection that does ' +
      'not exist yet.',
  })
  id!: string;

  @ApiProperty({ description: 'Owning tenant. The reserved SYSTEM tenant row is the platform default.' })
  tenantId!: string;

  @ApiProperty({ description: 'Capability the connection serves.', example: 'llm', enum: PROVIDER_SERVICES })
  service!: string;

  @ApiProperty({
    description:
      'Connection identity within (tenant, service) — the `:slug` path segment, immutable after create. Equal to ' +
      '`provider` on the default connection of each provider (and on every platform row), so the pre-TASK-958 ' +
      'addressing is unchanged; a named sibling carries its own, e.g. `openai-research`.',
    example: 'openai-research',
  })
  slug!: string;

  @ApiProperty({ description: 'Capability-scoped serving provider identifier.', example: 'azure' })
  provider!: string;

  @ApiProperty({ description: 'Tenant-chosen display label. `null` = fall back to the slug.', nullable: true, example: 'Research account' })
  name!: string | null;

  @ApiProperty({
    description:
      "Whether this is the tenant's DEFAULT connection for `provider` — the one the provider-name cascade " +
      'resolves, and therefore the one the three-state `enabled` rule is read on. Exactly one per (tenant, ' +
      'service, provider).',
  })
  isDefault!: boolean;

  @ApiProperty({ description: 'Base URL of the serving endpoint.', nullable: true })
  baseUrl!: string | null;

  @ApiProperty({ description: 'Region identifier (bedrock).', nullable: true })
  region!: string | null;

  @ApiProperty({ description: 'API version (azure).', nullable: true })
  apiVersion!: string | null;

  @ApiProperty({ description: 'Deployment name (azure).', nullable: true })
  deploymentName!: string | null;

  @ApiProperty({
    description: 'Whether key material is stored. The key itself is never returned by any endpoint.',
  })
  hasKey!: boolean;

  @ApiProperty({ description: 'Vault-Transit key version backing the stored ciphertext.', nullable: true })
  keyVersion!: number | null;

  @ApiProperty({ description: `Whether this connection participates in resolution. ${CONNECTION_ENABLED_SEMANTICS}` })
  enabled!: boolean;

  @ApiProperty({ description: 'Provider-specific extras.', nullable: true, type: Object })
  extraJson!: Record<string, unknown> | null;

  @ApiProperty({ description: 'Ceiling — simultaneous in-flight requests. Null = no opinion.', nullable: true })
  maxConcurrent!: number | null;

  @ApiProperty({ description: 'Ceiling — requests per minute. Null = no opinion.', nullable: true })
  rpmLimit!: number | null;

  @ApiProperty({ description: 'Ceiling — tokens (LLM) / characters (TTS) per minute. Null = no opinion.', nullable: true })
  tpmLimit!: number | null;

  @ApiProperty({ description: 'Ceiling — per-request timeout in seconds. Null = no opinion.', nullable: true })
  timeoutS!: number | null;

  @ApiProperty({
    description:
      'TASK-1166 — the self-hosted provider type (`ollama`, `lm-studio`, `hope-vllm`, `hope-llama-cpp`, `custom`). ' +
      'Stored on an `openai-compatible` row; derived for an engine row (`vllm` → `hope-vllm`); `null` for a cloud vendor.',
    nullable: true,
    enum: PROVIDER_TYPE_IDS,
  })
  providerType!: ProviderTypeId | null;

  @ApiPropertyOptional({
    description:
      'TASK-1188 C-3 — tenants this SYSTEM connection is published to; empty = every tenant. Present only on a ' +
      "platform admin's read of the SYSTEM tier: the list names other tenants, so no tenant-facing read carries it.",
    type: [String],
  })
  limitedToTenants?: string[];

  @ApiProperty({
    description: 'TASK-1166 — persisted health from the last probe: `HEALTHY`, `DEGRADED`, `UNREACHABLE` or `NOT_TESTED`.',
    example: 'NOT_TESTED',
  })
  healthStatus!: string;

  @ApiProperty({ description: 'TASK-1166 — when the health was last measured (ISO 8601); `null` = never.', nullable: true })
  healthCheckedAt!: string | null;

  @ApiProperty({
    description:
      'TASK-1166 (D-2) — the platform suspended this endpoint: it serves no inference and only the platform can restore ' +
      'it. The tenant may still edit it, but not enable it (409 `CONNECTION_SUSPENDED`).',
  })
  suspended!: boolean;

  @ApiPropertyOptional({
    type: ConnectionGovernanceResponse,
    nullable: true,
    description:
      'TASK-1166 AC-E5 — single-row GET only: the latest platform action on this tenant endpoint (state, action, reason, ' +
      'who acted and when), or `null` when the platform never acted. Absent on lists and on platform rows’ placeholders.',
  })
  governance?: ConnectionGovernanceResponse | null;

  @ApiProperty({ description: 'Row version for optimistic concurrency. 0 when no row exists yet.' })
  version!: number;

  @ApiPropertyOptional({ description: 'Last update timestamp (ISO 8601).' })
  updatedAt?: string;

  @ApiPropertyOptional({
    description:
      'TASK-1150 AC-35 — `platform` on a built-in service a TENANT is shown read-only (a self-hosted engine the ' +
      'platform runs). Such an entry carries only its service, provider, label and `enabled`: no endpoint, no key ' +
      'state, no extras and no ceilings. Absent on every row the caller owns, and on every row of the platform tier.',
    enum: ['platform'],
  })
  managedBy?: 'platform';

  @ApiPropertyOptional({
    description: 'TASK-1166 AC-A3 — on a built-in a tenant is shown: the provider kind. Every built-in is self-hosted.',
    enum: ['self-hosted'],
  })
  kind?: 'self-hosted';

  @ApiPropertyOptional({
    description:
      'TASK-1166 AC-A3 — on a built-in self-hosted provider (`openai-compatible`) a tenant is shown: how many enabled ' +
      'platform models it serves. Absent on engine rows, whose models are not linked by connection.',
  })
  modelCount?: number;

  @ApiPropertyOptional({
    description:
      'Models DECLARED on this connection (TASK-890 §3.7a). Present on the single-row read and on the declaration ' +
      'response; absent from the list read, which does not join the registry. A SYSTEM row never carries any: platform ' +
      'models are declared in `/admin/ai-models`.',
    type: [ConnectionModelResponse],
  })
  models?: ConnectionModelResponse[];
}
