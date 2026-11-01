import type { ListParams } from '@/shared/api';
import type { AgentRunHistoryFilters, AgentTask } from './types';

/** Query-key factory — every key roots at ['agent-entities'] (the prompt-template feature owns ['prompt-templates']). */
export const agentKeys = {
  root: ['agent-entities'] as const,
  list: (task?: AgentTask) => [...agentKeys.root, 'list', task ?? 'all'] as const,
  /**
   * TASK-965 — the LINEAGE register (`GET admin/agents/lineages`). Keyed by the serialized
   * params because the route is server-paged: two pages of the same list are two cache entries,
   * and `useInvalidateAgents` still drops both (every key roots at `agentKeys.root`).
   */
  lineages: (params?: ListParams) => [...agentKeys.root, 'lineages', params ?? {}] as const,
  /** One lineage resolved by slug — the deep-link path, when the row is not on the open page. */
  lineageBySlug: (slug: string) => [...agentKeys.root, 'lineage', slug] as const,
  detail: (id: string) => [...agentKeys.root, 'detail', id] as const,
  versions: (id: string) => [...agentKeys.root, 'versions', id] as const,
  assignments: (task?: AgentTask) => [...agentKeys.root, 'assignments', task ?? 'all'] as const,
  departments: () => [...agentKeys.root, 'departments'] as const,
  /** TASK-1080 C1 #15 — which published workflows pin `slug` vN. */
  versionUsage: (slug: string, versionNumber: number) => [...agentKeys.root, 'version-usage', slug, versionNumber] as const,
  /** TASK-1080 C1 #2 — a speech-to-text test job, polled until terminal. */
  transcriptionJob: (id: string) => [...agentKeys.root, 'transcription-job', id] as const,
  /** TASK-1086 — the lineage's run history, per filter set (an infinite query: one entry, many pages). */
  runs: (slug: string, filters: AgentRunHistoryFilters) => [...agentKeys.root, 'runs', slug, filters] as const,
  /** TASK-1086 — one run, MASKED. A revealed read is never cached (it is a mutation). */
  run: (slug: string, runId: string) => [...agentKeys.root, 'run', slug, runId] as const,
  /** TASK-1114 (review U-2) — `{ connectionId: name }` for the Run Inspector, both tiers. */
  runConnectionNames: () => [...agentKeys.root, 'run-connection-names'] as const,
};
