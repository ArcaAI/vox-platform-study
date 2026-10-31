'use client';

/**
 * TASK-1114 AC-4 — the decrypted messages of one LLM call, read from its stored composed-prompt
 * record through the BFF proxy (`GET admin/composed-prompts/:id`, an audited read).
 *
 * Mirrors `features/consultations/api` (client fn + query key + TanStack Query hook); shared code
 * may not import a feature, so the small client is restated here. 4xx answers are deterministic and
 * never retried (`retryQuery`): 403 = the caller lacks Tenant admin, 404 = not recorded (recording
 * is best effort) or not this tenant's (404-over-403).
 */
import { useQuery } from '@tanstack/react-query';
import { GatewayError, getJson, retryQuery } from '@/shared/api';

/** `GET admin/composed-prompts/:id` — the fields the inspector reads. */
export interface ComposedPromptMessages {
  id: string;
  system: string;
  user: string;
  provider?: string;
  phase?: string;
  agentSlug?: string | null;
  locality?: 'local' | 'cloud';
  createdAt?: string;
}

export const composedPromptKeys = {
  root: ['run-inspector', 'composed-prompt'] as const,
  detail: (id: string) => [...composedPromptKeys.root, id] as const,
};

export function getComposedPromptMessages(id: string): Promise<ComposedPromptMessages> {
  return getJson(`admin/composed-prompts/${encodeURIComponent(id)}`);
}

export type ComposedPromptState = 'idle' | 'loading' | 'ready' | 'forbidden' | 'not-recorded' | 'error';

export interface UseComposedPromptResult {
  state: ComposedPromptState;
  record: ComposedPromptMessages | undefined;
  retry: () => void;
}

/** Fetches only when `id` is set (opening the Messages tab of a recorded call). */
export function useComposedPrompt(id: string | null | undefined): UseComposedPromptResult {
  const query = useQuery({
    queryKey: composedPromptKeys.detail(id ?? ''),
    queryFn: () => getComposedPromptMessages(id ?? ''),
    enabled: !!id,
    retry: retryQuery,
    staleTime: 5 * 60_000,
  });

  let state: ComposedPromptState;
  if (!id) state = 'idle';
  else if (query.isPending) state = 'loading';
  else if (query.isError) {
    const status = query.error instanceof GatewayError ? query.error.status : undefined;
    state = status === 403 ? 'forbidden' : status === 404 ? 'not-recorded' : 'error';
  } else state = 'ready';

  return { state, record: query.data, retry: () => void query.refetch() };
}
