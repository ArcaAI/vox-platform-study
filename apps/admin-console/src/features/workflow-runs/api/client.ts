/**
 * Workflow Runs client. Gateway-relative paths under the
 * /api/hope BFF proxy. `admin/workflow-runs` is the tenant-scoped
 * DEFINITION-scoped runs plane (distinct from `/admin/agent-trajectory`, the
 * tier 10-19 cross-tenant platform-ops plane `ai-operations-runs` already
 * covers —, cross-linked not forked).
 */

import { getJson, postJson } from '@/shared/api';
import type {
  ApproveRunGateBody,
  ListWorkflowRunsParams,
  RunGateState,
  RunTrace,
  WorkflowDefinitionOption,
  WorkflowDefinitionSlice,
  WorkflowRunDetail,
  WorkflowRunsPage,
} from './types';

const WORKFLOW_RUNS = 'admin/workflow-runs';
const WORKFLOW_DEFINITIONS = 'admin/workflow-definitions';

export function listWorkflowRuns(params?: ListWorkflowRunsParams): Promise<WorkflowRunsPage> {
  return getJson(WORKFLOW_RUNS, params);
}

/** TASK-959 — the detail route carries `cpuSeconds` beside the run row (`WorkflowRunDetailResponse`); the list route does not. */
export function getWorkflowRun(runId: string): Promise<WorkflowRunDetail> {
  return getJson(`${WORKFLOW_RUNS}/${encodeURIComponent(runId)}`);
}

export function getRunTrace(runId: string): Promise<RunTrace> {
  return getJson(`${WORKFLOW_RUNS}/${encodeURIComponent(runId)}/trace`);
}

/**
 * The pinned, immutable `WorkflowDefinition` version a run executed against
 * (Task 8's read-only deep link). `admin/workflow-definitions/:id` is
 * definition CRUD surface — read-only here, only the fields
 * `WorkflowDefinitionSlice` declares are consumed.
 */
export function getWorkflowDefinitionVersion(workflowVersionId: string): Promise<WorkflowDefinitionSlice> {
  return getJson(`${WORKFLOW_DEFINITIONS}/${encodeURIComponent(workflowVersionId)}`);
}

/**
 * Live gate state. Read from the gate child workflow server-side rather than from the run row,
 * because `WorkflowRunStatus` has no "waiting on a human" member — a run parked at its gate and
 * a run busy generating text are both `RUNNING`.
 */
export function getRunGate(runId: string): Promise<RunGateState> {
  return getJson(`${WORKFLOW_RUNS}/${encodeURIComponent(runId)}/gate`);
}

/** Release the gate. The approving clinician is the acting user — never sent from here. */
export function approveRunGate(runId: string, body: ApproveRunGateBody): Promise<RunGateState> {
  return postJson(`${WORKFLOW_RUNS}/${encodeURIComponent(runId)}/gate/approve`, body);
}

/**
 * The run-event SSE endpoint. Lives on a DIFFERENT controller
 * (`WorkflowsController`, `@Controller('workflows')`) than the rest of this client —
 * the tenant-scoped runs/observability plane above reads the trajectory-backed trace,
 * this one is the interpreter's own snapshot-then-delta push. `slug` (not just `runId`)
 * is required because the route is `:slug/runs/:runId/stream`; callers get it off the
 * already-fetched `WorkflowRun.workflowSlug`.
 *
 * Path is relative to /api/v1 — the browser connects DIRECTLY to the gateway with a
 * single-use ticket (`useEventStream`), never through the BFF proxy `getJson` uses.
 */
export function workflowRunStreamPath(slug: string, runId: string): string {
  return `workflows/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}/stream`;
}

/** Ticket scope — must match the route's `@StreamScope({ namespace: 'workflow_run', param: 'runId' })`. */
export function workflowRunStreamScope(runId: string): string {
  return `workflow_run:${runId}`;
}

/**
 * Ask the interpreter to cancel a RUNNING run (`WorkflowsController.cancelRun`). Cancellation is a
 * signal, not an instant stop: the answer is `cancel_requested` and the run row settles to CANCELED
 * a moment later.
 */
export function cancelWorkflowRun(slug: string, runId: string): Promise<{ runId: string; status: string }> {
  return postJson(`workflows/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}/cancel`, {});
}

/**
 * The tenant's workflow lineages (one row per slug) — feeds the definition picker on the runs
 * list. First page only (the route caps a page at 50); a tenant with more is served by the
 * free-text fallback the screen shows when this read fails or is cut off.
 */
export function listWorkflowDefinitionOptions(): Promise<{ data: WorkflowDefinitionOption[]; count: number }> {
  return getJson(`${WORKFLOW_DEFINITIONS}/lineages`, { limit: 50 });
}
