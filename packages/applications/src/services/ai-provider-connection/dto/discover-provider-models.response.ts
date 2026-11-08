import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PROVIDER_TYPE_IDS, type ProviderTypeId } from '../constants';

/** TASK-1166 AC-B1 — one model id a provider lists, or one already registered on the connection. */
export class DiscoveredProviderModel {
  @ApiProperty({ description: 'The provider-native model id (what goes on the wire as `wireModelId`).', example: 'llama-3.1-8b-instruct' })
  id!: string;

  @ApiProperty({
    description: '`registered` — a platform model already names this id on this connection; `discovered` — listed, not registered yet.',
    enum: ['registered', 'discovered'],
  })
  status!: 'registered' | 'discovered';

  @ApiProperty({ description: 'Whether the provider listed this id just now. `false` = registered, but the server no longer lists it.' })
  listed!: boolean;

  @ApiPropertyOptional({ description: 'The registry row id, when `status` is `registered`.' })
  modelId?: string;
}

/** TASK-1166 AC-B1 — `GET admin/providers/:service/:slug/discover`. Never carries the URL or the key. */
export class DiscoverProviderModelsResponse {
  @ApiProperty({ description: 'Whether the provider answered. `false` still lists the registered ids, all unlisted.' })
  ok!: boolean;

  @ApiProperty({ description: 'Human-readable probe result.' })
  message!: string;

  @ApiProperty({ description: 'The connection that was probed.' })
  connectionId!: string;

  @ApiProperty({ description: 'Capability the connection serves.', example: 'llm' })
  service!: string;

  @ApiProperty({ description: 'Connection name.', example: 'llama-pool' })
  slug!: string;

  @ApiProperty({ description: 'Serving provider id.', example: 'openai-compatible' })
  provider!: string;

  @ApiProperty({
    description: 'The provider type (stored, or derived for an engine row); `null` for a cloud vendor.',
    nullable: true,
    enum: PROVIDER_TYPE_IDS,
  })
  providerType!: ProviderTypeId | null;

  @ApiProperty({
    description:
      'Listed ids first, in the provider’s order, then registered ids the provider no longer lists. Empty when the ' +
      'provider has no `/v1/models`: the ids can then be typed by hand on `POST admin/ai-models/register-from-provider`.',
    type: [DiscoveredProviderModel],
  })
  models!: DiscoveredProviderModel[];
}
