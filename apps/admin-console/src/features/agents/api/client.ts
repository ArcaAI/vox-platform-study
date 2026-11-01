import { GatewayError, deleteJson, getJson, getWithEtag, hopeUrl, patchWithEtag, postJson, request, versionFromEtag, type ListParams, type WithEtag } from '@/shared/api';
import type {
  Agent,
  AgentArchiveBlockers,
  AgentArchiveResult,
  AgentAssignment,
  AgentBundle,
  AgentInvocationResponse,
  AgentLineage,
  AgentRunCancel,
  AgentRunDetail,
  AgentRunHistoryFilters,
  AgentRunHistoryPage,
  AgentRunStart,
  AgentRunState,
  AgentTask,
  AgentTestAck,
  AgentTestResult,
  AgentTranscriptionJob,
  AgentTranscriptionStart,
  AgentVersionUsage,
  CloneAgentRequest,
  CreateAgentRequest,
  Department,
  FinalizeAgentTestRequest,
  ImportAgentRequest,
  MediaUploadResult,
  NewAgentVersionRequest,
  PublishAgentRequest,
  RunConnectionRow,
  TestAgentRequest,
  UpdateAgentRequest,
  UpsertAgentAssignmentRequest,
} from './types';

const BASE = 'admin/agents';
/**
 * TASK-965 — the lineage register's query.
 *
 * `task` is first-class. `search`/`searchFields`/`filters` are the standard grammar, but they are
 * applied to the VERSION ROWS *before* the fold, so a predicate that differs between the versions
 * of one lineage (status, tags, name) silently changes the folded counters and pointers as well
 * as the membership. Only fold-safe predicates — `task`, `slug`, and a `search` over `slug` —
 * are wired into the screen's facets for that reason.
 */
export type AgentLineageListParams = ListParams & { task?: AgentTask; archived?: boolean };

/** The standard `{ count, page, limit, data }` envelope, where `count` counts LINEAGES. */
export interface AgentLineagePage {
  count: number;
  page: number;
  limit: number;
  data: AgentLineage[];
}

const ASSIGNMENTS = 'admin/agent-assignments';

/**
 * TASK-890 OD-M — no `includeTemplates`: the SYSTEM reference set is cloned into the tenant at
 * provisioning (`TenantReferenceSetService`), never read live across tenants. `GET admin/agents`
 * therefore answers only rows this tenant owns — including its own clones (`sourceTenantId` names
 * the platform origin; `agent-status-badge.tsx`).
 */
export function listAgents(task?: AgentTask): Promise<Agent[]> {
  return getJson(BASE, task ? { task } : undefined);
}

/** Detail read keeping the ETag for the later If-Match PATCH. */
export function getAgent(id: string): Promise<WithEtag<Agent>> {
  return getWithEtag(`${BASE}/${encodeURIComponent(id)}`);
}

/**
 * TASK-965 (OD-965-3) — the LINEAGE register: one row per slug, paginated by LINEAGE.
 *
 * `count` in the envelope counts LINEAGES, which is what the header must say; `GET admin/agents`
 * counted versions and the screen said "12 agent versions" where an admin reads "12 agents"
 * (AG-14). `task` is a first-class query field (like `paletteKey` on the workflow list) — the
 * generic `filters=task[equals]:…` grammar also works, but the natural `?task=` would otherwise
 * be a 400 under `forbidNonWhitelisted`.
 */
export function listAgentLineages(params?: AgentLineageListParams): Promise<AgentLineagePage> {
  return getJson(`${BASE}/lineages`, params);
}

/**
 * One lineage by slug — the deep-link path (`/agents?slug=…`), used only when the row is NOT on
 * the page the grid has loaded. `slug[iequals]` is fold-safe: a slug is identical on every
 * version of its lineage, so narrowing on it drops no row from the fold (a `status` or `tags`
 * filter WOULD — see the note on `AgentLineageListParams`).
 */
export async function getAgentLineageBySlug(slug: string): Promise<AgentLineage | null> {
  const page = await listAgentLineages({ filters: `slug[iequals]:${slug}`, limit: 5, page: 1 });
  return page.data.find((lineage) => lineage.slug === slug) ?? null;
}

export function listAgentVersions(id: string): Promise<Agent[]> {
  return getJson(`${BASE}/${encodeURIComponent(id)}/versions`);
}

export function createAgent(body: CreateAgentRequest): Promise<Agent> {
  return postJson(BASE, body);
}

/** OCC PATCH: If-Match header + body expectedVersion derived from the ETag. */
export function updateAgent(id: string, patch: UpdateAgentRequest, etag: string): Promise<WithEtag<Agent>> {
  return patchWithEtag(`${BASE}/${encodeURIComponent(id)}`, { ...patch, expectedVersion: versionFromEtag(etag) }, etag);
}

export function deleteAgent(id: string): Promise<Agent> {
  return deleteJson(`${BASE}/${encodeURIComponent(id)}`);
}

export function validateAgent(id: string): Promise<Agent> {
  return postJson(`${BASE}/${encodeURIComponent(id)}/validate`, {});
}

export function publishAgent(id: string, body: PublishAgentRequest = {}): Promise<Agent> {
  return postJson(`${BASE}/${encodeURIComponent(id)}/publish`, body);
}

export function newAgentVersion(id: string, body: NewAgentVersionRequest = {}): Promise<Agent> {
  return postJson(`${BASE}/${encodeURIComponent(id)}/versions`, body);
}

/**
 * TASK-1094 M11 (OD-1) — archive / restore a whole lineage by slug. A state transition (no
 * If-Match): a lineage has no single `_version`. Archive answers 409 `AGENT_IN_USE` with
 * `blockers` while the slug is assigned or used by a PUBLISHED workflow (`archiveBlockersFrom`).
 */
export function archiveAgentLineage(slug: string): Promise<AgentArchiveResult> {
  return postJson(`${BASE}/${encodeURIComponent(slug)}/archive`, {});
}

export function restoreAgentLineage(slug: string): Promise<AgentArchiveResult> {
  return postJson(`${BASE}/${encodeURIComponent(slug)}/restore`, {});
}

/** The blockers of a 409 `AGENT_IN_USE` refusal, or `null` for any other error. */
export function archiveBlockersFrom(error: unknown): AgentArchiveBlockers | null {
  if (!(error instanceof GatewayError) || error.status !== 409) return null;
  const details = error.details as { code?: unknown; blockers?: AgentArchiveBlockers } | undefined;
  if (details?.code !== 'AGENT_IN_USE' || !details.blockers) return null;
  return { assignments: details.blockers.assignments ?? [], workflows: details.blockers.workflows ?? [] };
}

export function deprecateAgent(id: string): Promise<Agent> {
  return postJson(`${BASE}/${encodeURIComponent(id)}/deprecate`, {});
}

/**
 * TASK-965 (OD-965-1) — rollback. Moves the `isActive` pointer to an ALREADY-PUBLISHED version
 * and demotes the sibling that held it; the demoted version stays PUBLISHED and can be activated
 * again. It touches no published bytes, which is why it is allowed on an immutable row where an
 * edit is not — and why it carries NO `If-Match`: like validate/publish/deprecate it is a state
 * transition, not a compare-and-set write (`AgentAdminController` declares no `@RequiresIfMatch`).
 */
export function activateAgent(id: string): Promise<Agent> {
  return postJson(`${BASE}/${encodeURIComponent(id)}/activate`, {});
}

// TASK-884 — portability. These three address the agent by its lineage SLUG, not its row id:
// a slug is stable across versions and is what an exported file and another tenant both name.

export function exportAgent(slug: string, versionNumber?: number): Promise<AgentBundle> {
  return getJson(`${BASE}/${encodeURIComponent(slug)}/export`, versionNumber ? { versionNumber: String(versionNumber) } : undefined);
}

export function cloneAgent(slug: string, body: CloneAgentRequest): Promise<Agent> {
  return postJson(`${BASE}/${encodeURIComponent(slug)}/clone`, body);
}

export function importAgent(body: ImportAgentRequest): Promise<Agent> {
  return postJson(`${BASE}/import`, body);
}

export function listAgentAssignments(task?: AgentTask): Promise<AgentAssignment[]> {
  return getJson(ASSIGNMENTS, task ? { task } : undefined);
}

export function createAgentAssignment(body: UpsertAgentAssignmentRequest): Promise<AgentAssignment> {
  return postJson(ASSIGNMENTS, body);
}

export function updateAgentAssignment(body: UpsertAgentAssignmentRequest, etag: string): Promise<WithEtag<AgentAssignment>> {
  return patchWithEtag(ASSIGNMENTS, { ...body, expectedVersion: versionFromEtag(etag) }, etag);
}

/** DELETE carries `If-Match` (the row version the client read) — a 428 without it. */
export async function removeAgentAssignment(id: string, version: number, reason?: string): Promise<AgentAssignment> {
  const result = await request<AgentAssignment>(`${ASSIGNMENTS}/${encodeURIComponent(id)}`, { method: 'DELETE', etag: `"${version}"`, params: reason ? { reason } : undefined });
  return result.data;
}

/**
 * TASK-890 §3.8 — the draft-agent test bench. `test` is a dry run by default (nothing generated,
 * nothing metered); `test/finalize` reads a finished non-dry run back SERVER-SIDE by `taskId`.
 */
export function testAgent(id: string, body: TestAgentRequest = {}): Promise<AgentTestAck> {
  return postJson(`${BASE}/${encodeURIComponent(id)}/test`, body);
}

export function finalizeAgentTest(id: string, body: FinalizeAgentTestRequest): Promise<AgentTestResult> {
  return postJson(`${BASE}/${encodeURIComponent(id)}/test/finalize`, body);
}

export async function listDepartments(): Promise<Department[]> {
  const page = await getJson<{ data?: Department[] } | Department[]>('admin/departments', { limit: 200, page: 0 });
  return Array.isArray(page) ? page : (page.data ?? []);
}

/**
 * TASK-1080 C1 #15 — the published workflows that PIN one version of this lineage, so Deprecate
 * and Delete can state a count instead of "check Workflow Studio".
 */
export function getAgentVersionUsage(slug: string, versionNumber: number): Promise<AgentVersionUsage> {
  return getJson(`${BASE}/${encodeURIComponent(slug)}/versions/${versionNumber}/usage`);
}

/** TASK-1086 — one keyset page of the lineage's runs, newest first. */
export function listAgentRuns(slug: string, params: AgentRunHistoryFilters & { cursor?: string | null; limit?: number } = {}): Promise<AgentRunHistoryPage> {
  return getJson(`${BASE}/${encodeURIComponent(slug)}/runs`, { status: params.status, kind: params.kind, cursor: params.cursor, limit: params.limit });
}

/**
 * TASK-1086 — one run. The input and output come back MASKED unless `reveal` is set; a reveal is
 * written to the audit log by the gateway, so it is only ever sent after the author confirmed.
 */
export function getAgentRun(slug: string, runId: string, reveal = false): Promise<AgentRunDetail> {
  return getJson(`${BASE}/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}`, reveal ? { reveal: true } : undefined);
}

// ---------------------------------------------------------------------------------------------
// TASK-1080 C1 — the test of a PUBLISHED agent, on the business plane (`/agents/{slug}/…`). Every
// route resolves the slug's ACTIVE version: a published-but-inactive version is not reachable
// here (activate it first), and a draft is tested on `admin/agents/:id/test` instead.
// ---------------------------------------------------------------------------------------------

const AGENTS = 'agents';

/** A non-2xx answer read the way the shared core reads one (the BFF error envelope). */
async function failureOf(response: Response): Promise<GatewayError> {
  const fallback = `Request failed with status ${response.status}`;
  try {
    const body = (await response.json()) as { message?: string | string[]; error?: string };
    const message = Array.isArray(body.message) ? body.message.join('; ') : body.message;
    return new GatewayError(response.status, message || fallback, body.error, body);
  } catch {
    return new GatewayError(response.status, fallback);
  }
}

/** One blocking call — TEXT_GENERATION or NAMED_ENTITY_RECOGNITION (same envelope). */
export async function invokeAgent(slug: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<AgentInvocationResponse> {
  // TASK-1086 — `runKind=test`: the agent's run history lists this call as a TEST run.
  return (
    await request<AgentInvocationResponse>(`${AGENTS}/${encodeURIComponent(slug)}/invocations`, {
      method: 'POST',
      body,
      params: { mode: 'blocking', runKind: 'test' },
      signal,
    })
  ).data;
}

/**
 * `?mode=stream` — TEXT agents only (a NER agent answers 400 `MODE_UNSUPPORTED`). Returns the
 * open body for `readSseFrames`; aborting `signal` closes the connection, and the gateway then
 * destroys the upstream generation (`streamText`'s `close` handler), so Stop really stops.
 */
export async function openAgentInvocationStream(slug: string, body: Record<string, unknown>, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  const response = await fetch(hopeUrl(`${AGENTS}/${encodeURIComponent(slug)}/invocations`, { mode: 'stream', runKind: 'test' }), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw await failureOf(response);
  if (!response.body) throw new GatewayError(502, 'The stream closed before it started.');
  return response.body;
}

/** TEXT_TO_SPEECH — the audio itself (`delivery: 'stream'`, the default), as a playable Blob. */
export async function synthesizeAgentSpeech(slug: string, text: string, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(hopeUrl(`${AGENTS}/${encodeURIComponent(slug)}/speech`), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
    signal,
  });
  if (!response.ok) throw await failureOf(response);
  return response.blob();
}

/** SPEECH_TO_TEXT, step 1 — the audio into the tenant's media store (`POST media`, multipart). */
export async function uploadAgentTestMedia(file: File, signal?: AbortSignal): Promise<MediaUploadResult> {
  const form = new FormData();
  form.append('file', file);
  return (await request<MediaUploadResult>('media', { method: 'POST', body: form, signal })).data;
}

/** SPEECH_TO_TEXT, step 2 — a batch job on THIS agent (the transcript arrives on the job). */
export function startAgentTranscription(slug: string, body: { mediaId: string; languageMode?: string }): Promise<AgentTranscriptionStart> {
  return postJson(`${AGENTS}/${encodeURIComponent(slug)}/transcriptions`, body);
}

export function getAgentTranscriptionJob(id: string): Promise<AgentTranscriptionJob> {
  return getJson(`audio/transcription-jobs/${encodeURIComponent(id)}`);
}

export function cancelAgentTranscriptionJob(id: string): Promise<AgentTranscriptionJob> {
  return postJson(`audio/transcription-jobs/${encodeURIComponent(id)}/cancel`);
}

/** TASK-1080 C1 #7 — Stop on the draft bench: cancel the TEXT task the live run streams from. */
export function cancelTextTask(taskId: string): Promise<unknown> {
  return postJson(`text-generations/tasks/${encodeURIComponent(taskId)}/cancel`);
}

// ---------------------------------------------------------------------------------------------
// TASK-1114 OD-5 — the Live test is an agent RUN (`POST agents/:slug/runs?runKind=test`): the
// studio follows its admin trace (`useRunTraceStream`) and reads the output once it is terminal.
// Same business plane and same ACTIVE-version resolution as the invocation routes above.
// ---------------------------------------------------------------------------------------------

/** Start a TEST run (202). `runKind=test` lists it as a TEST run in the agent's run history. */
export async function startAgentRun(slug: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<AgentRunStart> {
  return (await request<AgentRunStart>(`${AGENTS}/${encodeURIComponent(slug)}/runs`, { method: 'POST', body, params: { runKind: 'test' }, signal })).data;
}

/** The run's status, timings and public error. */
export function getAgentRunStatus(slug: string, runId: string): Promise<AgentRunState> {
  return getJson(`${AGENTS}/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}`);
}

/** The output of a terminal run (`{ text }` / `{ entities }`), or `null` when it produced none (204). */
export async function getAgentRunResult(slug: string, runId: string): Promise<unknown> {
  const { data } = await request<unknown>(`${AGENTS}/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}/result`);
  return data ?? null;
}

/** Cancel a run (idempotent): the model call in flight is aborted and the stream ends `run.cancelled`. */
export function cancelAgentRun(slug: string, runId: string): Promise<AgentRunCancel> {
  return postJson(`${AGENTS}/${encodeURIComponent(slug)}/runs/${encodeURIComponent(runId)}/cancel`, {});
}

/** TASK-1114 (review U-2) — the working tenant's connections for one capability (tenancy from the proxy's `X-Tenant-Id`). */
export function listRunConnections(service: 'llm' | 'stt' | 'tts'): Promise<RunConnectionRow[]> {
  return getJson(`admin/providers/${service}`);
}

/** TASK-1114 (review U-2) — the PLATFORM rows the working tenant inherits: a platform-funded call carries a SYSTEM row's id. */
export function listRunPlatformConnections(service: 'llm' | 'stt' | 'tts'): Promise<{ connections?: RunConnectionRow[] }> {
  return getJson(`admin/providers/${service}/platform-defaults`);
}
