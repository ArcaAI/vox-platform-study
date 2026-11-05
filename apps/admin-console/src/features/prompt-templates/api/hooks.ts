'use client';

/**
 * TanStack Query v5 hooks for the agents surface. Mutations invalidate the
 * whole ['agents'] namespace — an admin console prefers fresh reads over
 * cache cleverness (rule 13). The deliberate exceptions: useTestTemplate and
 * useFinalizeTemplateTest invalidate NOTHING — the ack writes nothing at all,
 * and the finalize result carries the row's new OCC version directly.
 */

import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  activateVersion,
  approveTemplate,
  assignDepartment,
  createTemplate,
  deleteTemplate,
  diffVersions,
  finalizeTemplateTest,
  getTemplate,
  getUsageAnalytics,
  getUsageStats,
  getUserLabel,
  getWhereUsed,
  listAgentEvalRuns,
  listDepartments,
  listEvalGoldenCases,
  listEvalGoldenSets,
  listTemplates,
  listUsageRecords,
  listVersions,
  runGoldenSetEval,
  testTemplate,
  updateTemplate,
} from './client';
import { promptTemplateEvalKeys, promptTemplateKeys } from './keys';
import type {
  AssignDepartmentRequest,
  CreateTemplateRequest,
  ListEvalGoldenCasesParams,
  ListEvalGoldenSetsParams,
  ListTemplatesParams,
  ListUsageRecordsParams,
  ScreeningOverrideInput,
  TestTemplateRequest,
  InlinePromptEdit,
  UpdateTemplateRequest,
} from './types';

export function useTemplates(params?: ListTemplatesParams) {
  return useQuery({ queryKey: promptTemplateKeys.list(params), queryFn: () => listTemplates(params), placeholderData: keepPreviousData });
}

/** Detail read: `data.data` is the template, `data.etag` feeds PATCH/test. */
export function useTemplate(id: string) {
  return useQuery({ queryKey: promptTemplateKeys.detail(id), queryFn: () => getTemplate(id), enabled: !!id });
}

export function useVersions(id: string) {
  return useQuery({ queryKey: promptTemplateKeys.versions(id), queryFn: () => listVersions(id), enabled: !!id });
}

/** Diff of two picked versions; held off until both sides differ. */
export function useVersionDiff(id: string, from: number | null, to: number | null) {
  return useQuery({
    queryKey: promptTemplateKeys.diff(id, from ?? 0, to ?? 0),
    queryFn: () => diffVersions(id, from as number, to as number),
    enabled: !!id && from !== null && to !== null && from !== to,
  });
}

export function useUsageStats(id: string) {
  return useQuery({ queryKey: promptTemplateKeys.usage(id), queryFn: () => getUsageStats(id), enabled: !!id });
}

/**
 * TASK-1081 — what still uses the template. Always re-read when a consumer mounts (`staleTime: 0`):
 * it backs a destructive confirm, and a consequence list that is minutes old is worse than none.
 */
export function useWhereUsed(id: string) {
  return useQuery({ queryKey: promptTemplateKeys.whereUsed(id), queryFn: () => getWhereUsed(id), enabled: !!id, staleTime: 0, retry: false });
}

export function useUsageAnalytics(promptTemplateId?: string) {
  return useQuery({ queryKey: promptTemplateKeys.analytics(promptTemplateId), queryFn: () => getUsageAnalytics(promptTemplateId) });
}

export function useUsageRecords(params?: ListUsageRecordsParams) {
  return useQuery({ queryKey: promptTemplateKeys.usageRecords(params), queryFn: () => listUsageRecords(params), placeholderData: keepPreviousData });
}

export function useDepartments() {
  return useQuery({ queryKey: promptTemplateKeys.departments(), queryFn: listDepartments });
}

function useInvalidateAgents() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: promptTemplateKeys.root });
}

export function useCreateTemplate() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: (body: CreateTemplateRequest) => createTemplate(body), onSuccess: invalidate });
}

export function useUpdateTemplate() {
  const invalidate = useInvalidateAgents();
  return useMutation({
    mutationFn: ({ id, patch, etag }: { id: string; patch: UpdateTemplateRequest; etag: string }) => updateTemplate(id, patch, etag),
    onSuccess: invalidate,
  });
}

export function useDeleteTemplate() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: (id: string) => deleteTemplate(id), onSuccess: invalidate });
}

export function useActivateVersion() {
  const invalidate = useInvalidateAgents();
  return useMutation({
    mutationFn: ({ id, versionNumber }: { id: string; versionNumber: number }) => activateVersion(id, versionNumber),
    onSuccess: invalidate,
  });
}

/**
 * Clinical approval, ported from `/prompt-studio`.
 * Invalidates the whole agents root: an approval flips `status` on the row AND
 * pins a new PromptVersion, so list, detail and versions all go stale.
 */
export function useApproveTemplate() {
  const invalidate = useInvalidateAgents();
  return useMutation({
    mutationFn: ({ id, reason, etag, override }: { id: string; reason?: string; etag: string; override?: ScreeningOverrideInput }) =>
      approveTemplate(id, reason, etag, override),
    onSuccess: invalidate,
  });
}

/**
 * Test run ACK (BUG-018): returns immediately with the resolved provider/model
 * plus either the assembled prompt (dry run) or the TEXT task to stream. No
 * cache invalidation — nothing is written yet (see `useFinalizeTemplateTest`).
 */
export function useTestTemplate() {
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: TestTemplateRequest }) => testTemplate(id, body),
  });
}

/**
 * Persists a completed test run's score/output. This IS the OCC write, so it
 * carries If-Match; its result returns the row's new version. Deliberately no
 * invalidation for the same reason the ack has none — the caller already holds
 * the fresh row.
 */
export function useFinalizeTemplateTest() {
  return useMutation({
    mutationFn: ({
      id,
      taskId,
      etag,
      versionNumber,
      inline,
    }: {
      id: string;
      taskId: string;
      etag: string;
      versionNumber?: number;
      inline?: InlinePromptEdit;
    }) => finalizeTemplateTest(id, taskId, etag, versionNumber, inline),
  });
}

export function useAssignDepartment() {
  const invalidate = useInvalidateAgents();
  return useMutation({ mutationFn: (body: AssignDepartmentRequest) => assignDepartment(body), onSuccess: invalidate });
}

// ---------------------------------------------------------------------------
// DepartmentAgent — the Agent Catalog rows. A separate root
// (['department-agents']) from the PromptTemplate `promptTemplateKeys` above, so
// mutations here never invalidate the unrelated template cache.
// ---------------------------------------------------------------------------

/**
 * Golden sets for the Settings-tab picker, the Eval panel's name lookup, and
 * the Test Bench's "Golden case" example-data source. `options.enabled`
 * defers the read until a caller (e.g. the Test Bench) actually needs it.
 */
export function useEvalGoldenSets(params?: ListEvalGoldenSetsParams, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: promptTemplateEvalKeys.goldenSets(params),
    queryFn: () => listEvalGoldenSets(params),
    enabled: options?.enabled ?? true,
  });
}

/**
 * A golden set's cases (PHI-safe metadata) for the Test Bench's "Golden case"
 * combobox — disabled until a golden set is picked.
 */
export function useEvalGoldenCases(goldenSetId: string | null, params?: ListEvalGoldenCasesParams) {
  return useQuery({
    queryKey: promptTemplateEvalKeys.goldenCases(goldenSetId ?? '', params),
    queryFn: () => listEvalGoldenCases(goldenSetId as string, params),
    enabled: !!goldenSetId,
    retry: false,
  });
}

/**
 * Runs for ONE golden set (the Eval panel's "last runs" list) — disabled
 * until an agent with an attached golden set is selected.
 */
export function useAgentEvalRuns(goldenSetId: string | null, limit = 5) {
  const params = { goldenSetId: goldenSetId ?? undefined, limit };
  return useQuery({
    queryKey: promptTemplateEvalKeys.evalRuns(params),
    queryFn: () => listAgentEvalRuns(params),
    enabled: !!goldenSetId,
  });
}

/** Synchronous manual run-now — invalidates the eval-gated-promotion root so the "last runs" list refetches. */
export function useRunGoldenSetEval() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (goldenSetId: string) => runGoldenSetEval(goldenSetId),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: promptTemplateEvalKeys.root }),
  });
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * TASK-1080 F17 — resolves the user ids a version history names (`changedBy`) to usernames.
 * Only UUID-shaped values are looked up (a value that is already a name is shown as is), a failed
 * lookup silently falls back to the raw value, and results are cached for the session — a username
 * is not something an admin needs refreshed on every mutation.
 */
export function useUserLabels(ids: ReadonlyArray<string | null | undefined>): ReadonlyMap<string, string> {
  const unique = [...new Set(ids.filter((id): id is string => !!id && UUID_PATTERN.test(id)))];
  const results = useQueries({
    queries: unique.map((id) => ({
      queryKey: ['prompt-template-user-label', id] as const,
      queryFn: () => getUserLabel(id),
      staleTime: 5 * 60 * 1000,
      retry: false,
    })),
  });
  const labels = new Map<string, string>();
  results.forEach((result, index) => {
    if (result.data?.username) labels.set(unique[index] as string, result.data.username);
  });
  return labels;
}
