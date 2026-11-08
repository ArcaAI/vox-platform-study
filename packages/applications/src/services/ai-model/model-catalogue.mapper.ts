import { AiModelEntity, AiTaskKind, ModelTaskType } from '@arcaai/domains';
import { textWireProvider } from '../agent/text-generation-spec';
import type { ProviderClass } from '../ai-provider-connection/constants';
import { MODEL_TASK_TYPE_TO_PIPELINE_TAG } from './constants';
import type { CatalogueModelResponse, ModelReadiness } from './dto/model-catalogue.response';
import { asrProfileOf } from './asr-profile.util';

/** Everything the catalogue DECIDES about a row, as opposed to what the row itself carries. */
export interface CatalogueModelContext {
  providerId: string;
  providerClass: ProviderClass;
  readiness: ModelReadiness;
  readinessCheckedAt: Date | null;
  readinessDetail: string | null;
  usable: boolean;
  unusableReason: string | null;
  /** TASK-1166 — outside the caller's plan (D-3). Absent from a context that predates it: false. */
  notInPlan?: boolean;
  /** TASK-1166 — the caller switched this model, or its built-in provider, off (D-3, OD-11). */
  optedOut?: boolean;
  /** TASK-1166 OD-16 — DERIVED from the SYSTEM routing elections; absent: none. */
  isPlatformDefaultFor?: readonly AiTaskKind[];
}

function asPlainObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/**
 * What an authoring form needs to know about a model, read the way the workflow
 * publish gate already reads it (`workflow-definition.service.ts:1807-1809`):
 * `_metadata.capabilities.<field>`, falling back to `_metadata.<field>` for the
 * rows seeded before the `capabilities` nesting.
 */
function capabilitiesOf(entity: AiModelEntity): CatalogueModelResponse['capabilities'] {
  const meta = asPlainObject(entity.metaData) ?? {};
  const caps = asPlainObject(meta.capabilities) ?? meta;
  const params = Array.isArray(caps.supportedGenerationParams)
    ? (caps.supportedGenerationParams as unknown[]).filter((entry): entry is string => typeof entry === 'string')
    : [];
  const ssml = typeof caps.supportsSsml === 'boolean' ? caps.supportsSsml : undefined;
  // The declared context window (owner directive 2026-09-18). A positive integer or nothing:
  // a 0/negative/NaN value is a mis-seeded row, and surfacing it would hand a caller a budget
  // that can only produce an empty prompt.
  const rawContext = caps.contextLength;
  const contextLength = typeof rawContext === 'number' && Number.isInteger(rawContext) && rawContext > 0 ? rawContext : undefined;
  // TASK-1036 W2 / OD-16 — the contract's `ModelCapabilities`. Every flag is PRESENT on the wire:
  // an absent (or mistyped) flag is `false` / `[]`, so the editor never has to re-decide what
  // "unknown" means. `reasoning` is the one optional member — absent means "not a reasoning model".
  const voices = Array.isArray(caps.voices)
    ? (caps.voices as unknown[]).filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
    : [];
  return {
    supportsTools: caps.supportsTools === true,
    supportsVision: caps.supportsVision === true,
    supportsAttachments: caps.supportsAttachments === true,
    voices,
    supportedGenerationParams: params,
    ...(typeof caps.reasoning === 'boolean' ? { reasoning: caps.reasoning } : {}),
    ...(ssml !== undefined ? { supportsSsml: ssml } : {}),
    ...(contextLength !== undefined ? { contextLength } : {}),
  };
}

/** Task types apps/text serves — the ones whose provider id apps/text registers under its own name. */
const TEXT_TASK_TYPES: ReadonlySet<string> = new Set([ModelTaskType.TEXT_GENERATION, ModelTaskType.SUMMARIZATION]);

/**
 * TASK-1085 — the provider as a test override's `{ provider, model }` names it: the id apps/text
 * registers for a text model (`azure` → `azure-openai`, the agent bench's own mapping), the row's
 * provider otherwise.
 */
function wireProviderOf(entity: AiModelEntity): string | null {
  if (!entity.provider) return null;
  return TEXT_TASK_TYPES.has(entity.taskType) ? textWireProvider(entity.provider) : entity.provider;
}

/**
 * The TENANT projection of a catalogue row (TASK-890 §3.7).
 *
 * Built field by field ON PURPOSE. `ModelResponse` carries the platform's own
 * storage identity and operator trail — `bucketPrefix`, `primaryObject`,
 * `manifestDigest`, `checksum`, `sourceUri`, `wireModelId`, `createdBy`,
 * `updatedBy`, `tenantId` — none of which is a tenant's business and several of
 * which name where the weights live. A spread-then-delete would leak the next
 * field somebody adds; this cannot, and the key set is pinned by a unit test.
 *
 * TASK-1085 (owner review of TASK-1080 C1 #28) — the PROVIDER-NATIVE id (`wireModelId`) is now
 * projected as `providerModelId`, beside `wireProvider`, so a "try with another model" picker can
 * fill a test override's `{ provider, model }`. It names the model to its vendor/engine, not where
 * the weights live; the locator (`sourceUri`) stays unprojected, so a row without a `wireModelId`
 * answers `null` rather than fall back to it.
 */
export function toCatalogueModel(entity: AiModelEntity, context: CatalogueModelContext): CatalogueModelResponse {
  return {
    id: entity.id,
    slug: entity.slug,
    name: entity.name,
    description: entity.description ?? null,
    taskType: entity.taskType,
    pipelineTag: MODEL_TASK_TYPE_TO_PIPELINE_TAG[entity.taskType] ?? 'other',
    providerId: context.providerId,
    provider: entity.provider ?? null,
    wireProvider: wireProviderOf(entity),
    providerModelId: entity.wireModelId ?? null,
    providerClass: context.providerClass,
    deploymentKind: entity.deploymentKind,
    availability: entity.availability,
    readiness: context.readiness,
    readinessCheckedAt: context.readinessCheckedAt,
    readinessDetail: context.readinessDetail,
    capabilities: capabilitiesOf(entity),
    asrProfile: asrProfileOf(entity),
    isPlatformDefaultFor: [...(context.isPlatformDefaultFor ?? [])],
    resourceStatus: entity.resourceStatus,
    usable: context.usable,
    unusableReason: context.unusableReason,
    notInPlan: context.notInPlan ?? false,
    optedOut: context.optedOut ?? false,
  };
}
