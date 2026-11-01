'use client';

import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import {
  activateAgent,
  cloneAgent,
  createAgent,
  createAgentAssignment,
  deleteAgent,
  archiveAgentLineage,
  cancelAgentRun,
  deprecateAgent,
  restoreAgentLineage,
  exportAgent,
  finalizeAgentTest,
  getAgent,
  getAgentRun,
  getAgentTranscriptionJob,
  getAgentVersionUsage,
  getAgentLineageBySlug,
  importAgent,
  listAgentAssignments,
  listAgentLineages,
  listAgentRuns,
  listAgentVersions,
  listAgents,
  listRunConnections,
  listRunPlatformConnections,
  listDepartments,
  newAgentVersion,
  publishAgent,
  removeAgentAssignment,
  testAgent,
  updateAgent,
  updateAgentAssignment,
  validateAgent,
} from './client';
import type { AgentLineageListParams } from './client';
import { agentKeys } from './keys';
import { TERMINAL_TRANSCRIPTION_STATUSES } from './types';
import type {
  AgentLineage,
  RunConnectionRow,
  AgentRunHistoryFilters,
  AgentTask,
  CloneAgentRequest,
  CreateAgentRequest,
  FinalizeAgentTestRequest,
  ImportAgentRequest,
  NewAgentVersionRequest,
  PublishAgentRequest,
  TestAgentRequest,
  UpdateAgentRequest,
  UpsertAgentAssignmentRequest,
} from './types';

export function useAgents(task?: AgentTask) {
  return useQuery({ queryKey: agentKeys.list(task), queryFn: () => listAgents(task) });
}

/**
 * TASK-965 — the grid's read: one row per LINEAGE, server-paged. `keepPreviousData` so paging or
 * re-filtering keeps the last page on screen (the grid's `isBusy` says it is refreshing) instead
 * of flashing the skeleton — the pattern `useModelsPaginated` established.
 */
export function useAgentLineages(params?: AgentLineageListParams) {
  return useQuery({ queryKey: agentKeys.lineages(params), queryFn: () => listAgentLineages(params), placeholderData: keepPreviousData });
}

/**
 * The deep-link resolver: a `/agents?slug=…` link can name a lineage that is not on the page the
 * grid loaded, so the drawer falls back to this ONE-row read. `enabled` is the caller's, because
 * the screen already holds the row when it came from the open page.
 */
export function useAgentLineageBySlug(slug: string | null, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: agentKeys.lineageBySlug(slug ?? ''),
    queryFn: () => getAgentLineageBySlug(slug as string),
    enabled: !!slug && (options?.enabled ?? true),
  });
}

export function useAgent(id: string | null) {
  return useQuery({ queryKey: agentKeys.detail(id ?? ''), queryFn: () => getAgent(id as string), enabled: !!id });
}

export function useAgentVersions(id: string | null) {
  return useQuery({ queryKey: agentKeys.versions(id ?? ''), queryFn: () => listAgentVersions(id as string), enabled: !!id });
}

/**
 * TASK-965 — every version of ONE lineage, for the drawer's Versions tab.
 *
 * `GET admin/agents/{id}/versions` is addressed by a version ROW ID, not by the slug, and the
 * lineage row carries an id only for its ACTIVE version and its OPEN DRAFT. A lineage whose
 * versions are all published-but-inactive, or all deprecated, therefore has no anchor id on the
 * wire at all — and that is precisely the lineage an admin opens in order to ACTIVATE one. The
 * fallback is the per-version list route (narrowed by task, folded to this slug here), which is
 * what the screen read before the register existed. Remove it the day the register carries a
 * version id of its own, or the versions route accepts a slug.
 */
export function useAgentLineageVersions(lineage: AgentLineage | null) {
  const anchorId = lineage?.active?.id ?? lineage?.draft?.id ?? null;
  const slug = lineage?.slug ?? null;
  const task = lineage?.task;
  return useQuery({
    queryKey: [...agentKeys.root, 'lineage-versions', slug ?? '', anchorId ?? ''] as const,
    queryFn: async () => {
      if (anchorId) return listAgentVersions(anchorId);
      const all = await listAgents(task);
      return all.filter((row) => row.slug === slug);
    },
    enabled: !!slug,
  });
}

export function useAgentAssignments(task?: AgentTask) {
  return useQuery({ queryKey: agentKeys.assignments(task), queryFn: () => listAgentAssignments(task) });
}

export function useDepartments() {
  return useQuery({ queryKey: agentKeys.departments(), queryFn: listDepartments, staleTime: 60_000 });
}

function useInvalidateAgents() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: agentKeys.root });
}

export function useCreateAgent() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: (body: CreateAgentRequest) => createAgent(body), onSuccess: invalidate });
}

export function useUpdateAgent() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: ({ id, patch, etag }: { id: string; patch: UpdateAgentRequest; etag: string }) => updateAgent(id, patch, etag), onSuccess: invalidate });
}

export function useDeleteAgent() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: (id: string) => deleteAgent(id), onSuccess: invalidate });
}

export function useValidateAgent() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: (id: string) => validateAgent(id), onSuccess: invalidate });
}

export function usePublishAgent() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: ({ id, body }: { id: string; body?: PublishAgentRequest }) => publishAgent(id, body ?? {}), onSuccess: invalidate });
}

export function useNewAgentVersion() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: ({ id, body }: { id: string; body?: NewAgentVersionRequest }) => newAgentVersion(id, body ?? {}), onSuccess: invalidate });
}

/** TASK-1094 M11 (OD-1) — archive / restore a lineage; both move rows between the live and archived registers. */
export function useArchiveAgentLineage() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: (slug: string) => archiveAgentLineage(slug), onSuccess: invalidate });
}

export function useRestoreAgentLineage() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: (slug: string) => restoreAgentLineage(slug), onSuccess: invalidate });
}

export function useDeprecateAgent() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: (id: string) => deprecateAgent(id), onSuccess: invalidate });
}

/**
 * TASK-965 (OD-965-1) — rollback. The invalidation is the whole point: activating vN demotes its
 * sibling server-side, so the lineage register, the version list and every open detail read are
 * all stale the moment it returns. `useInvalidateAgents` drops the whole `agent-entities`
 * namespace, which is exactly the blast radius of a moved pointer.
 */
export function useActivateAgent() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: (id: string) => activateAgent(id), onSuccess: invalidate });
}

// TASK-884 — portability. Export is a MUTATION rather than a query on purpose: it is an action
// a person takes (a download), not state the screen renders, so it must not be cached, refetched
// on focus, or run because a drawer opened.
export function useExportAgent() {
  return useMutation({ mutationFn: ({ slug, versionNumber }: { slug: string; versionNumber?: number }) => exportAgent(slug, versionNumber) });
}

export function useCloneAgent() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: ({ slug, body }: { slug: string; body: CloneAgentRequest }) => cloneAgent(slug, body), onSuccess: invalidate });
}

export function useImportAgent() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: (body: ImportAgentRequest) => importAgent(body), onSuccess: invalidate });
}

export function useUpsertAgentAssignment() {
  const invalidate = useInvalidateAgents();
  return useMutation({
    mutationFn: ({ body, etag }: { body: UpsertAgentAssignmentRequest; etag?: string }) => (etag ? updateAgentAssignment(body, etag).then((r) => r.data) : createAgentAssignment(body)),
    onSuccess: invalidate,
  });
}

export function useRemoveAgentAssignment() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: ({ id, version, reason }: { id: string; version: number; reason?: string }) => removeAgentAssignment(id, version, reason), onSuccess: invalidate });
}

// TASK-890 §3.8 — the draft-agent test bench. Neither mutation invalidates the agent list: a
// test run touches nothing on the row (findings, tokens, output are all ephemeral to the call).

export function useTestAgent() {
  return useMutation({ mutationFn: ({ id, body }: { id: string; body?: TestAgentRequest }) => testAgent(id, body) });
}

export function useFinalizeAgentTest() {
  return useMutation({ mutationFn: ({ id, body }: { id: string; body: FinalizeAgentTestRequest }) => finalizeAgentTest(id, body) });
}

/**
 * TASK-1080 C1 #15 — the pin count behind the Deprecate and Delete dialogs. Read only while one of
 * them is open (`enabled`), fresh each time (a workflow may have been published since).
 */
export function useAgentVersionUsage(slug: string | null, versionNumber: number | null, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: agentKeys.versionUsage(slug ?? '', versionNumber ?? 0),
    queryFn: () => getAgentVersionUsage(slug as string, versionNumber as number),
    enabled: !!slug && versionNumber !== null && (options?.enabled ?? true),
    staleTime: 0,
  });
}

/** TASK-1080 C1 #2 — a speech-to-text test job, polled every 1.5 s until it is terminal. */
export function useAgentTranscriptionJob(id: string | null) {
  return useQuery({
    queryKey: agentKeys.transcriptionJob(id ?? ''),
    queryFn: () => getAgentTranscriptionJob(id as string),
    enabled: !!id,
    staleTime: 0,
    refetchInterval: (query) => (query.state.data && TERMINAL_TRANSCRIPTION_STATUSES.includes(query.state.data.status) ? false : 1500),
  });
}

/** TASK-1086 — the page size of the Runs tab (Load more fetches the next one). */
export const AGENT_RUNS_PAGE_SIZE = 20;

/** TASK-1086 — the lineage's run history, keyset-paged: `fetchNextPage` is Load more. */
export function useAgentRuns(slug: string | null, filters: AgentRunHistoryFilters) {
  return useInfiniteQuery({
    queryKey: agentKeys.runs(slug ?? '', filters),
    queryFn: ({ pageParam }) => listAgentRuns(slug as string, { ...filters, cursor: pageParam, limit: AGENT_RUNS_PAGE_SIZE }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.hasMore ? last.nextCursor : null),
    enabled: !!slug,
  });
}

/** TASK-1086 — one run, masked. */
export function useAgentRun(slug: string | null, runId: string | null) {
  return useQuery({
    queryKey: agentKeys.run(slug ?? '', runId ?? ''),
    queryFn: () => getAgentRun(slug as string, runId as string),
    enabled: !!slug && !!runId,
  });
}

/**
 * TASK-1086 — reveal one run's input and output. A MUTATION, not a query: the unmasked payload lives
 * only in this component's state (never the shared cache), and every call is one audited read.
 */
export function useRevealAgentRun() {
  return useMutation({ mutationFn: ({ slug, runId }: { slug: string; runId: string }) => getAgentRun(slug, runId, true) });
}

/** TASK-1114 OD-5 — Stop on the studio's Live run. */
export function useCancelAgentRun() {
  return useMutation({ mutationFn: ({ slug, runId }: { slug: string; runId: string }) => cancelAgentRun(slug, runId) });
}

const RUN_CONNECTION_SERVICES = ['llm', 'stt', 'tts'] as const;

/**
 * TASK-1114 AC-3 (review U-2) — `{ connectionId: name }` for the Run Inspector, so a model call
 * names the account it ran on. Both tiers of the cascade: the tenant's own rows (its name, else
 * the slug) and the platform rows it inherits (`Platform · <provider>`), the same labels the
 * consumption screen uses. A failed or forbidden read degrades to no names — the inspector then
 * shows the id, which still tells two accounts apart.
 */
export function useRunConnectionNames(): Readonly<Record<string, string>> {
  const query = useQuery({
    queryKey: agentKeys.runConnectionNames(),
    queryFn: async () => {
      const [tenant, platform] = await Promise.all([
        Promise.all(RUN_CONNECTION_SERVICES.map((service) => listRunConnections(service).catch(() => [] as RunConnectionRow[]))),
        Promise.all(RUN_CONNECTION_SERVICES.map((service) => listRunPlatformConnections(service).catch(() => ({}) as { connections?: RunConnectionRow[] }))),
      ]);
      return { tenant: tenant.flat(), platform: platform.flatMap((defaults) => defaults.connections ?? []) };
    },
    retry: false,
    staleTime: 5 * 60_000,
  });
  return useMemo(() => {
    const names: Record<string, string> = {};
    for (const row of query.data?.platform ?? []) if (row.id) names[row.id] = `Platform · ${row.provider}`;
    for (const row of query.data?.tenant ?? []) if (row.id) names[row.id] = row.name?.trim() || row.slug || row.provider;
    return names;
  }, [query.data]);
}
