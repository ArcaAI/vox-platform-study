import type { CreateModelRequest } from '../api/types';

/**
 * BUG-099 — what a platform cloud row IS, for `POST admin/ai-models`.
 *
 * A cloud row has no weights, so the only facts an admin supplies are the vendor, the vendor's model
 * id, the task and a name. Everything else follows, and it must follow the way a tenant's declared
 * model does (`byo-model-declaration.ts` in @arcaai/applications) so one vendor model reaches the same
 * loader whichever tier registered it. No route serves these facts and the console cannot import that
 * package, so they are mirrored here and pinned to it by
 * `tests/contracts/cloud-model-registration.bug099.contract.test.ts`. No imports beyond types: that
 * test loads this file outside the console's path aliases.
 */

/** The capabilities a registry row can serve from a vendor. Mirrors `BYO_DECLARABLE_SERVICES`. */
export const CLOUD_MODEL_SERVICES = ['llm', 'stt', 'tts'] as const;
export type CloudModelService = (typeof CLOUD_MODEL_SERVICES)[number];

const SERVED_BY: Record<CloudModelService, string> = { llm: 'text', stt: 'stt', tts: 'tts' };

const CATEGORY: Record<CloudModelService, CreateModelRequest['category']> = { llm: 'NLP', stt: 'AUDIO', tts: 'AUDIO' };

/** Keyed by capability too: `azure` is Azure OpenAI under `llm` and Azure Speech under `tts`. */
const LIBRARY: Record<string, string> = {
  'llm:azure': 'azure-openai',
  'llm:openai': 'openai',
  'llm:anthropic': 'anthropic',
  'llm:bedrock': 'bedrock',
  'llm:vertex': 'vertex',
  'stt:azure-speech': 'azure-speech',
  'stt:azure-foundry': 'azure-foundry',
  'stt:openai': 'openai',
  'stt:sarvam': 'sarvam',
  'tts:azure': 'azure-speech',
  'tts:sarvam': 'sarvam',
};

export function cloudLibraryFor(service: CloudModelService, provider: string): string | null {
  return LIBRARY[`${service}:${provider}`] ?? null;
}

/** The longest slug `CreateModelRequest` accepts. */
const SLUG_MAX_LENGTH = 100;

/** The registry's slug grammar (`CreateModelRequest.slug`). */
const SLUG_PATTERN = /^[a-z0-9]+(?:[-_.][a-z0-9]+)*$/;

export function isValidModelSlug(slug: string): boolean {
  return slug.length >= 2 && slug.length <= SLUG_MAX_LENGTH && SLUG_PATTERN.test(slug);
}

function sluggable(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Whether a vendor model id carries anything a slug can be derived from. */
export function hasSluggableContent(vendorModelId: string): boolean {
  return sluggable(vendorModelId).length > 0;
}

/**
 * `<provider>-<vendor model id>` in the slug grammar the Hub and Local suggestions use. The provider
 * prefix is what those two do not need: the same vendor id exists on two vendors (`gpt-4o` on OpenAI
 * and on Azure), while a Hub repo name does not.
 */
export function cloudModelSlug(provider: string, vendorModelId: string): string {
  return `${sluggable(provider)}-${sluggable(vendorModelId)}`.slice(0, SLUG_MAX_LENGTH).replace(/-+$/g, '');
}

/**
 * The request body. `source: 'LOCAL'` and `format: 'CLOUD_API'` are what the enums offer a row with no
 * artifact, the same values the seeded and declared cloud rows hold. `sourceUri` repeats the wire id
 * because the column is required and, for a vendor model, the locator and the routed id are one string.
 */
export function buildCloudModelRequest(input: {
  service: CloudModelService;
  provider: string;
  library: string;
  wireModelId: string;
  name: string;
  taskType: string;
  slug: string;
}): CreateModelRequest {
  return {
    name: input.name,
    slug: input.slug,
    category: CATEGORY[input.service],
    taskType: input.taskType,
    modelType: 'BASE_MODEL',
    source: 'LOCAL',
    sourceUri: input.wireModelId,
    format: 'CLOUD_API',
    libraryName: input.library,
    servedBy: SERVED_BY[input.service],
    deploymentKind: 'CLOUD',
    wireModelId: input.wireModelId,
    provider: input.provider,
    computeType: 'cloud',
  };
}
