import { providerTypeOfLegacyProvider } from '../ai-provider-connection/constants';
import type { ProviderTypeId } from '../ai-provider-connection/constants';

/** TASK-1173 OD-2: readable provider-type names (`@arcaai/types` carries ids, not labels). */
const PROVIDER_TYPE_LABELS: Record<ProviderTypeId, string> = {
  ollama: 'Ollama',
  'lm-studio': 'LM Studio',
  'hope-vllm': 'HOPE vLLM',
  'hope-llama-cpp': 'HOPE llama.cpp',
  custom: 'Custom endpoint',
};

/** The provider-type label of a connection's `provider` id, or null when it is not a known engine type. */
export function providerTypeLabelOf(provider: string): string | null {
  const type = providerTypeOfLegacyProvider(provider);
  return type ? PROVIDER_TYPE_LABELS[type] : null;
}
