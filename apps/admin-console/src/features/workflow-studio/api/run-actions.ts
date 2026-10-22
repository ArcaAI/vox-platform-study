'use client';

/**
 * TASK-1080 lane C3a — the Test tab's run ACTIONS and the Integration tab's webhook secret.
 *
 * Kept in the studio feature (not `shared/sandbox/api`, which another lane owns) so the Test tab
 * can act on a run it is watching:
 *
 * | Action | Route |
 * |---|---|
 * | a Human-review node's live state (F-01) | `GET workflows/:slug/runs/:runId/reviews/:nodeId` |
 * | decide it (F-01) | `POST workflows/:slug/runs/:runId/reviews/:nodeId/decide` `{ decision, comment?, editedPayload? }` |
 * | resume a guardrail hold (F-01) | `POST consultations/:id/guardrail-hold/resume` `{ noticeId, resolution }` (If-Match on the consultation) |
 * | this workflow's recent test runs (F-06) | `GET admin/workflow-runs?workflowSlug&includeSandbox=true` |
 * | issue / rotate the inbound webhook secret (F-09) | `POST admin/workflow-definitions/slug/:slug/webhook-secret` (shown once) |
 *
 * The review routes are the BUSINESS plane (`workflows/…`). A sandbox run is recorded with its
 * workflow's slug, so the same ownership check answers for it; when the tenant has the workflow
 * API turned off the gateway answers "not found" for every run, and the panel says so.
 */
import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HoldResolution } from '@arcaai/types';
import { getJson, getWithEtag, postJson, request, versionFromEtag, type CursorPaginated } from '@/shared/api';
import { workflowStudioKeys } from './keys';

const runPath = (slug: string, runId: string) => `workflows/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}`;

/** `WorkflowReviewResponse`. `exists: false` = not reached yet, or already settled — never "approved". */
export interface WorkflowRunReview {
  runId: string;
  nodeId: string;
  exists: boolean;
  phase: string | null;
  escalations: number | null;
  decided: boolean;
  decision: 'approved' | 'rejected' | null;
}

export interface ReviewDecisionBody {
  decision: 'approved' | 'rejected';
  comment?: string;
  editedPayload?: Record<string, unknown>;
}

export interface ReviewDecisionResult {
  runId: string;
  nodeId: string;
  decision: 'approved' | 'rejected';
  signaled: boolean;
  reviewerId: string | null;
}

export function getRunReview(slug: string, runId: string, nodeId: string): Promise<WorkflowRunReview> {
  return getJson(`${runPath(slug, runId)}/reviews/${encodeURIComponent(nodeId)}`);
}

export function decideRunReview(slug: string, runId: string, nodeId: string, body: ReviewDecisionBody): Promise<ReviewDecisionResult> {
  return postJson(`${runPath(slug, runId)}/reviews/${encodeURIComponent(nodeId)}/decide`, body);
}

/** The consultation's version is read fresh: the run's trace carries none. */
export async function resumeRunGuardrailHold(consultationId: string, noticeId: string, resolution: HoldResolution): Promise<unknown> {
  const path = `consultations/${encodeURIComponent(consultationId)}`;
  const { data, etag } = await getWithEtag<{ version?: number }>(path);
  const version = etag ? versionFromEtag(etag) : data?.version;
  if (typeof version !== 'number') throw new Error('The test consultation could not be read. Try again.');
  return (await request(`${path}/guardrail-hold/resume`, { method: 'POST', body: { noticeId, resolution }, etag: `"${version}"` })).data;
}

/** One row of `GET admin/workflow-runs` (the fields the Test tab reads). */
export interface RecentTestRun {
  runId: string;
  status: string;
  isSandbox: boolean;
  startedAt: string;
  endedAt: string | null;
  workflowVersionNumber: number;
  trigger: string;
}

export function listRecentTestRuns(slug: string, limit = 10): Promise<CursorPaginated<RecentTestRun>> {
  return getJson('admin/workflow-runs', { workflowSlug: slug, includeSandbox: true, limit });
}

export interface WebhookSecret {
  slug: string;
  secret: string;
  rotatedAt: string;
  hookUrl: string;
}

export function rotateWebhookSecret(slug: string): Promise<WebhookSecret> {
  return postJson(`admin/workflow-definitions/slug/${encodeURIComponent(slug)}/webhook-secret`);
}

const runActionKeys = {
  review: (slug: string, runId: string, nodeId: string) => [...workflowStudioKeys.root, 'run-review', slug, runId, nodeId] as const,
  recentRuns: (slug: string) => [...workflowStudioKeys.root, 'recent-test-runs', slug] as const,
};

const REVIEW_POLL_MS = 3_000;

/** Polled while the review is not settled, so a review reached between reads appears on its own. */
export function useRunReview(slug: string | null, runId: string | null, nodeId: string | null) {
  return useQuery({
    queryKey: runActionKeys.review(slug ?? '', runId ?? '', nodeId ?? ''),
    queryFn: () => getRunReview(slug!, runId!, nodeId!),
    enabled: Boolean(slug && runId && nodeId),
    retry: false,
    refetchInterval: (query) => (query.state.error || query.state.data?.decided ? false : REVIEW_POLL_MS),
  });
}

export function useDecideRunReview() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ slug, runId, nodeId, body }: { slug: string; runId: string; nodeId: string; body: ReviewDecisionBody }) =>
      decideRunReview(slug, runId, nodeId, body),
    onSuccess: (_result, { slug, runId, nodeId }) => queryClient.invalidateQueries({ queryKey: runActionKeys.review(slug, runId, nodeId) }),
  });
}

export function useResumeRunGuardrailHold() {
  return useMutation({
    mutationFn: ({ consultationId, noticeId, resolution }: { consultationId: string; noticeId: string; resolution: HoldResolution }) =>
      resumeRunGuardrailHold(consultationId, noticeId, resolution),
  });
}

export function useRecentTestRuns(slug: string | null) {
  return useQuery({
    queryKey: runActionKeys.recentRuns(slug ?? ''),
    queryFn: () => listRecentTestRuns(slug!),
    enabled: Boolean(slug),
    select: (page) => page.data.filter((run) => run.isSandbox),
  });
}

/**
 * TASK-1094 — the "Recent test runs" list is read once per mount; a run the admin just made (or one
 * that just finished) must show in it without leaving the tab. Returns a stable-per-slug function.
 */
export function useInvalidateRecentTestRuns(slug: string | null) {
  const queryClient = useQueryClient();
  return useCallback(() => {
    if (slug) void queryClient.invalidateQueries({ queryKey: runActionKeys.recentRuns(slug) });
  }, [queryClient, slug]);
}

export function useRotateWebhookSecret() {
  return useMutation({ mutationFn: (slug: string) => rotateWebhookSecret(slug) });
}
