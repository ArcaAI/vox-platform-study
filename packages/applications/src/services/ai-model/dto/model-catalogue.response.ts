import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AiDeploymentKind, AiModelAvailability, AiTaskKind, ModelTaskType, ResourceStatusType } from '@arcaai/domains';
import type { AiModelAsrProfile } from '@arcaai/types';
import type { ModelCapabilities } from '@arcaai/workflow-contract';
import { MODEL_READINESS_STATES } from '../../ai-readiness/inference-readiness.types';
import type { ModelReadiness } from '../../ai-readiness/inference-readiness.types';
import type { ProviderClass, ProviderGroup } from '../../ai-provider-connection/constants';

export type { ProviderClass, ProviderGroup } from '../../ai-provider-connection/constants';

/**
 * The readiness vocabulary is declared ONCE, by the lane that measures it
 * (`services/ai-readiness/inference-readiness.types.ts`, TASK-890 §3.12). The
 * catalogue STAMPS those values; it does not get to have an opinion about what
 * they are, so it imports the union and the value list rather than restating
 * them — two unions with the same members and different owners drift the first
 * time a state is added.
 */
export type { ModelReadiness } from '../../ai-readiness/inference-readiness.types';

/**
 * One picker GROUP entry: a tenant's own BYO connection, or the single
 * "Hope provider" that stands for everything the platform serves (OD-A, OD-L).
 */
export class CatalogueProviderResponse {
  @ApiProperty({
    description:
      '`byo:<service>:<connectionSlug>` for ONE tenant connection (TASK-958 D-5 — a tenant may hold several per vendor), or the literal `hope` ' +
      '(exactly one entry). A DEFAULT connection carries `slug === provider`, so every id that existed before that ticket is unchanged.',
  })
  id: string;

  @ApiProperty({ description: 'Which half of the picker this entry belongs to.', enum: ['byo', 'hope'] })
  group: ProviderGroup;

  @ApiProperty({ description: 'Display name.' })
  name: string;

  @ApiProperty({
    description: 'How the entry is served. NULL for the `hope` group, whose MODELS carry their own class.',
    nullable: true,
    enum: ['cloud-byo', 'tenant-self-host', 'cloud-platform', 'engine-served', 'platform-self-host'],
  })
  providerClass: ProviderClass | null;

  @ApiProperty({ description: 'The tenant `AiProviderConnection` behind a BYO entry; NULL for `hope`.', nullable: true })
  connectionId: string | null;

  @ApiPropertyOptional({
    description:
      "The connection's tenant-chosen slug (TASK-958 D-5) — `=== provider` on the DEFAULT row, which is why every pre-958 entry keeps its id. " +
      'NULL for the `hope` group and for a model whose connection is gone.',
    nullable: true,
    example: 'openai-research',
  })
  connectionSlug?: string | null;

  @ApiPropertyOptional({
    description: "The tenant's display label for the connection, when it set one. NULL otherwise — the slug stands in.",
    nullable: true,
    example: 'Research account',
  })
  connectionName?: string | null;

  @ApiPropertyOptional({
    description: "Whether this is the provider's DEFAULT connection — the one a SYSTEM catalogue model spends. NULL for the `hope` group.",
    nullable: true,
  })
  isDefault?: boolean | null;

  @ApiProperty({ description: 'Whether ANY model under this entry can serve the caller today.' })
  usable: boolean;

  @ApiProperty({ description: 'Why not, when `usable` is false. A stable machine token, not prose.', nullable: true })
  reason: string | null;

  @ApiProperty({ description: 'Models listed under this entry after every filter.' })
  modelCount: number;
}

/**
 * TASK-1036 W2 — the contract's `ModelCapabilities` plus the two pre-1036 authoring facts
 * (`supportsSsml`, `contextLength`), each present only when the row declares it.
 */
export type CatalogueModelCapabilities = ModelCapabilities & { supportsSsml?: boolean; contextLength?: number };

/** One picker MODEL entry. Deliberately narrower than `ModelResponse` — see the mapper. */
export class CatalogueModelResponse {
  @ApiProperty() id: string;
  @ApiProperty() slug: string;
  @ApiProperty() name: string;
  @ApiProperty({ nullable: true }) description: string | null;
  @ApiProperty({ enum: ModelTaskType }) taskType: ModelTaskType;
  @ApiProperty({ description: 'The Hugging Face `pipeline_tag` derived from `taskType`.' }) pipelineTag: string;
  @ApiProperty({ description: 'The `CatalogueProviderResponse.id` this model sits under.' }) providerId: string;
  @ApiProperty({ description: 'The engine / vendor id — what routing and the usage ledger are keyed on.', nullable: true })
  provider: string | null;
  @ApiProperty({
    description:
      "TASK-1085 — the provider as a test override's `{ provider, model }` names it: the id apps/text registers for a text " +
      'model (`azure` → `azure-openai`), the row`s `provider` otherwise. NULL when the row names no provider.',
    nullable: true,
    example: 'azure-openai',
  })
  wireProvider: string | null;
  @ApiProperty({
    description:
      'TASK-1085 — the PROVIDER-NATIVE model id (the routed id the vendor or engine knows the model by): the `model` half of a ' +
      "test override's `{ provider, model }`. NULL when the row declares none — the storage locator is never substituted.",
    nullable: true,
    example: 'gpt-4o-mini',
  })
  providerModelId: string | null;
  @ApiProperty({ enum: ['cloud-byo', 'tenant-self-host', 'cloud-platform', 'engine-served', 'platform-self-host'] }) providerClass: ProviderClass;
  @ApiProperty({ enum: AiDeploymentKind }) deploymentKind: AiDeploymentKind;
  @ApiProperty({ description: 'MEASURED presence of the weights (inventory job).', enum: AiModelAvailability }) availability: AiModelAvailability;
  @ApiProperty({ description: 'Last OBSERVED serving readiness.', enum: MODEL_READINESS_STATES }) readiness: ModelReadiness;
  @ApiProperty({ description: 'When that observation was taken ("at that point of time").', nullable: true }) readinessCheckedAt: Date | null;
  @ApiProperty({ description: 'Non-secret detail behind the readiness verdict.', nullable: true }) readinessDetail: string | null;
  @ApiProperty({
    description:
      'What the model accepts, for the authoring form — the `ModelCapabilities` of `@arcaai/workflow-contract` (TASK-1036 W2), read from ' +
      '`_metadata.capabilities`. Every flag is present: an undeclared flag is `false` / `[]`. `reasoning` is present only when declared. ' +
      'The editor hides a section the model does not support (tools and attachments stay hidden until built, OD-16).',
    type: Object,
    example: {
      supportsTools: false,
      supportsVision: false,
      supportsAttachments: false,
      voices: [],
      supportedGenerationParams: ['temperature', 'maxTokens'],
    },
  })
  capabilities: CatalogueModelCapabilities;
  @ApiProperty({
    description:
      'Parsed `AUTOMATIC_SPEECH_RECOGNITION` decode profile (`_metadata.asr`, TASK-934) — window geometry, decode thresholds, ' +
      "the priming prompt this fine-tune was measured with. Read by the agent editor's effective-value hint. `null` off an ASR " +
      'row, or when the row carries none.',
    type: Object,
    nullable: true,
  })
  asrProfile: AiModelAsrProfile | null;
  @ApiProperty({ description: 'Tasks this row is the platform default for.', enum: AiTaskKind, isArray: true }) isPlatformDefaultFor: AiTaskKind[];
  @ApiProperty({ enum: ResourceStatusType }) resourceStatus: ResourceStatusType;
  @ApiProperty({ description: 'Whether an agent bound to this model could publish and run today.' }) usable: boolean;
  @ApiProperty({ description: 'Why not, when `usable` is false.', nullable: true }) unusableReason: string | null;
  @ApiProperty({
    description:
      "TASK-1166 — this built-in model is limited to plans the caller's plan is not in. Listed, never bindable (`usable` is false, `unusableReason` `not-in-plan`).",
  })
  notInPlan: boolean;
  @ApiProperty({
    description:
      'TASK-1166 — the caller switched this built-in model, or the built-in provider that serves it, off (`PUT admin/ai-models/opt-outs`). Not bindable while true.',
  })
  optedOut: boolean;
}

/** The whole picker payload: the groups, then every model, each naming its group. */
export class ModelCatalogueResponse {
  @ApiProperty({ type: [CatalogueProviderResponse], description: 'BYO entries first, then the single Hope entry (picker order).' })
  providers: CatalogueProviderResponse[];

  @ApiProperty({ type: [CatalogueModelResponse] })
  models: CatalogueModelResponse[];

  @ApiPropertyOptional({
    description:
      'SUPER ADMIN ONLY — catalogue rows naming no provider this platform can serve. Hidden from tenants entirely; surfaced to the ' +
      'person who can fix them so an unassigned row is visible rather than silently absent.',
  })
  unassignedProviderCount?: number;
}

/** What `getCatalogue` narrows on. Every field is optional; absent = no filter. */
export interface ModelCatalogueFilter {
  taskType?: ModelTaskType;
  providerGroup?: ProviderGroup;
  usableOnly?: boolean;
}
