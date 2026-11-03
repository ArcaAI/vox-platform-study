/**
 * TASK-1114 — the Agent Studio test harness: fixture rows, a recording `fetch` stub, and
 * controllable stand-ins for the two streams (the TEXT task stream and the admin run trace).
 * The stream transports themselves are tested in `shared/streams` and `shared/sandbox`.
 */
import { useSyncExternalStore } from 'react';
import { vi } from 'vitest';
import type { TraceEnvelope } from '@/shared/run-inspector';
import type { TaskStreamState } from '@/shared/streams';
import type { Agent, AgentLineage, AgentTask } from '../../../api/types';

export function agentRow(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'a-2',
    tenantId: 'tnt-1',
    slug: 'clinic-summarizer',
    name: 'Clinic summarizer',
    description: null,
    task: 'TEXT_GENERATION',
    versionNumber: 2,
    parentVersionId: 'a-1',
    sourceAgentId: null,
    sourceTenantId: null,
    sourceSlug: null,
    sourceVersionNumber: null,
    status: 'DRAFT',
    isActive: false,
    modelId: 'm-1',
    contextSchemaId: null,
    contextSchemaVersionNumber: null,
    modelSlug: 'lms-gemma',
    fallbacks: [],
    instruction: { systemPrompt: 'You are a scribe.' },
    parameters: {},
    inputSchema: null,
    outputSchema: null,
    tools: null,
    compiledConfig: null,
    compiledConfigChecksum: null,
    validationReport: null,
    validatedAt: null,
    publishedAt: null,
    deprecatedAt: null,
    resourceStatus: 'ENABLED',
    tags: [],
    createdAt: '2026-09-01T10:00:00.000Z',
    updatedAt: '2026-09-02T10:00:00.000Z',
    createdBy: null,
    updatedBy: null,
    version: 1,
    ...overrides,
  };
}

/** The live v1 and the open draft v2 of one lineage, for `task`. */
export function lineageRows(task: AgentTask = 'TEXT_GENERATION'): { active: Agent; draft: Agent } {
  return {
    active: agentRow({ id: 'a-1', task, versionNumber: 1, parentVersionId: null, status: 'PUBLISHED', isActive: true, publishedAt: '2026-09-01T11:00:00.000Z' }),
    draft: agentRow({ id: 'a-2', task }),
  };
}

export function lineageOf(active: Agent | null, draft: Agent | null): AgentLineage {
  const row = draft ?? active!;
  return {
    slug: row.slug,
    name: row.name,
    task: row.task,
    versionCount: [active, draft].filter(Boolean).length,
    latestVersionNumber: row.versionNumber,
    deprecatedCount: 0,
    active: active ? { id: active.id, versionNumber: active.versionNumber, publishedAt: active.publishedAt, publishedBy: null, modelSlug: active.modelSlug, compiledConfigChecksum: null } : null,
    draft: draft ? { id: draft.id, versionNumber: draft.versionNumber, status: 'DRAFT', updatedAt: draft.updatedAt } : null,
    assignment: { tenantDefault: false, departmentCount: 0, selectorCount: 0 },
    origin: { sourceTenantId: null, sourceSlug: null },
    tags: [],
    updatedAt: row.updatedAt,
    hidden: false,
  };
}

const CATALOGUE = {
  providers: [{ id: 'hope', group: 'hope', name: 'Hope provider', providerClass: null, connectionId: null, usable: true, reason: null, modelCount: 1 }],
  models: [
    { id: 'm-1', slug: 'lms-gemma', name: 'Gemma 4 E2B', taskType: 'TEXT_GENERATION', providerId: 'hope', provider: 'lm-studio', providerClass: 'engine-served', readiness: 'ready', readinessCheckedAt: null, readinessDetail: null, usable: true, unusableReason: null },
  ],
};

function session() {
  const base = { user: { id: 'u-1', username: 'root', email: 'root@hope.local', roles: ['SUPER_ADMIN'] }, isElevated: true, workingTenantId: 'tnt-1', workingTenantName: 'Sunrise', impersonatingUserId: null, impersonatingUsername: null };
  return { ...base, effectiveUser: { ...base.user, tenantId: null, departmentId: null }, effectiveIsElevated: true, effectiveTenantId: 'tnt-1' };
}

export interface RecordedCall {
  url: string;
  path: string;
  search: URLSearchParams;
  method: string;
  body: unknown;
}

export type FetchHandler = (call: RecordedCall) => Response | undefined;

export function stubFetch(rows: { active: Agent | null; draft: Agent | null }, extra: FetchHandler = () => undefined): RecordedCall[] {
  const calls: RecordedCall[] = [];
  const all = [rows.active, rows.draft].filter((row): row is Agent => !!row);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), 'http://test.local');
      const call: RecordedCall = { url: String(input), path: url.pathname, search: url.searchParams, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
      calls.push(call);
      const custom = extra(call);
      if (custom) return custom;
      const path = url.pathname;
      if (path === '/api/auth/session') return Response.json(session());
      if (path === '/api/hope/admin/agents/lineages') return Response.json({ count: 1, page: 1, limit: 5, data: [lineageOf(rows.active, rows.draft)] });
      for (const row of all) {
        if (path === `/api/hope/admin/agents/${row.id}`) return Response.json(row, { headers: { etag: `"${row.version}"` } });
        if (path === `/api/hope/admin/agents/${row.id}/versions`) return Response.json(all);
      }
      if (path === '/api/hope/admin/ai-models/catalogue') return Response.json(CATALOGUE);
      if (path === '/api/hope/admin/consultation-context-schemas') return Response.json([]);
      if (path === '/api/hope/admin/prompt-templates') return Response.json({ data: [] });
      if (path === '/api/hope/admin/agents/tags') return Response.json([]);
      if (path.includes('/users/me/settings')) return Response.json([]);
      return Response.json({ message: `unhandled ${call.method} ${path}` }, { status: 404 });
    }),
  );
  return calls;
}

// --- the TEXT task stream (`useTaskStream`) ---------------------------------------------------

export const taskStream = { state: null as Partial<TaskStreamState> | null, close: vi.fn() };

export function taskStreamMock(taskId: string | null): TaskStreamState {
  return {
    status: 'idle',
    content: '',
    reasoning: '',
    chunkCount: 0,
    usage: null,
    finishReason: null,
    error: null,
    guardrailNotices: [],
    reopen: vi.fn(),
    close: taskStream.close,
    ...(taskId ? taskStream.state : {}),
  };
}

// --- the admin run trace (`useRunTraceStream`) ------------------------------------------------

let traceEvents: TraceEnvelope[] = [];
let traceFailure: string | null = null;
let traceStatus: 'connecting' | 'closed' | null = null;
const listeners = new Set<() => void>();
export const traceStream = {
  /** Every run id the studio opened a trace for, in order. */
  opened: [] as Array<string | null>,
  reconnect: vi.fn(),
  push(...events: TraceEnvelope[]) {
    traceEvents = [...traceEvents, ...events];
    for (const listener of listeners) listener();
  },
  /** The stream gives up (a 4xx ticket, retries exhausted): `status: 'error'` with this message. */
  fail(message: string | null) {
    traceFailure = message;
    traceEvents = [...traceEvents];
    for (const listener of listeners) listener();
  },
  /** The stream sits in a status of its own (retrying, or closed without a terminal frame); `null` goes back to open/error. */
  setStatus(status: 'connecting' | 'closed' | null) {
    traceStatus = status;
    traceEvents = [...traceEvents];
    for (const listener of listeners) listener();
  },
  reset() {
    traceEvents = [];
    traceFailure = null;
    traceStatus = null;
    traceStream.opened = [];
    traceStream.reconnect.mockReset();
    for (const listener of listeners) listener();
  },
};

export function useRunTraceStreamMock(runId: string | null) {
  const events = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => traceEvents,
  );
  if (traceStream.opened.at(-1) !== runId) traceStream.opened.push(runId);
  const own = runId ? events.filter((event) => event.runId === runId) : [];
  const status = !runId ? ('idle' as const) : traceFailure ? ('error' as const) : (traceStatus ?? ('open' as const));
  return { status, events: own, cursor: own.at(-1)?.seq ?? 0, error: runId ? traceFailure : null, reconnect: traceStream.reconnect };
}
