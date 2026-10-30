/**
 * `WorkflowDefinition` CRUD + validate/publish + the read-only node registry ( Task
 * 10). All paths are gateway-relative under the /api/hope BFF proxy, verified — not mirrored —
 * against `WorkflowDefinitionController`/`WorkflowNodeController`. See
 *
 * OCC: only `PATCH :id` requires If-Match. `validate` and `publish` are confirmed NOT If-Match
 * gated — `validate` self-CASes against the version it just read inside the same request
 * (idempotent re-computation, not a client CAS); `publish` is not a CAS at all ("an unrelated
 * concurrent metadata edit must not 412 the publish" — service doc comment). Sending an
 * `If-Match` on either would be a client bug, not a safety net.
 */

import { deleteJson, getJson, getWithEtag, patchWithEtag, postJson, postWithEtag, putWithEtag, request, versionFromEtag } from '@/shared/api';
import type { ListParams, Paginated, WithEtag } from '@/shared/api';
import type {
  CloneWorkflowDefinitionRequest,
  CreateWorkflowDefinitionRequest,
  DepartmentOption,
  ImportWorkflowDefinitionRequest,
  NodePromptBinding,
  NodePromptUpdateResult,
  PromptTemplateOption,
  PromptTemplateVersion,
  PublishWorkflowDefinitionRequest,
  UpdateNodePromptRequest,
  UpdateWorkflowDefinitionRequest,
  UpsertWorkflowAssignmentRequest,
  WorkflowAssignment,
  WorkflowDefinition,
  WorkflowDefinitionBundle,
  WorkflowLineage,
  WorkflowTagSuggestion,
  WorkflowNodeRegistry,
  AgentOption,
  ContextSchemaVersionOption,
  WorkflowRunSchema,
} from './types';

const BASE = 'admin/workflow-definitions';
const NODES_PATH = 'admin/workflow-nodes';
const PROMPT_TEMPLATES_PATH = 'admin/prompt-templates';
const ASSIGNMENTS_BASE = 'admin/workflow-assignments';
const DEPARTMENTS_PATH = 'admin/departments';
/** TASK-863 §3.5 — admin plane; the Studio only LISTS here (the picker), never writes. */
const AGENTS_PATH = 'admin/agents';
/** TASK-890 §3.4 — admin plane; the Studio only LISTS here (the reference picker), never writes — the
 *  authoritative editor for context schemas is its own console surface. */
const CONTEXT_SCHEMAS_PATH = 'admin/consultation-context-schemas';
/** TASK-890 §3.9/§3.10 — the BUSINESS-plane route family (no `admin/` prefix); the Studio only
 *  reads `:slug/schema` here, through the caller's own JWT session. */
const WORKFLOWS_PATH = 'workflows';

const definitionPath = (id: string) => `${BASE}/${encodeURIComponent(id)}`;

export interface ListWorkflowDefinitionsParams {
  page?: number;
  limit?: number;
  [key: string]: string | number | boolean | undefined;
}

/** Caller-tenant scoped only — the controller reads no other filter. */
export function listWorkflowDefinitions(params?: ListWorkflowDefinitionsParams): Promise<Paginated<WorkflowDefinition>> {
  return getJson(BASE, params);
}

export type ListWorkflowLineagesParams = ListParams & { paletteKey?: string };

/**
 * TASK-1036 §3.3 — the REGISTER: one row per slug, paginated by LINEAGE (`count` counts lineages).
 * `search`/`searchFields`/`filters` narrow the VERSION rows before the fold, so only fold-safe
 * predicates (a `slug` search / `slug[iequals]`) belong on the screen's facets.
 */
export function listWorkflowLineages(params?: ListWorkflowLineagesParams): Promise<Paginated<WorkflowLineage>> {
  return getJson(`${BASE}/lineages`, params);
}

/** Tag autocomplete over the caller tenant's definitions, ranked by use. */
export function listWorkflowTags(q?: string, limit?: number): Promise<WorkflowTagSuggestion[]> {
  return getJson(`${BASE}/tags`, { q: q || undefined, limit });
}

/** Detail read keeping the ETag for the later autosave PATCH. */
export function getWorkflowDefinition(id: string): Promise<WithEtag<WorkflowDefinition>> {
  return getWithEtag(definitionPath(id));
}

/**
 * TASK-885 — the portable bundle for one version. NOT an If-Match route and NOT cached: an
 * export is a point-in-time artifact the admin is about to save to disk, so serving it from a
 * query cache would hand them a file that no longer matches the definition it names.
 */
export function exportWorkflowDefinition(id: string): Promise<WorkflowDefinitionBundle> {
  return getJson(`${definitionPath(id)}/export`);
}

/** TASK-885 — import a bundle as a NEW draft lineage. 409 names any reference this tenant lacks. */
export function importWorkflowDefinition(body: ImportWorkflowDefinitionRequest): Promise<WorkflowDefinition> {
  return postJson(`${BASE}/import`, body);
}

/** Every version row in the (tenantId, slug) lineage, most recent first. */
export function listWorkflowDefinitionVersions(id: string): Promise<WorkflowDefinition[]> {
  return getJson(`${definitionPath(id)}/versions`);
}

export function createWorkflowDefinition(body: CreateWorkflowDefinitionRequest): Promise<WorkflowDefinition> {
  return postJson(BASE, body);
}

/**
 * clone a definition (the caller's own row, or a SYSTEM template) into a NEW draft
 * lineage. NOT an If-Match route: it reads a source and creates a different row, so there is no
 * row being compare-and-swapped. A `targetSlug` the tenant already uses comes back 409.
 */
export function cloneWorkflowDefinition(sourceId: string, body: CloneWorkflowDefinitionRequest): Promise<WorkflowDefinition> {
  return postJson(`${definitionPath(sourceId)}/clone`, body);
}

/** the platform template library (SYSTEM-tenant, live published). Read-only. */
export function listWorkflowTemplates(): Promise<WorkflowDefinition[]> {
  return getJson(`${BASE}/templates`);
}

/** Autosave / edit: OCC PATCH — If-Match header + body `expectedVersion` derived from the ETag
 *  (the header overrides the body server-side; sending both keeps the DTO's own validation
 *  satisfied even if a caller omits the header by mistake). Rejected 400 on a PUBLISHED/DEPRECATED
 *  row — branch a new draft instead (not handled here; see the publish-dialog "Create new
 *  version" flow, Task 15). */
export function updateWorkflowDefinition(id: string, patch: UpdateWorkflowDefinitionRequest, etag: string): Promise<WithEtag<WorkflowDefinition>> {
  return patchWithEtag(definitionPath(id), { ...patch, expectedVersion: versionFromEtag(etag) }, etag);
}

/**
 * TASK-1036 §3.4 — edit a PUBLISHED/DEPRECATED version as a NEW draft of the same lineage. When
 * the lineage already holds an open draft the gateway answers 409 `OPEN_DRAFT_EXISTS` with
 * `{ draftId }` in the body (`GatewayError.details`); the console opens that draft instead.
 */
export function createDraftFrom(id: string): Promise<WorkflowDefinition> {
  return postJson(`${definitionPath(id)}/draft`);
}

/** Move the `isActive` pointer onto this PUBLISHED version (rollback). Not an If-Match route. */
export function activateDefinition(id: string): Promise<WorkflowDefinition> {
  return postJson(`${definitionPath(id)}/activate`);
}

/** Retire a PUBLISHED version (`isActive` false; it stays immutable). Deprecating the active one leaves the slug serving nothing. */
export function deprecateDefinition(id: string): Promise<WorkflowDefinition> {
  return postJson(`${definitionPath(id)}/deprecate`);
}

/** Soft-delete (the platform never hard-deletes). */
export function deleteWorkflowDefinition(id: string): Promise<WorkflowDefinition> {
  return deleteJson(definitionPath(id));
}

/** Re-runs shape + engine + DRAFT rule-catalogue validation and persists the report. NOT an
 *  If-Match route — see the module doc comment — but it COMMITS through `updateWithVersion`
 *  server-side, so the row version moves: the response ETag is kept so the editor can adopt it,
 *  or the next Save 412s against the version it just invalidated (TASK-965 WF-2). */
export function validateWorkflowDefinition(id: string): Promise<WithEtag<WorkflowDefinition>> {
  return postWithEtag(`${definitionPath(id)}/validate`);
}

/** Compiles the graph and publishes this version. NOT an If-Match route. `activate` defaults to
 *  `true` server-side when the body is omitted. The ETag is kept for the same reason as
 *  `validateWorkflowDefinition`. */
export function publishWorkflowDefinition(id: string, body?: PublishWorkflowDefinitionRequest): Promise<WithEtag<WorkflowDefinition>> {
  return postWithEtag(`${definitionPath(id)}/publish`, body);
}

/** The code-owned node-type registry — the Studio's palette source. Read-gated
 *  (`@CanRead('WorkflowDefinition')`), a separate controller from the CRUD surface above. */
export function listWorkflowNodes(): Promise<WorkflowNodeRegistry> {
  return getJson(NODES_PATH);
}

/**
 * Select catalog for the inspector's `PromptTemplatePicker` (Task 19 — design.md: "prompt
 * templates keep their own authoritative editor (picker + deep link)"). A read of the EXISTING
 * `admin/prompt-templates` route, deliberately RE-IMPLEMENTED rather than imported from
 * `features/departments/api/client.ts:54` (which does the identical read for the same reason) —
 * rule 13 §Structure: "features never import each other".
 */
export function listPromptTemplateOptions(): Promise<PromptTemplateOption[]> {
  return getJson<Paginated<PromptTemplateOption>>(PROMPT_TEMPLATES_PATH, { page: 1, limit: 100 }).then((res) =>
    res.data.map((template) => ({ id: template.id, name: template.name })),
  );
}

// ---------------------------------------------------------------------------
// Workflow assignments — WHICH definition governs a
// tenant/department for a palette. Paths and OCC posture verified against
// the DELIVERED `WorkflowAssignmentController`
// (`apps/api/src/modules/workflow-assignment/workflow-assignment.controller.ts`).
// ---------------------------------------------------------------------------

/** Strong ETag from a list-row `version` (no per-tuple GET exists to re-read one first). */
export function etagFromVersion(version: number): string {
  return `"${version}"`;
}

/** The caller tenant's assignments for one palette — no cross-palette "list all" route. */
export function listWorkflowAssignments(paletteKey: string): Promise<WorkflowAssignment[]> {
  return getJson(ASSIGNMENTS_BASE, { paletteKey });
}

/** First write for a `(scope, scopeId, paletteKey)` tier — no If-Match (nothing to CAS against yet). */
export function createWorkflowAssignment(body: UpsertWorkflowAssignmentRequest): Promise<WorkflowAssignment> {
  return postJson(ASSIGNMENTS_BASE, body);
}

/**
 * Re-assigns an EXISTING tier. The controller's `PATCH` route carries no `:id` — the service
 * identifies the row by the `(scope, scopeId, paletteKey)` tuple in the body, so the caller
 * passes that tuple, not an id. If-Match required; `expectedVersion` folded from the ETag.
 */
export function updateWorkflowAssignment(body: UpsertWorkflowAssignmentRequest, etag: string): Promise<WorkflowAssignment> {
  return patchWithEtag<WorkflowAssignment>(ASSIGNMENTS_BASE, { ...body, expectedVersion: versionFromEtag(etag) }, etag).then((res) => res.data);
}

/**
 * TASK-1102 (OD-12) — makes one row of a tier's workflow set the default (`PATCH :id/default`).
 * If-Match required; the previous default becomes a plain member of the set.
 */
export function setDefaultWorkflowAssignment(id: string, etag: string, reason?: string): Promise<WorkflowAssignment> {
  return request<WorkflowAssignment>(`${ASSIGNMENTS_BASE}/${encodeURIComponent(id)}/default`, { method: 'PATCH', etag, params: { reason } }).then(
    (res) => res.data,
  );
}

/** Soft-deletes one assignment — the tier reverts to inheriting. If-Match required. */
export function deleteWorkflowAssignment(id: string, etag: string, reason?: string): Promise<WorkflowAssignment> {
  return request<WorkflowAssignment>(`${ASSIGNMENTS_BASE}/${encodeURIComponent(id)}`, { method: 'DELETE', etag, params: { reason } }).then(
    (res) => res.data,
  );
}

/**
 * Row list for the assignment matrix (id + name/code only) — a read of the EXISTING
 * `admin/departments` route, deliberately RE-IMPLEMENTED rather than imported from
 * `features/departments/api/client.ts` (rule 13 §Structure: "features never import each other").
 * `admin/departments` answers a PLAIN ARRAY, not the `Paginated` envelope.
 */
export function listDepartmentOptions(): Promise<DepartmentOption[]> {
  return getJson(DEPARTMENTS_PATH, { includeDisabled: false });
}

// ---------------------------------------------------------------------------
// DD-11 — prompt binding.
// ---------------------------------------------------------------------------

/**
 * Which prompt version each node is pinned to, and whether a newer one exists.
 * This is the read half of DD-11's guarantee: because an out-of-band edit on
 * the Prompt-management screen deliberately moves NO node's pin, "this node is
 * behind" has to be made visible somewhere or the two-path design silently
 * becomes "nothing ever updates".
 */
export function listNodePromptBindings(id: string): Promise<NodePromptBinding[]> {
  return getJson(`${definitionPath(id)}/prompt-bindings`);
}

/**
 * DD-11's in-node edit — the ONLY path that moves a pin. If-Match GATED (428
 * without it), unlike `validate`/`publish` above: this one IS a client CAS,
 * because it rewrites the graph the client is holding, and a STALE validator is
 * rejected with 412 on BOTH branches below.
 *
 * Two branches, one route. Content that differs from the
 * template's LATEST version is an AUTHORING act: a new immutable
 * `PromptVersion` is minted and THIS node's pin moves to it, in one
 * transaction. Content byte-identical to that latest version is an ADOPTION:
 * the pin moves and NOTHING is minted — and if the node is already pinned
 * there, nothing is written at all. Either way, other nodes bound to the same
 * template are untouched, which is the whole point. Which branch ran is stated
 * by `promptVersionMinted` on the response; do not infer it.
 *
 * Only a DRAFT/VALIDATED definition may be edited; a PUBLISHED graph is
 * immutable and answers 400.
 */
export function updateNodePrompt(id: string, nodeId: string, body: UpdateNodePromptRequest, etag: string): Promise<WithEtag<NodePromptUpdateResult>> {
  return putWithEtag(`${definitionPath(id)}/nodes/${encodeURIComponent(nodeId)}/prompt`, { ...body, expectedVersion: versionFromEtag(etag) }, etag);
}

/**
 * The immutable versions of one prompt template. Read so the in-node editor can
 * OPEN on the template's latest content — an admin re-pinning a stale node needs
 * to see what they are adopting before they adopt it, not afterwards.
 */
export function listPromptTemplateVersions(promptTemplateId: string): Promise<PromptTemplateVersion[]> {
  return getJson(`${PROMPT_TEMPLATES_PATH}/${encodeURIComponent(promptTemplateId)}/versions`);
}

/**
 * Published agents of one task for the `core.agent` picker (TASK-864 B1). Accepts either the
 * paginated `{ data: [...] }` envelope or a bare array, so the picker keeps working whichever
 * shape TASK-863's admin list settles on; a 404 (route not landed yet) is the caller's fallback.
 */
export async function listAgentOptions(task?: string): Promise<AgentOption[]> {
  // TASK-949 L0 — an ABSENT task lists every task (`buildQuery` drops `undefined`). A `core.agent`
  // node may reference an agent of any task, so filtering to one hid ASR/NER/TTS agents entirely.
  const result = await getJson<Paginated<AgentOption> | AgentOption[]>(AGENTS_PATH, { task, status: 'PUBLISHED', limit: 200 });
  const agents = Array.isArray(result) ? result : result.data;
  // TASK-974 §4.7 (D-1) — a platform service agent (`hidden: true`, e.g. the DNA writing-style
  // analyst) is configuration the platform admin owns, not something a tenant's `core.agent`
  // node may reference. `GET admin/agents` deliberately still returns it (the admin `/agents`
  // screen labels it), so the exclusion belongs here, at this picker's own read.
  return oneServableVersionPerSlug(agents.filter((agent) => !agent.hidden));
}

/**
 * BUG-027 — `GET admin/agents` is one row per VERSION and ignores the `status`/`limit` this read
 * sends, so every consumer (picker, inspector, composer, step naming) saw each slug several times
 * and `.find(slug)` hit whichever version came first. Keep the version a run resolves: PUBLISHED
 * and active, one per slug; a lineage without one is not offered. Rows that carry neither field
 * (an older envelope) fold to their highest version instead. Server order is preserved.
 */
function oneServableVersionPerSlug(agents: AgentOption[]): AgentOption[] {
  const servable = agents.filter(
    (agent) => (agent.status === undefined && agent.isActive === undefined) || (agent.status === 'PUBLISHED' && agent.isActive === true),
  );
  const bySlug = new Map<string, AgentOption>();
  for (const agent of servable) {
    const kept = bySlug.get(agent.slug);
    if (!kept || (agent.versionNumber ?? 0) > (kept.versionNumber ?? 0)) bySlug.set(agent.slug, agent);
  }
  return servable.filter((agent) => bySlug.get(agent.slug) === agent);
}

/**
 * The published definition's resolved run contract (TASK-890 §3.9/§3.10) — what `PublishDialog`
 * reads to show `POST /workflows/{slug}/runs`, the `?mode=` set and the vox-node snippet right
 * after a publish. 404 until the definition is actually PUBLISHED and ACTIVE — the route the
 * business-plane SDKs consume, read here through the JWT session rather than an API key.
 */
export function getWorkflowSchema(slug: string): Promise<WorkflowRunSchema> {
  return getJson(`${WORKFLOWS_PATH}/${encodeURIComponent(slug)}/schema`);
}

/** One schema's published, immutable versions, newest first — the "pin vK" half of the picker.
 *  The schema OPTION list itself is `@/shared/catalog`'s `useContextSchemaCatalog` (the same
 *  read L5's agent form uses) — this feature only adds the per-schema VERSION read shared/catalog
 *  does not have. */
export function listContextSchemaVersions(schemaId: string): Promise<ContextSchemaVersionOption[]> {
  return getJson(`${CONTEXT_SCHEMAS_PATH}/${encodeURIComponent(schemaId)}/versions`);
}
