import type { ProviderService } from '../api/types';

/** The human name of each service a custom endpoint can serve (TASK-1150). */
export const SELF_HOST_SERVICE_LABEL: Partial<Record<ProviderService, string>> & Record<'llm' | 'stt' | 'tts', string> = {
  llm: 'Text generation',
  stt: 'Speech-to-text',
  tts: 'Text-to-speech',
};
