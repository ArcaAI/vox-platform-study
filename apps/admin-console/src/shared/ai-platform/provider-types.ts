/**
 * TASK-1166 (AC-A6) — the words for every provider type and cloud vendor, in ONE table shared by the
 * AI Platform screens (Providers, Overview, Inference activity, Task defaults).
 *
 * The self-hosted types and their behaviour come from `@arcaai/types` (`PROVIDER_TYPES`); this module
 * only adds the label a person reads. It is a `Record<ProviderTypeId, …>`, so a type added there fails
 * the typecheck here until it has a label. The cloud vendors are the gateway's `CLOUD_BYO_PROVIDERS`
 * ids for LLM (pinned by `features/ai-providers` tests).
 */
import type { ProviderTypeId } from '@arcaai/types';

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

export const CLOUD_VENDOR_IDS = ['azure', 'openai', 'anthropic', 'bedrock', 'vertex'] as const;
export type CloudVendorId = (typeof CLOUD_VENDOR_IDS)[number];

export const CLOUD_VENDOR_COPY: Readonly<Record<CloudVendorId, ProviderTypeCopy>> = {
  azure: { label: 'Azure OpenAI', summary: 'Your Azure OpenAI resource and its deployments.' },
  openai: { label: 'OpenAI', summary: 'An OpenAI organisation account.' },
  anthropic: { label: 'Anthropic', summary: 'An Anthropic account for Claude models.' },
  bedrock: { label: 'AWS Bedrock', summary: 'Models in your AWS account, by region.' },
  vertex: { label: 'Google Vertex AI', summary: 'Models in your Google Cloud project, by region.' },
};
