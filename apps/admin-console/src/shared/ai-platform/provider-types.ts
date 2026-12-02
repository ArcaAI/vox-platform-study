/**
 * TASK-1166 (AC-A6) — the words for every provider type and cloud vendor, in ONE table shared by the
 * AI Platform screens (Providers, Overview, Inference activity, Task defaults).
 *
 * The self-hosted types and their behaviour come from `@arcaai/types` (`PROVIDER_TYPES`); this module
 * only adds the label a person reads. It is a `Record<ProviderTypeId, …>`, so a type added there fails
 * the typecheck here until it has a label. The cloud vendors are the gateway's `CLOUD_BYO_PROVIDERS`
 * ids for LLM, speech-to-text and text-to-speech (pinned by `features/ai-providers` tests). TASK-1185:
 * the speech-only vendors belong here too, or no screen can add them.
 */
import { isProviderTypeId, providerTypeOfLegacyProvider, type ProviderTypeId } from '@arcaai/types';

export interface ProviderTypeCopy {
  label: string;
  /** One line under the name on the "Choose a provider type" step. */
  summary: string;
}

export const PROVIDER_TYPE_COPY: Readonly<Record<ProviderTypeId, ProviderTypeCopy>> = {
  ollama: { label: 'Ollama', summary: 'An Ollama server. HOPE can list, load and unload its models.' },
  'lm-studio': { label: 'LM Studio', summary: 'An LM Studio server. HOPE can load and unload models and set the serving profile.' },
  'hope-vllm': { label: 'HOPE vLLM', summary: 'A vLLM pool run by HOPE. Serves chat models and Whisper speech recognition.' },
  'hope-llama-cpp': { label: 'HOPE llama.cpp', summary: 'A llama.cpp server run by HOPE for quantised GGUF models.' },
  custom: { label: 'Custom (OpenAI-compatible)', summary: 'Any server that speaks the OpenAI API. Models are read from /v1/models.' },
};

export const CLOUD_VENDOR_IDS = ['azure', 'openai', 'anthropic', 'bedrock', 'vertex', 'sarvam', 'azure-speech', 'azure-foundry'] as const;
export type CloudVendorId = (typeof CLOUD_VENDOR_IDS)[number];

export const CLOUD_VENDOR_COPY: Readonly<Record<CloudVendorId, ProviderTypeCopy>> = {
  azure: { label: 'Azure OpenAI', summary: 'Your Azure OpenAI resource and its deployments.' },
  openai: { label: 'OpenAI', summary: 'An OpenAI organisation account.' },
  anthropic: { label: 'Anthropic', summary: 'An Anthropic account for Claude models.' },
  bedrock: { label: 'AWS Bedrock', summary: 'Models in your AWS account, by region.' },
  vertex: { label: 'Google Vertex AI', summary: 'Models in your Google Cloud project, by region.' },
  sarvam: { label: 'Sarvam', summary: 'A Sarvam account for Indian-language speech recognition and speech.' },
  'azure-speech': { label: 'Azure Speech', summary: 'Your Azure Speech resource for speech recognition, by region.' },
  'azure-foundry': { label: 'Azure AI Foundry', summary: 'An Azure AI Foundry resource for speech recognition.' },
};

/**
 * Platform-run or tenant-run servers that are neither a provider type nor a legacy engine, as the SYSTEM
 * seed registers them (`built-in` bundled models, in-process TTS, the embeddings server) plus the
 * tenant `openai-compatible` row. Every other provider id is a vendor account — Azure Speech, Azure
 * Foundry, Sarvam, and any vendor the console does not know by name — so it reads as Cloud. This is
 * "is this a cloud vendor", not "may a tenant bring a key" (`CLOUD_BYO_PROVIDERS` answers that).
 */
export const OTHER_SELF_HOSTED_PROVIDER_IDS: ReadonlySet<string> = new Set(['openai-compatible', 'built-in', 'kokoro', 'indic_parler', 'indic_f5', 'tei-embed']);

export type ProviderKind = 'self-hosted' | 'cloud';

/** The ONE derivation of Self-hosted vs Cloud, used by the Providers and Overview screens. */
export function providerKindOf(row: { provider: string; providerType?: string | null }): ProviderKind {
  if (row.providerType && isProviderTypeId(row.providerType)) return 'self-hosted';
  if (providerTypeOfLegacyProvider(row.provider) || OTHER_SELF_HOSTED_PROVIDER_IDS.has(row.provider)) return 'self-hosted';
  return 'cloud';
}
