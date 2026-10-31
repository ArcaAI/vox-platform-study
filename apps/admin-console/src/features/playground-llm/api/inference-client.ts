/**
 * LLM Playground → NER tab. Hits the user-plane
 * `/ai/*` gateway proxy over the BFF (`/api/hope/ai/*`). Requests are camelCase
 * (the gateway DTO maps to the upstream snake_case); responses are the Python
 * services' shapes, proxied verbatim — keep them snake_case in ./types.ts.
 */

import { postJson } from '@/shared/api';
import type { NerResult } from './types';

export function extractEntities(body: { text: string; aggregationStrategy?: string; language?: string }): Promise<NerResult> {
  return postJson('text-analyses/entities', body);
}
